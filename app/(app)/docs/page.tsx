'use client'

import Link from 'next/link'
import { useEffect, useState, type ReactNode } from 'react'
import { Check, Copy, Download } from 'lucide-react'
import { Badge } from '@/components/ui'
import { PageHeader } from '@/components/workspace'
import { cn } from '@/lib/utils'

// Developer guide: how applications use the vault from code. Examples use this vault's own address.

const SECTIONS = [
  { id: 'start', title: 'Getting started' },
  { id: 'auth', title: 'Keys and access' },
  { id: 'requests', title: 'Making requests' },
  { id: 'client', title: 'The npm package' },
  { id: 'kit', title: 'Fields that fill themselves' },
  { id: 'deploy', title: 'Secrets at deployment' },
  { id: 'recipes', title: 'Common tasks' },
  { id: 'rotation', title: 'Rotating safely' },
  { id: 'reference', title: 'Operation reference' },
  { id: 'errors', title: 'Errors' },
  { id: 'practice', title: 'Good practice' },
]

interface Operation { name: string; access: string; body: string; returns: string; note?: string }

const OPERATIONS: { group: string; items: Operation[] }[] = [
  {
    group: 'Reading',
    items: [
      { name: 'versions.access', access: 'Can read', body: '{ tenant, path, version?, purpose? }', returns: '{ version, state, value }', note: 'version is a number, "latest" (default) or a name such as "prod". The main call apps make.' },
      { name: 'secrets.export', access: 'Can read', body: '{ tenant, prefix?, recursive?, purpose? }', returns: '{ values: { NAME: value }, versions: { NAME: number } }', note: 'Every current value under a folder, keyed by path relative to it. Each value read is logged.' },
      { name: 'secrets.get', access: 'Can see names', body: '{ tenant, path }', returns: '{ path, type, labels, etag, latest, versions[], aliases, ... }', note: 'Details and history, never the value.' },
      { name: 'secrets.list', access: 'Can see names', body: '{ tenant, prefix? }', returns: '{ secrets: [{ path, type, latest, pending, updatedAt, ... }] }' },
      { name: 'folders.list', access: 'Can see names', body: '{ tenant }', returns: '{ folders: ["backend", "backend/production", ...] }' },
      { name: 'projects.list', access: 'Any key', body: '{}', returns: '{ projects: [{ name, title, description, secretCount, needsValue, ... }] }' },
      { name: 'rotations.due', access: 'Can see names', body: '{ tenant, prefix? }', returns: '{ secrets: [{ path, type, nextRotationAt }] }', note: 'Secrets past their rotation date, for the owning app to rotate.' },
    ],
  },
  {
    group: 'Writing',
    items: [
      { name: 'secrets.provision', access: 'Can edit', body: '{ tenant, folder, secrets: { NAME: "password" | "key" | "provided" | { generate, length, bytes, type } }, purpose? }', returns: '{ values, versions, generated, missing }', note: 'One call per deploy: makes sure each secret exists, generates "password" and "key" ones the first time, and returns every value. "provided" ones without a value are listed in missing.' },
      { name: 'secrets.ensure', access: 'Can edit', body: '{ tenant, path, type, labels?, rotationDays? }', returns: '{ created, ...details }', note: 'Creates the secret if it is missing. Safe to call every time.' },
      { name: 'versions.add', access: 'Can edit', body: '{ tenant, path, value, purpose? }', returns: '{ version, state: "enabled", etag }', note: 'Stores a value; it becomes current at once. The previous value stays in history.' },
      { name: 'versions.generate', access: 'Can edit', body: '{ tenant, path, policy?, purpose? }', returns: '{ version, state: "pending", value, etag, pendingExpiresAt }', note: 'The vault makes a strong value, held as "waiting to be applied" for one hour. policy: { length, symbols } for passwords, { bytes, encoding } for keys.' },
      { name: 'versions.promote', access: 'Can edit', body: '{ tenant, path, version, etag, purpose? }', returns: '{ version, disabled, etag }', note: 'Makes a waiting value current and retires the previous one.' },
      { name: 'versions.enable / versions.disable', access: 'Can edit', body: '{ tenant, path, version, etag, purpose? }', returns: '{ version, state, etag }', note: 'Roll back by disabling the newer version.' },
      { name: 'versions.destroy', access: 'Can edit', body: '{ tenant, path, version, etag, purpose? }', returns: '{ version, destroyAfter, etag }', note: 'Waiting values go at once; disabled ones after 30 days. Current values must be disabled first.' },
      { name: 'aliases.set', access: 'Can edit', body: '{ tenant, path, name, version, etag }', returns: '{ alias, version, etag }', note: 'Names a version, e.g. "prod". version: null removes the name.' },
      { name: 'secrets.create', access: 'Can edit', body: '{ tenant, path, type, owner?, labels?, rotationDays? }', returns: '{ ...details }', note: 'Fails if it exists; prefer secrets.ensure in apps.' },
      { name: 'secrets.delete', access: 'Can edit', body: '{ tenant, path, purpose? }', returns: '{ deleted: true }', note: 'Erases the secret and every version. A secret that still holds values (any version not destroyed) needs Full control; otherwise destroy its versions first.' },
      { name: 'folders.create / folders.delete', access: 'Can edit', body: '{ tenant, path }', returns: '{ tenant, path }', note: 'Parents are created too. Only empty folders can be deleted.' },
    ],
  },
  {
    group: 'Administration (Full control)',
    items: [
      { name: 'projects.create', access: 'Full control, all projects', body: '{ id, title?, description?, kind? }', returns: '{ name, kind, title }' },
      { name: 'principals.create', access: 'Full control, all projects', body: '{ name, kind: "staff" | "application", allowedIps? }', returns: '{ id, apiKey? }', note: 'Applications get a key, returned once. Staff get none: they sign in by email.' },
      { name: 'principals.rotateKey', access: 'Full control, or your own key', body: '{ principalId, overlapHours? }', returns: '{ apiKey, previousKeyValidHours }', note: 'Applications only. The old key keeps working for the overlap (24 hours by default).' },
      { name: 'grants.add / grants.revoke', access: 'Full control', body: '{ principalId, tenant, prefix?, role }', returns: '{ principalId, tenant, prefix, role }', note: 'role: viewer, accessor, editor or admin. tenant "*" means every project.' },
      { name: 'audit.list', access: 'Full control', body: '{ tenant, path?, principalId?, limit? }', returns: '{ entries: [...] }' },
    ],
  },
]

const SECRET_TYPES = 'password, api_key, access_token, signing_key, encryption_key, ssh_credential, certificate, env_bundle, login'

export default function DocsPage() {
  const [base, setBase] = useState('https://vault.example.com')
  const [active, setActive] = useState('start')
  useEffect(() => { setBase(window.location.origin) }, [])
  useEffect(() => {
    const observer = new IntersectionObserver(entries => {
      const visible = entries.filter(entry => entry.isIntersecting).sort((a, b) => a.boundingClientRect.top - b.boundingClientRect.top)[0]
      if (visible) setActive(visible.target.id)
    }, { rootMargin: '-80px 0px -60% 0px' })
    SECTIONS.forEach(section => { const element = document.getElementById(section.id); if (element) observer.observe(element) })
    return () => observer.disconnect()
  }, [])

  return (
    <>
      <PageHeader title="API docs" description="Use the vault from your applications: store secrets, read them at deploy or start-up, and rotate them safely."
        actions={<a href="/api/client" download className="inline-flex h-9 items-center gap-1.5 rounded-md border border-input bg-card px-4 text-sm font-medium hover:bg-accent"><Download className="h-4 w-4" />Download client</a>} />

      <div className="grid gap-8 lg:grid-cols-[13rem_minmax(0,1fr)]">
        <nav aria-label="On this page" className="hidden lg:block">
          <ul className="sticky top-24 space-y-0.5 border-l border-border text-sm">
            {SECTIONS.map(section => (
              <li key={section.id}>
                <a href={`#${section.id}`} className={cn('-ml-px block border-l-2 py-1 pl-3', active === section.id ? 'border-primary font-medium text-primary' : 'border-transparent text-muted-foreground hover:text-foreground')}>{section.title}</a>
              </li>
            ))}
          </ul>
        </nav>

        <article className="min-w-0 max-w-3xl space-y-12 pb-16">
          <Section id="start" title="Getting started">
            <p>The vault is one HTTPS API. Every call is a <Code>POST</Code> to <Code>{base}/api/v1/&lt;operation&gt;</Code> with a JSON body and your application&apos;s key. Secrets live in <b>projects</b>, inside folders, under a <b>path</b> such as <Code>backend/production/DB_PASSWORD</Code>. In the API a project is called a <Code>tenant</Code>.</p>
            <ol className="list-decimal space-y-1.5 pl-5">
              <li>Ask a vault administrator to add your app under <Link href="/admin" className="text-primary hover:underline">People &amp; access</Link> as an <b>Application</b>. They copy its key once and hand it over.</li>
              <li>They give it access to its project, ideally limited to its own folder: <b>Can read</b> for apps that only read, <b>Can edit</b> for apps that also store or rotate secrets.</li>
              <li>Put the key in your app&apos;s environment, never in code or Git: <Code>VAULT_URL={base}</Code> and <Code>VAULT_API_KEY=svk_…</Code>.</li>
              <li>Read a secret:</li>
            </ol>
            <Example tabs={{
              curl: `curl -s -X POST ${base}/api/v1/versions.access \\
  -H "Authorization: Bearer $VAULT_API_KEY" \\
  -H "Content-Type: application/json" \\
  -d '{"tenant":"payroll-app","path":"backend/production/DB_PASSWORD"}'

# {"version":3,"state":"enabled","value":"…"}`,
              TypeScript: `import { VaultClient } from './vault-client'

const vault = new VaultClient({ url: process.env.VAULT_URL!, apiKey: process.env.VAULT_API_KEY!, project: 'payroll-app' })
const password = await vault.get('backend/production/DB_PASSWORD')`,
            }} />
          </Section>

          <Section id="auth" title="Keys and access">
            <p>Keys look like <Code>svk_&lt;12-character id&gt;_&lt;secret&gt;</Code>. The vault stores only a fingerprint, so a lost key cannot be shown again: an administrator issues a new one, and the old key keeps working for 24 hours so you can switch without downtime. A key can be limited to certain IP addresses.</p>
            <Table head={['Access', 'Lets the app']} rows={[
              ['Can see names (viewer)', 'List secrets and folders and read their details, never values'],
              ['Can read (accessor)', 'Also read values: versions.access and secrets.export'],
              ['Can edit (editor)', 'Also create, store, generate, rotate, roll back and delete secrets and folders'],
              ['Full control (admin)', 'Everything, including who has access. Not for apps.'],
            ]} />
            <p>Access applies to a project, optionally to one folder and everything inside it. If a key has no access to a path, the vault answers <Code>404</Code> as though the secret did not exist, so names are never disclosed.</p>
          </Section>

          <Section id="requests" title="Making requests">
            <ul className="list-disc space-y-1.5 pl-5">
              <li><b>Method and address:</b> <Code>POST {base}/api/v1/&lt;operation&gt;</Code>, for example <Code>versions.access</Code>.</li>
              <li><b>Headers:</b> <Code>Authorization: Bearer svk_…</Code> and <Code>Content-Type: application/json</Code>.</li>
              <li><b>Body:</b> a JSON object, at most 128 KB. Every call that touches a secret takes <Code>tenant</Code> (the project id) and <Code>path</Code>.</li>
              <li><b>Reason (optional):</b> add <Code>&quot;purpose&quot;: &quot;deploy payroll-app v2.4&quot;</Code> to any read or change and it appears in the activity log. Without it, the log still records which key did what, when, and from where.</li>
              <li><b>Changes need the latest etag:</b> calls that change versions (promote, enable, disable, destroy, aliases) take the <Code>etag</Code> from your last read or change. If someone changed the secret in between you get <Code>409 stale_etag</Code>: read it again and retry.</li>
              <li><b>Health:</b> <Code>GET {base}/api/health</Code> returns <Code>{'{ "ok": true }'}</Code> without a key, for monitoring.</li>
            </ul>
            <p>Secret types: <Code>{SECRET_TYPES}</Code>. The vault generates values for <Code>password</Code>, <Code>login</Code>, <Code>signing_key</Code> and <Code>encryption_key</Code>; store the others (API keys, certificates) with <Code>versions.add</Code>.</p>
          </Section>

          <Section id="client" title="The npm package">
            <p>Everything for using the vault from code is in one package, <Code>@synergyafriq/vault</Code>:</p>
            <Table head={['Import', 'Use it for']} rows={[
              ['@synergyafriq/vault', 'VaultClient: read, store, rotate and export secrets from server code'],
              ['vault-kit (command line)', 'Deploy scripts and servers: write a .env file, or start an app with its secrets'],
              ['@synergyafriq/vault/server', 'The one route your app mounts so its forms can use the vault'],
              ['@synergyafriq/vault/react', 'Secret fields that fill themselves, generate values and save on submit'],
            ]} />
            <p>Install it from a checkout of the vault repository with <Code>npm install ../synergy-vault/packages/vault-kit</Code>, or from a packed <Code>.tgz</Code>, until it is published to a registry. Use <Code>VaultClient</Code> only on servers: the key must never reach a browser. No npm at all? <a href="/api/client" download className="text-primary hover:underline">Download vault-client.ts</a>, the same client as a single file with no dependencies.</p>
            <Example tabs={{
              TypeScript: `import { VaultClient, VaultClientError } from '@synergyafriq/vault'

const vault = new VaultClient({
  url: process.env.VAULT_URL!,
  apiKey: process.env.VAULT_API_KEY!,
  project: 'payroll-app',   // default project for short paths
  timeoutMs: 10_000,        // per request
  retries: 2,               // reads only; writes are never retried
})

await vault.get('backend/production/DB_PASSWORD')                 // current value
await vault.get('vault:billing/stripe/SECRET_KEY')                 // another project
await vault.find('backend/production/OPTIONAL_TOKEN')              // null if missing
await vault.put('backend/production/SMTP_PASSWORD', value)         // creates if missing
await vault.export('backend/production')                           // { DB_PASSWORD: '…', … }
await vault.rotate('backend/production/DB_PASSWORD', 'monthly', apply)

try {
  await vault.get('backend/production/NOPE')
} catch (error) {
  if (error instanceof VaultClientError && error.notFound) { /* … */ }
}`,
            }} />
          </Section>

          <Section id="kit" title="Fields that fill themselves">
            <p>Add vault-aware secret fields to any of our React apps. Each field is <b>linked to one secret path in code</b>. The kit never scans the page or looks for class names, so a secret only ever goes into a field the developer pointed at it. When the form opens, the field looks up its own path and fills itself:</p>
            <div className="grid gap-3 rounded-lg border border-border bg-card p-4">
              <FieldState label="Database password" value="••••••••••••••••••••••••" tone="ok"
                note={<>From the vault: <span className="font-mono">servers/acme-sql-01/payroll/DB_PASSWORD</span>, version 4, saved 26 Nov 2026.</>}
                caption="Already saved: filled in, nothing to type. Submitting unchanged saves nothing." />
              <FieldState label="Database password" value="Zk3mQp8rTw2xHn7vLc4bJy9dFg6sAe5u" tone="new"
                note={<>Not in the vault yet. It will be saved to <span className="font-mono">servers/acme-sql-01/billing/DB_PASSWORD</span> when you submit.</>}
                caption="New: a strong value is generated for you (with autoGenerate), then saved after the form succeeds." />
              <FieldState label="Database password" value="" tone="denied"
                note={<>A value is saved in the vault at <span className="font-mono">servers/acme-sql-01/payroll/DB_PASSWORD</span>, but you are not allowed to view it.</>}
                caption="Saved, but this person may not read it: your app's own rule decided, and the field stays empty." />
            </div>
            <p>Every automatic fill is logged in the vault as &quot;ama@&#8230; via Payroll admin: filled a form field&quot;. The field also offers <b>Generate</b>, <b>Vault</b> (pick another secret), <b>Show</b> and <b>Copy</b>.</p>
            <p><b>1. Mount the route</b> once on the app&apos;s server, with <Code>VAULT_URL</Code> and the app&apos;s <Code>VAULT_API_KEY</Code> set. Your <Code>authorize</Code> rule decides who may see, read or save:</p>
            <Example tabs={{
              'app/api/vault-kit/route.ts': `import { createVaultHandler } from '@synergyafriq/vault/server'

export const POST = createVaultHandler({
  project: 'payroll-app',
  prefixes: ['servers'],                  // folders this app may reach
  appName: 'Payroll admin',               // shown in the vault log
  authorize: async ({ request, action }) => {
    const user = await currentUser(request)           // your own sign-in
    if (!user) return false
    if (action === 'read' && user.role !== 'admin') return false
    return { actor: user.email }
  },
})`,
            }} />
            <p><b>2. Link each field to its path.</b> Build the path from what the form is about, so it is the same every time:</p>
            <Example tabs={{
              'NewDatabaseForm.tsx': `'use client'
import { VaultKitProvider, VaultSecretField, useVaultSecret } from '@synergyafriq/vault/react'
import '@synergyafriq/vault/styles.css'

function NewDatabase({ server, database }: { server: string; database: string }) {
  // This line is the link: this field <-> this secret.
  const password = useVaultSecret({
    path: \`servers/\${server}/\${database}/DB_PASSWORD\`,
    autoGenerate: { length: 32 },          // only when nothing is saved yet
  })
  return (
    <form onSubmit={async event => {
      event.preventDefault()
      await createDatabase({ server, database, password: password.value })   // your logic first
      await password.save('created the database')                          // then keep it in the vault
    }}>
      <VaultSecretField label="Database password" {...password.field} minLength={16} />
      <button>Create database</button>
    </form>
  )
}

export default function Page(props: { server: string; database: string }) {
  return <VaultKitProvider><NewDatabase {...props} /></VaultKitProvider>
}`,
            }} />
            <p><Code>save()</Code> stores a new version only if the value was typed or generated, and a double-clicked submit saves once. Pass <Code>autoFill: false</Code> to turn the automatic fill off for a field.</p>
          </Section>

          <Section id="deploy" title="Secrets at deployment">
            <p>At deploy or start-up time, an app or server gets its secrets with its own key (&quot;Can read&quot; on its folder). Pick the way that fits:</p>
            <h3 className="font-semibold">Deploy scripts and servers: the command line</h3>
            <p>The package installs a <Code>vault-kit</Code> command. Set <Code>VAULT_URL</Code>, <Code>VAULT_API_KEY</Code> and <Code>VAULT_PROJECT</Code>, then:</p>
            <Example tabs={{
              'Start with secrets': `# Start the app with the folder's secrets as environment variables. Nothing is written to disk.
npx vault-kit run backend/production -- node server.js`,
              'Write a .env file': `# Write the folder as a .env file, readable only by its owner (mode 600).
npx vault-kit env backend/production --out .env
# Nested folders too: db/PASSWORD becomes DB_PASSWORD
npx vault-kit env backend/production --recursive --out .env`,
              'One value': `# Print one secret, e.g. for another tool
export DATABASE_PASSWORD="$(npx vault-kit get backend/production/DB_PASSWORD)"`,
            }} />
            <p>If the vault cannot be reached or the key lacks access, the command exits with an error, so a deploy script that stops on errors (<Code>set -e</Code>) halts instead of starting the app with missing secrets.</p>
            <h3 className="font-semibold">Inside the app: read at start-up</h3>
            <Example tabs={{
              'Node.js': `import { VaultClient } from '@synergyafriq/vault'

const vault = new VaultClient({ url: process.env.VAULT_URL!, apiKey: process.env.VAULT_API_KEY!, project: 'payroll-app' })
Object.assign(process.env, await vault.export('backend/production', 'start payroll-api'))
// now start the server; DB_PASSWORD, JWT_SECRET, … are set`,
              'Next.js (instrumentation.ts)': `export async function register() {
  if (process.env.NEXT_RUNTIME !== 'nodejs') return
  const { VaultClient } = await import('@synergyafriq/vault')
  const vault = new VaultClient({ url: process.env.VAULT_URL!, apiKey: process.env.VAULT_API_KEY!, project: 'payroll-app' })
  Object.assign(process.env, await vault.export('backend/production', 'start payroll-web'))
}`,
            }} />
            <h3 className="font-semibold">Through the Synergy Deployer</h3>
            <p>The deployer has its own key and copies every database password and server login it creates into the vault under <Code>servers/&lt;server&gt;/&#8230;</Code>. When it deploys, it uses those credentials directly, so apps it deploys get their database settings without anyone typing or sharing a password. When the deployer changes one of those passwords, it stores the new value as a new vault version within about five minutes.</p>
          </Section>

          <Section id="recipes" title="Common tasks">
            <h3 className="font-semibold">Load an app&apos;s settings at start-up</h3>
            <p>Read a whole folder in one call and use it as environment variables.</p>
            <Example tabs={{
              TypeScript: `const settings = await vault.export('backend/production', 'start payroll-api')
Object.assign(process.env, settings)   // DB_PASSWORD, JWT_SECRET, …`,
              curl: `curl -s -X POST ${base}/api/v1/secrets.export \\
  -H "Authorization: Bearer $VAULT_API_KEY" -H "Content-Type: application/json" \\
  -d '{"tenant":"payroll-app","prefix":"backend/production","recursive":false}'

# {"values":{"DB_PASSWORD":"…","JWT_SECRET":"…"},"versions":{"DB_PASSWORD":3,"JWT_SECRET":1}}`,
            }} />
            <h3 className="font-semibold">Store a value you were given</h3>
            <p>For tokens and keys issued by another service. Creates the secret the first time; later calls add a new version and keep the old one in history.</p>
            <Example tabs={{
              TypeScript: `await vault.put('integrations/SENTRY_TOKEN', token, 'connect Sentry', 'api_key', { labels: { owner: 'backend' } })`,
              curl: `curl -s -X POST ${base}/api/v1/secrets.ensure -H "Authorization: Bearer $VAULT_API_KEY" -H "Content-Type: application/json" \\
  -d '{"tenant":"payroll-app","path":"integrations/SENTRY_TOKEN","type":"api_key"}'
curl -s -X POST ${base}/api/v1/versions.add -H "Authorization: Bearer $VAULT_API_KEY" -H "Content-Type: application/json" \\
  -d '{"tenant":"payroll-app","path":"integrations/SENTRY_TOKEN","value":"sntrys_…"}'`,
            }} />
            <h3 className="font-semibold">Pin a known-good version</h3>
            <p>Give a version a name and read it by that name, so a bad change elsewhere does not reach production until you move the name.</p>
            <Example tabs={{
              TypeScript: `const info = await vault.info('backend/production/DB_PASSWORD')
await vault.call('aliases.set', { tenant: 'payroll-app', path: 'backend/production/DB_PASSWORD', name: 'prod', version: 3, etag: info.etag })
await vault.get('backend/production/DB_PASSWORD', 'deploy', 'prod')`,
            }} />
            <h3 className="font-semibold">Roll back</h3>
            <p>Disable the newer version; the previous enabled one becomes current again. In the app, this is <b>History, then Restore</b>.</p>
            <Example tabs={{
              curl: `curl -s -X POST ${base}/api/v1/versions.disable -H "Authorization: Bearer $VAULT_API_KEY" -H "Content-Type: application/json" \\
  -d '{"tenant":"payroll-app","path":"backend/production/DB_PASSWORD","version":4,"etag":"<from secrets.get>"}'`,
            }} />
          </Section>

          <Section id="rotation" title="Rotating safely">
            <p>Changing a password needs two places to agree: the vault and the system that uses it (a database, a server). The vault avoids a window where they disagree with <b>generate, apply, then promote</b>:</p>
            <ol className="list-decimal space-y-1.5 pl-5">
              <li><Code>versions.generate</Code> creates a strong value as <b>waiting to be applied</b>. Apps still get the current value.</li>
              <li>Your app applies the new value to the target, for example <Code>ALTER USER … PASSWORD …</Code>.</li>
              <li>Only if that worked, <Code>versions.promote</Code> makes it current and retires the old one. If it failed, destroy the waiting value; nothing changed. Waiting values are discarded automatically after an hour.</li>
            </ol>
            <p>The client does all three steps, and cleans up on failure:</p>
            <Example tabs={{
              TypeScript: `await vault.rotate('backend/production/DB_PASSWORD', 'monthly rotation', async next => {
  await adminDb.query(\`ALTER USER payroll WITH PASSWORD '\${next}'\`)
}, { length: 32 })`,
            }} />
            <p>Secrets created with <Code>rotationDays</Code> show up in <Code>rotations.due</Code> once that many days pass after the last change. Poll it from a scheduled job and rotate what it returns.</p>
          </Section>

          <Section id="reference" title="Operation reference">
            <p>All are <Code>POST /api/v1/&lt;operation&gt;</Code>. <Code>purpose</Code> is always optional.</p>
            {OPERATIONS.map(group => (
              <div key={group.group} className="space-y-2">
                <h3 className="font-semibold">{group.group}</h3>
                <div className="overflow-hidden rounded-lg border border-border bg-card">
                  {group.items.map(operation => (
                    <div key={operation.name} className="border-b border-border px-4 py-3 last:border-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <code className="font-mono text-sm font-semibold text-primary">{operation.name}</code>
                        <Badge>{operation.access}</Badge>
                      </div>
                      <dl className="mt-1.5 grid grid-cols-[4.5rem_1fr] gap-x-3 gap-y-0.5 text-xs">
                        <dt className="text-muted-foreground">Body</dt><dd className="break-words font-mono">{operation.body}</dd>
                        <dt className="text-muted-foreground">Returns</dt><dd className="break-words font-mono">{operation.returns}</dd>
                      </dl>
                      {operation.note && <p className="mt-1.5 text-sm text-muted-foreground">{operation.note}</p>}
                    </div>
                  ))}
                </div>
              </div>
            ))}
          </Section>

          <Section id="errors" title="Errors">
            <p>Errors come back as <Code>{'{ "error": { "code": "…", "message": "…" } }'}</Code> with an HTTP status. The message is written for people; branch on the code.</p>
            <Table head={['Status', 'Code', 'Meaning and what to do']} rows={[
              ['400', 'invalid, invalid_json, etag_required, not_generated, purpose_too_long', 'Something in the request is wrong; the message says what.'],
              ['401', 'unauthenticated, ip_not_allowed', 'Missing, wrong, disabled or expired key, or a call from an address the key is not allowed from.'],
              ['403', 'denied', 'The key can see the secret but not do this, e.g. read with "Can see names".'],
              ['404', 'not_found, unknown_operation', 'No such secret, version or folder, or no access to it. Also returned when a secret has no current value yet, or the operation name is misspelled.'],
              ['409', 'exists, stale_etag, type_mismatch, invalid_state, version_disabled, version_destroyed, not_empty, conflict', 'Conflicts with the current state. For stale_etag, read again and retry.'],
              ['413', 'too_large', 'Bodies are limited to 128 KB; values to 64 KB.'],
              ['500 / 503', 'internal', 'A vault-side problem. Safe to retry reads after a short wait.'],
            ]} />
          </Section>

          <Section id="practice" title="Good practice">
            <ul className="list-disc space-y-1.5 pl-5">
              <li>One key per application and environment, with access only to the folders it needs.</li>
              <li>Read secrets when the app starts or deploys, and keep them in memory. Do not write them to disk or logs.</li>
              <li>Decide what happens when the vault is unreachable. For deployments, failing is safer than using a stale value.</li>
              <li>Use <Code>secrets.ensure</Code> and <Code>vault.put</Code> in automation so reruns are harmless.</li>
              <li>Rotate with generate, apply, then promote, never by overwriting a value that is in use.</li>
              <li>Add a <Code>purpose</Code> on sensitive reads and changes; it makes the activity log easier to follow.</li>
            </ul>
          </Section>
        </article>
      </div>
    </>
  )
}

/** A picture of a vault-kit field in one of its states, for the docs. */
function FieldState({ label, value, note, caption, tone }: { label: string; value: string; note: ReactNode; caption: string; tone: 'ok' | 'new' | 'denied' }) {
  return (
    <div className="grid gap-1.5 sm:grid-cols-[minmax(0,1.3fr)_minmax(0,1fr)] sm:gap-4">
      <div className="grid gap-1">
        <span className="text-xs font-medium">{label}</span>
        <div className="flex items-center rounded-md border border-input bg-background px-3 py-1.5">
          <span className="min-w-0 flex-1 truncate font-mono text-sm">{value || '\u00a0'}</span>
          <span className="ml-2 flex gap-2 text-[11px] text-muted-foreground"><span>Generate</span><span>Vault</span><span>Show</span><span>Copy</span></span>
        </div>
        <span className={cn('text-xs', tone === 'denied' ? 'text-gone' : 'text-muted-foreground')}>{note}</span>
      </div>
      <p className="text-sm text-muted-foreground sm:pt-5">{caption}</p>
    </div>
  )
}

function Section({ id, title, children }: { id: string; title: string; children: ReactNode }) {
  return (
    <section id={id} aria-labelledby={`${id}-title`} className="scroll-mt-24 space-y-4 text-[15px] leading-relaxed">
      <h2 id={`${id}-title`} className="text-lg font-semibold tracking-tight">{title}</h2>
      {children}
    </section>
  )
}

function Code({ children }: { children: ReactNode }) {
  return <code className="rounded bg-muted px-1.5 py-0.5 font-mono text-[13px]">{children}</code>
}

function Table({ head, rows }: { head: string[]; rows: string[][] }) {
  return (
    <div className="overflow-x-auto rounded-lg border border-border bg-card">
      <table className="w-full text-sm">
        <thead className="border-b border-border text-left text-xs text-muted-foreground">
          <tr>{head.map(cell => <th key={cell} className="px-4 py-2 font-medium">{cell}</th>)}</tr>
        </thead>
        <tbody>
          {rows.map(row => (
            <tr key={row.join('|')} className="border-b border-border align-top last:border-0">
              {row.map((cell, index) => <td key={index} className={cn('px-4 py-2', index === 0 && 'whitespace-nowrap font-medium', head.length === 3 && index === 1 && 'font-mono text-xs')}>{cell}</td>)}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

/** A code sample with language tabs and a copy button. */
function Example({ tabs }: { tabs: Record<string, string> }) {
  const names = Object.keys(tabs)
  const [tab, setTab] = useState(names[0])
  const [copied, setCopied] = useState(false)
  async function copy() {
    try {
      await navigator.clipboard.writeText(tabs[tab])
      setCopied(true)
      setTimeout(() => setCopied(false), 1500)
    } catch { /* clipboard blocked; the text can still be selected */ }
  }
  return (
    <div className="overflow-hidden rounded-lg border border-border bg-card">
      <div className="flex items-center border-b border-border px-2">
        {names.map(name => (
          <button key={name} onClick={() => setTab(name)} className={cn('-mb-px border-b-2 px-3 py-2 text-xs', tab === name ? 'border-primary font-medium text-primary' : 'border-transparent text-muted-foreground hover:text-foreground')}>{name}</button>
        ))}
        <button onClick={() => void copy()} className="ml-auto inline-flex items-center gap-1 rounded px-2 py-1 text-xs text-muted-foreground hover:bg-accent hover:text-foreground" aria-label="Copy example">
          {copied ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}{copied ? 'Copied' : 'Copy'}
        </button>
      </div>
      <pre className="custom-scrollbar overflow-x-auto bg-muted/50 p-4 font-mono text-[13px] leading-relaxed"><code>{tabs[tab]}</code></pre>
    </div>
  )
}
