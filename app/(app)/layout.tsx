import { cookies, headers } from 'next/headers'
import { redirect } from 'next/navigation'
import type { ReactNode } from 'react'
import { ConfirmProvider } from '@/components/confirm'
import { MeProvider } from '@/components/me'
import { Shell } from '@/components/shell'
import { ToastProvider } from '@/components/toast'
import { VaultDataProvider } from '@/components/vault-data'
import { VaultError } from '@/lib/policy'
import { clientIp, getVault } from '@/lib/server'
import { openSession, SESSION_COOKIE } from '@/lib/session'

export const dynamic = 'force-dynamic'

// Every signed-in page re-checks the person, so disabling them ends access at once.
export default async function SignedInLayout({ children }: { children: ReactNode }) {
  const session = openSession((await cookies()).get(SESSION_COOKIE)?.value)
  if (!session) redirect('/login')
  let principal
  try {
    principal = (await (await getVault()).authenticateSession(session.principalId, clientIp(await headers()), session.issuedAt)).principal
  } catch (error) {
    if (error instanceof VaultError && error.status === 401) redirect('/login?expired=1')
    throw error
  }
  return <MeProvider me={principal}><VaultDataProvider><ToastProvider><ConfirmProvider><Shell>{children}</Shell></ConfirmProvider></ToastProvider></VaultDataProvider></MeProvider>
}
