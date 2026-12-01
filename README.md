# Synergy Vault

Versioned, audited secret storage for Synergy services, modelled on Google Cloud Secret Manager.
One Next.js application serves the API (`app/api/v1`) and the staff interface. Data access uses Drizzle ORM on PostgreSQL.

## Model

- **Project** (stored as a tenant) → nested **folders** → **secret** (a path such as `backend/production/DB_PASSWORD`) → numbered **versions**.
- Versions never change. States: `pending` (generated, not yet applied; readable only by its creator, expires after 1 hour), `enabled`, `disabled` (kept for rollback), `destroyed` (value erased after a 30-day delay).
- `latest` is the newest enabled version. Custom aliases (`prod`) can point at any version.
- Every state change needs the secret's current `etag`, so concurrent changes cannot overwrite each other.
- Values are encrypted per version (AES-256-GCM data keys wrapped by a master key kept outside the database).
- Every call, including denied ones, is written to a hash-chained audit log, with the caller's reason when one is given. Each entry is an HMAC under a key derived from the master key, so someone with only database access cannot rewrite the log undetected.

## API

`POST /api/v1/<operation>` with `Authorization: Bearer svk_…` and a JSON body.

| Operation | Role needed | Notes |
| --- | --- | --- |
| `projects.list` / `projects.create` | any / global admin | `id, title?, description?, kind?` |
| `folders.list` / `folders.create` | viewer / editor | Parent folders are created too |
| `secrets.create` | editor | `tenant, path, type, owner?, labels?, rotationDays?, expireAt?` |
| `secrets.ensure` | editor | Creates the secret if missing; same type required if it exists |
| `secrets.delete` | editor / admin | Editors may delete a secret whose versions are all destroyed; one that still holds values needs admin |
| `secrets.provision` | editor | `tenant, folder, secrets: { NAME: "password" \| "key" \| "provided" \| {…} }`. Makes sure each exists and returns every value: generated the first time, the same values after. `missing` lists values a person must add |
| `secrets.export` | accessor | Latest values under a folder, keyed by relative path; each read is audited |
| `secrets.get` / `secrets.list` | viewer | Metadata, versions and etag; never values |
| `versions.add` | version_adder | Caller-supplied value, enabled at once |
| `versions.generate` | version_adder | Vault generates a pending value (passwords, signing and encryption keys) |
| `versions.promote` | version_manager | Pending → enabled; previous latest → disabled |
| `versions.enable` / `versions.disable` / `versions.destroy` | version_manager | Rollback = disable the newer version |
| `versions.access` | accessor | `version`: number, `latest` (default) or alias; `purpose` optional |
| `aliases.set` | version_manager | `version: null` removes the alias |
| `rotations.due` | viewer | Managed secrets past their rotation date, for the owner to poll |
| `tenants.create`, `principals.*`, `grants.*`, `audit.list` | admin | Global admin for projects and principals |

Roles: `viewer` (names only), `accessor` (+ read values), `version_adder` (+ store values), `version_manager` (promote, disable, destroy), `editor` (all of these plus creating secrets and folders, for applications such as the deployer), `admin` (everything, including access).

## Client library

`packages/vault-kit/src/client.ts` has no dependencies (the **API docs** page also offers it as a download); copy it into a server-side application:

```ts
const vault = new VaultClient({ url: process.env.VAULT_URL!, apiKey: process.env.VAULT_API_KEY!, project: 'payroll-app' })
await vault.put('backend/production/DB_PASSWORD', value, 'create database')        // creates the secret if missing
const password = await vault.get('backend/production/DB_PASSWORD', 'deploy payroll-app')
await vault.rotate('backend/production/DB_PASSWORD', 'quarterly rotation', async next => applyToDatabase(next))
const env = await vault.export('backend/production', 'start payroll-app')         // { DB_PASSWORD: '…', … }
```

`rotate` generates a pending value, runs your apply step, and promotes only if it succeeds; otherwise the pending value is destroyed and the current one stays live.

### Services and deployers: provision

A service lists what it needs; the vault makes and remembers the values. Nobody generates, copies or remembers a credential:

```ts
const { values } = await vault.provision(serviceFolder('payroll-api', 'production'), {
  DB_PASSWORD: 'password',                     // generated on the first deploy, the same value every deploy after
  JWT_SECRET: { generate: 'key', bytes: 64 },
  STRIPE_KEY: 'provided',                      // a person adds it once in the vault; until then this throws, naming it
}, 'deploy payroll-api')
```

Secrets live at `<project>/<service>/<environment>/<NAME>`. Deploys running at once get the same values (one transaction, rows locked). The same list in a `vault.json` works from the command line: `npx vault-kit run --manifest vault.json --environment production -- node server.js`. Synergy Deployer does this for apps whose environment uses `vault:generate`, `vault:provided` or `vault:<path>` values (see its `docs/vault.md`), so services never hold a vault key.

Errors are `{ "error": { "code", "message" } }` with 400, 401, 403, 404 (also for paths the caller has no grant on), 409 or 413.

## Setup

```sh
npm install
cp .env.example .env.local            # database, master key file, VAULT_PUBLIC_URL and SMTP settings
npm run cli -- generate-master-key > /etc/synergy-vault/master.key && chmod 600 /etc/synergy-vault/master.key
npm run cli -- bootstrap "Your Name" you@synergyafriq.com   # first administrator; signs in by email
npm run build && npm start            # port 4100; migrations run at start
```

Run it behind Caddy with HTTPS and set `VAULT_TRUST_PROXY=true` there. The vault takes the client address from the last `X-Forwarded-For` entry, which assumes exactly one proxy in front of it. Without `VAULT_TRUST_PROXY` it cannot see addresses: the audit log records `unknown`, the per-address sign-in limits are off, and API keys with `allowedIps` are refused. `GET /api/health` reports database reachability.

Other commands: `npm run cli -- migrate | set-email "<name>" <email> | create-tenant <name> [internal|client] | verify-audit | rewrap | sweep`.

### Rotating the master key

1. Generate a new key and make it active (`VAULT_MASTER_KEY_FILE`), moving the old one into `VAULT_PREVIOUS_MASTER_KEYS`. Restart. Staff sessions end, so everyone signs in again.
2. Run `npm run cli -- rewrap`. It re-wraps every stored value under the new key and re-signs the audit log, after checking the log is intact.
3. Remove the old key from `VAULT_PREVIOUS_MASTER_KEYS` and restart.

Run `rewrap` once after upgrading from a version without keyed audit hashes, too: `verify-audit` reports how many older entries are unsigned.

## Signing in

Staff never have passwords. An administrator adds them under **People & access** with their work email; they sign in by entering that email and then clicking the emailed link or typing the 6-digit code. Both work once and expire in 10 minutes; a code allows 5 tries, and an address can ask 5 times per 15 minutes. The sign-in page answers the same way whether or not an address has access. Every request and sign-in, including refused ones, is in the activity log. Disabling a person ends their sessions at their next request.

Email uses the same `SMTP_*` settings as the support desk. In development without `SMTP_HOST`, the link and code are shown on the sign-in page and printed to the server log instead. `VAULT_PUBLIC_URL` is required in production so a forged `Host` header cannot redirect emailed links.

Signing out ends every session the person holds, not only the current browser's. Each address may make 20 sign-in requests and 20 failed attempts per 15 minutes (per server process).

Only applications have API keys (see the **API docs** page in the app). Staff never get one, so email sign-in cannot be bypassed.

## Development

- `npm test`: unit tests plus integration tests on a disposable PostgreSQL cluster (needs `initdb` and `pg_ctl` on PATH).
- `npm run typecheck`, `npm run lint`.
- Schema changes: edit `lib/schema.ts`, then `npm run db:generate`. Never edit a shipped migration in `drizzle/`.

## License

[MIT](LICENSE). The client library is published as [`@synergyafriq/vault`](packages/vault-kit) on npm.
