// Synergy Vault client for server-side code (Node 20.19+): the main entry of @synergyafriq/vault.
// A purpose (reason) is optional on every call; when given, it is recorded in the vault's activity log.
// It has no dependencies, so the file can also be copied on its own. Never use it in a browser: the
// API key must stay on the server (the React fields go through createVaultHandler instead).

export type SecretType = 'password' | 'api_key' | 'access_token' | 'signing_key' | 'encryption_key' | 'ssh_credential' | 'certificate' | 'env_bundle' | 'login'

export interface SecretInfo {
  tenant: string; path: string; type: SecretType; owner: 'managed' | 'client'; labels: Record<string, string>; etag: string
  rotationDays: number | null; nextRotationAt: string | null; latest: number | null; aliases: Record<string, number>
  versions: { number: number; state: 'pending' | 'enabled' | 'disabled' | 'destroyed'; createdBy: string; createdAt: string; purpose: string | null }[]
}

export interface SecretSummary {
  tenant: string; path: string; type: SecretType; owner: string; labels: Record<string, string>; latest: number | null; pending: number; updatedAt: string
}

export interface VaultClientOptions {
  /** Base address, e.g. https://vault.example.com */
  url: string
  /** The application's key, svk_… */
  apiKey: string
  /** Project (tenant) used when a call does not name one. */
  project?: string
  /** Per-request timeout in milliseconds (default 10 000). */
  timeoutMs?: number
  /** Retries for reads on network errors and 5xx responses (default 2). Writes are never retried. */
  retries?: number
  fetch?: typeof fetch
}

export class VaultClientError extends Error {
  constructor(message: string, readonly status: number, readonly code: string) {
    super(message)
    this.name = 'VaultClientError'
  }
  get notFound() { return this.status === 404 }
}

/** Where a secret lives: "project/path/to/NAME", or a path inside the client's default project. */
export type SecretRef = string | { project?: string; path: string }

/**
 * What a service needs for one secret: "password" or "key" (the vault generates it the first time and
 * keeps it), "provided" (a person adds it once in the vault), or an object with options.
 */
export type ProvisionEntry = 'password' | 'key' | 'provided' | {
  generate?: 'password' | 'key' | 'provided'
  provided?: boolean
  type?: SecretType
  /** Passwords: length (default 32) and whether to include symbols (default false). */
  length?: number
  symbols?: boolean
  /** Keys: random bytes (default 32) and encoding (default base64url). */
  bytes?: number
  encoding?: 'base64url' | 'hex' | 'base64'
  labels?: Record<string, string>
  rotationDays?: number
}

export interface ProvisionResult {
  tenant: string
  folder: string
  /** Every value that exists, by name. */
  values: Record<string, string>
  versions: Record<string, number>
  /** Names given a new value by this call. */
  generated: string[]
  /** Names a person still has to add in the vault. */
  missing: string[]
}

/** A service's vault.json: what it needs, by environment variable name. */
export interface VaultManifest { service: string; secrets: Record<string, ProvisionEntry> }

const slug = (value: string) => value.trim().toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 63)

/**
 * The folder a service's secrets live in, by the naming rule <service>/<environment>, e.g.
 * serviceFolder('Payroll API', 'Production') -> 'payroll-api/production'. Deployers and services
 * use this, so nobody chooses paths by hand.
 */
export function serviceFolder(service: string, environment: string) {
  const parts = [slug(service), slug(environment)]
  if (parts.some(part => !part)) throw new Error('A service folder needs a service name and an environment')
  return parts.join('/')
}

/** Validates a parsed vault.json. Values are checked in full by the vault. */
export function parseManifest(value: unknown): VaultManifest {
  const input = value as Partial<VaultManifest> | null
  if (!input || typeof input !== 'object' || typeof input.service !== 'string' || !input.service.trim()) throw new Error('vault.json needs "service": the service name, e.g. "payroll-api"')
  if (!input.secrets || typeof input.secrets !== 'object' || Array.isArray(input.secrets) || !Object.keys(input.secrets).length) {
    throw new Error('vault.json needs "secrets": { "DB_PASSWORD": "password", "JWT_SECRET": "key", "STRIPE_KEY": "provided" }')
  }
  return { service: input.service, secrets: input.secrets }
}

// Reads, plus provisioning, which is safe to repeat: it never generates a value twice.
/** Loopback hosts, where plain http never leaves the machine. */
function isLoopback(hostname: string) {
  const host = hostname.replace(/^\[|\]$/g, '')
  return host === 'localhost' || host === '::1' || /^127(\.\d{1,3}){3}$/.test(host)
}

const READS = new Set(['secrets.get', 'secrets.list', 'secrets.export', 'secrets.provision', 'folders.list', 'projects.list', 'versions.access', 'rotations.due'])

export class VaultClient {
  private readonly base: string
  private readonly doFetch: typeof fetch

  constructor(private readonly options: VaultClientOptions) {
    if (!options.url || !options.apiKey) throw new Error('VaultClient needs url and apiKey')
    let parsed: URL
    try { parsed = new URL(options.url) } catch { throw new Error('VaultClient url must be an absolute address, e.g. https://vault.example.com') }
    // The key and every value travel in the request, so plain http is allowed only on this machine.
    if (parsed.protocol !== 'https:' && !(parsed.protocol === 'http:' && isLoopback(parsed.hostname))) {
      throw new Error('VaultClient url must use https (plain http is allowed only for localhost)')
    }
    this.base = options.url.replace(/\/+$/, '')
    this.doFetch = options.fetch ?? fetch
  }

  /** Low-level call to any operation. */
  async call<T>(operation: string, body: Record<string, unknown>): Promise<T> {
    const attempts = READS.has(operation) ? (this.options.retries ?? 2) + 1 : 1
    let lastError: unknown
    for (let attempt = 1; attempt <= attempts; attempt++) {
      try {
        return await this.once<T>(operation, body)
      } catch (error) {
        lastError = error
        const retryable = !(error instanceof VaultClientError) || error.status >= 500 || error.status === 0 || error.code === 'invalid_response'
        if (!retryable || attempt === attempts) throw error
        await new Promise(resolve => setTimeout(resolve, 250 * 2 ** (attempt - 1)))
      }
    }
    throw lastError
  }

  private async once<T>(operation: string, body: Record<string, unknown>): Promise<T> {
    const controller = new AbortController()
    // The deadline covers reading the body as well as the headers, so a stalled response cannot hang.
    const timer = setTimeout(() => controller.abort(), this.options.timeoutMs ?? 10_000)
    const unreachable = (error: unknown) => {
      const reason = controller.signal.aborted ? 'timed out' : error instanceof Error ? error.message : 'failed'
      return new VaultClientError(`The vault is unreachable (${reason})`, 0, 'unreachable')
    }
    try {
      let response: Response
      try {
        response = await this.doFetch(`${this.base}/api/v1/${operation}`, {
          // Never follow a redirect: it would carry the key, and any value being written, somewhere else.
          method: 'POST', signal: controller.signal, cache: 'no-store', redirect: 'error',
          headers: { Authorization: `Bearer ${this.options.apiKey}`, 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
        })
      } catch (error) { throw unreachable(error) }
      let text: string
      try { text = await response.text() } catch (error) { throw unreachable(error) }
      let data: { error?: { code: string; message: string } } | null = null
      try { data = text ? JSON.parse(text) : null } catch { data = null }
      if (!response.ok) throw new VaultClientError(data?.error?.message ?? `Vault request failed (${response.status})`, response.status, data?.error?.code ?? 'unknown')
      // A success that cannot be read is not a success: a write may or may not have happened.
      if (!data || typeof data !== 'object') throw new VaultClientError(`The vault sent a response that could not be read (${response.status})`, response.status, 'invalid_response')
      return data as T
    } finally {
      clearTimeout(timer)
    }
  }

  /** Splits a reference into project and path. */
  resolve(ref: SecretRef): { tenant: string; path: string } {
    if (typeof ref !== 'string') {
      const tenant = ref.project ?? this.options.project
      if (!tenant) throw new Error(`No project given for ${ref.path}`)
      return { tenant, path: ref.path }
    }
    if (this.options.project && !ref.includes(':')) return { tenant: this.options.project, path: ref }
    const [tenant, ...rest] = ref.replace(/^vault:/, '').split('/')
    if (!tenant || !rest.length) throw new Error(`"${ref}" is not a vault reference such as payroll-app/backend/DB_PASSWORD`)
    return { tenant, path: rest.join('/') }
  }

  /** The latest value (or a version number or alias). */
  async get(ref: SecretRef, purpose?: string, version: number | string = 'latest') {
    return (await this.call<{ value: string; version: number }>('versions.access', { ...this.resolve(ref), version, purpose })).value
  }

  /** Like get, but null when the secret or its value does not exist. */
  async find(ref: SecretRef, purpose?: string) {
    try {
      return await this.get(ref, purpose)
    } catch (error) {
      if (error instanceof VaultClientError && error.notFound) return null
      throw error
    }
  }

  async info(ref: SecretRef) {
    return this.call<SecretInfo>('secrets.get', this.resolve(ref))
  }

  /** Metadata, or null when the secret does not exist. */
  async exists(ref: SecretRef) {
    try { return await this.info(ref) } catch (error) { if (error instanceof VaultClientError && error.notFound) return null; throw error }
  }

  /** Creates the secret if it is missing. */
  async ensure(ref: SecretRef, type: SecretType, options: { labels?: Record<string, string>; rotationDays?: number; owner?: 'managed' | 'client' } = {}) {
    return this.call<SecretInfo & { created: boolean }>('secrets.ensure', { ...this.resolve(ref), type, ...options })
  }

  /**
   * Stores a value as the new latest version, creating the secret if needed. With `expectedLatest` (the latest
   * version you read, 0 for none) the vault refuses with 409 `version_conflict` if someone added one since.
   */
  async put(ref: SecretRef, value: string, purpose?: string, type: SecretType = 'password', options: { labels?: Record<string, string>; rotationDays?: number; expectedLatest?: number } = {}) {
    const { expectedLatest, ...secretOptions } = options
    await this.ensure(ref, type, secretOptions)
    return this.call<{ version: number; etag: string }>('versions.add', { ...this.resolve(ref), value, purpose, ...(expectedLatest === undefined ? {} : { expectedLatest }) })
  }

  /**
   * Safe rotation: the vault generates a pending value, `apply` puts it on the target (a database,
   * a server), and only then is it promoted. If `apply` throws, the pending value is destroyed and
   * the current value stays live.
   */
  async rotate(ref: SecretRef, purpose: string, apply: (value: string) => Promise<void>, policy: { length?: number; symbols?: boolean; bytes?: number } = {}) {
    const target = this.resolve(ref)
    const pending = await this.call<{ version: number; value: string; etag: string }>('versions.generate', { ...target, policy, purpose })
    try {
      await apply(pending.value)
    } catch (error) {
      await this.call('versions.destroy', { ...target, version: pending.version, etag: pending.etag, purpose: `apply failed${purpose ? `: ${purpose}` : ''}`.slice(0, 200) }).catch(() => undefined)
      throw error
    }
    await this.call('versions.promote', { ...target, version: pending.version, etag: pending.etag, purpose })
    return { version: pending.version, value: pending.value }
  }

  private resolveFolder(folder: SecretRef) {
    return typeof folder === 'string' && !folder.includes('/') && this.options.project ? { tenant: this.options.project, path: folder } : this.resolve(folder)
  }

  /** Every readable value under a folder, keyed by path relative to it (e.g. for environment variables). */
  async export(folder: SecretRef, purpose?: string, recursive = true) {
    const { tenant, path } = this.resolveFolder(folder)
    return (await this.call<{ values: Record<string, string> }>('secrets.export', { tenant, prefix: path, purpose, recursive })).values
  }

  /**
   * Makes sure every secret a service needs exists and returns all the values, in one call: generated
   * the first time, the same stored values after that. Throws `missing_values` when a "provided" secret
   * has no value yet, naming each one, unless `allowMissing` is set.
   *
   *   const { values } = await vault.provision(serviceFolder('payroll-api', 'production'),
   *     { DB_PASSWORD: 'password', JWT_SECRET: 'key', STRIPE_KEY: 'provided' }, 'deploy payroll-api')
   */
  async provision(folder: SecretRef, secrets: Record<string, ProvisionEntry>, purpose?: string, options: { allowMissing?: boolean } = {}) {
    const { tenant, path } = this.resolveFolder(folder)
    const result = await this.call<ProvisionResult>('secrets.provision', { tenant, folder: path, secrets, purpose })
    if (result.missing.length && !options.allowMissing) {
      const names = result.missing.map(name => `${tenant}/${path}/${name}`).join(', ')
      throw new VaultClientError(`Add ${result.missing.length === 1 ? 'this secret' : 'these secrets'} in the vault, then try again: ${names}`, 409, 'missing_values')
    }
    return result
  }

  async list(project?: string, prefix?: string) {
    return (await this.call<{ secrets: SecretSummary[] }>('secrets.list', { tenant: project ?? this.options.project, prefix })).secrets
  }

  async createFolder(project: string | undefined, path: string) {
    return this.call('folders.create', { tenant: project ?? this.options.project, path })
  }

  /** Managed secrets whose rotation date has passed. */
  async dueRotations(project?: string, prefix?: string) {
    return (await this.call<{ secrets: { path: string; type: SecretType; nextRotationAt: string }[] }>('rotations.due', { tenant: project ?? this.options.project, prefix })).secrets
  }

  async health() {
    const response = await this.doFetch(`${this.base}/api/health`, { cache: 'no-store', signal: AbortSignal.timeout(this.options.timeoutMs ?? 10_000) }).catch(() => null)
    return !!response?.ok
  }
}
