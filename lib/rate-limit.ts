import 'server-only'
import { LOGIN_MAX_PER_IP, LOGIN_WINDOW_MS } from './policy'

// Per-address limits for the sign-in routes, on top of the per-person limits in the database. Kept in
// memory: enough for one server process. Addresses the vault cannot see ("unknown", without
// VAULT_TRUST_PROXY) are not limited, since one shared bucket would let anyone lock everyone out.

const buckets = new Map<string, number[]>()

function recent(key: string, now: number) {
  const hits = (buckets.get(key) ?? []).filter(at => at > now - LOGIN_WINDOW_MS)
  if (hits.length) buckets.set(key, hits)
  else buckets.delete(key)
  return hits
}

/** True when this address has used up its allowance for `scope` in the current window. */
export function limited(scope: string, ip: string) {
  return ip !== 'unknown' && recent(`${scope}:${ip}`, Date.now()).length >= LOGIN_MAX_PER_IP
}

export function hit(scope: string, ip: string) {
  if (ip === 'unknown') return
  const now = Date.now()
  buckets.set(`${scope}:${ip}`, [...recent(`${scope}:${ip}`, now), now])
}
