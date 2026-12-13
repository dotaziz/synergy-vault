import { randomBytes, randomInt, randomUUID } from 'node:crypto'
import { isIP } from 'node:net'
import { and, asc, count, desc, eq, gt, gte, inArray, isNull, like, lt, lte, max, ne, or, sql, type SQL } from 'drizzle-orm'
import type { AnyPgColumn } from 'drizzle-orm/pg-core'
import { auditHash, decryptValue, deriveKey, encryptValue, generateValue, loginCodeHash, newApiKey, parseApiKey, rewrap, sameHash, sealFormat, sha256, type MasterKey, type Sealed } from './crypto'
import type { Db, Store, Tx } from './db'
import {
  allows, ancestors, bad, canMove, email as parseEmail, escapeLike, LOGIN_MAX_ATTEMPTS, LOGIN_MAX_REQUESTS, LOGIN_TTL_MS, LOGIN_WINDOW_MS, conflict, DEFAULT_DESTROY_DELAY_DAYS, denied, generatePolicy, labels as parseLabels, missing, owner as parseOwner,
  pathPrefix, PENDING_TTL_MS, projectDescription, PROVISION_LIMIT, provisionSpec, projectTitle, purpose as parsePurpose, role as parseRole, rotationDays as parseRotation, secretPath, secretType,
  secretValue, tenantName, underPrefix, VaultError, type Action, type Grant, type VersionState,
} from './policy'
import { auditLog, folders, grants, loginChallenges, principals, secretAliases, secrets, secretVersions, tenants, type SecretRow, type VersionRow } from './schema'

export interface Principal { id: string; name: string; kind: 'staff' | 'application'; grants: Grant[] }
export interface Caller {
  principal: Principal
  ip: string
  /** The key used was one a rotation has replaced, still valid only for its overlap period. */
  viaPreviousKey?: boolean
}
export interface VaultOptions {
  destroyDelayDays?: number
  /**
   * Accept audit entries hashed without a key. Only databases from before keyed hashing have them;
   * set it once to run `rewrap`, which signs them. Off by default, because someone with database
   * access could otherwise strip every signature and rebuild the chain with plain hashes.
   */
  allowUnsignedAudit?: boolean
}

interface AuditMeta { action: string; tenant?: string | null; path?: string | null; purpose?: string | null; detail?: string | null }

const SYSTEM = 'system'
const AUDIT_LOCK = 7426002

/** Audit writes that fail must not break the request, but must never vanish silently either. */
function auditFailed(error: unknown) {
  console.error('[vault] AUDIT WRITE FAILED:', error instanceof Error ? error.message : error)
}

function ipAllowed(allowed: string[], ip: string) {
  if (allowed.length === 0) return true
  const address = ip.replace(/^::ffff:/, '')
  return allowed.some(rule => {
    const [base, bits] = rule.split('/')
    if (!bits) return base === address
    if (isIP(base) !== 4 || isIP(address) !== 4) return false
    const toInt = (value: string) => value.split('.').reduce((total, part) => (total << 8) + Number(part), 0) >>> 0
    const size = Number(bits)
    const mask = size === 0 ? 0 : (0xffffffff << (32 - size)) >>> 0
    return (toInt(base) & mask) === (toInt(address) & mask)
  })
}

/**
 * What a stored value is bound to. New values bind the project and path as well as the secret id and
 * version, so a row moved to another path in the database no longer decrypts; values sealed before
 * that ("v1") use the old context until `rewrap` re-seals them.
 */
function valueContext(secret: { id: string; tenant: string; path: string }, number: number, ciphertext?: string) {
  const base = `${secret.id}:${number}`
  return ciphertext && sealFormat(ciphertext) === 'v1' ? base : `${base}:${secret.tenant}/${secret.path}`
}

function sealedOf(version: VersionRow): Sealed | null {
  return version.ciphertext && version.wrappedKey && version.keyId ? { ciphertext: version.ciphertext, wrappedKey: version.wrappedKey, keyId: version.keyId } : null
}

function versionNumber(value: unknown) {
  if (!Number.isInteger(value) || (value as number) < 1) bad('version is a positive whole number')
  return value as number
}

export class Vault {
  private readonly destroyDelayDays: number
  /** HMAC keys for the audit chain, one per loaded master key, by master key id. */
  private readonly auditKeys: Map<string, Buffer>
  /** HMAC keys for sign-in codes, one per loaded master key; the active one is first. */
  private readonly loginKeys: Buffer[]
  private readonly allowUnsignedAudit: boolean

  constructor(private readonly db: Db, private readonly keys: MasterKey[], private readonly activeKey: MasterKey, options: VaultOptions = {}) {
    if (!keys.some(key => key.id === activeKey.id)) throw new Error('The active master key must be among the loaded keys')
    this.destroyDelayDays = options.destroyDelayDays ?? DEFAULT_DESTROY_DELAY_DAYS
    this.allowUnsignedAudit = options.allowUnsignedAudit ?? false
    this.auditKeys = new Map(keys.map(key => [key.id, deriveKey(key, 'audit:v1')]))
    this.loginKeys = [activeKey, ...keys.filter(key => key.id !== activeKey.id)].map(key => deriveKey(key, 'login-code:v1'))
  }

  private decrypt(secret: { id: string; tenant: string; path: string }, number: number, sealed: Sealed) {
    return decryptValue(this.keys, sealed, valueContext(secret, number, sealed.ciphertext))
  }

  /** After its expireAt no version of a secret is handed out, by any read path. */
  private guardExpired(secret: { tenant: string; path: string; expireAt: Date | null }) {
    if (secret.expireAt && secret.expireAt <= new Date()) conflict(`${secret.tenant}/${secret.path} expired on ${secret.expireAt.toISOString()}; its values can no longer be read`, 'secret_expired')
  }

  /** Applications never change client-owned secrets: not their values, states or aliases. */
  private guardClientOwned(caller: Caller, secret: SecretRow) {
    if (secret.owner === 'client' && caller.principal.kind === 'application') denied('Applications may not change client-owned secrets')
  }

  // Audit ----------------------------------------------------------------------------------------

  private async appendAudit(tx: Tx, entry: { principal: string; ip: string | null; version?: number | null; result: 'ok' | 'denied' | 'error'; detail?: string | null } & AuditMeta) {
    await tx.execute(sql`select pg_advisory_xact_lock(${AUDIT_LOCK})`)
    const [last] = await tx.select({ hash: auditLog.hash }).from(auditLog).orderBy(desc(auditLog.id)).limit(1)
    const previous = last?.hash ?? 'genesis'
    const row = {
      at: new Date().toISOString(), principalId: entry.principal, tenant: entry.tenant ?? null, path: entry.path ?? null, version: entry.version ?? null,
      action: entry.action, result: entry.result, purpose: entry.purpose ?? null, detail: entry.detail ?? null, sourceIp: entry.ip, keyId: this.activeKey.id,
    }
    await tx.insert(auditLog).values({ ...row, prevHash: previous, hash: auditHash(previous, row, this.auditKeys.get(this.activeKey.id)) })
  }

  /** Runs an operation in one transaction and audits it; a failure is audited in its own transaction. */
  private async run<T extends object>(caller: Caller | null, meta: AuditMeta, work: (tx: Tx) => Promise<T>): Promise<T> {
    const base = { principal: caller?.principal.id ?? SYSTEM, ip: caller?.ip ?? null, ...meta }
    try {
      return await this.db.transaction(async tx => {
        const result = await work(tx)
        const version = (result as { version?: unknown }).version
        await this.appendAudit(tx, { ...base, version: typeof version === 'number' ? version : null, result: 'ok' })
        return result
      })
    } catch (error) {
      const result = error instanceof VaultError && (error.status === 403 || error.status === 404) ? 'denied' : 'error'
      const detail = error instanceof Error ? error.message.slice(0, 300) : 'failed'
      await this.db.transaction(tx => this.appendAudit(tx, { ...base, result, detail })).catch(auditFailed)
      throw error
    }
  }

  private require(caller: Caller, action: Action, tenant: string, path: string) {
    // A caller with no grant on the path gets "not found", so secret names are not disclosed.
    if (action !== 'list' && !allows(caller.principal.grants, 'list', tenant, path) && !allows(caller.principal.grants, action, tenant, path)) missing('Secret not found')
    if (!allows(caller.principal.grants, action, tenant, path)) denied(`This caller may not ${action} ${tenant}/${path}`)
  }

  /** Audits and throws the refusal `require` gives, for a check that has to happen before `run`. */
  private async refuse(caller: Caller, meta: AuditMeta, action: Action, tenant: string, path: string): Promise<never> {
    await this.run(caller, meta, async () => { this.require(caller, action, tenant, path); return {} })
    throw new Error(`Expected ${action} on ${tenant}/${path} to be refused`)
  }

  /**
   * SQL limiting `column` to the paths the caller may `action` in a tenant, so limits apply after
   * access is checked: undefined when the whole tenant is allowed, null when nothing is.
   */
  private pathScope(caller: Caller, action: Action, tenant: string, column: AnyPgColumn): SQL | undefined | null {
    const prefixes = caller.principal.grants.filter(grant => allows([grant], action, tenant, grant.prefix)).map(grant => grant.prefix)
    if (prefixes.includes('')) return undefined
    if (!prefixes.length) return null
    return or(...prefixes.map(prefix => or(eq(column, prefix), like(column, `${escapeLike(prefix)}/%`)))) as SQL
  }

  private requireGlobalAdmin(caller: Caller | null, message: string) {
    if (caller && !allows(caller.principal.grants, 'administer', '*', '')) denied(message)
  }

  // Authentication -------------------------------------------------------------------------------

  async authenticate(apiKey: string | undefined, ip: string): Promise<Caller> {
    const parsed = apiKey ? parseApiKey(apiKey) : null
    const unauthenticated = () => new VaultError('A valid API key is required', 401, 'unauthenticated')
    if (!parsed) throw unauthenticated()
    const [row] = await this.db.select().from(principals).where(eq(principals.id, parsed.id))
    const hash = sha256(parsed.secret)
    const current = !!row && sameHash(row.keyHash, hash)
    const previous = !!row?.previousKeyHash && !!row.previousKeyExpiresAt && row.previousKeyExpiresAt > new Date() && sameHash(row.previousKeyHash, hash)
    if (!row) throw unauthenticated()
    // Refusals for a real principal are audited (never the key itself). Unknown ids are not, so random
    // keys cannot be used to flood the audit log.
    const refuse = async (error: VaultError, reason: string): Promise<never> => {
      await this.auditEvent({ principal: row.id, ip, action: 'principal.authenticate', result: 'denied', detail: reason })
      throw error
    }
    if (!(current || previous)) return refuse(unauthenticated(), 'wrong or expired API key')
    // Only applications use keys. Staff sign in by email, so a staff key (if one exists) opens nothing.
    if (row.status !== 'active' || row.kind !== 'application') return refuse(unauthenticated(), row.status !== 'active' ? 'principal is disabled' : 'staff principals have no API key')
    if (row.allowedIps.length && ip === 'unknown') return refuse(new VaultError('This key is limited to certain addresses, but the vault cannot see the caller\'s address. Run it behind the proxy with VAULT_TRUST_PROXY=true.', 401, 'ip_not_allowed'), 'address unknown for an address-limited key')
    if (!ipAllowed(row.allowedIps, ip)) return refuse(new VaultError('This API key may not be used from this address', 401, 'ip_not_allowed'), `address ${ip} is not allowed`)
    const rows = await this.db.select().from(grants).where(eq(grants.principalId, row.id))
    await this.db.update(principals).set({ lastUsedAt: new Date() }).where(eq(principals.id, row.id))
    return { principal: { id: row.id, name: row.name, kind: row.kind, grants: rows.map(grant => ({ tenant: grant.tenant, prefix: grant.pathPrefix, role: grant.role })) }, ip, viaPreviousKey: !current }
  }

  // Staff sign-in by email ---------------------------------------------------------------------

  private async auditEvent(entry: Parameters<Vault['appendAudit']>[1]) {
    await this.db.transaction(tx => this.appendAudit(tx, entry)).catch(auditFailed)
  }

  /**
   * The signed-in staff member for a session: must still exist, be staff and be active. `issuedAt` is
   * when the session cookie was made; sessions from before the person last signed out are refused.
   */
  async authenticateSession(principalId: string | undefined, ip: string, issuedAt?: number): Promise<Caller> {
    const unauthenticated = () => new VaultError('Sign in to continue', 401, 'unauthenticated')
    if (!principalId) throw unauthenticated()
    const [row] = await this.db.select().from(principals).where(eq(principals.id, principalId))
    if (!row || row.kind !== 'staff' || row.status !== 'active') throw unauthenticated()
    if (issuedAt !== undefined && row.sessionsRevokedAt && issuedAt <= row.sessionsRevokedAt.getTime()) throw unauthenticated()
    // Staff limited to certain addresses are held to them on every request, as keys are.
    if (row.allowedIps.length && (ip === 'unknown' || !ipAllowed(row.allowedIps, ip))) {
      throw new VaultError(ip === 'unknown' ? 'Your account is limited to certain addresses, but the vault cannot see yours. Run it behind the proxy with VAULT_TRUST_PROXY=true.' : 'Your account may not be used from this address', 401, 'ip_not_allowed')
    }
    const rows = await this.db.select().from(grants).where(eq(grants.principalId, row.id))
    await this.db.update(principals).set({ lastUsedAt: new Date() }).where(eq(principals.id, row.id))
    return { principal: { id: row.id, name: row.name, kind: row.kind, grants: rows.map(grant => ({ tenant: grant.tenant, prefix: grant.pathPrefix, role: grant.role })) }, ip }
  }

  /** Signs a staff member out everywhere: every session issued until now stops working. */
  async revokeSessions(principalId: string, ip: string) {
    await this.db.update(principals).set({ sessionsRevokedAt: new Date() }).where(eq(principals.id, principalId))
    await this.auditEvent({ principal: principalId, ip, action: 'session.sign-out', result: 'ok' })
  }

  /**
   * Starts a sign-in: returns a one-time link token and 6-digit code to email to the person, or null
   * when the address has no active staff account or has asked too often. Callers must answer the same
   * way in both cases, so the response never reveals who has access.
   */
  async startLogin(input: { email: unknown }, ip: string) {
    const address = parseEmail(input.email)
    const [row] = await this.db.select().from(principals).where(eq(principals.email, address))
    if (!row || row.kind !== 'staff' || row.status !== 'active') {
      await this.auditEvent({ principal: row?.id ?? SYSTEM, ip, action: 'session.request', result: 'denied', detail: `no active staff account for ${address}` })
      return null
    }
    const id = randomUUID()
    const token = randomBytes(32).toString('base64url')
    const code = String(randomInt(0, 1_000_000)).padStart(6, '0')
    const expiresAt = new Date(Date.now() + LOGIN_TTL_MS)
    // Count and insert under a lock on the person, so requests sent at once cannot all pass the limit.
    const issued = await this.db.transaction(async tx => {
      await tx.select({ id: principals.id }).from(principals).where(eq(principals.id, row.id)).for('update')
      const [recent] = await tx.select({ total: count() }).from(loginChallenges)
        .where(and(eq(loginChallenges.principalId, row.id), gte(loginChallenges.createdAt, new Date(Date.now() - LOGIN_WINDOW_MS))))
      if (recent.total >= LOGIN_MAX_REQUESTS) return false
      await tx.insert(loginChallenges).values({ id, principalId: row.id, tokenHash: sha256(token), codeHash: loginCodeHash(this.loginKeys[0], id, code), expiresAt, requestIp: ip })
      return true
    })
    if (!issued) {
      await this.auditEvent({ principal: row.id, ip, action: 'session.request', result: 'denied', detail: 'too many sign-in requests' })
      return null
    }
    await this.auditEvent({ principal: row.id, ip, action: 'session.request', result: 'ok' })
    return { principal: { id: row.id, name: row.name, email: address }, token, code, expiresAt }
  }

  /** Completes a sign-in with the emailed link token, or with the email address and code. Each works once. */
  async completeLogin(input: { token?: unknown; email?: unknown; code?: unknown }, ip: string): Promise<Caller> {
    const refused = () => new VaultError('That link or code is not valid or has expired. Request a new one.', 401, 'invalid_code')
    const now = new Date()
    const usable = and(isNull(loginChallenges.usedAt), gt(loginChallenges.expiresAt, now))
    let challenge: typeof loginChallenges.$inferSelect | undefined
    const method = typeof input.token === 'string' ? 'link' : 'code'
    if (method === 'link') {
      ;[challenge] = await this.db.select().from(loginChallenges).where(and(eq(loginChallenges.tokenHash, sha256(input.token as string)), usable))
    } else {
      const address = parseEmail(input.email)
      const code = typeof input.code === 'string' ? input.code.replace(/\s/g, '') : ''
      const [row] = await this.db.select({ id: principals.id }).from(principals).where(eq(principals.email, address))
      const [latest] = row ? await this.db.select().from(loginChallenges).where(and(eq(loginChallenges.principalId, row.id), usable)).orderBy(desc(loginChallenges.createdAt)).limit(1) : []
      if (latest) {
        // Count the try before checking it, in one statement, so guesses sent in parallel cannot all
        // read the same count: at most LOGIN_MAX_ATTEMPTS guesses are ever compared.
        const [counted] = await this.db.update(loginChallenges).set({ attempts: sql`${loginChallenges.attempts} + 1` })
          .where(and(eq(loginChallenges.id, latest.id), isNull(loginChallenges.usedAt), lt(loginChallenges.attempts, LOGIN_MAX_ATTEMPTS)))
          .returning({ attempts: loginChallenges.attempts })
        // Any loaded master key: a code sent just before a key rotation still works for its 10 minutes.
        if (counted && /^\d{6}$/.test(code) && this.loginKeys.some(key => sameHash(latest.codeHash, loginCodeHash(key, latest.id, code)))) challenge = latest
        else if (counted && counted.attempts >= LOGIN_MAX_ATTEMPTS) {
          // The last allowed try was wrong: spend the challenge.
          await this.db.update(loginChallenges).set({ usedAt: now }).where(eq(loginChallenges.id, latest.id))
        }
      }
      if (!challenge) {
        await this.auditEvent({ principal: row?.id ?? SYSTEM, ip, action: 'session.sign-in', result: 'denied', detail: `wrong or expired code for ${address}` })
        throw refused()
      }
    }
    if (!challenge) {
      await this.auditEvent({ principal: SYSTEM, ip, action: 'session.sign-in', result: 'denied', detail: 'unknown, used or expired link' })
      throw refused()
    }
    // Spend it exactly once, even if the link and code are used at the same moment.
    const spent = await this.db.update(loginChallenges).set({ usedAt: now }).where(and(eq(loginChallenges.id, challenge.id), isNull(loginChallenges.usedAt))).returning({ id: loginChallenges.id })
    if (!spent.length) throw refused()
    const caller = await this.authenticateSession(challenge.principalId, ip).catch(async error => {
      await this.auditEvent({ principal: challenge!.principalId, ip, action: 'session.sign-in', result: 'denied', detail: 'account disabled' })
      throw error
    })
    await this.auditEvent({ principal: caller.principal.id, ip, action: 'session.sign-in', result: 'ok', detail: `by ${method}` })
    return caller
  }

  // Tenants, principals and grants ---------------------------------------------------------------

  /** Projects the caller holds any grant on; a "*" grant sees them all. Counts cover only what the caller may list. */
  async listTenants(caller: Caller) {
    const rows = await this.db.select().from(tenants).orderBy(asc(tenants.name))
    const global = caller.principal.grants.some(grant => grant.tenant === '*')
    const visible = rows.filter(row => global || caller.principal.grants.some(grant => grant.tenant === row.name))
    const hasValue = sql<boolean>`exists (select 1 from ${secretVersions} where ${secretVersions.secretId} = ${secrets.id} and ${secretVersions.state} in ('enabled', 'pending'))`
    const paths = visible.length ? await this.db.select({ tenant: secrets.tenant, path: secrets.path, updatedAt: secrets.updatedAt, hasValue }).from(secrets)
      .where(inArray(secrets.tenant, visible.map(row => row.name))) : []
    return visible.map(row => {
      const mine = paths.filter(item => item.tenant === row.name && allows(caller.principal.grants, 'list', row.name, item.path))
      const updatedAt = mine.reduce<Date | null>((latest, item) => !latest || item.updatedAt > latest ? item.updatedAt : latest, null)
      return { name: row.name, kind: row.kind, title: row.title, description: row.description, createdAt: row.createdAt, secretCount: mine.length, needsValue: mine.filter(item => !item.hasValue).length, updatedAt: updatedAt ?? row.createdAt }
    })
  }

  // Folders ------------------------------------------------------------------------------------------

  /** Whether the caller may see a folder: a grant covers it, or a grant sits somewhere beneath it. */
  private canSeeFolder(caller: Caller, tenant: string, path: string) {
    return allows(caller.principal.grants, 'list', tenant, path)
      || caller.principal.grants.some(grant => (grant.tenant === '*' || grant.tenant === tenant) && underPrefix(grant.prefix, path))
  }

  private async ensureFolders(tx: Tx, caller: Caller, tenant: string, paths: string[]) {
    if (!paths.length) return
    const clash = await tx.select({ path: secrets.path }).from(secrets).where(and(eq(secrets.tenant, tenant), inArray(secrets.path, paths))).limit(1)
    if (clash.length) conflict(`${clash[0].path} is a secret, so it cannot also be a folder`, 'exists')
    await tx.insert(folders).values(paths.map(path => ({ tenant, path, createdBy: caller.principal.id }))).onConflictDoNothing()
  }

  async createFolder(caller: Caller, input: { tenant: unknown; path: unknown }) {
    const tenant = tenantName(input.tenant), path = secretPath(input.path)
    return this.run(caller, { action: 'folder.create', tenant, path }, async tx => {
      this.require(caller, 'create', tenant, path)
      if (!(await tx.select({ name: tenants.name }).from(tenants).where(eq(tenants.name, tenant))).length) missing(`Project ${tenant} not found`)
      if ((await tx.select({ path: folders.path }).from(folders).where(and(eq(folders.tenant, tenant), eq(folders.path, path)))).length) conflict(`The folder ${path} already exists`, 'exists')
      await this.ensureFolders(tx, caller, tenant, [...ancestors(path), path])
      return { tenant, path }
    })
  }

  /** Removes an empty folder and its empty subfolders. Folders that still hold secrets are refused. */
  async deleteFolder(caller: Caller, input: { tenant: unknown; path: unknown }) {
    const tenant = tenantName(input.tenant), path = secretPath(input.path)
    const escaped = escapeLike(path)
    return this.run(caller, { action: 'folder.delete', tenant, path }, async tx => {
      this.require(caller, 'create', tenant, path)
      const inside = await tx.select({ path: secrets.path }).from(secrets).where(and(eq(secrets.tenant, tenant), like(secrets.path, `${escaped}/%`))).limit(1)
      if (inside.length) conflict('Move or delete the secrets in this folder first', 'not_empty')
      const removed = await tx.delete(folders).where(and(eq(folders.tenant, tenant), or(eq(folders.path, path), like(folders.path, `${escaped}/%`)))).returning({ path: folders.path })
      if (!removed.length) missing('Folder not found')
      return { tenant, path, removed: removed.length }
    })
  }

  /** Every folder the caller may see in a project, explicit or implied by a secret's path. */
  async listFolders(caller: Caller, input: { tenant: unknown }) {
    const tenant = tenantName(input.tenant)
    const explicit = await this.db.select({ path: folders.path }).from(folders).where(eq(folders.tenant, tenant))
    const implied = (await this.db.select({ path: secrets.path }).from(secrets).where(eq(secrets.tenant, tenant))).flatMap(row => ancestors(row.path))
    return [...new Set([...explicit.map(row => row.path), ...implied])].filter(path => this.canSeeFolder(caller, tenant, path)).sort()
  }

  /** Every principal with its grants. Global administrators only; key hashes are never returned. */
  async listPrincipals(caller: Caller) {
    this.requireGlobalAdmin(caller, 'Only global administrators list principals')
    const rows = await this.db.select().from(principals).orderBy(asc(principals.name))
    const all = await this.db.select().from(grants)
    return rows.map(row => ({
      id: row.id, name: row.name, kind: row.kind, email: row.email, status: row.status, allowedIps: row.allowedIps, createdAt: row.createdAt, lastUsedAt: row.lastUsedAt,
      grants: all.filter(grant => grant.principalId === row.id).map(grant => ({ tenant: grant.tenant, prefix: grant.pathPrefix, role: grant.role })),
    }))
  }

  /** Creates a project (stored as a tenant). Global administrators only. */
  async createTenant(caller: Caller | null, input: { name: unknown; kind?: unknown; title?: unknown; description?: unknown }) {
    const name = tenantName(input.name)
    const kind = input.kind === undefined ? 'client' : input.kind === 'internal' || input.kind === 'client' ? input.kind : bad('Project kind is internal or client')
    const title = projectTitle(input.title), description = projectDescription(input.description)
    return this.run(caller, { action: 'tenant.create', tenant: name }, async tx => {
      this.requireGlobalAdmin(caller, 'Only global administrators create projects')
      const inserted = await tx.insert(tenants).values({ name, kind, title, description, createdBy: caller?.principal.id ?? SYSTEM }).onConflictDoNothing().returning()
      if (!inserted.length) conflict(`A project with the id ${name} already exists`, 'exists')
      return { name, kind, title, description }
    })
  }

  /**
   * Creates a principal. Applications get their API key, returned once. Staff sign in by email and get
   * no key: the stored hash is of a random value nobody sees. `caller` null means bootstrap from the CLI.
   */
  async createPrincipal(caller: Caller | null, input: { name: unknown; kind: unknown; email?: unknown; allowedIps?: unknown }) {
    const name = typeof input.name === 'string' && /^[A-Za-z0-9][A-Za-z0-9 ._-]{1,79}$/.test(input.name.trim()) ? input.name.trim() : bad('Principal names are 2 to 80 letters, digits, spaces, ".", "_" and "-"')
    const kind = input.kind === 'staff' || input.kind === 'application' ? input.kind : bad('Kind is staff or application')
    const allowedIps = input.allowedIps === undefined ? [] : this.parseIps(input.allowedIps)
    const address = input.email === undefined || input.email === null || input.email === '' ? null : parseEmail(input.email)
    if (address && kind !== 'staff') bad('Only staff sign in by email')
    const key = newApiKey()
    return this.run(caller, { action: 'principal.create', detail: `principal ${key.id} (${name}, ${kind})` }, async tx => {
      this.requireGlobalAdmin(caller, 'Only global administrators create principals')
      if (address && (await tx.select({ id: principals.id }).from(principals).where(eq(principals.email, address))).length) conflict(`${address} is already used by someone else`, 'exists')
      const inserted = await tx.insert(principals).values({ id: key.id, kind, name, email: address, keyHash: key.hash, allowedIps, createdBy: caller?.principal.id ?? SYSTEM }).onConflictDoNothing().returning({ id: principals.id })
      if (!inserted.length) conflict(`A principal named ${name} already exists`, 'exists')
      return { id: key.id, name, kind, email: address, ...(kind === 'application' ? { apiKey: key.key } : {}) }
    })
  }

  private parseIps(value: unknown) {
    const valid = Array.isArray(value) && value.length <= 32 && value.every(item => {
      if (typeof item !== 'string') return false
      const [base, bits] = item.split('/')
      return bits === undefined ? isIP(base) !== 0 : isIP(base) === 4 && /^\d{1,2}$/.test(bits) && Number(bits) <= 32
    })
    return valid ? value as string[] : bad('allowedIps is a list of IP addresses or IPv4 CIDR ranges')
  }

  /** Issues an application a new key; the old one keeps working for `overlapHours` so it can switch without downtime. */
  async rotatePrincipalKey(caller: Caller | null, input: { principalId: unknown; overlapHours?: unknown }) {
    const id = typeof input.principalId === 'string' ? input.principalId : bad('principalId is required')
    const overlap = input.overlapHours === undefined ? 24 : Number.isInteger(input.overlapHours) && (input.overlapHours as number) >= 0 && (input.overlapHours as number) <= 720 ? input.overlapHours as number : bad('overlapHours is 0 to 720')
    const key = newApiKey(id)
    return this.run(caller, { action: 'principal.rotate-key', detail: `principal ${id}, old key valid ${overlap} hours` }, async tx => {
      if (caller?.principal.id !== id) this.requireGlobalAdmin(caller, "Only global administrators rotate other principals' keys")
      // A replaced key only keeps an application running until it switches over. Letting it rotate
      // would let whoever leaked it mint a fresh key and cut off the replacement.
      else if (caller.viaPreviousKey) denied('A key that has been replaced cannot rotate keys. Use the current key.')
      const [row] = await tx.select({ kind: principals.kind }).from(principals).where(eq(principals.id, id))
      if (!row) missing('Principal not found')
      if (row.kind !== 'application') bad('Staff sign in by email and have no API key', 'not_application')
      await tx.update(principals)
        .set({ previousKeyHash: principals.keyHash, previousKeyExpiresAt: new Date(Date.now() + overlap * 3_600_000), keyHash: key.hash })
        .where(eq(principals.id, id))
      return { id, apiKey: key.key, previousKeyValidHours: overlap }
    })
  }

  /** Sets the email a staff member signs in with. */
  async setPrincipalEmail(caller: Caller | null, input: { principalId: unknown; email: unknown }) {
    const id = typeof input.principalId === 'string' ? input.principalId : bad('principalId is required')
    const address = parseEmail(input.email)
    return this.run(caller, { action: 'principal.set-email', detail: `principal ${id}` }, async tx => {
      this.requireGlobalAdmin(caller, 'Only global administrators change sign-in emails')
      const [row] = await tx.select({ kind: principals.kind }).from(principals).where(eq(principals.id, id))
      if (!row) missing('Principal not found')
      if (row.kind !== 'staff') bad('Only staff sign in by email')
      const taken = await tx.select({ id: principals.id }).from(principals).where(and(eq(principals.email, address), sql`${principals.id} <> ${id}`))
      if (taken.length) conflict(`${address} is already used by someone else`, 'exists')
      await tx.update(principals).set({ email: address }).where(eq(principals.id, id))
      // A new address cancels sign-in links already sent to the old one.
      await tx.update(loginChallenges).set({ usedAt: new Date() }).where(and(eq(loginChallenges.principalId, id), isNull(loginChallenges.usedAt)))
      return { id, email: address }
    })
  }

  async setPrincipalStatus(caller: Caller | null, input: { principalId: unknown; status: unknown }) {
    const id = typeof input.principalId === 'string' ? input.principalId : bad('principalId is required')
    const status = input.status === 'active' || input.status === 'disabled' ? input.status : bad('Status is active or disabled')
    return this.run(caller, { action: status === 'active' ? 'principal.enable' : 'principal.disable', detail: `principal ${id}` }, async tx => {
      this.requireGlobalAdmin(caller, 'Only global administrators change principals')
      if (caller?.principal.id === id && status === 'disabled') conflict('A principal cannot disable itself')
      const updated = await tx.update(principals).set({ status }).where(eq(principals.id, id)).returning({ id: principals.id })
      if (!updated.length) missing('Principal not found')
      return { id, status }
    })
  }

  async setGrant(caller: Caller | null, input: { principalId: unknown; tenant: unknown; prefix?: unknown; role: unknown }, revoke = false) {
    const principalId = typeof input.principalId === 'string' ? input.principalId : bad('principalId is required')
    const tenant = input.tenant === '*' ? '*' : tenantName(input.tenant)
    const prefix = pathPrefix(input.prefix)
    const role = parseRole(input.role)
    return this.run(caller, { action: revoke ? 'grant.revoke' : 'grant.add', tenant, path: prefix || null, detail: `principal ${principalId}, role ${role}` }, async tx => {
      // Tenant administrators manage grants inside their tenant; only global administrators grant "*".
      if (caller && !allows(caller.principal.grants, 'administer', tenant, prefix)) denied('You may not manage access here')
      if (tenant !== '*' && !(await tx.select({ name: tenants.name }).from(tenants).where(eq(tenants.name, tenant))).length) missing(`Project ${tenant} not found`)
      const match = and(eq(grants.principalId, principalId), eq(grants.tenant, tenant), eq(grants.pathPrefix, prefix), eq(grants.role, role))
      if (revoke) {
        if (!(await tx.delete(grants).where(match).returning()).length) missing('Grant not found')
      } else {
        if (!(await tx.select({ id: principals.id }).from(principals).where(eq(principals.id, principalId))).length) missing('Principal not found')
        await tx.insert(grants).values({ principalId, tenant, pathPrefix: prefix, role, createdBy: caller?.principal.id ?? SYSTEM }).onConflictDoNothing()
      }
      return { principalId, tenant, prefix, role }
    })
  }

  // Secrets ----------------------------------------------------------------------------------------

  private async findSecret(store: Store, tenant: string, path: string, lock = false) {
    const query = store.select().from(secrets).where(and(eq(secrets.tenant, tenant), eq(secrets.path, path)))
    const [secret] = lock ? await query.for('update') : await query
    return secret ?? missing('Secret not found')
  }

  private checkEtag(secret: SecretRow, etag: unknown) {
    if (typeof etag !== 'string') bad('etag is required for this change', 'etag_required')
    if (etag !== secret.etag) conflict('The secret changed since you read it; read it again and retry', 'stale_etag')
  }

  /** New etag after any change; `rotated` also restarts the rotation clock. */
  private async touch(tx: Tx, secret: SecretRow, rotated = false) {
    const nextRotationAt = rotated && secret.rotationDays ? new Date(Date.now() + secret.rotationDays * 86_400_000) : undefined
    const [row] = await tx.update(secrets)
      .set({ etag: sql`gen_random_uuid()`, updatedAt: new Date(), ...(nextRotationAt ? { nextRotationAt } : {}) })
      .where(eq(secrets.id, secret.id)).returning({ etag: secrets.etag })
    return row.etag
  }

  private async findVersion(tx: Tx, secret: SecretRow, number: number) {
    const [version] = await tx.select().from(secretVersions).where(and(eq(secretVersions.secretId, secret.id), eq(secretVersions.number, number))).for('update')
    return version ?? missing(`Version ${number} not found`)
  }

  private async nextNumber(tx: Tx, secretId: string) {
    const [row] = await tx.select({ top: max(secretVersions.number) }).from(secretVersions).where(eq(secretVersions.secretId, secretId))
    return (row?.top ?? 0) + 1
  }

  private async latestEnabled(store: Store, secretId: string) {
    const [row] = await store.select().from(secretVersions)
      .where(and(eq(secretVersions.secretId, secretId), eq(secretVersions.state, 'enabled'))).orderBy(desc(secretVersions.number)).limit(1)
    return row ?? null
  }

  private async setState(tx: Tx, secret: SecretRow, version: VersionRow, to: VersionState) {
    if (!canMove(version.state, to)) conflict(`A ${version.state} version cannot become ${to}`, 'invalid_state')
    const destroyed = to === 'destroyed'
    await tx.update(secretVersions)
      .set({ state: to, stateChangedAt: new Date(), pendingExpiresAt: null, destroyAfter: null, ...(destroyed ? { ciphertext: null, wrappedKey: null } : {}) })
      .where(and(eq(secretVersions.secretId, secret.id), eq(secretVersions.number, version.number)))
  }

  private async storeVersion(tx: Tx, caller: Caller, secret: SecretRow, value: string, why: string | null, state: 'enabled' | 'pending') {
    const number = await this.nextNumber(tx, secret.id)
    const sealed = encryptValue(this.activeKey, value, valueContext(secret, number))
    const pendingExpiresAt = state === 'pending' ? new Date(Date.now() + PENDING_TTL_MS) : null
    await tx.insert(secretVersions).values({
      secretId: secret.id, number, state, ciphertext: sealed.ciphertext, wrappedKey: sealed.wrappedKey, keyId: sealed.keyId,
      createdBy: caller.principal.id, purpose: why ?? '', pendingExpiresAt,
    })
    return { number, pendingExpiresAt }
  }

  /** Display names for principal ids; unknown ids (and "system") map to themselves. */
  private async namesFor(store: Store, ids: string[]) {
    const unique = [...new Set(ids)].filter(id => id !== SYSTEM)
    const rows = unique.length ? await store.select({ id: principals.id, name: principals.name }).from(principals).where(inArray(principals.id, unique)) : []
    return Object.fromEntries(rows.map(row => [row.id, row.name])) as Record<string, string>
  }

  private describe(secret: SecretRow, versions: VersionRow[], aliases: { name: string; version: number }[], names: Record<string, string> = {}) {
    const latest = versions.filter(version => version.state === 'enabled').reduce((top, version) => Math.max(top, version.number), 0) || null
    return {
      tenant: secret.tenant, path: secret.path, type: secret.type, owner: secret.owner, labels: secret.labels, etag: secret.etag,
      rotationDays: secret.rotationDays, nextRotationAt: secret.nextRotationAt, expireAt: secret.expireAt,
      createdBy: secret.createdBy, createdAt: secret.createdAt, updatedAt: secret.updatedAt, latest, names,
      aliases: Object.fromEntries(aliases.map(alias => [alias.name, alias.version])),
      versions: versions.map(version => ({
        number: version.number, state: version.state, createdBy: version.createdBy, purpose: version.purpose, createdAt: version.createdAt,
        stateChangedAt: version.stateChangedAt, pendingExpiresAt: version.pendingExpiresAt, destroyAfter: version.destroyAfter,
      })),
    }
  }

  async createSecret(caller: Caller, input: { tenant: unknown; path: unknown; type: unknown; owner?: unknown; labels?: unknown; rotationDays?: unknown; expireAt?: unknown }) {
    const tenant = tenantName(input.tenant), path = secretPath(input.path), type = secretType(input.type)
    const owner = parseOwner(input.owner), labels = parseLabels(input.labels), rotationDays = parseRotation(input.rotationDays)
    const expireAt = input.expireAt === undefined || input.expireAt === null ? null : typeof input.expireAt === 'string' && !Number.isNaN(Date.parse(input.expireAt)) ? new Date(input.expireAt) : bad('expireAt is an ISO date')
    if (expireAt && expireAt <= new Date()) bad('expireAt must be in the future')
    if (owner === 'client' && rotationDays) bad('Client-owned secrets have no rotation')
    return this.run(caller, { action: 'secret.create', tenant, path }, async tx => {
      this.require(caller, 'create', tenant, path)
      if (!(await tx.select({ name: tenants.name }).from(tenants).where(eq(tenants.name, tenant))).length) missing(`Project ${tenant} not found`)
      if ((await tx.select({ path: folders.path }).from(folders).where(and(eq(folders.tenant, tenant), eq(folders.path, path)))).length) conflict(`${path} is a folder, so it cannot also be a secret`, 'exists')
      if (ancestors(path).length) await this.ensureFolders(tx, caller, tenant, ancestors(path))
      const [row] = await tx.insert(secrets).values({ tenant, path, type, owner, labels, rotationDays, expireAt, createdBy: caller.principal.id }).onConflictDoNothing().returning()
      if (!row) conflict(`${tenant}/${path} already exists`, 'exists')
      return this.describe(row, [], [])
    })
  }

  async getSecret(caller: Caller, input: { tenant: unknown; path: unknown }) {
    const tenant = tenantName(input.tenant), path = secretPath(input.path)
    return this.run(caller, { action: 'secret.get', tenant, path }, async tx => {
      this.require(caller, 'list', tenant, path)
      const secret = await this.findSecret(tx, tenant, path)
      const versions = await tx.select().from(secretVersions).where(eq(secretVersions.secretId, secret.id)).orderBy(asc(secretVersions.number))
      const aliases = await tx.select({ name: secretAliases.name, version: secretAliases.version }).from(secretAliases).where(eq(secretAliases.secretId, secret.id)).orderBy(asc(secretAliases.name))
      return this.describe(secret, versions, aliases, await this.namesFor(tx, [secret.createdBy, ...versions.map(version => version.createdBy)]))
    })
  }

  /** Names, types and states the caller may see. Values are never listed, and listing is not audited per secret. */
  async listSecrets(caller: Caller, input: { tenant: unknown; prefix?: unknown }) {
    const tenant = tenantName(input.tenant), prefix = pathPrefix(input.prefix)
    const scope = this.pathScope(caller, 'list', tenant, secrets.path)
    if (scope === null) return []
    const latest = sql<number | null>`(select max(${secretVersions.number}) from ${secretVersions} where ${secretVersions.secretId} = ${secrets.id} and ${secretVersions.state} = 'enabled')`
    const pending = sql<number>`(select count(*)::int from ${secretVersions} where ${secretVersions.secretId} = ${secrets.id} and ${secretVersions.state} = 'pending')`
    const rows = await this.db.select({ secret: secrets, latest, pending }).from(secrets)
      .where(and(eq(secrets.tenant, tenant), prefix ? or(eq(secrets.path, prefix), like(secrets.path, `${escapeLike(prefix)}/%`)) : undefined, scope))
      .orderBy(asc(secrets.path)).limit(1000)
    return rows.filter(row => allows(caller.principal.grants, 'list', tenant, row.secret.path)).map(({ secret, latest: top, pending: count }) => ({
      tenant: secret.tenant, path: secret.path, type: secret.type, owner: secret.owner, labels: secret.labels, latest: top, pending: count,
      nextRotationAt: secret.nextRotationAt, expireAt: secret.expireAt, updatedAt: secret.updatedAt,
    }))
  }

  /**
   * Creates the secret when it is missing; returns it either way with `created`. An existing secret
   * keeps its settings, but must be the same type, so a caller never writes into the wrong kind of secret.
   */
  async ensureSecret(caller: Caller, input: { tenant: unknown; path: unknown; type: unknown; owner?: unknown; labels?: unknown; rotationDays?: unknown }) {
    const tenant = tenantName(input.tenant), path = secretPath(input.path), type = secretType(input.type)
    // Refuse before looking anything up, so ensure cannot reveal which secrets exist or their types.
    if (!allows(caller.principal.grants, 'create', tenant, path)) return this.refuse(caller, { action: 'secret.ensure', tenant, path }, 'create', tenant, path)
    const [existing] = await this.db.select({ type: secrets.type }).from(secrets).where(and(eq(secrets.tenant, tenant), eq(secrets.path, path)))
    if (existing) {
      if (existing.type !== type) conflict(`${tenant}/${path} exists as a ${existing.type}, not a ${type}`, 'type_mismatch')
      return { created: false, ...(await this.getSecret(caller, { tenant, path })) }
    }
    try {
      return { created: true, ...(await this.createSecret(caller, input)) }
    } catch (error) {
      // Another caller created it between the check and the insert.
      if (error instanceof VaultError && error.code === 'exists') return { created: false, ...(await this.getSecret(caller, { tenant, path })) }
      throw error
    }
  }

  /**
   * Latest values of every secret under a folder that the caller may read, keyed by path relative to
   * the folder, e.g. for an app's environment. Secrets without an enabled version are left out.
   * Each value read is audited on its own.
   */
  async exportSecrets(caller: Caller, input: { tenant: unknown; prefix?: unknown; purpose: unknown; recursive?: unknown }) {
    const tenant = tenantName(input.tenant), prefix = pathPrefix(input.prefix), why = parsePurpose(input.purpose)
    const recursive = input.recursive !== false
    return this.run(caller, { action: 'secrets.export', tenant, path: prefix || null, purpose: why }, async tx => {
      if (prefix && !this.canSeeFolder(caller, tenant, prefix)) missing('Folder not found')
      const rows = await tx.select({ secret: secrets, version: secretVersions }).from(secrets)
        .innerJoin(secretVersions, and(eq(secretVersions.secretId, secrets.id), eq(secretVersions.state, 'enabled')))
        .where(and(eq(secrets.tenant, tenant), prefix ? like(secrets.path, `${escapeLike(prefix)}/%`) : undefined))
        .orderBy(asc(secrets.path), desc(secretVersions.number))
      const values: Record<string, string> = {}
      const versions: Record<string, number> = {}
      for (const { secret, version } of rows) {
        const relative = prefix ? secret.path.slice(prefix.length + 1) : secret.path
        // Own keys only: "in" would also match inherited names such as "constructor".
        if (Object.hasOwn(values, relative) || (!recursive && relative.includes('/'))) continue
        const sealed = sealedOf(version)
        // Expired secrets are left out, like ones the caller may not read.
        if (!allows(caller.principal.grants, 'access', tenant, secret.path) || !sealed || (secret.expireAt && secret.expireAt <= new Date())) continue
        values[relative] = this.decrypt(secret, version.number, sealed)
        versions[relative] = version.number
        await this.appendAudit(tx, { principal: caller.principal.id, ip: caller.ip, action: 'version.access', tenant, path: secret.path, version: version.number, result: 'ok', purpose: why })
      }
      return { values, versions }
    })
  }

  /**
   * Makes sure every secret a service needs exists and has a value, and returns the values: the one
   * call a deployer makes on every deploy. Secrets marked to generate get a strong value the first
   * time and keep it after that; secrets a person must supply are created empty and listed in
   * `missing`, so they show up in the vault ready to be filled in. One transaction with every secret
   * row locked, so deploys running at the same time agree on the same values.
   */
  async provisionSecrets(caller: Caller, input: { tenant: unknown; folder: unknown; secrets: unknown; purpose?: unknown }) {
    const tenant = tenantName(input.tenant), folder = secretPath(input.folder), why = parsePurpose(input.purpose)
    if (!input.secrets || typeof input.secrets !== 'object' || Array.isArray(input.secrets)) bad('secrets is an object of NAME: "password" | "key" | "provided" | { ... }')
    const entries = Object.entries(input.secrets as Record<string, unknown>)
    if (!entries.length || entries.length > PROVISION_LIMIT) bad(`Provision 1 to ${PROVISION_LIMIT} secrets at a time`)
    const wanted = entries.map(([name, value]) => {
      if (name.includes('/')) bad(`${name}: names are single path segments, such as DB_PASSWORD`)
      return { name, path: secretPath(`${folder}/${name}`), spec: provisionSpec(name, value) }
    }).sort((a, b) => (a.path < b.path ? -1 : 1))
    return this.run(caller, { action: 'secrets.provision', tenant, path: folder, purpose: why }, async tx => {
      for (const item of wanted) for (const action of ['create', 'add', 'access'] as const) this.require(caller, action, tenant, item.path)
      if (!(await tx.select({ name: tenants.name }).from(tenants).where(eq(tenants.name, tenant))).length) missing(`Project ${tenant} not found`)
      const paths = wanted.map(item => item.path)
      const clash = await tx.select({ path: folders.path }).from(folders).where(and(eq(folders.tenant, tenant), inArray(folders.path, paths))).limit(1)
      if (clash.length) conflict(`${clash[0].path} is a folder, so it cannot also be a secret`, 'exists')
      await this.ensureFolders(tx, caller, tenant, ancestors(paths[0]))
      // Rows are inserted and locked in path order, so two provisions of overlapping sets cannot deadlock.
      await tx.insert(secrets).values(wanted.map(item => ({
        tenant, path: item.path, type: item.spec.type, labels: item.spec.labels, rotationDays: item.spec.rotationDays, createdBy: caller.principal.id,
      }))).onConflictDoNothing()
      const rows = await tx.select().from(secrets).where(and(eq(secrets.tenant, tenant), inArray(secrets.path, paths))).orderBy(asc(secrets.path)).for('update')
      const byPath = new Map(rows.map(row => [row.path, row]))
      const values: Record<string, string> = {}, versions: Record<string, number> = {}
      const generated: string[] = [], absent: string[] = []
      for (const { name, path, spec } of wanted) {
        const secret = byPath.get(path) ?? missing(`Secret ${path} not found`)
        if (secret.type !== spec.type) conflict(`${tenant}/${path} exists as a ${secret.type}, not a ${spec.type}`, 'type_mismatch')
        this.guardExpired(secret)
        const latest = await this.latestEnabled(tx, secret.id)
        const sealed = latest && sealedOf(latest)
        if (latest && sealed) {
          values[name] = this.decrypt(secret, latest.number, sealed)
          versions[name] = latest.number
          await this.appendAudit(tx, { principal: caller.principal.id, ip: caller.ip, action: 'version.access', tenant, path, version: latest.number, result: 'ok', purpose: why })
          continue
        }
        if (!spec.policy) { absent.push(name); continue }
        // Generate only for a secret that never had a value. One whose versions were all disabled or
        // destroyed was taken out of use on purpose: a fresh value would silently replace a key that
        // signed sessions or encrypted data, so a person decides what happens next.
        const [earlier] = await tx.select({ number: secretVersions.number }).from(secretVersions).where(eq(secretVersions.secretId, secret.id)).limit(1)
        if (earlier) conflict(`${tenant}/${path} has no enabled version. Enable one, add a new value, or delete the secret to have a new one generated.`, 'no_enabled_version')
        if (secret.owner === 'client' && caller.principal.kind === 'application') denied(`Applications may not set client-owned secrets such as ${path}`)
        const value = generateValue(spec.policy)
        const { number } = await this.storeVersion(tx, caller, secret, value, why, 'enabled')
        await this.touch(tx, secret, true)
        values[name] = value; versions[name] = number; generated.push(name)
        await this.appendAudit(tx, { principal: caller.principal.id, ip: caller.ip, action: 'version.provision', tenant, path, version: number, result: 'ok', purpose: why })
      }
      return { tenant, folder, values, versions, generated, missing: absent }
    })
  }

  /**
   * Deletes a secret and every version of it at once. The audit log keeps the record of what existed.
   * Editors may delete a secret whose values are all destroyed, so erasing values always goes through
   * the destroy delay; deleting one that still holds values needs admin, since it cannot be undone.
   */
  async deleteSecret(caller: Caller, input: { tenant: unknown; path: unknown; purpose: unknown }) {
    const tenant = tenantName(input.tenant), path = secretPath(input.path), why = parsePurpose(input.purpose)
    return this.run(caller, { action: 'secret.delete', tenant, path, purpose: why }, async tx => {
      this.require(caller, 'create', tenant, path)
      const secret = await this.findSecret(tx, tenant, path, true)
      if (secret.owner === 'client' && caller.principal.kind === 'application') denied('Applications may not delete client-owned secrets')
      const [live] = await tx.select({ total: count() }).from(secretVersions).where(and(eq(secretVersions.secretId, secret.id), ne(secretVersions.state, 'destroyed')))
      if (live.total > 0 && !allows(caller.principal.grants, 'administer', tenant, path)) {
        denied('Only administrators may delete a secret that still holds values. Destroy its versions first; they are erased after the waiting period.')
      }
      await tx.delete(secrets).where(eq(secrets.id, secret.id))
      return { tenant, path, deleted: true }
    })
  }

  /** Stores a caller-supplied value as a new enabled version. */
  /**
   * With `expectedLatest` (the latest enabled version the caller read, 0 for none) the write is refused when
   * someone added a version since, so a copy made from an old read never buries a newer value.
   */
  async addVersion(caller: Caller, input: { tenant: unknown; path: unknown; value: unknown; purpose: unknown; expectedLatest?: unknown }) {
    const tenant = tenantName(input.tenant), path = secretPath(input.path), value = secretValue(input.value), why = parsePurpose(input.purpose)
    const expected = input.expectedLatest === undefined ? undefined
      : Number.isInteger(input.expectedLatest) && (input.expectedLatest as number) >= 0 ? input.expectedLatest as number : bad('expectedLatest is a version number, or 0 for none')
    return this.run(caller, { action: 'version.add', tenant, path, purpose: why }, async tx => {
      this.require(caller, 'add', tenant, path)
      const secret = await this.findSecret(tx, tenant, path, true)
      this.guardClientOwned(caller, secret)
      if (expected !== undefined) {
        const latest = (await this.latestEnabled(tx, secret.id))?.number ?? 0
        if (latest !== expected) conflict(`${tenant}/${path} changed: its latest version is ${latest || 'none'}, not ${expected || 'none'}. Read it again before writing.`, 'version_conflict')
      }
      const { number } = await this.storeVersion(tx, caller, secret, value, why, 'enabled')
      return { version: number, state: 'enabled' as const, etag: await this.touch(tx, secret, true) }
    })
  }

  /** The vault creates the value as a pending version and returns it once. Promote it after the target accepts it. */
  async generateVersion(caller: Caller, input: { tenant: unknown; path: unknown; policy?: unknown; purpose: unknown }) {
    const tenant = tenantName(input.tenant), path = secretPath(input.path), why = parsePurpose(input.purpose)
    return this.run(caller, { action: 'version.generate', tenant, path, purpose: why }, async tx => {
      this.require(caller, 'add', tenant, path)
      const secret = await this.findSecret(tx, tenant, path, true)
      this.guardClientOwned(caller, secret)
      const value = generateValue(generatePolicy(secret.type as never, input.policy))
      const { number, pendingExpiresAt } = await this.storeVersion(tx, caller, secret, value, why, 'pending')
      return { version: number, state: 'pending' as const, value, pendingExpiresAt, etag: await this.touch(tx, secret) }
    })
  }

  /** Pending to enabled; the previous latest version is disabled. */
  async promoteVersion(caller: Caller, input: { tenant: unknown; path: unknown; version: unknown; etag: unknown; purpose: unknown }) {
    const tenant = tenantName(input.tenant), path = secretPath(input.path), why = parsePurpose(input.purpose), number = versionNumber(input.version)
    return this.run(caller, { action: 'version.promote', tenant, path, purpose: why }, async tx => {
      this.require(caller, 'manage', tenant, path)
      const secret = await this.findSecret(tx, tenant, path, true)
      this.guardClientOwned(caller, secret)
      this.checkEtag(secret, input.etag)
      const version = await this.findVersion(tx, secret, number)
      if (version.state !== 'pending') conflict('Only a pending version can be promoted', 'invalid_state')
      if (version.pendingExpiresAt && version.pendingExpiresAt <= new Date()) conflict(`Version ${number} expired before it was promoted. Generate a new one.`, 'version_expired')
      const previous = await this.latestEnabled(tx, secret.id)
      await this.setState(tx, secret, version, 'enabled')
      if (previous) await this.setState(tx, secret, previous, 'disabled')
      return { version: number, disabled: previous?.number ?? null, etag: await this.touch(tx, secret, true) }
    })
  }

  async changeState(caller: Caller, input: { tenant: unknown; path: unknown; version: unknown; etag: unknown; purpose: unknown }, to: 'enabled' | 'disabled') {
    const tenant = tenantName(input.tenant), path = secretPath(input.path), why = parsePurpose(input.purpose), number = versionNumber(input.version)
    return this.run(caller, { action: to === 'enabled' ? 'version.enable' : 'version.disable', tenant, path, purpose: why }, async tx => {
      this.require(caller, 'manage', tenant, path)
      const secret = await this.findSecret(tx, tenant, path, true)
      this.guardClientOwned(caller, secret)
      this.checkEtag(secret, input.etag)
      const version = await this.findVersion(tx, secret, number)
      if (version.state === 'pending' && to === 'enabled') conflict('Promote a pending version instead of enabling it', 'invalid_state')
      await this.setState(tx, secret, version, to)
      return { version: number, state: to, etag: await this.touch(tx, secret) }
    })
  }

  /** Pending versions are destroyed at once; disabled ones after the delay. Enabled versions must be disabled first. */
  async destroyVersion(caller: Caller, input: { tenant: unknown; path: unknown; version: unknown; etag: unknown; purpose: unknown }) {
    const tenant = tenantName(input.tenant), path = secretPath(input.path), why = parsePurpose(input.purpose), number = versionNumber(input.version)
    return this.run(caller, { action: 'version.destroy', tenant, path, purpose: why }, async tx => {
      this.require(caller, 'manage', tenant, path)
      const secret = await this.findSecret(tx, tenant, path, true)
      this.guardClientOwned(caller, secret)
      this.checkEtag(secret, input.etag)
      const version = await this.findVersion(tx, secret, number)
      if (version.state === 'enabled') conflict('Disable the version before destroying it', 'invalid_state')
      if (version.state === 'destroyed') conflict('The version is already destroyed', 'invalid_state')
      let destroyAfter: Date | null = null
      if (version.state === 'pending' || this.destroyDelayDays === 0) await this.setState(tx, secret, version, 'destroyed')
      else {
        destroyAfter = new Date(Date.now() + this.destroyDelayDays * 86_400_000)
        await tx.update(secretVersions).set({ destroyAfter }).where(and(eq(secretVersions.secretId, secret.id), eq(secretVersions.number, number)))
      }
      return { version: number, destroyAfter, etag: await this.touch(tx, secret) }
    })
  }

  /** Points an alias at a version, or removes it when `version` is null. "latest" is managed by the vault. */
  async setAlias(caller: Caller, input: { tenant: unknown; path: unknown; name: unknown; version: unknown; etag: unknown }) {
    const tenant = tenantName(input.tenant), path = secretPath(input.path)
    const name = typeof input.name === 'string' && /^[a-z][a-z0-9_-]{0,31}$/.test(input.name) && input.name !== 'latest' ? input.name : bad('Alias names are lowercase words; "latest" is reserved')
    return this.run(caller, { action: 'alias.set', tenant, path }, async tx => {
      this.require(caller, 'manage', tenant, path)
      const secret = await this.findSecret(tx, tenant, path, true)
      this.guardClientOwned(caller, secret)
      this.checkEtag(secret, input.etag)
      if (input.version === null) {
        await tx.delete(secretAliases).where(and(eq(secretAliases.secretId, secret.id), eq(secretAliases.name, name)))
        return { alias: name, aliasVersion: null, etag: await this.touch(tx, secret) }
      }
      const version = await this.findVersion(tx, secret, versionNumber(input.version))
      if (version.state === 'destroyed') conflict('An alias cannot point at a destroyed version', 'invalid_state')
      await tx.insert(secretAliases).values({ secretId: secret.id, name, version: version.number })
        .onConflictDoUpdate({ target: [secretAliases.secretId, secretAliases.name], set: { version: version.number } })
      return { alias: name, version: version.number, etag: await this.touch(tx, secret) }
    })
  }

  /** Returns a value. `version` is a number, "latest" (default) or an alias. Pending versions are readable only by their creator. */
  async accessVersion(caller: Caller, input: { tenant: unknown; path: unknown; version?: unknown; purpose: unknown }) {
    const tenant = tenantName(input.tenant), path = secretPath(input.path), why = parsePurpose(input.purpose)
    return this.run(caller, { action: 'version.access', tenant, path, purpose: why }, async tx => {
      this.require(caller, 'access', tenant, path)
      const secret = await this.findSecret(tx, tenant, path)
      this.guardExpired(secret)
      const wanted = input.version ?? 'latest'
      let number: number
      if (wanted === 'latest') number = (await this.latestEnabled(tx, secret.id))?.number ?? missing('The secret has no enabled version')
      else if (typeof wanted === 'string') {
        const [alias] = await tx.select().from(secretAliases).where(and(eq(secretAliases.secretId, secret.id), eq(secretAliases.name, wanted)))
        number = alias?.version ?? missing(`Alias ${wanted} not found`)
      } else number = versionNumber(wanted)
      const [version] = await tx.select().from(secretVersions).where(and(eq(secretVersions.secretId, secret.id), eq(secretVersions.number, number)))
      if (!version) missing(`Version ${number} not found`)
      if (version.state === 'pending' && version.createdBy !== caller.principal.id) denied('Only the creator may read a pending version')
      if (version.state === 'pending' && version.pendingExpiresAt && version.pendingExpiresAt <= new Date()) conflict(`Version ${number} expired before it was promoted`, 'version_expired')
      if (version.state === 'disabled') conflict(`Version ${number} is disabled`, 'version_disabled')
      const sealed = sealedOf(version)
      if (version.state === 'destroyed' || !sealed) conflict(`Version ${number} is destroyed`, 'version_destroyed')
      const value = this.decrypt(secret, number, sealed!)
      return { version: number, state: version.state, value }
    })
  }

  /** Managed secrets due for rotation under a prefix, for the owning application to poll. */
  async dueRotations(caller: Caller, input: { tenant: unknown; prefix?: unknown }) {
    const tenant = tenantName(input.tenant), prefix = pathPrefix(input.prefix)
    const scope = this.pathScope(caller, 'list', tenant, secrets.path)
    if (scope === null) return []
    const rows = await this.db.select({ path: secrets.path, type: secrets.type, nextRotationAt: secrets.nextRotationAt }).from(secrets)
      .where(and(eq(secrets.tenant, tenant), eq(secrets.owner, 'managed'), lte(secrets.nextRotationAt, new Date()),
        prefix ? or(eq(secrets.path, prefix), like(secrets.path, `${escapeLike(prefix)}/%`)) : undefined, scope))
      .orderBy(asc(secrets.nextRotationAt)).limit(500)
    return rows.filter(row => allows(caller.principal.grants, 'list', tenant, row.path))
  }

  async auditEntries(caller: Caller, input: { tenant: unknown; path?: unknown; principalId?: unknown; limit?: unknown }) {
    const tenant = input.tenant === '*' ? '*' : tenantName(input.tenant)
    if (!allows(caller.principal.grants, 'administer', tenant, '')) denied('Only administrators read the audit log')
    const limit = Number.isInteger(input.limit) && (input.limit as number) > 0 && (input.limit as number) <= 1000 ? input.limit as number : 100
    const path = input.path === undefined ? null : secretPath(input.path)
    const principal = typeof input.principalId === 'string' ? input.principalId : null
    return this.db.select({
      id: auditLog.id, at: auditLog.at, principalId: auditLog.principalId, principalName: principals.name, tenant: auditLog.tenant, path: auditLog.path, version: auditLog.version,
      action: auditLog.action, result: auditLog.result, purpose: auditLog.purpose, detail: auditLog.detail, sourceIp: auditLog.sourceIp,
    }).from(auditLog).leftJoin(principals, eq(principals.id, auditLog.principalId))
      .where(and(tenant === '*' ? undefined : eq(auditLog.tenant, tenant), path ? eq(auditLog.path, path) : undefined, principal ? eq(auditLog.principalId, principal) : undefined))
      .orderBy(desc(auditLog.id)).limit(limit)
  }

  /**
   * Why one audit entry does not follow from the previous hash, or null when it does. Signed entries
   * are checked with the audit key of the master key that wrote them; once signed entries begin, an
   * unsigned one after them is tampering.
   */
  private entryProblem(previous: string, row: typeof auditLog.$inferSelect, signedSoFar: boolean): string | null {
    const { id: _id, prevHash, hash, keyId, ...rest } = row
    const key = keyId ? this.auditKeys.get(keyId) : undefined
    if (keyId && !key) return `it was signed with master key ${keyId}, which is not loaded`
    if (!keyId && !this.allowUnsignedAudit) return 'it is unsigned. Only databases from before keyed audit hashing have such entries: set VAULT_AUDIT_ALLOW_UNSIGNED=true once and run "rewrap" to sign them'
    if (!keyId && signedSoFar) return 'it is unsigned but follows signed entries'
    if (prevHash !== previous) return 'it does not link to the entry before it'
    if (auditHash(previous, keyId ? { ...rest, keyId } : rest, key) !== hash) return 'its content does not match its hash'
    return null
  }

  /**
   * Recomputes the hash chain. Returns the id of the first broken entry (and why), or null when intact.
   * `unsigned` counts entries from before keyed hashing; `rewrapAll` signs them.
   */
  async verifyAudit(): Promise<{ checked: number; unsigned: number; brokenAt: number | null; reason?: string }> {
    let previous = 'genesis', checked = 0, unsigned = 0, lastId = 0
    for (;;) {
      const rows = await this.db.select().from(auditLog).where(gt(auditLog.id, lastId)).orderBy(asc(auditLog.id)).limit(1000)
      if (!rows.length) return { checked, unsigned, brokenAt: null }
      for (const row of rows) {
        const problem = this.entryProblem(previous, row, checked > unsigned)
        if (problem) return { checked, unsigned, brokenAt: row.id, reason: problem }
        if (!row.keyId) unsigned++
        previous = row.hash; checked++; lastId = row.id
      }
    }
  }

  /**
   * Run after making a new master key active: re-wraps every stored value's data key and re-signs the
   * whole audit chain under the active key, so earlier master keys can be removed from the config.
   * Values sealed in the older "v1" format are re-encrypted so they are bound to their path as well.
   * The chain is verified in the same locked pass, so re-signing never hides earlier tampering.
   */
  async rewrapAll(): Promise<{ versions: number; auditEntries: number }> {
    let versions = 0
    for (;;) {
      const batch = await this.db.select({ version: secretVersions, secret: { id: secrets.id, tenant: secrets.tenant, path: secrets.path } })
        .from(secretVersions).innerJoin(secrets, eq(secrets.id, secretVersions.secretId))
        .where(and(or(ne(secretVersions.keyId, this.activeKey.id), like(secretVersions.ciphertext, 'v1.%')), sql`${secretVersions.wrappedKey} is not null`, sql`${secretVersions.ciphertext} is not null`)).limit(200)
      if (!batch.length) break
      await this.db.transaction(async tx => {
        for (const { version, secret } of batch) {
          const stored = sealedOf(version)!
          const sealed = sealFormat(stored.ciphertext) === 'v1'
            ? encryptValue(this.activeKey, this.decrypt(secret, version.number, stored), valueContext(secret, version.number))
            : rewrap(this.keys, this.activeKey, stored, valueContext(secret, version.number, stored.ciphertext))
          // Matching the old wrapped key skips a version destroyed since it was read.
          await tx.update(secretVersions).set({ ciphertext: sealed.ciphertext, wrappedKey: sealed.wrappedKey, keyId: sealed.keyId })
            .where(and(eq(secretVersions.secretId, version.secretId), eq(secretVersions.number, version.number), eq(secretVersions.wrappedKey, stored.wrappedKey)))
          versions++
        }
      })
    }
    const key = this.auditKeys.get(this.activeKey.id)!
    const auditEntries = await this.db.transaction(async tx => {
      await tx.execute(sql`select pg_advisory_xact_lock(${AUDIT_LOCK})`)
      let oldPrevious = 'genesis', newPrevious = 'genesis', signed = false, lastId = 0, total = 0
      for (;;) {
        const rows = await tx.select().from(auditLog).where(gt(auditLog.id, lastId)).orderBy(asc(auditLog.id)).limit(1000)
        if (!rows.length) return total
        for (const row of rows) {
          const problem = this.entryProblem(oldPrevious, row, signed)
          if (problem) throw new Error(`The audit chain is broken at entry ${row.id}: ${problem}. Investigate before re-signing it.`)
          const { id, prevHash: _prev, hash, keyId, ...rest } = row
          const next = auditHash(newPrevious, { ...rest, keyId: this.activeKey.id }, key)
          await tx.update(auditLog).set({ prevHash: newPrevious, hash: next, keyId: this.activeKey.id }).where(eq(auditLog.id, id))
          signed ||= !!keyId
          oldPrevious = hash; newPrevious = next; lastId = id; total++
        }
      }
    })
    await this.auditEvent({ principal: SYSTEM, ip: null, action: 'vault.rewrap', result: 'ok', detail: `${versions} versions re-wrapped and ${auditEntries} audit entries re-signed under key ${this.activeKey.id}` })
    return { versions, auditEntries }
  }

  /** Expires unpromoted pending versions and completes scheduled destruction. Run periodically. */
  async sweep() {
    const now = new Date()
    const due = await this.db.select({ secretId: secretVersions.secretId, number: secretVersions.number, state: secretVersions.state, tenant: secrets.tenant, path: secrets.path })
      .from(secretVersions).innerJoin(secrets, eq(secrets.id, secretVersions.secretId))
      .where(or(and(eq(secretVersions.state, 'pending'), lte(secretVersions.pendingExpiresAt, now)), and(eq(secretVersions.state, 'disabled'), lte(secretVersions.destroyAfter, now))))
      .limit(500)
    let destroyed = 0
    for (const item of due) {
      const purpose = item.state === 'pending' ? 'pending version expired' : 'scheduled destruction'
      await this.db.transaction(async tx => {
        // Lock the secret as every other change does, then destroy only if the version is still due:
        // someone may have cancelled the destruction (enabled it, or disabled it again) since the list was read.
        await tx.select({ id: secrets.id }).from(secrets).where(eq(secrets.id, item.secretId)).for('update')
        const stillDue = item.state === 'pending' ? lte(secretVersions.pendingExpiresAt, new Date()) : lte(secretVersions.destroyAfter, new Date())
        const changed = await tx.update(secretVersions).set({ state: 'destroyed', ciphertext: null, wrappedKey: null, pendingExpiresAt: null, destroyAfter: null, stateChangedAt: new Date() })
          .where(and(eq(secretVersions.secretId, item.secretId), eq(secretVersions.number, item.number), eq(secretVersions.state, item.state), stillDue))
          .returning({ number: secretVersions.number })
        if (!changed.length) return false
        await tx.update(secrets).set({ etag: sql`gen_random_uuid()`, updatedAt: new Date() }).where(eq(secrets.id, item.secretId))
        await this.appendAudit(tx, { principal: SYSTEM, ip: null, action: 'version.destroy', tenant: item.tenant, path: item.path, version: item.number, result: 'ok', purpose })
        return true
      }).then(done => { if (done) destroyed++ }).catch(error => console.error(`[vault] sweep could not destroy ${item.tenant}/${item.path} version ${item.number}:`, error instanceof Error ? error.message : error))
    }
    await this.db.delete(loginChallenges).where(lte(loginChallenges.createdAt, new Date(now.getTime() - 86_400_000)))
      .catch(error => console.error('[vault] sweep could not remove old sign-in challenges:', error instanceof Error ? error.message : error))
    return { destroyed }
  }
}

