'use client'

import Link from 'next/link'
import { useEffect, useRef, useState } from 'react'
import { Loader2 } from 'lucide-react'
import { Logo } from '@/components/brand/logo'
import { Notice } from '@/components/ui'

// Opened from the sign-in email. The token is in the URL fragment (#t=…), which browsers never send
// to the server, and is posted once from here.
export default function VerifyPage() {
  const [error, setError] = useState('')
  const started = useRef(false)

  useEffect(() => {
    if (started.current) return
    started.current = true
    const token = new URLSearchParams(window.location.hash.slice(1)).get('t')
    history.replaceState(null, '', window.location.pathname)
    if (!token) { setError('This sign-in link is incomplete. Request a new one.'); return }
    fetch('/api/session/verify', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Vault-UI': '1' }, body: JSON.stringify({ token }) })
      .then(async response => {
        if (response.ok) return window.location.replace('/')
        const data = await response.json().catch(() => null)
        setError(data?.error?.message ?? 'This sign-in link did not work. Request a new one.')
      })
      .catch(() => setError('The vault could not be reached. Check your connection and try the link again.'))
  }, [])

  return (
    <main className="flex min-h-screen items-center justify-center bg-background p-6">
      <div className="w-full max-w-sm space-y-6">
        <div className="flex items-center gap-2.5"><Logo size={32} /><span className="text-base font-semibold">Synergy Afriq Vault</span></div>
        {error ? (
          <div className="space-y-4">
            <Notice>{error}</Notice>
            <Link href="/login" className="inline-flex h-10 w-full items-center justify-center rounded-md bg-primary text-sm font-medium text-primary-foreground hover:bg-primary/90">Back to sign in</Link>
          </div>
        ) : (
          <p className="flex items-center gap-2 text-sm text-muted-foreground"><Loader2 className="h-4 w-4 animate-spin" />Signing you in…</p>
        )}
      </div>
    </main>
  )
}
