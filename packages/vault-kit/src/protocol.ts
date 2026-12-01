// What the React components send to the app's own route (createVaultHandler). Browser and server share it.

export type KitAction = 'status' | 'list' | 'read' | 'write'

export type KitRequest =
  | { op: 'status' }
  | { op: 'list'; prefix: string }
  | { op: 'info'; path: string }
  | { op: 'read'; path: string }
  | { op: 'save'; path: string; value: string; type?: string; note?: string }

export interface KitStatus { ok: boolean; canList: boolean; canWrite: boolean; prefixes: string[] }
/** What the vault holds at a path, without the value. */
export interface KitInfo { exists: boolean; path: string; type?: string; version?: number | null; updatedAt?: string }
export interface KitSecret { path: string; type: string; version: number | null; updatedAt: string }
export interface KitError { error: { code: string; message: string } }

/** Header the components send; a page on another site cannot add it without CORS, which blocks forged requests. */
export const KIT_HEADER = 'x-vault-kit'
export const DEFAULT_ENDPOINT = '/api/vault-kit'
