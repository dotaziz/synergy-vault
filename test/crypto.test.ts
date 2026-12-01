import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import test from 'node:test'
import { auditHash, decryptValue, encryptValue, generateValue, masterKey, newApiKey, parseApiKey, parseMasterKey, rewrap } from '../lib/crypto'

const key = masterKey(randomBytes(32))

test('values round-trip and are bound to their row', () => {
  const sealed = encryptValue(key, 'p@ss wörd', 'secret-1:1')
  assert.ok(!sealed.ciphertext.includes('p@ss'))
  assert.equal(decryptValue([key], sealed, 'secret-1:1'), 'p@ss wörd')
  assert.throws(() => decryptValue([key], sealed, 'secret-1:2'), 'ciphertext moved to another version must not decrypt')
  assert.throws(() => decryptValue([masterKey(randomBytes(32))], sealed, 'secret-1:1'), /not loaded/)
})

test('rewrapping changes the master key without touching the value', () => {
  const next = masterKey(randomBytes(32))
  const sealed = encryptValue(key, 'value', 'ctx')
  const moved = rewrap([key], next, sealed, 'ctx')
  assert.equal(moved.ciphertext, sealed.ciphertext)
  assert.equal(moved.keyId, next.id)
  assert.equal(decryptValue([next], moved, 'ctx'), 'value')
})

test('master keys parse from base64 or hex and must be 32 bytes', () => {
  const raw = randomBytes(32)
  assert.equal(parseMasterKey(raw.toString('base64')).id, parseMasterKey(raw.toString('hex')).id)
  assert.throws(() => parseMasterKey(randomBytes(16).toString('base64')))
})

test('generated passwords have the requested length and every class', () => {
  for (let run = 0; run < 50; run++) {
    const value = generateValue({ kind: 'password', length: 20, symbols: true })
    assert.equal(value.length, 20)
    for (const pattern of [/[a-z]/, /[A-Z]/, /[2-9]/, /[!#%+\-=@^_~]/]) assert.match(value, pattern)
    assert.doesNotMatch(value, /[0O1lI]/)
  }
  assert.equal(Buffer.from(generateValue({ kind: 'random', bytes: 32, encoding: 'base64url' }), 'base64url').length, 32)
})

test('API keys parse back to id and secret', () => {
  const issued = newApiKey()
  assert.deepEqual(parseApiKey(issued.key)?.id, issued.id)
  assert.equal(parseApiKey('svk_short_bad'), null)
  assert.equal(newApiKey(issued.id).id, issued.id)
})

test('audit hashes chain and change with any field', () => {
  const entry = { action: 'x', at: '2026-01-01T00:00:00.000Z' }
  assert.equal(auditHash('genesis', entry), auditHash('genesis', { at: entry.at, action: 'x' }))
  assert.notEqual(auditHash('genesis', entry), auditHash('other', entry))
  assert.notEqual(auditHash('genesis', entry), auditHash('genesis', { ...entry, action: 'y' }))
})
