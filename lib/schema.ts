import { sql } from 'drizzle-orm'
import { bigserial, check, index, integer, jsonb, pgTable, primaryKey, text, timestamp, unique, uuid } from 'drizzle-orm/pg-core'

// Drizzle schema. Change it, then run `npm run db:generate` to add a migration; never edit shipped migrations.

// A tenant is what the UI calls a project: the top-level container that grants are scoped to.
export const tenants = pgTable('tenants', {
  name: text('name').primaryKey(),
  kind: text('kind', { enum: ['internal', 'client'] }).notNull(),
  title: text('title'),
  description: text('description'),
  createdBy: text('created_by'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, table => [check('tenants_kind', sql`${table.kind} in ('internal', 'client')`)])

/** Folders inside a project. Secrets imply their folders; this table also keeps empty ones. */
export const folders = pgTable('folders', {
  tenant: text('tenant').notNull().references(() => tenants.name),
  path: text('path').notNull(),
  createdBy: text('created_by').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, table => [primaryKey({ columns: [table.tenant, table.path] })])

export const principals = pgTable('principals', {
  id: text('id').primaryKey(),
  kind: text('kind', { enum: ['staff', 'application'] }).notNull(),
  name: text('name').notNull().unique(),
  /** Staff sign in with a link or code sent here. Stored lowercase. */
  email: text('email').unique(),
  keyHash: text('key_hash').notNull(),
  previousKeyHash: text('previous_key_hash'),
  previousKeyExpiresAt: timestamp('previous_key_expires_at', { withTimezone: true }),
  allowedIps: text('allowed_ips').array().notNull().default(sql`'{}'`),
  status: text('status', { enum: ['active', 'disabled'] }).notNull().default('active'),
  createdBy: text('created_by'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  lastUsedAt: timestamp('last_used_at', { withTimezone: true }),
  /** Staff sessions issued at or before this moment are refused (sign-out). */
  sessionsRevokedAt: timestamp('sessions_revoked_at', { withTimezone: true }),
}, table => [
  check('principals_kind', sql`${table.kind} in ('staff', 'application')`),
  check('principals_status', sql`${table.status} in ('active', 'disabled')`),
])

/**
 * One-time sign-in challenges for staff: a magic link and a 6-digit code, sent by email.
 * Only SHA-256 fingerprints are stored; each challenge works once and expires.
 */
export const loginChallenges = pgTable('login_challenges', {
  id: uuid('id').primaryKey().defaultRandom(),
  principalId: text('principal_id').notNull().references(() => principals.id, { onDelete: 'cascade' }),
  tokenHash: text('token_hash').notNull().unique(),
  codeHash: text('code_hash').notNull(),
  attempts: integer('attempts').notNull().default(0),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  usedAt: timestamp('used_at', { withTimezone: true }),
  requestIp: text('request_ip'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, table => [index('login_challenges_principal').on(table.principalId, table.createdAt)])

export const grants = pgTable('grants', {
  principalId: text('principal_id').notNull().references(() => principals.id, { onDelete: 'cascade' }),
  tenant: text('tenant').notNull(),
  pathPrefix: text('path_prefix').notNull().default(''),
  role: text('role', { enum: ['viewer', 'accessor', 'version_adder', 'version_manager', 'editor', 'admin'] }).notNull(),
  createdBy: text('created_by'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, table => [
  primaryKey({ columns: [table.principalId, table.tenant, table.pathPrefix, table.role] }),
  check('grants_role', sql`${table.role} in ('viewer', 'accessor', 'version_adder', 'version_manager', 'editor', 'admin')`),
])

export const secrets = pgTable('secrets', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenant: text('tenant').notNull().references(() => tenants.name),
  path: text('path').notNull(),
  type: text('type').notNull(),
  owner: text('owner', { enum: ['managed', 'client'] }).notNull().default('managed'),
  labels: jsonb('labels').$type<Record<string, string>>().notNull().default({}),
  rotationDays: integer('rotation_days'),
  nextRotationAt: timestamp('next_rotation_at', { withTimezone: true }),
  expireAt: timestamp('expire_at', { withTimezone: true }),
  etag: uuid('etag').notNull().defaultRandom(),
  createdBy: text('created_by').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, table => [
  unique('secrets_tenant_path').on(table.tenant, table.path),
  check('secrets_owner', sql`${table.owner} in ('managed', 'client')`),
])

export const secretVersions = pgTable('secret_versions', {
  secretId: uuid('secret_id').notNull().references(() => secrets.id, { onDelete: 'cascade' }),
  number: integer('number').notNull(),
  state: text('state', { enum: ['pending', 'enabled', 'disabled', 'destroyed'] }).notNull(),
  ciphertext: text('ciphertext'),
  wrappedKey: text('wrapped_key'),
  keyId: text('key_id'),
  createdBy: text('created_by').notNull(),
  purpose: text('purpose').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  stateChangedAt: timestamp('state_changed_at', { withTimezone: true }).notNull().defaultNow(),
  pendingExpiresAt: timestamp('pending_expires_at', { withTimezone: true }),
  destroyAfter: timestamp('destroy_after', { withTimezone: true }),
}, table => [
  primaryKey({ columns: [table.secretId, table.number] }),
  index('secret_versions_sweep').on(table.state, table.pendingExpiresAt, table.destroyAfter),
  check('secret_versions_state', sql`${table.state} in ('pending', 'enabled', 'disabled', 'destroyed')`),
])

export const secretAliases = pgTable('secret_aliases', {
  secretId: uuid('secret_id').notNull().references(() => secrets.id, { onDelete: 'cascade' }),
  name: text('name').notNull(),
  version: integer('version').notNull(),
}, table => [primaryKey({ columns: [table.secretId, table.name] })])

export const auditLog = pgTable('audit_log', {
  id: bigserial('id', { mode: 'number' }).primaryKey(),
  at: text('at').notNull(),
  principalId: text('principal_id'),
  tenant: text('tenant'),
  path: text('path'),
  version: integer('version'),
  action: text('action').notNull(),
  result: text('result', { enum: ['ok', 'denied', 'error'] }).notNull(),
  purpose: text('purpose'),
  detail: text('detail'),
  sourceIp: text('source_ip'),
  prevHash: text('prev_hash').notNull(),
  hash: text('hash').notNull(),
  /** Master key whose derived audit key made `hash` (an HMAC). Null on older entries, hashed with plain SHA-256. */
  keyId: text('key_id'),
}, table => [
  index('audit_log_lookup').on(table.tenant, table.path, table.id),
  index('audit_log_principal').on(table.principalId, table.id),
  check('audit_log_result', sql`${table.result} in ('ok', 'denied', 'error')`),
])

export type SecretRow = typeof secrets.$inferSelect
export type VersionRow = typeof secretVersions.$inferSelect
