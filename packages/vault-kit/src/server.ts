import { VaultClient, VaultClientError, type SecretType } from './client.js'
import { KIT_HEADER, type KitAction, type KitInfo, type KitRequest, type KitSecret, type KitStatus } from './protocol.js'

/**
 * A route handler your app mounts once, e.g. app/api/vault-kit/route.ts:
 *
 *   export const POST = createVaultHandler({ project: 'payroll-app', prefixes: ['backend'], appName: 'Payroll admin',
 *     authorize: async ({ request, action }) => { const user = await currentUser(request); return user?.isAdmin ? { actor: user.email } : false } })
 *
 * The browser components talk to this route; only your server holds the vault key. Every request
 * passes through `authorize`, is limited to `prefixes`, and is recorded in the vault's activity log
 * as "<actor> via <appName>".
 */

export interface Authorization { actor: string }

export interface VaultHandlerOptions {
  /** Defaults to VAULT_URL and VAULT_API_KEY from the environment. */
  url?: string
  apiKey?: string
  /** Or pass a ready client (useful in tests). */
  client?: Pick<VaultClient, 'call' | 'health'>
  /** The vault project (tenant) this app uses. */
  project: string
  /** Folders inside the project the app may reach, e.g. ['backend/production']. '' allows the whole project. */
  prefixes: string[]
  /** Shown in the vault's activity log, e.g. "Synergy Deployer". */
  appName: string
  /**
   * Your access check, run on every request. Return false to refuse, or { actor } naming the person
   * (an email works well) for the activity log. `path` is the secret or folder involved.
   */
  authorize: (input: { request: Request; action: KitAction; path: string }) => Promise<Authorization | false> | Authorization | false
}

const SEGMENT = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,62}$/
const MAX_BODY = 96 * 1024
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } })
const fail = (status: number, code: string, message: string) => json({ error: { code, message } }, status)

function cleanPath(value: unknown, allowEmpty = false) {
  const path = typeof value === 'string' ? value.trim().replace(/^\/+|\/+$/g, '') : ''
  if (!path && allowEmpty) return ''
  if (!path || path.split('/').length > 12 || !path.split('/').every(segment => SEGMENT.test(segment))) return null
  return path
}

const within = (path: string, prefix: string) => prefix === '' || path === prefix || path.startsWith(`${prefix}/`)

export function createVaultHandler(options: VaultHandlerOptions) {
  if (!options.project) throw new Error('createVaultHandler needs the vault project')
  if (!Array.isArray(options.prefixes) || !options.prefixes.length) throw new Error('createVaultHandler needs at least one allowed folder in prefixes')
  const prefixes = options.prefixes.map(prefix => cleanPath(prefix, true))
  if (prefixes.some(prefix => prefix === null)) throw new Error('Invalid folder in prefixes')
  let client = options.client
  const vault = () => {
    if (client) return client
    const url = options.url ?? process.env.VAULT_URL
    const apiKey = options.apiKey ?? process.env.VAULT_API_KEY
    if (!url || !apiKey) throw new Error('Set VAULT_URL and VAULT_API_KEY, or pass url and apiKey to createVaultHandler')
    client = new VaultClient({ url, apiKey, project: options.project })
    return client
  }
  const allowed = (path: string) => prefixes.some(prefix => within(path, prefix as string))
  const purpose = (who: Authorization, what: string) => `${who.actor} via ${options.appName}: ${what}`.slice(0, 200)

  return async function handler(request: Request): Promise<Response> {
    if (request.method !== 'POST') return fail(405, 'method_not_allowed', 'Use POST')
    if (request.headers.get(KIT_HEADER) !== '1') return fail(400, 'bad_request', `Missing ${KIT_HEADER} header`)
    const text = await request.text()
    if (text.length > MAX_BODY) return fail(413, 'too_large', 'Request too large')
    let body: KitRequest
    try { body = JSON.parse(text) } catch { return fail(400, 'invalid_json', 'The body must be JSON') }

    try {
      if (body.op === 'status') {
        const listing = await options.authorize({ request, action: 'list', path: prefixes[0] as string })
        const writing = await options.authorize({ request, action: 'write', path: prefixes[0] as string })
        const status: KitStatus = { ok: listing ? await vault().health() : false, canList: !!listing, canWrite: !!writing, prefixes: prefixes as string[] }
        return json(status)
      }

      const action: KitAction | null = body.op === 'list' || body.op === 'info' ? 'list' : body.op === 'read' ? 'read' : body.op === 'save' ? 'write' : null
      if (!action) return fail(400, 'unknown_operation', 'Unknown operation')
      const path = cleanPath(body.op === 'list' ? body.prefix : body.path, body.op === 'list')
      if (path === null) return fail(400, 'invalid_path', 'Invalid secret path')
      // Outside the configured folders it does not exist, as far as this app is concerned.
      if (body.op === 'list' ? !prefixes.some(prefix => within(path, prefix as string) || within(prefix as string, path)) : !allowed(path)) return fail(404, 'not_found', 'Not found')
      const who = await options.authorize({ request, action, path })
      if (!who) return fail(403, 'denied', 'You are not allowed to do this')

      if (body.op === 'list') {
        const result = await vault().call<{ secrets: Array<{ path: string; type: string; latest: number | null; updatedAt: string }> }>('secrets.list', { tenant: options.project, prefix: path || undefined })
        const secrets: KitSecret[] = result.secrets.filter(secret => allowed(secret.path)).map(secret => ({ path: secret.path, type: secret.type, version: secret.latest, updatedAt: secret.updatedAt }))
        return json({ secrets })
      }
      if (body.op === 'info') {
        try {
          const secret = await vault().call<{ type: string; latest: number | null; updatedAt: string }>('secrets.get', { tenant: options.project, path })
          const info: KitInfo = { exists: true, path, type: secret.type, version: secret.latest, updatedAt: secret.updatedAt }
          return json(info)
        } catch (error) {
          if (error instanceof VaultClientError && error.status === 404) return json({ exists: false, path } satisfies KitInfo)
          throw error
        }
      }
      if (body.op === 'read') {
        const result = await vault().call<{ value: string; version: number }>('versions.access', { tenant: options.project, path, purpose: purpose(who, 'filled a form field') })
        return json({ value: result.value, version: result.version })
      }
      if (typeof body.value !== 'string' || !body.value || body.value.length > 65536) return fail(400, 'invalid_value', 'Values are 1 to 65,536 characters')
      await vault().call('secrets.ensure', { tenant: options.project, path, type: (body.type as SecretType | undefined) ?? 'password' })
      const saved = await vault().call<{ version: number }>('versions.add', { tenant: options.project, path, value: body.value, purpose: purpose(who, body.note || 'saved from a form') })
      return json({ path, version: saved.version })
    } catch (error) {
      if (error instanceof VaultClientError) {
        if (error.status === 0 || error.status >= 500) return fail(503, 'vault_unavailable', 'The vault is unavailable. Try again shortly.')
        if (error.status === 404) return fail(404, 'not_found', 'Not found')
        if (error.status === 409) return fail(409, error.code, error.message)
        // 401/403 from the vault mean this app's own key lacks access: a setup problem, not the user's.
        return fail(502, 'vault_refused', 'The vault refused this app. Check its key and access in People & access.')
      }
      console.error('[vault-kit] request failed:', error)
      return fail(500, 'internal', 'Something went wrong')
    }
  }
}
