# @synergyafriq/vault

Use a [Synergy Vault](https://github.com/dotaziz/synergy-vault) server from any JavaScript or TypeScript app: a server client for reading, creating, generating and rotating secrets, a command line that hands secrets to apps in any language, a route handler, and React secret fields that fill themselves.

Works in Node.js 20.19+, Bun and Deno, with any framework: Express, NestJS, Fastify, Hono, Remix, SvelteKit, Next.js or plain scripts. The React fields are optional.

| Import | Runs on | Gives you |
|---|---|---|
| `@synergyafriq/vault` | Server | `VaultClient`: get, put, rotate, export and every vault operation |
| `vault-kit` (command line) | Deploy scripts, servers | `env`, `get` and `run`: secrets as a `.env` file or environment variables |
| `@synergyafriq/vault/server` | Server | `createVaultHandler`: the one route the browser fields talk to |
| `@synergyafriq/vault/react` | Browser | `VaultKitProvider`, `VaultSecretField`, `useVaultSecret`, `useVaultKit` |
| `@synergyafriq/vault/styles.css` | Browser | Default field styles (optional) |

## Install

```sh
npm install @synergyafriq/vault
```

To try unreleased changes, install from a checkout instead: `npm install ../synergy-vault/packages/vault-kit` (run `npm run kit:build` in the vault repository first).

Then set, on the server only:

```sh
VAULT_URL=https://vault.example.com    # https is required; plain http only for localhost
VAULT_API_KEY=svk_…     # the app's key from People & access, with "Can edit" on its folder
```

## 1. Mount the route (once per app)

The browser never sees the vault key. Your server holds it, checks every request with your own rules, and the vault's activity log records which of your users did what.

`createVaultHandler` returns a standard `(request: Request) => Promise<Response>` handler, so it mounts anywhere. Define it once:

```ts
// vault-route.ts
import { createVaultHandler } from '@synergyafriq/vault/server'
import { currentUser } from './auth'

export const vaultRoute = createVaultHandler({
  project: 'payroll-app',            // vault project
  prefixes: ['backend', 'frontend'],  // folders this app may reach; everything else is "not found"
  appName: 'Payroll admin',           // shown in the vault log
  authorize: async ({ request, action, path }) => {
    const user = await currentUser(request)
    if (!user) return false
    if (action === 'read' && user.role !== 'admin') return false   // e.g. only admins may fill from the vault
    return { actor: user.email }      // logged as "ama@… via Payroll admin"
  },
})
```

`action` is `list` (see names), `read` (get a value), or `write` (save a value). Return `false` to refuse.

Then mount it at `/api/vault-kit` (or pass another path to `VaultKitProvider` as `endpoint`):

```ts
// Next.js (app/api/vault-kit/route.ts)
export const POST = vaultRoute
// Remix / React Router
export const action = ({ request }) => vaultRoute(request)
// SvelteKit (+server.ts)
export const POST = ({ request }) => vaultRoute(request)
// Hono
app.post('/api/vault-kit', c => vaultRoute(c.req.raw))
// Bun
Bun.serve({ routes: { '/api/vault-kit': { POST: vaultRoute } } })
// Deno
Deno.serve(request => new URL(request.url).pathname === '/api/vault-kit' ? vaultRoute(request) : new Response(null, { status: 404 }))
```

Express and other Node frameworks that don't use web `Request` objects need a small adapter:

```ts
import express from 'express'

app.post('/api/vault-kit', express.text({ type: '*/*', limit: '100kb' }), async (req, res) => {
  const request = new Request(new URL(req.originalUrl, `${req.protocol}://${req.get('host')}`), {
    method: 'POST', headers: new Headers(req.headers as Record<string, string>), body: req.body,
  })
  const response = await vaultRoute(request)
  res.status(response.status).set(Object.fromEntries(response.headers)).send(await response.text())
})
```

## 2. Use the field in a form

```tsx
'use client' // Next.js only; leave it out elsewhere
import { VaultKitProvider, VaultSecretField, useVaultSecret } from '@synergyafriq/vault/react'
import '@synergyafriq/vault/styles.css'

export function NewDatabaseForm({ server }: { server: string }) {
  return <VaultKitProvider><Form server={server} /></VaultKitProvider>
}

function Form({ server }: { server: string }) {
  const password = useVaultSecret({ path: `backend/${server}/DB_PASSWORD`, autoGenerate: { length: 32 } })

  async function submit(event: React.FormEvent) {
    event.preventDefault()
    await createDatabase({ password: password.value })   // your own logic first
    await password.save('created the database')          // then keep it in the vault
  }

  return (
    <form onSubmit={submit}>
      <VaultSecretField label="Database password" {...password.field} minLength={16} browsePrefix="backend" />
      <button>Create database</button>
    </form>
  )
}
```

The field offers **Generate** (a strong value made in the browser), **Vault** (fill from a secret under `browsePrefix`), **Show** and **Copy**. It never saves on its own. `save()` stores a new version only when the value was typed or generated, not when it was filled from the vault unchanged, and returns `null` when there was nothing to save.

Options: `generate={{ length: 32, symbols: true }}` or `generate={false}` for values issued elsewhere (API tokens), `minLength`, `multiline` for certificates and `.env` blocks, `required`, `disabled`, `placeholder`, `name`, `id`.

**It fills itself.** When the form opens, the field looks up its own `path`:

- **Saved already:** the field is filled and says *From the vault: backend/acme/DB_PASSWORD, version 4, saved 26 Nov 2026*. Submitting without changes saves nothing.
- **Not saved yet:** it says *Not in the vault yet. It will be saved to backend/acme/DB_PASSWORD when you submit*, and with `autoGenerate` it starts with a strong value, so a create form needs no typing at all.
- **Saved, but this person may not read it** (your `authorize` refused `read`): it says so and stays empty.

Each automatic fill is logged in the vault as "<person> via <app>: filled a form field". Pass `autoFill: false` to turn it off. A double-clicked submit saves once.

## Styling

`styles.css` uses the Synergy Afriq palette and inherits your font. Override `--vk-ink`, `--vk-muted`, `--vk-line`, `--vk-surface`, `--vk-hover`, `--vk-accent`, `--vk-danger` and `--vk-radius` on `.vk-field`, or skip the stylesheet and pass `className` / `inputClassName` (Tailwind classes work if your Tailwind config scans `node_modules/@synergyafriq/vault/dist`). Dark mode follows a `.dark` class or `[data-theme="dark"]` on a parent.

## Deploy time: let the vault make and remember a service's secrets

Put a `vault.json` next to the service:

```json
{
  "service": "payroll-api",
  "secrets": {
    "DB_PASSWORD": "password",
    "JWT_SECRET": { "generate": "key", "bytes": 64 },
    "STRIPE_KEY": "provided"
  }
}
```

```sh
npx vault-kit run --manifest vault.json --environment production -- node server.js
```

The first run generates `DB_PASSWORD` and `JWT_SECRET` and keeps them at `payroll-api/production/…`; every later run gets the same values. A `"provided"` secret is created empty, and the command stops naming it until someone adds the value in the vault. `vault-kit provision --manifest vault.json --environment production` does the same without starting anything (for CI), and `env --manifest …` writes a `.env` file. The key needs "Can edit" on the folder. Entries: `"password"` (options `length`, `symbols`), `"key"` (options `bytes`, `encoding`), `"provided"`, plus `type`, `labels` and `rotationDays`.

In code, the same thing is `vault.provision(serviceFolder('payroll-api', 'production'), secrets, purpose)`.

## Deploy time: the command line

With `VAULT_URL`, `VAULT_API_KEY` and `VAULT_PROJECT` set (the key needs "Can read" on the folder):

```sh
npx vault-kit run backend/production -- node server.js           # start with the folder's secrets as env vars; nothing written
npx vault-kit env backend/production --out .env                    # write a .env file, mode 600
npx vault-kit env backend/production --recursive                   # print, including nested folders (db/PASSWORD -> DB_PASSWORD)
export DB_PASSWORD="$(npx vault-kit get backend/production/DB_PASSWORD)"
```

Each command exits non-zero when the vault is unreachable or the key lacks access, so a script with `set -e` stops instead of starting without its secrets. `run` passes the app's exit code through.

## How a field knows what to fill

There is no page scanning and no special class names. Each field is linked to one secret by its `path` in code, `useVaultSecret({ path })`, usually built from what the form is about (`servers/${server}/${database}/DB_PASSWORD`). When the form opens, the field asks your route about that one path; on submit, `save()` writes back to it. A secret only ever goes into a field the developer pointed at it, and your `authorize` rule still decides who may read it.

## Server code

```ts
import { VaultClient } from '@synergyafriq/vault'

const vault = new VaultClient({ url: process.env.VAULT_URL!, apiKey: process.env.VAULT_API_KEY!, project: 'payroll-app' })
const env = await vault.export('backend/production')            // { DB_PASSWORD: '…', … }
await vault.rotate('backend/production/DB_PASSWORD', 'monthly', async next => applyToDatabase(next))
```

See the **API docs** page in the vault for every operation.

## Security model

- The vault key stays on your server; the browser only talks to your route.
- Every request passes your `authorize` check and is limited to `prefixes`.
- Requests need the `x-vault-kit: 1` header, which another site cannot add, so forged cross-site requests are refused.
- Vault errors are summarized; vault messages, keys and stack traces never reach the browser.
- The vault logs each read and save as "<actor> via <appName>".
