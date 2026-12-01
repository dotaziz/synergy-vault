import 'server-only'
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto'
import { deriveKey } from './crypto'
import { runtime } from './server'

// Staff sessions are stateless: the cookie holds the staff member's id, when it was issued and an
// expiry, sealed with a key derived from the master key. Every request re-checks the person, so
// disabling them ends access, and signing out refuses every session issued before that moment.

export const SESSION_COOKIE = 'vault_session'
export const SESSION_HOURS = 12
/** Cookie-authenticated API calls must send this header; cross-site pages cannot set it without CORS. */
export const UI_HEADER = 'x-vault-ui'

let cached: { keyId: string; key: Buffer } | null = null

function sessionKey() {
  const active = runtime().config.activeKey
  if (cached?.keyId !== active.id) cached = { keyId: active.id, key: deriveKey(active, 'session:v3') }
  return cached.key
}

export interface Session { principalId: string; issuedAt: number }

export function sealSession(principalId: string) {
  const iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', sessionKey(), iv)
  const now = Date.now()
  const body = Buffer.concat([cipher.update(JSON.stringify({ p: principalId, i: now, e: now + SESSION_HOURS * 3_600_000 })), cipher.final()])
  return [iv, cipher.getAuthTag(), body].map(part => part.toString('base64url')).join('.')
}

/** The staff member's id and issue time from a valid, unexpired session cookie, or null. */
export function openSession(cookie: string | undefined): Session | null {
  if (!cookie) return null
  try {
    const [iv, tag, body] = cookie.split('.').map(part => Buffer.from(part, 'base64url'))
    const decipher = createDecipheriv('aes-256-gcm', sessionKey(), iv)
    decipher.setAuthTag(tag)
    const { p, i, e } = JSON.parse(Buffer.concat([decipher.update(body), decipher.final()]).toString('utf8')) as { p: unknown; i: unknown; e: unknown }
    return typeof p === 'string' && typeof i === 'number' && typeof e === 'number' && e > Date.now() ? { principalId: p, issuedAt: i } : null
  } catch {
    return null
  }
}

// Lax, not strict: a strict cookie is withheld when someone opens a vault link from email or chat.
// Writes are still protected by the UI header above.
export function sessionCookie(value: string, maxAge = SESSION_HOURS * 3600) {
  return { name: SESSION_COOKIE, value, httpOnly: true, sameSite: 'lax' as const, secure: process.env.NODE_ENV === 'production', path: '/', maxAge }
}

/** Where emailed sign-in links point. Required in production so a forged Host header cannot redirect them. */
export function publicUrl(request: Request) {
  const configured = process.env.VAULT_PUBLIC_URL?.replace(/\/+$/, '')
  if (configured) return configured
  if (process.env.NODE_ENV === 'production') throw new Error('VAULT_PUBLIC_URL must be set to send sign-in links')
  return new URL(request.url).origin
}
