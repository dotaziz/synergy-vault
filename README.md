# Synergy Vault

An open-source, self-hosted secret manager for teams that deploy their own apps.

Run it on your own server. Your apps and deploy tools ask it for credentials: it generates a value the first time, remembers it, and hands the same value out on every deploy after that. People never have to make up, copy, paste or remember a password again, and every read and change is recorded.

- **Generate once, reuse forever.** One call says "this service needs a database password, a signing key and a Stripe key"; the vault creates what it can and tells you exactly which values a person still has to add.
- **Versioned.** Every change is a new version. Roll back by disabling the newer one; destroyed values are erased after a 30-day grace period.
- **Encrypted.** Each version has its own AES-256-GCM key, wrapped by a master key that never touches the database.
- **Audited.** Every call, including refused ones, goes into a tamper-evident log, with the reason when the caller gives one.
- **Scoped access.** Projects, nested folders and Google Secret Manager style roles, for people and for applications.
- **No passwords for people.** Staff sign in with an emailed link or code; applications use API keys.

**Works with any stack.** Your apps don't need to share anything with the vault:

- **JavaScript and TypeScript:** the [`@synergyafriq/vault`](packages/vault-kit) package works in any Node.js 20.19+ project (Express, NestJS, Fastify, Hono, Remix, Next.js, plain scripts), and with Bun and Deno.
- **Any other language:** `npx vault-kit run … -- <your start command>` hands secrets to Python, PHP, Go, Java or Ruby apps as environment variables, or writes a `.env` file.
- **Anything that speaks HTTP:** the [JSON API](#http-api) is one `POST` per operation.

The vault server itself is a Node.js application (built with Next.js) backed by PostgreSQL. You run it once, and every app talks to it.

## Quick start

You need Node.js 22 or newer, PostgreSQL 13 or newer, an SMTP account for sign-in emails, and a domain with HTTPS in front of the vault.

```sh
git clone https://github.com/dotaziz/synergy-vault.git
cd synergy-vault
npm ci
cp .env.example .env.local        # then fill in the database URL, public URL and SMTP settings

# The master key encrypts everything. Keep it outside the database and out of database backups.
sudo mkdir -p /etc/synergy-vault
npm run --silent cli -- generate-master-key | sudo tee /etc/synergy-vault/master.key >/dev/null
sudo chmod 600 /etc/synergy-vault/master.key   # readable only by the user the vault runs as

# The first administrator, and optionally a first project.
npm run cli -- bootstrap "Ada Lovelace" ada@example.com --project main

npm run build && npm start        # listens on port 4100; database migrations run at start
```

Then put an HTTPS reverse proxy in front of it and set `VAULT_TRUST_PROXY=true`. With [Caddy](https://caddyserver.com):

```
vault.example.com {
	reverse_proxy 127.0.0.1:4100
}
```

Open the site, sign in with the administrator's email, and add the people and applications who should have access under **People & access**.

### Configuration

All settings are environment variables; `.env.example` lists them with comments.

| Variable | Purpose |
| --- | --- |
| `VAULT_DATABASE_URL` | PostgreSQL connection string (falls back to `DATABASE_URL`) |
| `VAULT_MASTER_KEY_FILE` | File holding the 32-byte master key (or `VAULT_MASTER_KEY` inline) |
| `VAULT_PREVIOUS_MASTER_KEYS` | Older keys, comma separated, while rotating |
| `VAULT_PUBLIC_URL` | The vault's public address; required in production so emailed links cannot be redirected |
| `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASSWORD`, `SMTP_FROM_NAME`, `SMTP_FROM_EMAIL` | Any SMTP server, for sign-in emails |
| `VAULT_TRUST_PROXY` | `true` behind exactly one reverse proxy that sets `X-Forwarded-For` |
| `VAULT_DESTROY_DELAY_DAYS` | Days a destroyed version stays recoverable (default 30) |
| `VAULT_AUDIT_ALLOW_UNSIGNED` | `true` only once, to `rewrap` an audit log from before keyed hashing. Otherwise unsigned entries count as tampering |

Without `VAULT_TRUST_PROXY` the vault cannot see client addresses: the audit log records `unknown`, per-address sign-in limits are off, and API keys and staff limited to certain addresses are refused. In development without `SMTP_HOST`, the sign-in link and code are shown on the sign-in page instead of being emailed.

## Use it from your apps

In **People & access**, add an **Application**, keep the API key it shows once, and give it access to the folders it needs (for example **Can edit** on `payroll-api/` in your project). Then, on the application's server:

```sh
npm install @synergyafriq/vault
```

```ts
import { VaultClient, serviceFolder } from '@synergyafriq/vault'

const vault = new VaultClient({ url: process.env.VAULT_URL!, apiKey: process.env.VAULT_API_KEY!, project: 'main' })

// What this service needs. Generated values are made the first time and stay the same afterwards.
const { values } = await vault.provision(serviceFolder('payroll-api', 'production'), {
  DB_PASSWORD: 'password',
  JWT_SECRET: { generate: 'key', bytes: 64 },
  STRIPE_KEY: 'provided',          // added once by a person in the vault; until then this throws, naming it
}, 'start payroll-api')

const password = await vault.get('payroll-api/production/DB_PASSWORD', 'connect to the database')
await vault.rotate('payroll-api/production/DB_PASSWORD', 'quarterly rotation', async next => applyToDatabase(next))
```

`rotate` generates a pending value, runs your apply step, and makes it current only if that succeeds; otherwise the old value stays live.

From a deploy script, with no code at all: list the same secrets in a `vault.json` next to the service and start it through the command line, which provisions them and passes them in as environment variables:

```json
{ "service": "payroll-api", "secrets": { "DB_PASSWORD": "password", "JWT_SECRET": "key", "STRIPE_KEY": "provided" } }
```

```sh
npx vault-kit run --manifest vault.json --environment production -- node server.js
```

Deploy tools can do the same for every app they ship, so the apps themselves never hold a vault key. [Synergy Deployer](https://github.com/elimichaells/synergy-deployer) works this way. See the [package README](packages/vault-kit) for the route handler, React secret fields and the rest of the command line.

## Concepts

- **Project** → nested **folders** → **secret** (a path such as `payroll-api/production/DB_PASSWORD`) → numbered **versions**.
- Versions never change. States: `pending` (generated, not yet applied; readable only by its creator, expires after an hour), `enabled`, `disabled` (kept for rollback) and `destroyed` (value erased after the grace period).
- `latest` is the newest enabled version. Aliases such as `prod` can point at any version.
- Every state change needs the secret's current `etag`, so concurrent changes cannot overwrite each other.

### Roles

| Role | Can |
| --- | --- |
| `viewer` | See names, never values |
| `accessor` | Also read values |
| `version_adder` | Also store new values |
| `version_manager` | Promote, disable and destroy versions |
| `editor` | All of the above, plus create secrets and folders (for apps and deploy tools) |
| `admin` | Everything, including access control |

Grants apply to a project, or to a folder inside it. A caller without a grant on a path gets "not found", so secret names do not leak.

## Signing in

People never have passwords. An administrator adds them with their work email; they sign in by clicking the emailed link or typing the 6-digit code. Both work once and expire in 10 minutes. A code allows 5 tries, and an address can ask 5 times per 15 minutes. The sign-in page answers the same way whether or not an address has access. Signing out ends every session the person holds, and disabling someone ends their sessions at their next request.

Only applications have API keys, so email sign-in cannot be bypassed. Codes are stored as keyed hashes, so someone who reads the database cannot work them out. Staff created with `allowedIps` are held to those addresses on every request, like API keys.

## HTTP API

`POST /api/v1/<operation>` with `Authorization: Bearer svk_…` and a JSON body. The **API docs** page in the app has examples for every operation.

| Operation | Role | Notes |
| --- | --- | --- |
| `projects.list` / `projects.create` | any / global admin | `id, title?, description?, kind?` |
| `folders.list` / `folders.create` | viewer / editor | Parent folders are created too |
| `secrets.create` | editor | `tenant, path, type, owner?, labels?, rotationDays?, expireAt?`. After `expireAt` (a future ISO date) no version is handed out: access and provision fail with `secret_expired` and export leaves the secret out |
| `secrets.ensure` | editor | Creates the secret if missing; the type must match if it exists |
| `secrets.provision` | editor | `tenant, folder, secrets: { NAME: "password" \| "key" \| "provided" \| {…} }`. Returns every value, generating missing ones the first time; `missing` lists values a person must add. A secret whose versions were all disabled or destroyed is not regenerated: the call fails with `no_enabled_version` until a person enables one, adds one, or deletes the secret |
| `secrets.delete` | editor / admin | Editors may delete a secret whose versions are all destroyed; one that still holds values needs admin |
| `secrets.export` | accessor | Latest values under a folder, keyed by relative path; each read is audited |
| `secrets.get` / `secrets.list` | viewer | Metadata, versions and etag; never values |
| `versions.add` | version_adder | A value you supply, enabled at once |
| `versions.generate` | version_adder | A pending value the vault generates (passwords, signing and encryption keys) |
| `versions.promote` | version_manager | Pending → enabled; the previous latest becomes disabled |
| `versions.enable` / `versions.disable` / `versions.destroy` | version_manager | Roll back by disabling the newer version |
| `versions.access` | accessor | `version`: a number, `latest` (default) or an alias; `purpose` optional |
| `aliases.set` | version_manager | `version: null` removes the alias |
| `rotations.due` | viewer | Secrets past their rotation date |
| `tenants.create`, `principals.*`, `grants.*`, `audit.list` | admin | Global admin for projects and principals |
| `principals.rotateKey` | admin, or the application itself | An application may rotate its own key only with its current key. The replaced key keeps working for `overlapHours` (default 24) but cannot rotate again |

Errors are `{ "error": { "code", "message" } }` with status 400, 401, 403, 404 (also for paths the caller has no grant on), 409 or 413.

## Operations

- **Health:** `GET /api/health` reports whether the database is reachable.
- **Backups:** back up the database and the master key **separately**. Without the master key the database is unreadable; with both in one place, a stolen backup gives everything away.
- **Audit check:** `npm run cli -- verify-audit` recomputes the tamper-evident chain and reports the first broken entry, if any.
- **Other commands:** `npm run cli -- migrate | set-email "<name>" <email> | create-tenant <id> [internal|client] | rewrap | sweep`.
- **Bootstrap** only seeds an empty vault: once an active administrator exists it is refused, so add people in the Admin page. If every administrator is locked out, `bootstrap ... --force` adds another.

### Rotating the master key

1. Generate a new key and make it active (`VAULT_MASTER_KEY_FILE`), moving the old one into `VAULT_PREVIOUS_MASTER_KEYS`. Restart; everyone signs in again.
2. Run `npm run cli -- rewrap`. It re-wraps every stored value under the new key and re-signs the audit log, after checking that the log is intact. Values stored before path binding are re-encrypted so that, like newer ones, they are bound to their project and path: a row moved to another path in the database no longer decrypts.
3. Remove the old key from `VAULT_PREVIOUS_MASTER_KEYS` and restart.

### Upgrading an existing vault to path-bound values

Run `npm run cli -- rewrap` once after upgrading to this version, even without a new key: it binds older values to their path. If `verify-audit` reports unsigned entries, run it with `VAULT_AUDIT_ALLOW_UNSIGNED=true` that one time, then remove the setting.

## Development

- `npm run dev` starts the app on port 4100.
- `npm test` runs unit tests and integration tests against a throwaway PostgreSQL cluster (needs `initdb` and `pg_ctl` on your PATH).
- `npm run typecheck` and `npm run lint`.
- Schema changes: edit `lib/schema.ts`, then `npm run db:generate`. Never edit a migration that has shipped.

Issues and pull requests are welcome.

## License

[MIT](LICENSE). Created by [Synergy Afriq](https://github.com/dotaziz).
