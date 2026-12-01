import assert from 'node:assert/strict'
import test from 'node:test'
import { allows, canMove, generatePolicy, pathPrefix, purpose, secretPath, tenantName, underPrefix, VaultError } from '../lib/policy'

const rejects = (fn: () => unknown) => assert.throws(fn, VaultError)

test('paths are normalized and validated', () => {
  assert.equal(secretPath('/deployer/refund-app/production/database/'), 'deployer/refund-app/production/database')
  assert.equal(secretPath('DB_PASSWORD'), 'DB_PASSWORD', 'secrets may sit at the project root')
  rejects(() => secretPath(''))
  rejects(() => secretPath('a/../b'))
  rejects(() => secretPath('a//b'))
  rejects(() => secretPath('a/b c'))
  assert.equal(pathPrefix('deployer/*'), 'deployer')
  assert.equal(pathPrefix('*'), '')
  assert.equal(tenantName('Client-Acme'), 'client-acme')
  rejects(() => tenantName('a'))
})

test('prefixes match on segment boundaries only', () => {
  assert.ok(underPrefix('deployer/app/prod/db', 'deployer/app'))
  assert.ok(!underPrefix('deployer/app2/prod/db', 'deployer/app'))
  assert.ok(underPrefix('anything/here', ''))
})

test('grants allow only their role actions within tenant and prefix', () => {
  const grants = [{ tenant: 'synergy', prefix: 'deployer', role: 'accessor' as const }, { tenant: '*', prefix: 'integrations', role: 'viewer' as const }]
  assert.ok(allows(grants, 'access', 'synergy', 'deployer/app/prod/db'))
  assert.ok(!allows(grants, 'add', 'synergy', 'deployer/app/prod/db'))
  assert.ok(!allows(grants, 'access', 'client-x', 'deployer/app/prod/db'))
  assert.ok(allows(grants, 'list', 'client-x', 'integrations/cloudflare/token'))
  assert.ok(!allows(grants, 'access', 'client-x', 'integrations/cloudflare/token'))
})

test('version state changes follow the model', () => {
  assert.ok(canMove('pending', 'enabled'))
  assert.ok(canMove('disabled', 'enabled'))
  assert.ok(!canMove('enabled', 'destroyed'))
  assert.ok(!canMove('destroyed', 'enabled'))
})

test('generation policies cover generated types only', () => {
  assert.deepEqual(generatePolicy('password', undefined), { kind: 'password', length: 32, symbols: false })
  assert.deepEqual(generatePolicy('signing_key', { bytes: 64, encoding: 'hex' }), { kind: 'random', bytes: 64, encoding: 'hex' })
  rejects(() => generatePolicy('password', { length: 8 }))
  rejects(() => generatePolicy('api_key', undefined))
  assert.equal(purpose(undefined), null, 'a reason is optional')
  assert.equal(purpose('  '), null)
  assert.equal(purpose('x'), 'x')
  rejects(() => purpose('y'.repeat(201)))
})
