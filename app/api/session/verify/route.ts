import { NextResponse } from 'next/server'
import { BodyTooLarge, readJsonObject } from '@/lib/body'
import { VaultError } from '@/lib/policy'
import { hit, limited } from '@/lib/rate-limit'
import { clientIp, getVault } from '@/lib/server'
import { sealSession, sessionCookie, UI_HEADER } from '@/lib/session'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'

const noStore = { 'Cache-Control': 'no-store' }

/** Completes sign-in with the emailed link token, or the email address and 6-digit code. */
export async function POST(request: Request) {
  if (request.headers.get(UI_HEADER) !== '1') return NextResponse.json({ error: { code: 'bad_request', message: 'Missing UI header' } }, { status: 400, headers: noStore })
  const ip = clientIp(request)
  if (limited('verify', ip)) return NextResponse.json({ error: { code: 'rate_limited', message: 'Too many failed sign-in attempts from this network. Wait 15 minutes and try again.' } }, { status: 429, headers: noStore })
  try {
    const body = await readJsonObject(request, 4096) as { token?: unknown; email?: unknown; code?: unknown }
    const input = typeof body.token === 'string' ? { token: body.token } : { email: body.email, code: body.code }
    const caller = await (await getVault()).completeLogin(input, ip).catch(error => {
      if (error instanceof VaultError && error.status === 401) hit('verify', ip)
      throw error
    })
    const response = NextResponse.json({ id: caller.principal.id, name: caller.principal.name }, { headers: noStore })
    response.cookies.set(sessionCookie(sealSession(caller.principal.id)))
    return response
  } catch (error) {
    if (error instanceof BodyTooLarge) return NextResponse.json({ error: { code: 'too_large', message: error.message } }, { status: 413, headers: noStore })
    if (error instanceof VaultError) return NextResponse.json({ error: { code: error.code, message: error.message } }, { status: error.status, headers: noStore })
    console.error('[vault] sign-in failed:', error)
    return NextResponse.json({ error: { code: 'internal', message: 'Sign-in failed. Try again shortly.' } }, { status: 500, headers: noStore })
  }
}
