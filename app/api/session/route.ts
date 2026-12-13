import { NextResponse } from 'next/server'
import type { NextRequest } from 'next/server'
import { cookies } from 'next/headers'
import { VaultError } from '@/lib/policy'
import { clientIp, getVault } from '@/lib/server'
import { openSession, SESSION_COOKIE, sessionCookie } from '@/lib/session'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'

const noStore = { 'Cache-Control': 'no-store' }

// Staff sign in by email: see ./start and ./verify. Keys are for applications and never open a session.

/** The signed-in staff member and their access. */
export async function GET(request: Request) {
  try {
    const session = openSession((await cookies()).get(SESSION_COOKIE)?.value)
    const caller = await (await getVault()).authenticateSession(session?.principalId, clientIp(request), session?.issuedAt)
    return NextResponse.json(caller.principal, { headers: noStore })
  } catch (error) {
    if (error instanceof VaultError) return NextResponse.json({ error: { code: error.code, message: error.message } }, { status: error.status, headers: noStore })
    console.error('[vault] session check failed:', error)
    return NextResponse.json({ error: { code: 'internal', message: 'The vault could not check your session' } }, { status: 500, headers: noStore })
  }
}

/** Signs out: every session this person holds stops working, not only this browser's cookie. */
export async function DELETE(request: NextRequest) {
  const response = NextResponse.json({ ok: true }, { headers: noStore })
  response.cookies.set(sessionCookie('', 0))
  const session = openSession(request.cookies.get(SESSION_COOKIE)?.value)
  if (session) {
    try {
      const vault = await getVault()
      const ip = clientIp(request)
      // Only a session that still works may end the others. A revoked or stolen-then-revoked cookie
      // just has its cookie cleared, so it cannot keep signing the person out of new sessions.
      const caller = await vault.authenticateSession(session.principalId, ip, session.issuedAt).catch(error => {
        if (error instanceof VaultError) return null
        throw error
      })
      if (caller) await vault.revokeSessions(caller.principal.id, ip)
    } catch (error) {
      console.error('[vault] sign-out could not revoke sessions:', error)
      return NextResponse.json({ error: { code: 'internal', message: 'Signed out here, but other sessions could not be ended. Try again.' } }, { status: 500, headers: noStore })
    }
  }
  return response
}
