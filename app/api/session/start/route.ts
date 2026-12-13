import { NextResponse } from 'next/server'
import { BodyTooLarge, readJsonObject } from '@/lib/body'
import { mailConfigured, sendSignInEmail } from '@/lib/mail'
import { LOGIN_TTL_MS, VaultError } from '@/lib/policy'
import { hit, limited } from '@/lib/rate-limit'
import { clientIp, getVault } from '@/lib/server'
import { publicUrl, UI_HEADER } from '@/lib/session'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'

const noStore = { 'Cache-Control': 'no-store' }
const SENT = 'If that email belongs to someone with access, a sign-in link and code are on their way. They expire in 10 minutes.'

/**
 * Emails a one-time sign-in link and code. The answer is the same, and comes as fast, whether or not
 * the address has access: the email is sent after responding, so neither timing nor a mail failure
 * reveals who does.
 */
export async function POST(request: Request) {
  if (request.headers.get(UI_HEADER) !== '1') return NextResponse.json({ error: { code: 'bad_request', message: 'Missing UI header' } }, { status: 400, headers: noStore })
  const ip = clientIp(request)
  if (limited('start', ip)) return NextResponse.json({ error: { code: 'rate_limited', message: 'Too many sign-in requests from this network. Wait 15 minutes and try again.' } }, { status: 429, headers: noStore })
  hit('start', ip)
  try {
    // A missing mail server fails every request the same way, so it reveals nothing about the address.
    if (process.env.NODE_ENV === 'production' && !mailConfigured()) throw new Error('SMTP_HOST is not set, so sign-in emails cannot be sent')
    const body = await readJsonObject(request, 4096) as { email?: unknown }
    const base = publicUrl(request)
    const challenge = await (await getVault()).startLogin({ email: body.email }, ip)
    let dev: { link: string; code: string } | undefined
    if (challenge) {
      // The token goes after "#", so it never appears in server or proxy logs.
      const link = `${base}/login/verify#t=${challenge.token}`
      const message = { to: challenge.principal.email, name: challenge.principal.name, link, code: challenge.code, minutes: LOGIN_TTL_MS / 60_000 }
      // Development without a mail server: show the link and code so sign-in can be tested.
      if (!mailConfigured()) dev = { link, code: challenge.code }
      void sendSignInEmail(message).catch(error => console.error(`[vault] sign-in email to principal ${challenge.principal.id} failed:`, error))
    }
    return NextResponse.json({ ok: true, message: SENT, emailConfigured: mailConfigured(), ...(dev ? { dev } : {}) }, { headers: noStore })
  } catch (error) {
    if (error instanceof BodyTooLarge) return NextResponse.json({ error: { code: 'too_large', message: error.message } }, { status: 413, headers: noStore })
    if (error instanceof VaultError) return NextResponse.json({ error: { code: error.code, message: error.message } }, { status: error.status, headers: noStore })
    console.error('[vault] sign-in request failed:', error)
    return NextResponse.json({ error: { code: 'internal', message: 'The sign-in email could not be sent. Try again shortly.' } }, { status: 500, headers: noStore })
  }
}
