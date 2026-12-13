import { readFileSync } from 'node:fs'
import { parseMasterKey, type MasterKey } from './crypto'

export interface VaultConfig {
  databaseUrl: string
  activeKey: MasterKey
  keys: MasterKey[]
  destroyDelayDays: number
  trustProxy: boolean
  allowUnsignedAudit: boolean
}

function keyFrom(name: string): MasterKey | null {
  const file = process.env[`${name}_FILE`]
  const inline = process.env[name]
  if (file) return parseMasterKey(readFileSync(file, 'utf8'))
  return inline ? parseMasterKey(inline) : null
}

/**
 * Reads configuration from the environment:
 * VAULT_DATABASE_URL (or DATABASE_URL, as Synergy Deployer injects for a managed database), VAULT_MASTER_KEY or VAULT_MASTER_KEY_FILE (32 bytes, base64 or hex),
 * VAULT_PREVIOUS_MASTER_KEYS (comma separated, for rotation), VAULT_DESTROY_DELAY_DAYS, VAULT_TRUST_PROXY,
 * VAULT_AUDIT_ALLOW_UNSIGNED (only to sign a pre-keyed audit log once with `rewrap`).
 */
export function loadConfig(env = process.env): VaultConfig {
  const databaseUrl = env.VAULT_DATABASE_URL || env.DATABASE_URL
  if (!databaseUrl) throw new Error('VAULT_DATABASE_URL is not set')
  const activeKey = keyFrom('VAULT_MASTER_KEY')
  if (!activeKey) throw new Error('Set VAULT_MASTER_KEY_FILE (preferred) or VAULT_MASTER_KEY')
  const previous = (env.VAULT_PREVIOUS_MASTER_KEYS || '').split(',').map(item => item.trim()).filter(Boolean).map(parseMasterKey)
  const delay = env.VAULT_DESTROY_DELAY_DAYS === undefined ? 30 : Number(env.VAULT_DESTROY_DELAY_DAYS)
  if (!Number.isInteger(delay) || delay < 0 || delay > 365) throw new Error('VAULT_DESTROY_DELAY_DAYS is 0 to 365')
  return { databaseUrl, activeKey, keys: [activeKey, ...previous.filter(key => key.id !== activeKey.id)], destroyDelayDays: delay, trustProxy: env.VAULT_TRUST_PROXY === 'true', allowUnsignedAudit: env.VAULT_AUDIT_ALLOW_UNSIGNED === 'true' }
}
