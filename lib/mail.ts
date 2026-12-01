import 'server-only'
import nodemailer from 'nodemailer'

// Same SMTP settings as the Synergy Afriq support desk, so one mailbox can serve both.
// Without SMTP_HOST in development, messages are printed to the server log instead of sent.

let transport: ReturnType<typeof nodemailer.createTransport> | null = null

function transporter() {
  if (!process.env.SMTP_HOST) return null
  if (!transport) {
    const port = Number.parseInt(process.env.SMTP_PORT || '465', 10)
    transport = nodemailer.createTransport({
      host: process.env.SMTP_HOST, port, secure: port === 465,
      auth: process.env.SMTP_USER ? { user: process.env.SMTP_USER, pass: process.env.SMTP_PASSWORD } : undefined,
    })
  }
  return transport
}

export const mailConfigured = () => !!process.env.SMTP_HOST

const escape = (text: string) => text.replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char] as string)

/** Sends the sign-in link and code. Returns false when no mail server is configured (development only). */
export async function sendSignInEmail(input: { to: string; name: string; link: string; code: string; minutes: number }) {
  const subject = `Your Synergy Afriq Vault sign-in code: ${input.code}`
  const text = [
    `Hello ${input.name},`, '',
    'Use this link to sign in to Synergy Afriq Vault:', input.link, '',
    `Or enter this code on the sign-in page: ${input.code}`, '',
    `The link and code work once and expire in ${input.minutes} minutes.`,
    'If you did not ask to sign in, ignore this email; nobody can sign in without it.',
  ].join('\n')
  const html = `<div style="font-family:Arial,Helvetica,sans-serif;color:#16233b;max-width:480px">
  <p>Hello ${escape(input.name)},</p>
  <p><a href="${escape(input.link)}" style="display:inline-block;background:#0a79a8;color:#ffffff;padding:10px 18px;border-radius:6px;text-decoration:none;font-weight:600">Sign in to Synergy Afriq Vault</a></p>
  <p>Or enter this code on the sign-in page:</p>
  <p style="font-family:'Courier New',monospace;font-size:26px;letter-spacing:6px;font-weight:700;margin:8px 0">${escape(input.code)}</p>
  <p style="color:#56677d;font-size:13px">The link and code work once and expire in ${input.minutes} minutes. If you did not ask to sign in, ignore this email; nobody can sign in without it.</p>
</div>`
  const mailer = transporter()
  if (!mailer) {
    if (process.env.NODE_ENV === 'production') throw new Error('SMTP_HOST is not set, so sign-in emails cannot be sent')
    console.info(`[vault] Sign-in email for ${input.to} (not sent, SMTP_HOST is not set):\n  link: ${input.link}\n  code: ${input.code}`)
    return false
  }
  await mailer.sendMail({
    from: `"${process.env.SMTP_FROM_NAME || 'Synergy Afriq Vault'}" <${process.env.SMTP_FROM_EMAIL || process.env.SMTP_USER}>`,
    to: input.to, subject, text, html,
  })
  return true
}
