'use client'

import { Suspense, useState, type FormEvent } from 'react'
import { useSearchParams } from 'next/navigation'
import { Loader2 } from 'lucide-react'
import { GuillocheRosette } from '@/components/brand/guilloche'
import { Logo } from '@/components/brand/logo'
import { Input, Label, Notice } from '@/components/ui'

function SignIn() {
  const expired = useSearchParams().get('expired') === '1'
  const [step, setStep] = useState<'email' | 'code'>('email')
  const [email, setEmail] = useState('')
  const [code, setCode] = useState('')
  const [notice, setNotice] = useState('')
  const [dev, setDev] = useState<{ link: string; code: string } | null>(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  async function post(path: string, body: Record<string, unknown>) {
    const response = await fetch(path, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Vault-UI': '1' }, body: JSON.stringify(body) })
    const data = await response.json().catch(() => null)
    if (!response.ok) throw new Error(data?.error?.message ?? 'Something went wrong. Try again.')
    return data
  }

  async function requestCode(event?: FormEvent) {
    event?.preventDefault()
    setBusy(true)
    setError('')
    try {
      const data = await post('/api/session/start', { email })
      setNotice(data.message)
      setDev(data.dev ?? null)
      setCode('')
      setStep('code')
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'Something went wrong. Try again.')
    } finally {
      setBusy(false)
    }
  }

  async function verify(event: FormEvent) {
    event.preventDefault()
    setBusy(true)
    setError('')
    try {
      await post('/api/session/verify', { email, code })
      window.location.assign('/')
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'Sign-in failed')
      setBusy(false)
    }
  }

  return (
    <div className="grid min-h-screen bg-background lg:grid-cols-[minmax(0,1fr)_minmax(0,1.1fr)]">
      {/* Brand side: the security-print rosette is the one signature moment, as on the support desk */}
      <aside className="relative hidden overflow-hidden border-r border-border bg-card lg:flex lg:flex-col lg:justify-between lg:p-12">
        <div className="flex items-center gap-3">
          <Logo size={36} />
          <span className="text-base font-semibold">Synergy Afriq</span>
        </div>
        <GuillocheRosette animated className="pointer-events-none absolute -right-48 -top-40 h-[680px] w-[680px]" />
        <div className="relative max-w-sm">
          <h1 className="text-[1.625rem] font-semibold leading-tight text-foreground">One place for every password, key and token we look after.</h1>
          <p className="mt-3 text-sm leading-relaxed text-muted-foreground">
            Find a credential in seconds instead of asking for it. Every view and change is recorded, and old values stay in history.
          </p>
        </div>
      </aside>

      <main className="flex items-center justify-center p-6">
        <div className="w-full max-w-sm">
          <div className="mb-8 flex items-center gap-2.5 lg:hidden">
            <Logo size={32} />
            <span className="text-base font-semibold text-foreground">Synergy Afriq Vault</span>
          </div>

          {step === 'email' ? (
            <>
              <div className="mb-6 space-y-1">
                <h2 className="text-xl font-semibold text-foreground">Sign in</h2>
                <p className="text-sm text-muted-foreground">Enter the work email you were added with. We&apos;ll send you a sign-in link and code.</p>
              </div>
              <form onSubmit={requestCode} className="grid gap-5">
                {expired && !error && <Notice tone="info">Your session ended. Sign in again.</Notice>}
                {error && <Notice>{error}</Notice>}
                <label className="grid gap-2">
                  <Label>Email</Label>
                  <Input id="email" name="email" type="email" autoComplete="email" required autoFocus value={email} onChange={event => setEmail(event.target.value)} placeholder="name@synergyafriq.com" />
                </label>
                <SubmitButton busy={busy}>Email me a sign-in link</SubmitButton>
              </form>
            </>
          ) : (
            <>
              <div className="mb-6 space-y-1">
                <h2 className="text-xl font-semibold text-foreground">Check your email</h2>
                <p className="text-sm text-muted-foreground">{notice} Click the link in the email, or enter the 6-digit code here.</p>
              </div>
              <form onSubmit={verify} className="grid gap-5">
                {error && <Notice>{error}</Notice>}
                {dev && (
                  <Notice tone="warn">
                    Development only, email is not set up. <a href={dev.link} className="font-medium underline">Open the sign-in link</a> or use code <span className="font-mono font-semibold">{dev.code}</span>.
                  </Notice>
                )}
                <label className="grid gap-2">
                  <Label>Code from the email</Label>
                  <Input id="code" name="code" inputMode="numeric" autoComplete="one-time-code" pattern="[0-9 ]{6,7}" maxLength={7} required autoFocus value={code}
                    onChange={event => setCode(event.target.value.replace(/[^0-9 ]/g, ''))} placeholder="123456" className="h-11 text-center font-mono text-lg tracking-[0.4em]" />
                </label>
                <SubmitButton busy={busy}>Sign in</SubmitButton>
                <div className="flex justify-between text-sm">
                  <button type="button" className="text-muted-foreground hover:text-foreground" onClick={() => { setStep('email'); setError(''); setDev(null) }}>Use a different email</button>
                  <button type="button" className="text-primary hover:underline disabled:opacity-50" disabled={busy} onClick={() => void requestCode()}>Send a new code</button>
                </div>
              </form>
            </>
          )}
          <p className="mt-10 text-xs text-muted-foreground">Version {process.env.NEXT_PUBLIC_VAULT_VERSION}</p>
        </div>
      </main>
    </div>
  )
}

function SubmitButton({ busy, children }: { busy: boolean; children: React.ReactNode }) {
  return (
    <button type="submit" disabled={busy}
      className="inline-flex h-10 items-center justify-center gap-2 rounded-md bg-primary text-sm font-medium text-primary-foreground hover:bg-primary/90 disabled:opacity-60">
      {busy && <Loader2 className="h-4 w-4 animate-spin" />}{children}
    </button>
  )
}

export default function LoginPage() {
  return <Suspense><SignIn /></Suspense>
}
