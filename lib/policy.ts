// Pure rules: names, types, roles and version state changes. No I/O; unit tested.

export class VaultError extends Error {
  constructor(message: string, readonly status: number, readonly code: string) { super(message) }
}

export function bad(message: string, code = 'invalid'): never { throw new VaultError(message, 400, code) }
export function denied(message = 'Not permitted'): never { throw new VaultError(message, 403, 'denied') }
export function missing(message = 'Not found'): never { throw new VaultError(message, 404, 'not_found') }
export function conflict(message: string, code = 'conflict'): never { throw new VaultError(message, 409, code) }

const SEGMENT = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,62}$/

/** A tenant slug, such as "synergy" or "client-acme". */
export function tenantName(value: unknown): string {
  const name = typeof value === 'string' ? value.trim().toLowerCase() : ''
  if (!/^[a-z0-9][a-z0-9-]{1,62}$/.test(name)) bad('Project ids use 2 to 63 lowercase letters, digits and -')
  return name
}

/** A secret or folder path inside a project, such as payroll/production/DB_PASSWORD. */
export function secretPath(value: unknown): string {
  const path = typeof value === 'string' ? value.trim().replace(/^\/+|\/+$/g, '') : ''
  const segments = path.split('/')
  if (segments.length > 12 || !segments.every(segment => SEGMENT.test(segment))) {
    bad('Names use letters, digits, ".", "-" and "_", nested up to 12 folders deep, such as payroll/production/DB_PASSWORD')
  }
  return segments.join('/')
}

export function projectTitle(value: unknown): string | null {
  if (value === undefined || value === null || value === '') return null
  const text = typeof value === 'string' ? value.trim().replace(/\s+/g, ' ') : ''
  if (text.length < 2 || text.length > 80) bad('Project titles are 2 to 80 characters')
  return text
}

export function projectDescription(value: unknown): string | null {
  if (value === undefined || value === null || value === '') return null
  if (typeof value !== 'string' || value.trim().length > 500) bad('Descriptions are up to 500 characters')
  return (value as string).trim()
}

/** Every ancestor folder of a path: a/b/c -> [a, a/b]. */
export function ancestors(path: string): string[] {
  const segments = path.split('/')
  return segments.slice(0, -1).map((_, index) => segments.slice(0, index + 1).join('/'))
}

/** A path prefix for grants and listings. Empty means everything in the tenant. */
export function pathPrefix(value: unknown): string {
  if (value === undefined || value === null || value === '' || value === '*') return ''
  const raw = typeof value === 'string' ? value.trim().replace(/\/?\*$/, '').replace(/^\/+|\/+$/g, '') : ''
  if (!raw || !raw.split('/').every(segment => SEGMENT.test(segment))) bad('Use a path prefix such as deployer/refund-app')
  return raw
}

/** Escapes %, _ and \\ so a path can be used literally inside a LIKE pattern. */
export function escapeLike(value: string) { return value.replace(/[%_\\]/g, '\\$&') }

/** True when a path sits at or under a prefix, on segment boundaries. */
export function underPrefix(path: string, prefix: string) {
  return prefix === '' || path === prefix || path.startsWith(`${prefix}/`)
}

/** An optional note on why something was read or changed. Recorded in the audit log when given. */
export function purpose(value: unknown): string | null {
  if (value === undefined || value === null) return null
  if (typeof value !== 'string') bad('The reason must be text')
  const text = (value as string).trim().replace(/\s+/g, ' ')
  if (text.length > 200) bad('Keep the reason under 200 characters', 'purpose_too_long')
  return text || null
}

export const SECRET_TYPES = ['password', 'api_key', 'access_token', 'signing_key', 'encryption_key', 'ssh_credential', 'certificate', 'env_bundle', 'login'] as const
export type SecretType = typeof SECRET_TYPES[number]

export function secretType(value: unknown): SecretType {
  if (!(SECRET_TYPES as readonly unknown[]).includes(value)) bad(`Type must be one of ${SECRET_TYPES.join(', ')}`)
  return value as SecretType
}

export type Owner = 'managed' | 'client'
export function owner(value: unknown): Owner {
  if (value === undefined) return 'managed'
  if (value !== 'managed' && value !== 'client') bad('Owner must be managed or client')
  return value as Owner
}

export function labels(value: unknown): Record<string, string> {
  if (value === undefined || value === null) return {}
  if (typeof value !== 'object' || Array.isArray(value)) bad('Labels must be an object of strings')
  const entries = Object.entries(value as Record<string, unknown>)
  if (entries.length > 32) bad('At most 32 labels')
  for (const [key, item] of entries) {
    if (!/^[a-z][a-z0-9_-]{0,62}$/.test(key) || typeof item !== 'string' || item.length > 200) bad('Label keys are lowercase words; values are strings up to 200 characters')
  }
  return Object.fromEntries(entries) as Record<string, string>
}

export function rotationDays(value: unknown): number | null {
  if (value === undefined || value === null) return null
  if (!Number.isInteger(value) || (value as number) < 1 || (value as number) > 3650) bad('Rotation is a whole number of days from 1 to 3650')
  return value as number
}

export function secretValue(value: unknown): string {
  if (typeof value !== 'string' || value.length === 0 || value.length > 65536) bad('Values are 1 to 65,536 characters')
  return value as string
}

// Roles follow Google Secret Manager. Each role grants a set of actions.
export const ROLES = ['viewer', 'accessor', 'version_adder', 'version_manager', 'editor', 'admin'] as const
export type Role = typeof ROLES[number]
export type Action = 'list' | 'access' | 'add' | 'manage' | 'create' | 'administer'

const ROLE_ACTIONS: Record<Role, Action[]> = {
  viewer: ['list'],
  accessor: ['list', 'access'],
  version_adder: ['list', 'add'],
  version_manager: ['list', 'manage'],
  // For applications such as the deployer: full use of secrets, but no say over who has access.
  editor: ['list', 'access', 'add', 'manage', 'create'],
  admin: ['list', 'access', 'add', 'manage', 'create', 'administer'],
}

export function role(value: unknown): Role {
  if (!(ROLES as readonly unknown[]).includes(value)) bad(`Role must be one of ${ROLES.join(', ')}`)
  return value as Role
}

export interface Grant { tenant: string; prefix: string; role: Role }

/** Whether any grant allows the action on this tenant and path. A grant on tenant "*" covers every tenant. */
export function allows(grants: Grant[], action: Action, tenant: string, path: string) {
  return grants.some(grant => (grant.tenant === '*' || grant.tenant === tenant) && underPrefix(path, grant.prefix) && ROLE_ACTIONS[grant.role].includes(action))
}

// Version states. "pending" is our addition to Google's model: generated, not yet applied.
export type VersionState = 'pending' | 'enabled' | 'disabled' | 'destroyed'

const TRANSITIONS: Record<VersionState, VersionState[]> = {
  pending: ['enabled', 'destroyed'],
  enabled: ['disabled'],
  disabled: ['enabled', 'destroyed'],
  destroyed: [],
}

export function canMove(from: VersionState, to: VersionState) { return TRANSITIONS[from].includes(to) }

/** Types the vault can generate, and how. Provider-issued values (API keys, tokens, certificates) are stored with addVersion. */
export type GeneratePolicy =
  | { kind: 'password'; length: number; symbols: boolean }
  | { kind: 'random'; bytes: number; encoding: 'base64url' | 'hex' | 'base64' }

export function generatePolicy(type: SecretType, value: unknown): GeneratePolicy {
  const input = (value && typeof value === 'object' ? value : {}) as Record<string, unknown>
  if (type === 'password' || type === 'login') {
    const length = input.length === undefined ? 32 : input.length
    if (!Number.isInteger(length) || (length as number) < 12 || (length as number) > 256) bad('Password length is 12 to 256')
    return { kind: 'password', length: length as number, symbols: input.symbols === true }
  }
  if (type === 'signing_key' || type === 'encryption_key') {
    const bytes = input.bytes === undefined ? 32 : input.bytes
    if (!Number.isInteger(bytes) || (bytes as number) < 16 || (bytes as number) > 512) bad('Key size is 16 to 512 bytes')
    const encoding = input.encoding === undefined ? 'base64url' : input.encoding
    if (encoding !== 'base64url' && encoding !== 'hex' && encoding !== 'base64') bad('Encoding is base64url, base64 or hex')
    return { kind: 'random', bytes: bytes as number, encoding: encoding as 'base64url' | 'hex' | 'base64' }
  }
  return bad(`The vault does not generate ${type} values; store them with addVersion`, 'not_generated')
}

// Generated passwords leave out look-alike characters so values survive being read aloud or retyped.
// Shared by the server (lib/crypto.ts) and the browser (lib/generate.ts).
export const PASSWORD_CHARSETS = {
  lower: 'abcdefghijkmnopqrstuvwxyz',
  upper: 'ABCDEFGHJKLMNPQRSTUVWXYZ',
  digits: '23456789',
  symbols: '!#%+-=@^_~',
} as const

/** What a service needs from the vault for one secret. `policy` null means a person supplies the value. */
export interface ProvisionSpec { type: SecretType; policy: GeneratePolicy | null; labels: Record<string, string>; rotationDays: number | null }

export const PROVISION_LIMIT = 100

/**
 * One entry of a provision request or vault.json: "password", "key" or "provided", or an object such as
 * { generate: "key", bytes: 64 }, { generate: "password", length: 40, symbols: true } or { provided: true },
 * optionally with type, labels and rotationDays. Generated secrets get a value the first time only.
 */
export function provisionSpec(name: string, value: unknown): ProvisionSpec {
  const input = typeof value === 'string' ? { generate: value } as Record<string, unknown>
    : value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown>
    : bad(`${name}: use "password", "key", "provided" or an object such as { "generate": "key", "bytes": 64 }`)
  const kind = input.provided === true || input.generate === 'provided' || input.generate === false ? 'provided' : input.generate
  if (kind !== 'password' && kind !== 'key' && kind !== 'provided') bad(`${name}: generate is "password" or "key", or mark it { "provided": true }`)
  const fallback: SecretType = kind === 'password' ? 'password' : kind === 'key' ? 'encryption_key' : 'api_key'
  const type = input.type === undefined ? fallback : secretType(input.type)
  const policy = kind === 'password' ? generatePolicy('password', input) : kind === 'key' ? generatePolicy('encryption_key', input) : null
  return { type, policy, labels: labels(input.labels), rotationDays: rotationDays(input.rotationDays) }
}

export const PENDING_TTL_MS = 60 * 60 * 1000
export const DEFAULT_DESTROY_DELAY_DAYS = 30

/** A staff email address, normalized to lowercase. */
export function email(value: unknown): string {
  const text = typeof value === 'string' ? value.trim().toLowerCase() : ''
  if (text.length > 254 || !/^[^\s@]{1,64}@[^\s@]+\.[^\s@]{2,}$/.test(text)) bad('Enter a valid email address')
  return text
}

/** Sign-in links and codes last 10 minutes; a code allows 5 tries; 5 requests per 15 minutes per person. */
export const LOGIN_TTL_MS = 10 * 60 * 1000
export const LOGIN_MAX_ATTEMPTS = 5
export const LOGIN_MAX_REQUESTS = 5
export const LOGIN_WINDOW_MS = 15 * 60 * 1000
/** Failed sign-in attempts (or sign-in requests) one address may make per window, across all accounts. */
export const LOGIN_MAX_PER_IP = 20
