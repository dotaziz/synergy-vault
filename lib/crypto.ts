import { createCipheriv, createDecipheriv, createHash, createHmac, hkdfSync, randomBytes, randomInt, timingSafeEqual } from 'node:crypto'
import { PASSWORD_CHARSETS, type GeneratePolicy } from './policy'

// Envelope encryption: each version gets its own data key; data keys are wrapped by
// the master key, which lives outside the database. Format: <format>.<iv>.<tag>.<ciphertext>.
// "v1" values were sealed with a context of only the secret id and version; "v2" values (all new
// ones) also bind the project and path, so a row moved to another path in the database no longer
// decrypts. The crypto is the same; the format says which context the vault must rebuild.

export interface MasterKey { id: string; key: Buffer }

export function masterKey(material: Buffer): MasterKey {
  if (material.length !== 32) throw new Error('The master key must be exactly 32 bytes')
  return { id: createHash('sha256').update(material).digest('hex').slice(0, 16), key: material }
}

/** Parses a master key given as base64 or 64 hex characters. */
export function parseMasterKey(text: string): MasterKey {
  const trimmed = text.trim()
  const material = /^[0-9a-f]{64}$/i.test(trimmed) ? Buffer.from(trimmed, 'hex') : Buffer.from(trimmed, 'base64')
  return masterKey(material)
}

export type SealFormat = 'v1' | 'v2'

/** The format a stored ciphertext was sealed with. */
export function sealFormat(sealed: string): SealFormat {
  return sealed.startsWith('v1.') ? 'v1' : 'v2'
}

function seal(key: Buffer, plaintext: Buffer, context: string, format: SealFormat = 'v2') {
  const iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', key, iv)
  cipher.setAAD(Buffer.from(context))
  const body = Buffer.concat([cipher.update(plaintext), cipher.final()])
  return [format, iv.toString('base64url'), cipher.getAuthTag().toString('base64url'), body.toString('base64url')].join('.')
}

function open(key: Buffer, sealed: string, context: string) {
  const [format, iv, tag, body] = sealed.split('.')
  if ((format !== 'v1' && format !== 'v2') || !iv || !tag || body === undefined) throw new Error('Unsupported ciphertext format')
  const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(iv, 'base64url'))
  decipher.setAAD(Buffer.from(context))
  decipher.setAuthTag(Buffer.from(tag, 'base64url'))
  return Buffer.concat([decipher.update(Buffer.from(body, 'base64url')), decipher.final()])
}

export interface Sealed { ciphertext: string; wrappedKey: string; keyId: string }

/** Encrypts a value. `context` (the secret's id, version and location) is bound in, so ciphertexts cannot be swapped between rows. */
export function encryptValue(master: MasterKey, value: string, context: string): Sealed {
  const dataKey = randomBytes(32)
  try {
    return { ciphertext: seal(dataKey, Buffer.from(value, 'utf8'), context), wrappedKey: seal(master.key, dataKey, `key:${context}`), keyId: master.id }
  } finally { dataKey.fill(0) }
}

export function decryptValue(keys: MasterKey[], sealed: Sealed, context: string): string {
  const master = keys.find(item => item.id === sealed.keyId)
  if (!master) throw new Error(`Master key ${sealed.keyId} is not loaded`)
  const dataKey = open(master.key, sealed.wrappedKey, `key:${context}`)
  try { return open(dataKey, sealed.ciphertext, context).toString('utf8') } finally { dataKey.fill(0) }
}

/** Re-wraps a data key under a new master key without touching the value. The wrapped key keeps the value's format. */
export function rewrap(keys: MasterKey[], target: MasterKey, sealed: Sealed, context: string): Sealed {
  const master = keys.find(item => item.id === sealed.keyId)
  if (!master) throw new Error(`Master key ${sealed.keyId} is not loaded`)
  const dataKey = open(master.key, sealed.wrappedKey, `key:${context}`)
  try { return { ciphertext: sealed.ciphertext, wrappedKey: seal(target.key, dataKey, `key:${context}`, sealFormat(sealed.ciphertext)), keyId: target.id } } finally { dataKey.fill(0) }
}

/** A separate 32-byte key for one purpose (sessions, audit), derived from a master key with HKDF. */
export function deriveKey(master: MasterKey, purpose: string) {
  return Buffer.from(hkdfSync('sha256', master.key, Buffer.alloc(0), `synergy-vault:${purpose}`, 32))
}

export function generateValue(policy: GeneratePolicy): string {
  if (policy.kind === 'random') return randomBytes(policy.bytes).toString(policy.encoding)
  const { lower, upper, digits, symbols } = PASSWORD_CHARSETS
  const classes = [lower, upper, digits, ...(policy.symbols ? [symbols] : [])]
  const all = classes.join('')
  const characters = classes.map(set => set[randomInt(set.length)])
  while (characters.length < policy.length) characters.push(all[randomInt(all.length)])
  for (let index = characters.length - 1; index > 0; index--) {
    const swap = randomInt(index + 1)
    ;[characters[index], characters[swap]] = [characters[swap], characters[index]]
  }
  return characters.join('')
}

// API keys: "svk_<id>_<secret>". The id finds the row; only a SHA-256 of the secret is stored.
// The secret has 256 bits of entropy, so a fast hash is enough.

export function sha256(value: string) { return createHash('sha256').update(value).digest('hex') }

/**
 * Hash of a sign-in code, keyed with a key derived from the master key. A 6-digit code has only a
 * million values, so a plain hash would let anyone who can read the database find it offline.
 */
export function loginCodeHash(key: Buffer, challengeId: string, code: string) {
  return createHmac('sha256', key).update(`${challengeId}:${code}`).digest('hex')
}

/** A new API key; pass an existing id to rotate that principal's key. */
export function newApiKey(id = randomBytes(9).toString('base64url')) {
  const secret = randomBytes(32).toString('base64url')
  return { id, key: `svk_${id}_${secret}`, hash: sha256(secret) }
}

export function parseApiKey(key: string) {
  const match = /^svk_([A-Za-z0-9_-]{12})_([A-Za-z0-9_-]{43})$/.exec(key)
  return match ? { id: match[1], secret: match[2] } : null
}

export function sameHash(a: string, b: string) {
  const left = Buffer.from(a, 'hex'), right = Buffer.from(b, 'hex')
  return left.length === right.length && timingSafeEqual(left, right)
}

/**
 * Hash of one audit entry chained to the previous one. With a key it is an HMAC, so someone who can
 * write to the database but does not hold the master key cannot rebuild the chain after editing it.
 * Without a key it is the plain SHA-256 used by entries written before keyed hashing.
 */
export function auditHash(previous: string, entry: Record<string, unknown>, key?: Buffer) {
  const canonical = JSON.stringify(Object.keys(entry).sort().map(name => [name, entry[name] ?? null]))
  const input = `${previous}\n${canonical}`
  return key ? createHmac('sha256', key).update(input).digest('hex') : sha256(input)
}
