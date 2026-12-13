import 'server-only'
import { loadConfig, type VaultConfig } from './config'
import { connect, migrate, type Database } from './db'
import { Vault } from './vault'

// One vault and pool per server process. Next.js may load this module more than once in
// development, so the instance lives on globalThis.

interface Runtime { config: VaultConfig; database: Database; vault: Vault; ready: Promise<void> }

const holder = globalThis as typeof globalThis & { __synergyVault?: Runtime }

export function runtime(): Runtime {
  const current = holder.__synergyVault
  // In development a code reload brings a new Vault class; rebuild instead of serving stale code.
  if (current && current.vault instanceof Vault) return current
  if (current) {
    holder.__synergyVault = undefined
    void current.database.close().catch(() => undefined)
  }
  const config = loadConfig()
  const database = connect(config.databaseUrl)
  const vault = new Vault(database.db, config.keys, config.activeKey, { destroyDelayDays: config.destroyDelayDays, allowUnsignedAudit: config.allowUnsignedAudit })
  // If the database is unreachable, forget this attempt so the next request retries.
  const ready = migrate(database.db).catch(async error => {
    if (holder.__synergyVault?.ready === ready) holder.__synergyVault = undefined
    await database.close().catch(() => undefined)
    throw error
  })
  holder.__synergyVault = { config, database, vault, ready }
  return holder.__synergyVault
}

export async function getVault() {
  const current = runtime()
  await current.ready
  return current.vault
}

/**
 * Client address for audit and allowlists. Forwarded headers are trusted only behind a configured proxy,
 * and only the last X-Forwarded-For entry is used: that is the one our proxy appended. Entries before it
 * come from the client and can be forged. Assumes exactly one proxy (Caddy) in front of the vault.
 */
export function clientIp(source: Request | Headers) {
  const headers = source instanceof Headers ? source : source.headers
  if (runtime().config.trustProxy) {
    const forwarded = headers.get('x-forwarded-for')?.split(',').at(-1)?.trim()
    if (forwarded) return forwarded
    const real = headers.get('x-real-ip')?.trim()
    if (real) return real
  }
  return 'unknown'
}
