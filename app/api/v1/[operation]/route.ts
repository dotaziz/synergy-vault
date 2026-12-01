import { NextResponse } from 'next/server'
import { VaultError } from '@/lib/policy'
import { cookies } from 'next/headers'
import { clientIp, getVault } from '@/lib/server'
import { openSession, SESSION_COOKIE, UI_HEADER } from '@/lib/session'
import type { Caller, Vault } from '@/lib/vault'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'

type Body = Record<string, unknown>
type Operation = (vault: Vault, caller: Caller, body: Body) => Promise<unknown>

// Operation names follow Google Secret Manager's resource.verb style.
const OPERATIONS: Record<string, Operation> = {
  'tenants.list': async (vault, caller) => ({ tenants: await vault.listTenants(caller) }),
  // Projects are tenants under the name the UI uses.
  'projects.list': async (vault, caller) => ({ projects: await vault.listTenants(caller) }),
  'projects.create': (vault, caller, body) => vault.createTenant(caller, { ...body, name: body.id ?? body.name } as never),
  'folders.create': (vault, caller, body) => vault.createFolder(caller, body as never),
  'folders.delete': (vault, caller, body) => vault.deleteFolder(caller, body as never),
  'secrets.delete': (vault, caller, body) => vault.deleteSecret(caller, body as never),
  'folders.list': async (vault, caller, body) => ({ folders: await vault.listFolders(caller, body as never) }),
  'principals.list': async (vault, caller) => ({ principals: await vault.listPrincipals(caller) }),
  'tenants.create': (vault, caller, body) => vault.createTenant(caller, body as never),
  'principals.create': (vault, caller, body) => vault.createPrincipal(caller, body as never),
  'principals.rotateKey': (vault, caller, body) => vault.rotatePrincipalKey(caller, body as never),
  'principals.setEmail': (vault, caller, body) => vault.setPrincipalEmail(caller, body as never),
  'principals.setStatus': (vault, caller, body) => vault.setPrincipalStatus(caller, body as never),
  'grants.add': (vault, caller, body) => vault.setGrant(caller, body as never),
  'grants.revoke': (vault, caller, body) => vault.setGrant(caller, body as never, true),
  'secrets.create': (vault, caller, body) => vault.createSecret(caller, body as never),
  'secrets.ensure': (vault, caller, body) => vault.ensureSecret(caller, body as never),
  'secrets.export': (vault, caller, body) => vault.exportSecrets(caller, body as never),
  'secrets.provision': (vault, caller, body) => vault.provisionSecrets(caller, body as never),
  'secrets.get': (vault, caller, body) => vault.getSecret(caller, body as never),
  'secrets.list': async (vault, caller, body) => ({ secrets: await vault.listSecrets(caller, body as never) }),
  'versions.add': (vault, caller, body) => vault.addVersion(caller, body as never),
  'versions.generate': (vault, caller, body) => vault.generateVersion(caller, body as never),
  'versions.promote': (vault, caller, body) => vault.promoteVersion(caller, body as never),
  'versions.enable': (vault, caller, body) => vault.changeState(caller, body as never, 'enabled'),
  'versions.disable': (vault, caller, body) => vault.changeState(caller, body as never, 'disabled'),
  'versions.destroy': (vault, caller, body) => vault.destroyVersion(caller, body as never),
  'versions.access': (vault, caller, body) => vault.accessVersion(caller, body as never),
  'aliases.set': (vault, caller, body) => vault.setAlias(caller, body as never),
  'rotations.due': async (vault, caller, body) => ({ secrets: await vault.dueRotations(caller, body as never) }),
  'audit.list': async (vault, caller, body) => ({ entries: await vault.auditEntries(caller, body as never) }),
}

const MAX_BODY_BYTES = 128 * 1024
const noStore = { 'Cache-Control': 'no-store' }

function failure(status: number, code: string, message: string) {
  return NextResponse.json({ error: { code, message } }, { status, headers: noStore })
}

/** Applications use a Bearer key; staff use their session cookie, and the UI must also send the UI header. */
async function callerFor(request: Request, vault: Vault): Promise<Caller> {
  const authorization = request.headers.get('authorization') ?? ''
  if (authorization.startsWith('Bearer ')) return vault.authenticate(authorization.slice(7), clientIp(request))
  if (request.headers.get(UI_HEADER) === '1') {
    const session = openSession((await cookies()).get(SESSION_COOKIE)?.value)
    if (session) return vault.authenticateSession(session.principalId, clientIp(request), session.issuedAt)
  }
  return vault.authenticate(undefined, clientIp(request))
}

export async function POST(request: Request, context: { params: Promise<{ operation: string }> }) {
  const { operation } = await context.params
  const handler = Object.hasOwn(OPERATIONS, operation) ? OPERATIONS[operation] : undefined
  if (!handler) return failure(404, 'unknown_operation', `Unknown operation ${operation}`)
  // Refuse an oversized body before reading it, when the client says how big it is.
  const declared = Number(request.headers.get('content-length'))
  if (declared > MAX_BODY_BYTES) return failure(413, 'too_large', 'Request bodies are limited to 128 KB')
  try {
    const text = await request.text()
    if (Buffer.byteLength(text) > MAX_BODY_BYTES) return failure(413, 'too_large', 'Request bodies are limited to 128 KB')
    let body: unknown
    try { body = text ? JSON.parse(text) : {} } catch { return failure(400, 'invalid_json', 'The body must be JSON') }
    if (!body || typeof body !== 'object' || Array.isArray(body)) return failure(400, 'invalid_json', 'The body must be a JSON object')
    const vault = await getVault()
    const caller = await callerFor(request, vault)
    return NextResponse.json(await handler(vault, caller, body as Body), { headers: noStore })
  } catch (error) {
    if (error instanceof VaultError) return failure(error.status, error.code, error.message)
    console.error(`[vault] ${operation} failed:`, error)
    return failure(500, 'internal', 'The vault could not complete the request')
  }
}
