import { randomBytes } from 'node:crypto'
import { loadConfig } from '../lib/config'
import { connect, migrate } from '../lib/db'
import { VaultError } from '../lib/policy'
import { and, eq } from 'drizzle-orm'
import { grants, principals } from '../lib/schema'
import { Vault } from '../lib/vault'

// Operator commands. API keys are printed once and never stored in plain text.

const usage = `Usage: npm run cli -- <command>
  generate-master-key           Print a new 32-byte master key (base64). Store it outside the database.
  migrate                       Apply database migrations.
  bootstrap <name> <email> [--project <id>] [--force]
                                Create the first administrator, who signs in by email, and optionally a first project.
                                Refused once an active administrator exists (add people in the app instead);
                                --force adds another, for when every administrator is locked out.
  set-email <name or id> <email> Set the email a staff member signs in with.
  create-tenant <name> [kind]   Create a tenant (kind: internal or client, default client).
  verify-audit                  Recompute the audit hash chain.
  rewrap                        After making a new master key active: re-wrap every value and re-sign the
                                audit log under it, so previous keys can be removed from the config.
                                Also re-seals values stored before they were bound to their path.
                                A log from before keyed hashing needs VAULT_AUDIT_ALLOW_UNSIGNED=true once.
  sweep                         Expire pending versions and finish scheduled destruction now.`

async function main() {
  const [command, ...args] = process.argv.slice(2)
  if (command === 'generate-master-key') return console.log(randomBytes(32).toString('base64'))
  if (!command || !['migrate', 'bootstrap', 'set-email', 'create-tenant', 'verify-audit', 'rewrap', 'sweep'].includes(command)) { console.log(usage); process.exitCode = command ? 1 : 0; return }

  const config = loadConfig()
  const database = connect(config.databaseUrl)
  try {
    await migrate(database.db)
    const vault = new Vault(database.db, config.keys, config.activeKey, { destroyDelayDays: config.destroyDelayDays, allowUnsignedAudit: config.allowUnsignedAudit })
    if (command === 'migrate') console.log('Migrations applied.')
    if (command === 'bootstrap') {
      if (!args[0] || !args[1]) throw new Error('Give the administrator a name and work email, e.g. npm run cli -- bootstrap "Ada Lovelace" ada@example.com --project main')
      const projectFlag = args.indexOf('--project')
      const project = projectFlag === -1 ? null : args[projectFlag + 1]
      if (projectFlag !== -1 && !project) throw new Error('Give the project id after --project, e.g. --project main')
      // An existing vault gets administrators through the app, where the change is made by a signed-in
      // person and audited as theirs. The CLI acts as SYSTEM, so it only seeds an empty vault unless forced.
      const admins = await database.db.select({ name: principals.name }).from(grants)
        .innerJoin(principals, eq(principals.id, grants.principalId))
        .where(and(eq(grants.tenant, '*'), eq(grants.pathPrefix, ''), eq(grants.role, 'admin'), eq(principals.status, 'active')))
      if (admins.length && !args.includes('--force')) {
        throw new Error(`This vault already has an administrator (${admins.map(admin => admin.name).join(', ')}). Add people in the vault's Admin page instead. If every administrator is locked out, run bootstrap again with --force.`)
      }
      if (project) await vault.createTenant(null, { name: project, kind: 'internal' }).catch(error => { if (!(error instanceof VaultError && error.code === 'exists')) throw error })
      const admin = await vault.createPrincipal(null, { name: args[0], kind: 'staff', email: args[1] })
      await vault.setGrant(null, { principalId: admin.id, tenant: '*', prefix: '', role: 'admin' })
      console.log(`Created administrator "${admin.name}" (${admin.email}). Sign in at the vault with that email; a link and code will be sent to it.`)
    }
    if (command === 'set-email') {
      if (!args[0] || !args[1]) throw new Error('Usage: npm run cli -- set-email "<name or id>" <email>')
      const people = await database.db.select({ id: principals.id, name: principals.name }).from(principals)
      const person = people.find(item => item.id === args[0] || item.name === args[0])
      if (!person) throw new Error(`No one is called or has the id "${args[0]}"`)
      const result = await vault.setPrincipalEmail(null, { principalId: person.id, email: args[1] })
      console.log(`${person.name} now signs in with ${result.email}.`)
    }
    if (command === 'create-tenant') console.log(await vault.createTenant(null, { name: args[0], kind: args[1] }))
    if (command === 'verify-audit') {
      const result = await vault.verifyAudit()
      console.log(result.brokenAt === null ? `Audit chain intact (${result.checked} entries).` : `Audit chain BROKEN at entry ${result.brokenAt} after ${result.checked} valid entries: ${result.reason}.`)
      if (result.unsigned) console.log(`${result.unsigned} older entries are hashed without a key, so someone with database access could rewrite them undetected. Run "rewrap" with VAULT_AUDIT_ALLOW_UNSIGNED=true once to sign them, then remove that setting.`)
      if (result.brokenAt !== null) process.exitCode = 2
    }
    if (command === 'rewrap') {
      const result = await vault.rewrapAll()
      console.log(`Re-wrapped ${result.versions} versions and re-signed ${result.auditEntries} audit entries under key ${config.activeKey.id}. Previous master keys can now be removed.`)
    }
    if (command === 'sweep') console.log(await vault.sweep())
  } finally {
    await database.close()
  }
}

main().catch(error => { console.error(error instanceof Error ? error.message : error); process.exitCode = 1 })
