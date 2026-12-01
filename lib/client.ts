'use client'

// Browser-side calls to the vault API, authenticated by the staff session cookie.

export class ApiError extends Error {
  constructor(message: string, readonly status: number, readonly code: string) { super(message) }
}

export async function call<T = Record<string, unknown>>(operation: string, body: Record<string, unknown> = {}): Promise<T> {
  let response: Response
  try {
    response = await fetch(`/api/v1/${operation}`, {
      method: 'POST', credentials: 'same-origin', cache: 'no-store',
      headers: { 'Content-Type': 'application/json', 'X-Vault-UI': '1' }, body: JSON.stringify(body),
    })
  } catch {
    throw new ApiError('The vault is unreachable', 0, 'network')
  }
  const data = await response.json().catch(() => null)
  if (!response.ok) {
    if (response.status === 401) window.location.assign('/login?expired=1')
    throw new ApiError(data?.error?.message ?? `Request failed (${response.status})`, response.status, data?.error?.code ?? 'unknown')
  }
  return data as T
}

export function errorText(error: unknown) {
  return error instanceof Error ? error.message : 'Something went wrong'
}

export interface Grant { tenant: string; prefix: string; role: string }
export interface Me { id: string; name: string; kind: 'staff' | 'application'; grants: Grant[] }
export interface SecretSummary {
  tenant: string; path: string; type: string; owner: string; labels: Record<string, string>; latest: number | null; pending: number
  nextRotationAt: string | null; expireAt: string | null; updatedAt: string
}
export interface VersionInfo {
  number: number; state: 'pending' | 'enabled' | 'disabled' | 'destroyed'; createdBy: string; purpose: string | null; createdAt: string
  stateChangedAt: string | null; pendingExpiresAt: string | null; destroyAfter: string | null
}
export interface SecretDetail extends Omit<SecretSummary, 'pending'> {
  etag: string; rotationDays: number | null; createdBy: string; names: Record<string, string>; createdAt: string; aliases: Record<string, number>; versions: VersionInfo[]
}

const ACTIONS: Record<string, string[]> = {
  viewer: ['list'], accessor: ['list', 'access'], version_adder: ['list', 'add'], version_manager: ['list', 'manage'], editor: ['list', 'access', 'add', 'manage', 'create'],
  admin: ['list', 'access', 'add', 'manage', 'create', 'administer'],
}

/** Mirrors the server's policy so the UI only offers what will be allowed. The server still decides. */
export function can(me: Me, action: string, tenant: string, path = '') {
  return me.grants.some(grant => (grant.tenant === '*' || grant.tenant === tenant)
    && (grant.prefix === '' || path === grant.prefix || path.startsWith(`${grant.prefix}/`))
    && ACTIONS[grant.role]?.includes(action))
}

export const SECRET_TYPES = ['password', 'api_key', 'access_token', 'signing_key', 'encryption_key', 'ssh_credential', 'certificate', 'env_bundle', 'login'] as const
export const GENERATED_TYPES = ['password', 'login', 'signing_key', 'encryption_key']
export const ROLES = ['viewer', 'accessor', 'version_adder', 'version_manager', 'editor', 'admin'] as const

const ACTION_LABELS: Record<string, string> = {
  'secret.create': 'Created the secret', 'secret.get': 'Viewed details', 'version.add': 'Stored version', 'version.generate': 'Generated version',
  'version.promote': 'Promoted version', 'version.enable': 'Enabled version', 'version.disable': 'Disabled version', 'version.destroy': 'Destroyed version',
  'version.access': 'Revealed version', 'alias.set': 'Renamed a version', 'tenant.create': 'Created tenant', 'principal.create': 'Added a key holder',
  'principal.rotate-key': 'Issued a new key', 'principal.enable': 'Enabled a key holder', 'principal.disable': 'Disabled a key holder',
  'grant.add': 'Granted access', 'grant.revoke': 'Revoked access',
}

/** Plain-language audit action, e.g. "Promoted version 2". */
export function describeAction(action: string, version: number | null) {
  const label = ACTION_LABELS[action] ?? action
  return version && label.endsWith('version') ? `${label} ${version}` : label
}

export interface Project {
  name: string; kind: 'internal' | 'client'; title: string | null; description: string | null; createdAt: string; secretCount: number; needsValue: number; updatedAt: string
}

/** Plain names for roles. The first four are offered in the UI; the others still display. */
export const ROLE_LABELS: Record<string, { label: string; help: string }> = {
  viewer: { label: 'Can see names', help: 'Sees which secrets exist, not their values' },
  accessor: { label: 'Can read', help: 'Reads and copies values' },
  editor: { label: 'Can edit', help: 'Reads, adds and changes secrets and folders' },
  admin: { label: 'Full control', help: 'Everything, including who has access' },
  version_adder: { label: 'Can add values', help: 'Adds new values without reading them' },
  version_manager: { label: 'Can manage versions', help: 'Restores and erases versions' },
}
export const OFFERED_ROLES = ['viewer', 'accessor', 'editor', 'admin'] as const
