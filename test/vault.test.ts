import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { after, before, test } from 'node:test'
import { and, eq, sql } from 'drizzle-orm'
import { auditHash, encryptValue, masterKey, newApiKey, sha256 } from '../lib/crypto'
import { connect, migrate, type Database } from '../lib/db'
import { VaultError } from '../lib/policy'
import { auditLog, loginChallenges, principals, secrets, secretVersions } from '../lib/schema'
import { Vault, type Caller } from '../lib/vault'
import { startPostgres } from './postgres'

let pg: ReturnType<typeof startPostgres>
let database: Database
let vault: Vault
let admin: Caller, deployer: Caller, staff: Caller, outsider: Caller
let deployerKey = ''
let key: ReturnType<typeof masterKey>

const T = 'synergy', P = 'deployer/refund-app/production/database'

async function code(promise: Promise<unknown>) {
  try { await promise } catch (error) { if (error instanceof VaultError) return `${error.status}:${error.code}`; throw error }
  return 'ok'
}

before(async () => {
  pg = startPostgres()
  database = connect(pg.url)
  await migrate(database.db)
  await migrate(database.db) // idempotent
  key = masterKey(randomBytes(32))
  vault = new Vault(database.db, [key], key, { destroyDelayDays: 30 })
  await vault.createTenant(null, { name: T, kind: 'internal' })
  await vault.createTenant(null, { name: 'client-acme', kind: 'client' })
  const make = async (name: string, kind: 'staff' | 'application', grants: { tenant: string; prefix?: string; role: string }[]) => {
    const created = await vault.createPrincipal(null, { name, kind })
    for (const grant of grants) await vault.setGrant(null, { principalId: created.id, ...grant })
    // Staff sign in by email and have no key; tests stand in for a signed-in session.
    if (kind === 'staff') return { caller: await vault.authenticateSession(created.id, '10.0.0.5'), key: '' }
    return { caller: await vault.authenticate(created.apiKey!, '10.0.0.5'), key: created.apiKey! }
  }
  admin = (await make('Admin', 'staff', [{ tenant: '*', role: 'admin' }])).caller
  const app = await make('deployer', 'application', [
    { tenant: T, prefix: 'deployer', role: 'version_adder' }, { tenant: T, prefix: 'deployer', role: 'version_manager' }, { tenant: T, prefix: 'deployer', role: 'accessor' },
    { tenant: 'client-acme', prefix: 'deployer', role: 'version_adder' }, { tenant: 'client-acme', prefix: 'deployer', role: 'accessor' },
  ])
  deployer = app.caller; deployerKey = app.key
  staff = (await make('Covering staff', 'staff', [{ tenant: T, prefix: 'deployer/refund-app', role: 'accessor' }])).caller
  outsider = (await make('Other app', 'application', [{ tenant: T, prefix: 'integrations', role: 'accessor' }])).caller
})

after(async () => { await database?.close(); pg?.stop() })

test('rotation flow: generate pending, promote, previous disabled, latest moves', async () => {
  await vault.createSecret(admin, { tenant: T, path: P, type: 'password', rotationDays: 90, labels: { app: 'refund-app' } })
  const v1 = await vault.generateVersion(deployer, { tenant: T, path: P, policy: { length: 24 }, purpose: 'create database for refund-app' })
  assert.equal(v1.state, 'pending'); assert.equal(v1.value.length, 24)
  assert.equal(await code(vault.accessVersion(deployer, { tenant: T, path: P, purpose: 'deploy refund-app' })), '404:not_found', 'no enabled version yet')
  assert.equal((await vault.accessVersion(deployer, { tenant: T, path: P, version: 1, purpose: 'apply to database' })).value, v1.value, 'creator reads its pending version')
  assert.equal(await code(vault.accessVersion(staff, { tenant: T, path: P, version: 1, purpose: 'look up' })), '403:denied', 'others cannot read pending')
  assert.equal(await code(vault.promoteVersion(deployer, { tenant: T, path: P, version: 1, etag: 'stale', purpose: 'database accepted it' })), '409:stale_etag')
  await vault.promoteVersion(deployer, { tenant: T, path: P, version: 1, etag: v1.etag, purpose: 'database accepted it' })

  const v2 = await vault.generateVersion(deployer, { tenant: T, path: P, purpose: 'scheduled rotation' })
  const promoted = await vault.promoteVersion(deployer, { tenant: T, path: P, version: 2, etag: v2.etag, purpose: 'database accepted it' })
  assert.equal(promoted.disabled, 1)
  assert.equal((await vault.accessVersion(staff, { tenant: T, path: P, purpose: 'covering for a colleague' })).value, v2.value)
  assert.equal(await code(vault.accessVersion(staff, { tenant: T, path: P, version: 1, purpose: 'old one' })), '409:version_disabled')
  const secret = await vault.getSecret(admin, { tenant: T, path: P })
  assert.equal(secret.latest, 2)
  assert.deepEqual(secret.versions.map(version => version.state), ['disabled', 'enabled'])
  assert.ok(secret.nextRotationAt && secret.nextRotationAt > new Date(Date.now() + 89 * 86_400_000))
})

test('rollback by disabling the newer version; destroy waits; aliases', async () => {
  let secret = await vault.getSecret(admin, { tenant: T, path: P })
  const enabled = await vault.changeState(deployer, { tenant: T, path: P, version: 1, etag: secret.etag, purpose: 'rollback' }, 'enabled')
  await vault.changeState(deployer, { tenant: T, path: P, version: 2, etag: enabled.etag, purpose: 'rollback' }, 'disabled')
  secret = await vault.getSecret(admin, { tenant: T, path: P })
  assert.equal(secret.latest, 1)
  assert.equal(await code(vault.destroyVersion(deployer, { tenant: T, path: P, version: 1, etag: secret.etag, purpose: 'cleanup' })), '409:invalid_state', 'enabled cannot be destroyed')
  const destroyed = await vault.destroyVersion(deployer, { tenant: T, path: P, version: 2, etag: secret.etag, purpose: 'cleanup' })
  assert.ok(destroyed.destroyAfter && destroyed.destroyAfter > new Date(Date.now() + 29 * 86_400_000))
  const alias = await vault.setAlias(deployer, { tenant: T, path: P, name: 'prod', version: 1, etag: destroyed.etag })
  assert.equal(alias.version, 1)
  assert.equal((await vault.accessVersion(deployer, { tenant: T, path: P, version: 'prod', purpose: 'deploy' })).version, 1)
  assert.equal(await code(vault.setAlias(deployer, { tenant: T, path: P, name: 'latest', version: 1, etag: alias.etag })), '400:invalid')
})

test('sweep finishes scheduled destruction and expires pending versions', async () => {
  const pending = await vault.generateVersion(deployer, { tenant: T, path: P, purpose: 'abandoned rotation' })
  await database.db.update(secretVersions).set({ pendingExpiresAt: new Date(Date.now() - 1000) }).where(eq(secretVersions.number, pending.version))
  await database.db.update(secretVersions).set({ destroyAfter: new Date(Date.now() - 1000) }).where(eq(secretVersions.number, 2))
  assert.equal((await vault.sweep()).destroyed, 2)
  const states = (await vault.getSecret(admin, { tenant: T, path: P })).versions.map(version => version.state)
  assert.deepEqual(states, ['enabled', 'destroyed', 'destroyed'])
  const [row] = await database.db.select().from(secretVersions).where(eq(secretVersions.number, 2))
  assert.equal(row.ciphertext, null, 'destroyed values are erased')
})

test('access control: hidden paths, client-owned secrets, tenants', async () => {
  assert.equal(await code(vault.accessVersion(outsider, { tenant: T, path: P, purpose: 'snoop' })), '404:not_found', 'no grant looks like not found')
  assert.equal(await code(vault.createSecret(deployer, { tenant: T, path: 'deployer/x/production/db', type: 'password' })), '403:denied', 'apps cannot create secrets without admin')
  await vault.createSecret(admin, { tenant: 'client-acme', path: 'deployer/portal/production/db', type: 'password', owner: 'client' })
  assert.equal(await code(vault.addVersion(deployer, { tenant: 'client-acme', path: 'deployer/portal/production/db', value: 'x'.repeat(20), purpose: 'set' })), '403:denied', 'apps cannot change client-owned secrets')
  await vault.addVersion(admin, { tenant: 'client-acme', path: 'deployer/portal/production/db', value: 'handed-over-value', purpose: 'initial handover' })
  assert.equal((await vault.accessVersion(deployer, { tenant: 'client-acme', path: 'deployer/portal/production/db', purpose: 'deploy portal' })).value, 'handed-over-value')
  const listed = await vault.listSecrets(staff, { tenant: T })
  assert.deepEqual(listed.map(item => item.path), [P])
  assert.equal(await code(vault.createTenant(deployer, { name: 'new-client' })), '403:denied')
})

test('API keys: wrong key, rotation overlap, disabled principal, IP allowlist', async () => {
  assert.equal(await code(vault.authenticate('svk_nope', '10.0.0.5')), '401:unauthenticated')
  const rotated = await vault.rotatePrincipalKey(deployer, { principalId: deployer.principal.id, overlapHours: 1 })
  assert.ok(await vault.authenticate(rotated.apiKey, '10.0.0.5'))
  const old = await vault.authenticate(deployerKey, '10.0.0.5')
  assert.ok(old, 'old key works during the overlap')
  assert.equal(await code(vault.rotatePrincipalKey(old, { principalId: deployer.principal.id, overlapHours: 0 })), '403:denied', 'a replaced key cannot rotate')
  assert.ok(await vault.authenticate(rotated.apiKey, '10.0.0.5'), 'the replacement still works')
  const limited = await vault.createPrincipal(admin, { name: 'limited', kind: 'application', allowedIps: ['10.1.0.0/16'] })
  assert.ok(await vault.authenticate(limited.apiKey!, '10.1.2.3'))
  assert.equal(await code(vault.authenticate(limited.apiKey!, '10.2.0.1')), '401:ip_not_allowed')
  assert.equal(await code(vault.authenticate(limited.apiKey!, 'unknown')), '401:ip_not_allowed', 'an allowlist cannot be checked without the caller address')
  await vault.setPrincipalStatus(admin, { principalId: limited.id, status: 'disabled' })
  assert.equal(await code(vault.authenticate(limited.apiKey!, '10.1.2.3')), '401:unauthenticated')
})

test('every operation is audited, including denials, and the chain detects tampering', async () => {
  const entries = await vault.auditEntries(admin, { tenant: T, path: P, limit: 500 })
  assert.ok(entries.some(entry => entry.action === 'version.access' && entry.result === 'ok' && entry.purpose === 'covering for a colleague'))
  assert.ok(entries.some(entry => entry.action === 'version.access' && entry.result === 'denied'))
  assert.ok(entries.every(entry => !JSON.stringify(entry).includes('handed-over-value')), 'values never reach the audit log')
  assert.equal(await code(vault.auditEntries(deployer, { tenant: T })), '403:denied')
  const intact = await vault.verifyAudit()
  assert.equal(intact.brokenAt, null)
  assert.ok(intact.checked > 20)
  const [original] = (await database.db.execute(sql`select purpose from audit_log where id = 5`)).rows as { purpose: string | null }[]
  await database.db.execute(sql`update audit_log set purpose = 'edited' where id = 5`)
  assert.equal((await vault.verifyAudit()).brokenAt, 5)
  // Put the entry back so later tests run against an intact log; the chain must verify again.
  await database.db.execute(sql`update audit_log set purpose = ${original.purpose} where id = 5`)
  assert.equal((await vault.verifyAudit()).brokenAt, null)
})

test('UI listings: tenants by grant, principals for global admins, names on secrets and audit', async () => {
  assert.deepEqual((await vault.listTenants(admin)).map(tenant => tenant.name), ['client-acme', T])
  assert.deepEqual((await vault.listTenants(staff)).map(tenant => tenant.name), [T])
  const people = await vault.listPrincipals(admin)
  assert.ok(people.some(person => person.name === 'deployer' && person.grants.length === 5))
  assert.ok(people.every(person => !('keyHash' in person)), 'key hashes are never listed')
  assert.equal(await code(vault.listPrincipals(staff)), '403:denied')
  const secret = await vault.getSecret(admin, { tenant: T, path: P })
  assert.equal(secret.names[secret.versions[0].createdBy], 'deployer')
  const [entry] = await vault.auditEntries(admin, { tenant: T, path: P, limit: 1 })
  assert.equal(entry.principalName, 'Admin')
})

test('projects and nested folders: create, list, implied folders, name clashes, visibility', async () => {
  await vault.createTenant(admin, { name: 'payroll-app', kind: 'client', title: 'Payroll App', description: 'Acme payroll' })
  const project = (await vault.listTenants(admin)).find(item => item.name === 'payroll-app')
  assert.equal(project?.title, 'Payroll App'); assert.equal(project?.secretCount, 0)
  await vault.createFolder(admin, { tenant: 'payroll-app', path: 'backend/production' })
  assert.deepEqual(await vault.listFolders(admin, { tenant: 'payroll-app' }), ['backend', 'backend/production'], 'parents are created with the folder')
  assert.equal(await code(vault.createFolder(admin, { tenant: 'payroll-app', path: 'backend' })), '409:exists')
  await vault.createSecret(admin, { tenant: 'payroll-app', path: 'JWT_SECRET', type: 'signing_key' })
  await vault.createSecret(admin, { tenant: 'payroll-app', path: 'frontend/staging/API_URL', type: 'api_key' })
  assert.deepEqual(await vault.listFolders(admin, { tenant: 'payroll-app' }), ['backend', 'backend/production', 'frontend', 'frontend/staging'])
  assert.equal(await code(vault.createSecret(admin, { tenant: 'payroll-app', path: 'backend', type: 'password' })), '409:exists', 'a folder name cannot be a secret')
  assert.equal(await code(vault.createFolder(admin, { tenant: 'payroll-app', path: 'JWT_SECRET/x' })), '409:exists', 'a secret name cannot be a folder')
  assert.equal((await vault.listTenants(admin)).find(item => item.name === 'payroll-app')?.secretCount, 2)
  // A grant deep inside a project lets the holder navigate down to it, and no further sideways.
  const narrow = await vault.createPrincipal(null, { name: 'Narrow staff', kind: 'staff' })
  await vault.setGrant(null, { principalId: narrow.id, tenant: 'payroll-app', prefix: 'backend/production', role: 'accessor' })
  const caller = await vault.authenticateSession(narrow.id, '10.0.0.9')
  assert.deepEqual(await vault.listFolders(caller, { tenant: 'payroll-app' }), ['backend', 'backend/production'])
  assert.equal(await code(vault.createFolder(caller, { tenant: 'payroll-app', path: 'backend/production/new' })), '403:denied')
})

test('editor role, ensure (create if missing) and export for applications', async () => {
  const created = await vault.createPrincipal(null, { name: 'Deployer editor', kind: 'application' })
  await vault.setGrant(null, { principalId: created.id, tenant: 'payroll-app', prefix: 'deploy', role: 'editor' })
  const app = await vault.authenticate(created.apiKey!, '10.0.0.7')
  // Editors create and manage secrets but cannot change access.
  assert.equal(await code(vault.setGrant(app, { principalId: created.id, tenant: 'payroll-app', prefix: '', role: 'admin' })), '403:denied')
  const first = await vault.ensureSecret(app, { tenant: 'payroll-app', path: 'deploy/production/DB_PASSWORD', type: 'password' })
  const again = await vault.ensureSecret(app, { tenant: 'payroll-app', path: 'deploy/production/DB_PASSWORD', type: 'password' })
  assert.equal(first.created, true); assert.equal(again.created, false)
  assert.equal(await code(vault.ensureSecret(app, { tenant: 'payroll-app', path: 'deploy/production/DB_PASSWORD', type: 'api_key' })), '409:type_mismatch')
  await vault.addVersion(app, { tenant: 'payroll-app', path: 'deploy/production/DB_PASSWORD', value: 'one', purpose: 'seed value' })
  await vault.addVersion(app, { tenant: 'payroll-app', path: 'deploy/production/DB_PASSWORD', value: 'two', purpose: 'rotate value' })
  await vault.ensureSecret(app, { tenant: 'payroll-app', path: 'deploy/production/nested/API_KEY', type: 'api_key' })
  await vault.addVersion(app, { tenant: 'payroll-app', path: 'deploy/production/nested/API_KEY', value: 'k', purpose: 'seed value' })
  await vault.ensureSecret(app, { tenant: 'payroll-app', path: 'deploy/production/EMPTY', type: 'password' })
  const all = await vault.exportSecrets(app, { tenant: 'payroll-app', prefix: 'deploy/production', purpose: 'deploy payroll-app' })
  assert.deepEqual(all.values, { DB_PASSWORD: 'two', 'nested/API_KEY': 'k' }, 'latest enabled values only, empty secrets left out')
  const flat = await vault.exportSecrets(app, { tenant: 'payroll-app', prefix: 'deploy/production', purpose: 'deploy payroll-app', recursive: false })
  assert.deepEqual(Object.keys(flat.values), ['DB_PASSWORD'])
  // Exporting a folder outside the grant reveals nothing.
  assert.equal(await code(vault.exportSecrets(app, { tenant: 'payroll-app', prefix: 'backend', purpose: 'look around' })), '404:not_found')
  const reads = await vault.auditEntries(admin, { tenant: 'payroll-app', path: 'deploy/production/DB_PASSWORD', limit: 50 })
  assert.equal(reads.filter(entry => entry.action === 'version.access').length, 2, 'each exported value is audited')
})

test('deleting secrets and empty folders', async () => {
  await vault.createFolder(admin, { tenant: 'payroll-app', path: 'old/empty/deeper' })
  await vault.createSecret(admin, { tenant: 'payroll-app', path: 'old/LEGACY_TOKEN', type: 'api_key' })
  await vault.addVersion(admin, { tenant: 'payroll-app', path: 'old/LEGACY_TOKEN', value: 'x', purpose: 'seed value' })
  assert.equal(await code(vault.deleteFolder(admin, { tenant: 'payroll-app', path: 'old' })), '409:not_empty')
  assert.equal(await code(vault.deleteSecret(staff, { tenant: T, path: P, purpose: 'cleanup' })), '403:denied', 'readers cannot delete')
  await vault.deleteSecret(admin, { tenant: 'payroll-app', path: 'old/LEGACY_TOKEN', purpose: 'token retired' })
  assert.equal(await code(vault.getSecret(admin, { tenant: 'payroll-app', path: 'old/LEGACY_TOKEN' })), '404:not_found')
  const removed = await vault.deleteFolder(admin, { tenant: 'payroll-app', path: 'old' })
  assert.equal(removed.removed, 3, 'the folder and its empty subfolders')
  assert.ok(!(await vault.listFolders(admin, { tenant: 'payroll-app' })).some(path => path.startsWith('old')))
  const entry = (await vault.auditEntries(admin, { tenant: 'payroll-app', path: 'old/LEGACY_TOKEN', limit: 20 })).find(item => item.action === 'secret.delete')
  assert.equal(entry?.result, 'ok'); assert.equal(entry?.purpose, 'token retired')
})

test('access and key changes record whom they affected', async () => {
  const created = await vault.createPrincipal(admin, { name: 'Audited app', kind: 'application' })
  await vault.rotatePrincipalKey(admin, { principalId: created.id })
  await vault.setGrant(admin, { principalId: created.id, tenant: T, prefix: 'deployer', role: 'accessor' })
  const entries = await vault.auditEntries(admin, { tenant: '*', principalId: admin.principal.id, limit: 3 })
  assert.deepEqual(entries.map(entry => entry.action), ['grant.add', 'principal.rotate-key', 'principal.create'])
  for (const entry of entries) assert.match(entry.detail ?? '', new RegExp(`principal ${created.id.replace(/[-_]/g, '[-_]')}`))
  assert.equal((await vault.verifyAudit()).brokenAt, null, 'the chain still verifies with details recorded')
})

test('staff sign in only with an emailed link or code, once, before it expires', async () => {
  const person = await vault.createPrincipal(admin, { name: 'Ama Mensah', kind: 'staff', email: 'Ama.Mensah@Example.com' })
  assert.equal(person.email, 'ama.mensah@example.com', 'addresses are stored lowercase')
  assert.equal(await code(vault.createPrincipal(admin, { name: 'Duplicate', kind: 'staff', email: 'ama.mensah@example.com' })), '409:exists')
  assert.equal(await code(vault.createPrincipal(admin, { name: 'Mailing app', kind: 'application', email: 'app@example.com' })), '400:invalid')

  // Unknown addresses get no challenge, and callers answer the same way either way.
  assert.equal(await vault.startLogin({ email: 'nobody@example.com' }, '10.0.0.1'), null)

  // Magic link: works once.
  const first = await vault.startLogin({ email: 'AMA.mensah@example.com' }, '10.0.0.1')
  assert.ok(first && first.token.length >= 40 && /^\d{6}$/.test(first.code))
  const caller = await vault.completeLogin({ token: first.token }, '10.0.0.1')
  assert.equal(caller.principal.id, person.id)
  assert.equal(await code(vault.completeLogin({ token: first.token }, '10.0.0.1')), '401:invalid_code', 'a link works once')
  assert.equal(await code(vault.completeLogin({ email: 'ama.mensah@example.com', code: first.code }, '10.0.0.1')), '401:invalid_code', 'the code of a used challenge is spent too')

  // Code: wrong codes count, the fifth wrong try spends the challenge.
  const second = (await vault.startLogin({ email: 'ama.mensah@example.com' }, '10.0.0.1'))!
  const wrong = second.code === '000000' ? '111111' : '000000'
  for (let index = 0; index < 5; index++) assert.equal(await code(vault.completeLogin({ email: 'ama.mensah@example.com', code: wrong }, '10.0.0.1')), '401:invalid_code')
  assert.equal(await code(vault.completeLogin({ email: 'ama.mensah@example.com', code: second.code }, '10.0.0.1')), '401:invalid_code', 'locked after 5 wrong tries')

  const third = (await vault.startLogin({ email: 'ama.mensah@example.com' }, '10.0.0.1'))!
  assert.equal((await vault.completeLogin({ email: 'ama.mensah@example.com', code: third.code }, '10.0.0.1')).principal.id, person.id)

  // Expired challenges are refused.
  const fourth = (await vault.startLogin({ email: 'ama.mensah@example.com' }, '10.0.0.1'))!
  await database.db.execute(sql`update login_challenges set expires_at = now() - interval '1 second' where used_at is null`)
  assert.equal(await code(vault.completeLogin({ token: fourth.token }, '10.0.0.1')), '401:invalid_code')

  // Rate limit: five requests in fifteen minutes (four so far), then silence.
  assert.ok(await vault.startLogin({ email: 'ama.mensah@example.com' }, '10.0.0.1'), 'the fifth request in the window is allowed')
  assert.equal(await vault.startLogin({ email: 'ama.mensah@example.com' }, '10.0.0.1'), null, 'the sixth is refused')

  // Disabled staff cannot sign in or keep a session; applications never have sessions.
  await vault.setPrincipalStatus(admin, { principalId: person.id, status: 'disabled' })
  assert.equal(await code(vault.authenticateSession(person.id, '10.0.0.1')), '401:unauthenticated')
  assert.equal(await code(vault.authenticateSession(deployer.principal.id, '10.0.0.1')), '401:unauthenticated')

  // Changing the address cancels links already sent.
  await vault.setPrincipalStatus(admin, { principalId: person.id, status: 'active' })
  await database.db.execute(sql`delete from login_challenges where principal_id = ${person.id}`)
  const pending = (await vault.startLogin({ email: 'ama.mensah@example.com' }, '10.0.0.1'))!
  await vault.setPrincipalEmail(admin, { principalId: person.id, email: 'ama@example.org' })
  assert.equal(await code(vault.completeLogin({ token: pending.token }, '10.0.0.1')), '401:invalid_code')
  const signIns = (await vault.auditEntries(admin, { tenant: '*', principalId: person.id, limit: 50 })).filter(entry => entry.action === 'session.sign-in')
  assert.ok(signIns.some(entry => entry.result === 'ok' && entry.detail === 'by link') && signIns.some(entry => entry.result === 'ok' && entry.detail === 'by code'))
})

test('staff have no API key: none is issued, a planted one opens nothing, and staff cannot rotate one', async () => {
  const person = await vault.createPrincipal(admin, { name: 'Keyless staff', kind: 'staff', email: 'keyless@example.com' })
  assert.equal('apiKey' in person, false)
  const planted = newApiKey(person.id)
  await database.db.update(principals).set({ keyHash: planted.hash }).where(eq(principals.id, person.id))
  assert.equal(await code(vault.authenticate(planted.key, '10.0.0.5')), '401:unauthenticated')
  const self = await vault.authenticateSession(person.id, '10.0.0.5')
  assert.equal(await code(vault.rotatePrincipalKey(self, { principalId: person.id })), '400:not_application')
  assert.equal(await code(vault.rotatePrincipalKey(admin, { principalId: person.id })), '400:not_application')
})

test('wrong codes sent in parallel still get only five tries', async () => {
  await vault.createPrincipal(admin, { name: 'Kofi Boateng', kind: 'staff', email: 'kofi@example.com' })
  const challenge = (await vault.startLogin({ email: 'kofi@example.com' }, '10.0.0.1'))!
  const wrong = challenge.code === '000000' ? '111111' : '000000'
  const results = await Promise.all(Array.from({ length: 40 }, () => code(vault.completeLogin({ email: 'kofi@example.com', code: wrong }, '10.0.0.1'))))
  assert.ok(results.every(result => result === '401:invalid_code'))
  const [row] = await database.db.select().from(loginChallenges).where(eq(loginChallenges.tokenHash, sha256(challenge.token)))
  assert.equal(row.attempts, 5, 'no more than five guesses were counted, and so compared')
  assert.ok(row.usedAt, 'the challenge is spent')
  assert.equal(await code(vault.completeLogin({ email: 'kofi@example.com', code: challenge.code }, '10.0.0.1')), '401:invalid_code')
})

test('signing out refuses sessions issued before it', async () => {
  const person = await vault.createPrincipal(admin, { name: 'Signs out', kind: 'staff', email: 'out@example.com' })
  const before = Date.now() - 1000
  await vault.revokeSessions(person.id, '10.0.0.1')
  assert.equal(await code(vault.authenticateSession(person.id, '10.0.0.1', before)), '401:unauthenticated')
  assert.ok(await vault.authenticateSession(person.id, '10.0.0.1', Date.now() + 1000), 'a session made after signing out works')
})

test('ensure does not reveal secrets to callers without a grant', async () => {
  // P exists as a password; the outsider has no grant there. Before the fix this was 409 type_mismatch.
  assert.equal(await code(vault.ensureSecret(outsider, { tenant: T, path: P, type: 'api_key' })), '404:not_found')
  assert.equal(await code(vault.ensureSecret(outsider, { tenant: T, path: P, type: 'password' })), '404:not_found')
  const [entry] = await vault.auditEntries(admin, { tenant: T, path: P, principalId: outsider.principal.id, limit: 1 })
  assert.equal(entry.action, 'secret.ensure'); assert.equal(entry.result, 'denied')
})

test('editors delete a secret only once its values are destroyed', async () => {
  const created = await vault.createPrincipal(null, { name: 'Deleting editor', kind: 'application' })
  await vault.setGrant(null, { principalId: created.id, tenant: 'payroll-app', prefix: 'cleanup', role: 'editor' })
  const app = await vault.authenticate(created.apiKey!, '10.0.0.7')
  const path = 'cleanup/OLD_TOKEN'
  await vault.ensureSecret(app, { tenant: 'payroll-app', path, type: 'api_key' })
  const added = await vault.addVersion(app, { tenant: 'payroll-app', path, value: 'v', purpose: 'seed value' })
  assert.equal(await code(vault.deleteSecret(app, { tenant: 'payroll-app', path, purpose: 'retire' })), '403:denied')
  const disabled = await vault.changeState(app, { tenant: 'payroll-app', path, version: 1, etag: added.etag, purpose: 'retire' }, 'disabled')
  await vault.destroyVersion(app, { tenant: 'payroll-app', path, version: 1, etag: disabled.etag, purpose: 'retire' })
  assert.equal(await code(vault.deleteSecret(app, { tenant: 'payroll-app', path, purpose: 'retire' })), '403:denied', 'still waiting out the destroy delay')
  await database.db.update(secretVersions).set({ destroyAfter: new Date(Date.now() - 1000) }).where(sql`${secretVersions.destroyAfter} is not null`)
  await vault.sweep()
  assert.equal(await code(vault.deleteSecret(app, { tenant: 'payroll-app', path, purpose: 'retire' })), 'ok')
})

test('listings apply grants before the row limit', async () => {
  await database.db.insert(secrets).values(Array.from({ length: 1001 }, (_, index) => ({ tenant: 'payroll-app', path: `bulk/S${String(index).padStart(4, '0')}`, type: 'api_key', createdBy: 'test' })))
  await vault.createSecret(admin, { tenant: 'payroll-app', path: 'zz/LAST', type: 'api_key', rotationDays: 1 })
  const narrow = await vault.createPrincipal(null, { name: 'Late in the alphabet', kind: 'application' })
  await vault.setGrant(null, { principalId: narrow.id, tenant: 'payroll-app', prefix: 'zz', role: 'viewer' })
  const caller = await vault.authenticate(narrow.apiKey!, '10.0.0.8')
  assert.deepEqual((await vault.listSecrets(caller, { tenant: 'payroll-app' })).map(item => item.path), ['zz/LAST'])
  await database.db.update(secrets).set({ nextRotationAt: new Date(Date.now() - 1000) }).where(eq(secrets.tenant, 'payroll-app'))
  await database.db.update(secrets).set({ owner: 'managed' }).where(eq(secrets.tenant, 'payroll-app'))
  assert.deepEqual((await vault.dueRotations(caller, { tenant: 'payroll-app' })).map(item => item.path), ['zz/LAST'])
  assert.deepEqual(await vault.listSecrets(outsider, { tenant: 'payroll-app' }), [])
})

test('the audit chain is keyed: a recomputed plain hash is caught', async () => {
  assert.equal((await vault.verifyAudit()).brokenAt, null)
  const [last] = await database.db.select().from(auditLog).orderBy(sql`${auditLog.id} desc`).limit(1)
  // An attacker with database access edits the last entry and recomputes its hash without the key.
  const { id, prevHash, hash: _hash, keyId: _keyId, ...rest } = last
  const forged = { ...rest, purpose: 'forged' }
  await database.db.update(auditLog).set({ purpose: 'forged', keyId: null, hash: auditHash(prevHash, forged) }).where(eq(auditLog.id, id))
  const result = await vault.verifyAudit()
  assert.equal(result.brokenAt, id)
  assert.match(result.reason ?? '', /unsigned/)
  await database.db.update(auditLog).set({ purpose: last.purpose, keyId: last.keyId, hash: last.hash }).where(eq(auditLog.id, id))
  assert.equal((await vault.verifyAudit()).brokenAt, null)
})

test('provision: generates once, keeps values, reports what a person must add, agrees under concurrency', async () => {
  const created = await vault.createPrincipal(null, { name: 'Provisioning deployer', kind: 'application' })
  await vault.setGrant(null, { principalId: created.id, tenant: 'payroll-app', prefix: 'services', role: 'editor' })
  const app = await vault.authenticate(created.apiKey!, '10.0.0.7')
  const folder = 'services/payroll-api/production'
  const need = { DB_PASSWORD: 'password', JWT_SECRET: { generate: 'key', bytes: 64 }, STRIPE_KEY: 'provided' }
  const waitingBefore = (await vault.listTenants(admin)).find(item => item.name === 'payroll-app')!.needsValue

  // Two deploys at once: both get the same generated values.
  const [first, second] = await Promise.all([1, 2].map(() => vault.provisionSecrets(app, { tenant: 'payroll-app', folder, secrets: need, purpose: 'deploy payroll-api' })))
  assert.equal(first.values.DB_PASSWORD, second.values.DB_PASSWORD)
  assert.equal(first.values.JWT_SECRET, second.values.JWT_SECRET)
  assert.deepEqual([...first.generated, ...second.generated].sort(), ['DB_PASSWORD', 'JWT_SECRET'], 'generated exactly once between them')
  assert.equal(first.values.DB_PASSWORD.length, 32)
  assert.equal(Buffer.from(first.values.JWT_SECRET, 'base64url').length, 64)
  assert.deepEqual(first.missing, ['STRIPE_KEY'])
  assert.equal(first.values.STRIPE_KEY, undefined)

  assert.equal((await vault.listTenants(admin)).find(item => item.name === 'payroll-app')?.needsValue, waitingBefore + 1, 'the project shows the secret waiting for its value')
  // The missing one exists, empty, so a person can fill it in; then every deploy gets everything.
  assert.equal((await vault.getSecret(admin, { tenant: 'payroll-app', path: `${folder}/STRIPE_KEY` })).latest, null)
  await vault.addVersion(admin, { tenant: 'payroll-app', path: `${folder}/STRIPE_KEY`, value: 'sk_live_x', purpose: 'pasted from Stripe' })
  const later = await vault.provisionSecrets(app, { tenant: 'payroll-app', folder, secrets: need, purpose: 'deploy payroll-api' })
  assert.deepEqual(later.generated, []); assert.deepEqual(later.missing, [])
  assert.deepEqual(later.values, { DB_PASSWORD: first.values.DB_PASSWORD, JWT_SECRET: first.values.JWT_SECRET, STRIPE_KEY: 'sk_live_x' })

  // Rules: no access outside the grant, types must match, bad entries are refused.
  assert.equal(await code(vault.provisionSecrets(outsider, { tenant: 'payroll-app', folder, secrets: need })), '404:not_found')
  assert.equal(await code(vault.provisionSecrets(app, { tenant: 'payroll-app', folder, secrets: { DB_PASSWORD: 'key' } })), '409:type_mismatch')
  assert.equal(await code(vault.provisionSecrets(app, { tenant: 'payroll-app', folder, secrets: { X: 'maybe' } })), '400:invalid')
  assert.equal(await code(vault.provisionSecrets(app, { tenant: 'payroll-app', folder, secrets: { 'a/b': 'password' } })), '400:invalid')
  const reads = await vault.auditEntries(admin, { tenant: 'payroll-app', path: `${folder}/DB_PASSWORD`, limit: 20 })
  assert.equal(reads.filter(entry => entry.action === 'version.provision').length, 1)
  assert.ok(reads.some(entry => entry.action === 'version.access' && entry.purpose === 'deploy payroll-api'))
})

test('values are bound to their path: a row moved to another path in the database does not decrypt', async () => {
  const path = 'deployer/bound/production/KEY', moved = 'deployer/bound/production/MOVED'
  await vault.createSecret(admin, { tenant: T, path, type: 'password' })
  await vault.addVersion(admin, { tenant: T, path, value: 'bound-value', purpose: 'test' })
  await database.db.update(secrets).set({ path: moved }).where(and(eq(secrets.tenant, T), eq(secrets.path, path)))
  await assert.rejects(vault.accessVersion(admin, { tenant: T, path: moved, purpose: 'read moved row' }), /authenticate/)
  await database.db.update(secrets).set({ path }).where(and(eq(secrets.tenant, T), eq(secrets.path, moved)))
  assert.equal((await vault.accessVersion(admin, { tenant: T, path, purpose: 'read in place' })).value, 'bound-value')
})

test('values sealed before path binding (v1) still read until rewrap re-seals them', async () => {
  const path = 'deployer/legacy/production/OLD'
  await vault.createSecret(admin, { tenant: T, path, type: 'password' })
  await vault.addVersion(admin, { tenant: T, path, value: 'placeholder', purpose: 'test' })
  const [secret] = await database.db.select().from(secrets).where(and(eq(secrets.tenant, T), eq(secrets.path, path)))
  // What a version written by an older vault looks like: the id:version context and the "v1" format.
  const sealed = encryptValue(key, 'legacy-value', `${secret.id}:1`)
  const v1 = (text: string) => text.replace(/^v2\./, 'v1.')
  await database.db.update(secretVersions).set({ ciphertext: v1(sealed.ciphertext), wrappedKey: v1(sealed.wrappedKey) }).where(and(eq(secretVersions.secretId, secret.id), eq(secretVersions.number, 1)))
  assert.equal((await vault.accessVersion(admin, { tenant: T, path, purpose: 'read legacy' })).value, 'legacy-value')
})

test('sign-in codes are stored keyed, so a database reader cannot test codes offline', async () => {
  await vault.createPrincipal(admin, { name: 'Abena Owusu', kind: 'staff', email: 'abena@example.com' })
  const started = (await vault.startLogin({ email: 'abena@example.com' }, '10.0.0.1'))!
  const [row] = await database.db.select().from(loginChallenges).where(eq(loginChallenges.tokenHash, sha256(started.token)))
  assert.notEqual(row.codeHash, sha256(`${row.id}:${started.code}`), 'not a plain hash of the code')
  assert.equal((await vault.completeLogin({ email: 'abena@example.com', code: started.code }, '10.0.0.1')).principal.name, 'Abena Owusu')
})

test('sign-in requests sent at once still stop at the limit', async () => {
  await vault.createPrincipal(admin, { name: 'Efua Asante', kind: 'staff', email: 'efua@example.com' })
  const results = await Promise.all(Array.from({ length: 12 }, () => vault.startLogin({ email: 'efua@example.com' }, '10.0.0.1')))
  assert.equal(results.filter(Boolean).length, 5)
})

test('staff limited to addresses are held to them on every request', async () => {
  const person = await vault.createPrincipal(null, { name: 'Office only', kind: 'staff', allowedIps: ['10.9.0.0/16'] })
  assert.ok(await vault.authenticateSession(person.id, '10.9.1.1'))
  assert.equal(await code(vault.authenticateSession(person.id, '10.8.0.1')), '401:ip_not_allowed')
  assert.equal(await code(vault.authenticateSession(person.id, 'unknown')), '401:ip_not_allowed')
})

test('refused API keys for a real principal are audited, without the key', async () => {
  const app = await vault.createPrincipal(null, { name: 'Refused key app', kind: 'application' })
  const wrong = `svk_${app.id}_${'A'.repeat(43)}`
  assert.equal(await code(vault.authenticate(wrong, '10.0.0.9')), '401:unauthenticated')
  const rows = await database.db.select().from(auditLog).where(and(eq(auditLog.principalId, app.id), eq(auditLog.action, 'principal.authenticate')))
  assert.equal(rows.length, 1); assert.equal(rows[0].result, 'denied')
  assert.ok(!JSON.stringify(rows[0]).includes('AAAA'), 'the key is not recorded')
})

test('applications cannot change the state or aliases of client-owned secrets', async () => {
  const manager = await vault.createPrincipal(null, { name: 'Managing app', kind: 'application' })
  await vault.setGrant(null, { principalId: manager.id, tenant: 'client-acme', prefix: 'owned', role: 'version_manager' })
  const app = await vault.authenticate(manager.apiKey!, '10.0.0.5')
  const path = 'owned/portal/KEY'
  await vault.createSecret(admin, { tenant: 'client-acme', path, type: 'password', owner: 'client' })
  await vault.addVersion(admin, { tenant: 'client-acme', path, value: 'client-value', purpose: 'handover' })
  const { etag } = await vault.getSecret(admin, { tenant: 'client-acme', path })
  assert.equal(await code(vault.changeState(app, { tenant: 'client-acme', path, version: 1, etag, purpose: 'x' }, 'disabled')), '403:denied')
  assert.equal(await code(vault.setAlias(app, { tenant: 'client-acme', path, name: 'stable', version: 1, etag })), '403:denied')
  assert.equal(await code(vault.destroyVersion(app, { tenant: 'client-acme', path, version: 1, etag, purpose: 'x' })), '403:denied')
})

test('an expired pending version can be neither read nor promoted', async () => {
  const path = 'deployer/pending/production/KEY'
  await vault.createSecret(admin, { tenant: T, path, type: 'password' })
  const pending = await vault.generateVersion(deployer, { tenant: T, path, purpose: 'rotation' })
  const [secret] = await database.db.select().from(secrets).where(and(eq(secrets.tenant, T), eq(secrets.path, path)))
  await database.db.update(secretVersions).set({ pendingExpiresAt: new Date(Date.now() - 1000) }).where(and(eq(secretVersions.secretId, secret.id), eq(secretVersions.number, pending.version)))
  assert.equal(await code(vault.accessVersion(deployer, { tenant: T, path, version: pending.version, purpose: 'apply' })), '409:version_expired')
  const { etag } = await vault.getSecret(admin, { tenant: T, path })
  assert.equal(await code(vault.promoteVersion(deployer, { tenant: T, path, version: pending.version, etag, purpose: 'promote' })), '409:version_expired')
})

test('provision does not generate a new value for a secret taken out of use', async () => {
  const created = await vault.createPrincipal(null, { name: 'Regenerating deployer', kind: 'application' })
  await vault.setGrant(null, { principalId: created.id, tenant: T, prefix: 'svc', role: 'editor' })
  const app = await vault.authenticate(created.apiKey!, '10.0.0.7')
  const first = await vault.provisionSecrets(app, { tenant: T, folder: 'svc/api/production', secrets: { SESSION_SECRET: 'key' }, purpose: 'deploy' })
  const path = 'svc/api/production/SESSION_SECRET'
  const { etag } = await vault.getSecret(admin, { tenant: T, path })
  await vault.changeState(admin, { tenant: T, path, version: first.versions.SESSION_SECRET, etag, purpose: 'leaked, investigating' }, 'disabled')
  assert.equal(await code(vault.provisionSecrets(app, { tenant: T, folder: 'svc/api/production', secrets: { SESSION_SECRET: 'key' }, purpose: 'deploy' })), '409:no_enabled_version')
})

test('export returns secrets named like built-in object properties', async () => {
  for (const name of ['constructor', 'toString']) {
    await vault.createSecret(admin, { tenant: T, path: `deployer/exp/${name}`, type: 'password' })
    await vault.addVersion(admin, { tenant: T, path: `deployer/exp/${name}`, value: `${name}-value`, purpose: 'test' })
  }
  const { values } = await vault.exportSecrets(admin, { tenant: T, prefix: 'deployer/exp', purpose: 'test' })
  assert.equal(values.constructor, 'constructor-value'); assert.equal(values.toString, 'toString-value')
})

test('a secret past its expireAt is no longer read by access, export or provision', async () => {
  const folder = 'deployer/expiring/production', path = `${folder}/TOKEN`
  assert.equal(await code(vault.createSecret(admin, { tenant: T, path, type: 'password', expireAt: '2000-01-01T00:00:00Z' })), '400:invalid')
  await vault.createSecret(admin, { tenant: T, path, type: 'password', expireAt: new Date(Date.now() + 3_600_000).toISOString() })
  await vault.addVersion(admin, { tenant: T, path, value: 'expiring-value', purpose: 'test' })
  assert.equal((await vault.accessVersion(admin, { tenant: T, path, purpose: 'before expiry' })).value, 'expiring-value')
  await database.db.update(secrets).set({ expireAt: new Date(Date.now() - 1000) }).where(and(eq(secrets.tenant, T), eq(secrets.path, path)))
  assert.equal(await code(vault.accessVersion(admin, { tenant: T, path, purpose: 'after expiry' })), '409:secret_expired')
  assert.equal(await code(vault.accessVersion(admin, { tenant: T, path, version: 1, purpose: 'pinned version' })), '409:secret_expired')
  assert.deepEqual((await vault.exportSecrets(admin, { tenant: T, prefix: folder, purpose: 'export' })).values, {})
  assert.equal(await code(vault.provisionSecrets(admin, { tenant: T, folder, secrets: { TOKEN: 'password' }, purpose: 'deploy' })), '409:secret_expired')
})

test('sweep does not destroy a version whose destruction was cancelled while it ran', async () => {
  const path = 'deployer/sweep-race/production/KEY'
  await vault.createSecret(admin, { tenant: T, path, type: 'password' })
  await vault.addVersion(admin, { tenant: T, path, value: 'keep-me', purpose: 'v1' })
  await vault.addVersion(admin, { tenant: T, path, value: 'newer', purpose: 'v2' })
  let { etag } = await vault.getSecret(admin, { tenant: T, path })
  ;({ etag } = await vault.changeState(admin, { tenant: T, path, version: 1, etag, purpose: 'roll forward' }, 'disabled'))
  await vault.destroyVersion(admin, { tenant: T, path, version: 1, etag, purpose: 'retire' })
  const [secret] = await database.db.select().from(secrets).where(and(eq(secrets.tenant, T), eq(secrets.path, path)))
  const version1 = and(eq(secretVersions.secretId, secret.id), eq(secretVersions.number, 1))
  await database.db.update(secretVersions).set({ destroyAfter: new Date(Date.now() - 1000) }).where(version1)
  // A person cancels the destruction while the sweep is between reading what is due and destroying it.
  let sweeping: Promise<unknown> | undefined
  await database.db.transaction(async tx => {
    await tx.select({ id: secrets.id }).from(secrets).where(eq(secrets.id, secret.id)).for('update')
    await tx.update(secretVersions).set({ destroyAfter: null }).where(version1)
    sweeping = vault.sweep()
    await new Promise(resolve => setTimeout(resolve, 300))
  })
  await sweeping
  const [after] = await database.db.select().from(secretVersions).where(version1)
  assert.equal(after.state, 'disabled', 'the cancelled destruction did not happen')
})

test('stripping every audit signature is caught unless unsigned entries are explicitly allowed', async () => {
  const original = await database.db.select().from(auditLog).orderBy(auditLog.id)
  let previous = 'genesis'
  for (const row of original) {
    const { id, prevHash: _prev, hash: _hash, keyId: _keyId, ...rest } = row
    const hash = auditHash(previous, rest)
    await database.db.update(auditLog).set({ keyId: null, prevHash: previous, hash }).where(eq(auditLog.id, id))
    previous = hash
  }
  const strict = await vault.verifyAudit()
  assert.equal(strict.brokenAt, original[0].id); assert.match(strict.reason ?? '', /unsigned/)
  assert.equal((await new Vault(database.db, [key], key, { allowUnsignedAudit: true }).verifyAudit()).brokenAt, null, 'a pre-keyed log still verifies when allowed')
  for (const row of original) await database.db.update(auditLog).set({ keyId: row.keyId, prevHash: row.prevHash, hash: row.hash }).where(eq(auditLog.id, row.id))
  assert.equal((await vault.verifyAudit()).brokenAt, null)
})

// Runs last: it moves everything to a new master key.
test('rewrap moves values and the audit log to a new master key, so the old one can be retired', async () => {
  const before = (await vault.accessVersion(admin, { tenant: T, path: P, purpose: 'check before rewrap' })).value
  const next = masterKey(randomBytes(32))
  const rotating = new Vault(database.db, [next, key], next, { destroyDelayDays: 30 })
  const result = await rotating.rewrapAll()
  assert.ok(result.versions > 0 && result.auditEntries > 20)
  const retired = new Vault(database.db, [next], next, { destroyDelayDays: 30 })
  const audit = await retired.verifyAudit()
  assert.equal(audit.brokenAt, null); assert.equal(audit.unsigned, 0)
  assert.equal((await retired.accessVersion(admin, { tenant: T, path: P, purpose: 'check after rewrap' })).value, before)
  // Values from before path binding are re-sealed in the current format.
  assert.equal((await retired.accessVersion(admin, { tenant: T, path: 'deployer/legacy/production/OLD', purpose: 'check after rewrap' })).value, 'legacy-value')
  assert.equal((await database.db.execute(sql`select count(*)::int as n from secret_versions where ciphertext like 'v1.%'`)).rows[0].n, 0)
  // A broken chain is refused rather than re-signed.
  await database.db.execute(sql`update audit_log set purpose = 'edited' where id = 5`)
  await assert.rejects(new Vault(database.db, [next], next).rewrapAll(), /broken at entry 5/)
})

test('a write with expectedLatest is refused once someone added a newer version', async () => {
  const path = 'deployer/refund-app/production/token'
  await vault.ensureSecret(admin, { tenant: T, path, type: 'api_key' })
  const first = await vault.addVersion(deployer, { tenant: T, path, value: 'manager-value-one', purpose: 'copy', expectedLatest: 0 })
  assert.equal(first.version, 1, 'expectedLatest 0 writes to a secret with no versions')
  // Someone adds a version after the copy read version 1.
  await vault.addVersion(admin, { tenant: T, path, value: 'person-added-value', purpose: 'manual' })
  assert.equal(await code(vault.addVersion(deployer, { tenant: T, path, value: 'manager-value-two', purpose: 'copy', expectedLatest: 1 })), '409:version_conflict')
  assert.equal((await vault.accessVersion(deployer, { tenant: T, path, purpose: 'check' })).value, 'person-added-value', "the person's value stays latest")
  assert.equal((await vault.addVersion(deployer, { tenant: T, path, value: 'manager-value-two', purpose: 'copy', expectedLatest: 2 })).version, 3)
  assert.equal(await code(vault.addVersion(deployer, { tenant: T, path, value: 'x'.repeat(20), purpose: 'copy', expectedLatest: -1 })), '400:invalid')
})
