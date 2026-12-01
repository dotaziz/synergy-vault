import type { Metadata } from 'next'
import { IBM_Plex_Mono, Public_Sans } from 'next/font/google'
import './globals.css'

// Same type as the Synergy Afriq support desk: Public Sans, and Plex Mono only for values that are code.
const sans = Public_Sans({ subsets: ['latin'], variable: '--font-sans', display: 'swap' })
const mono = IBM_Plex_Mono({ subsets: ['latin'], weight: ['400', '500', '600'], variable: '--font-mono', display: 'swap' })

export const metadata: Metadata = { title: 'Synergy Afriq Vault', robots: { index: false, follow: false }, icons: { icon: '/images/synergy-logo.png' } }

// Applies the saved (or system) theme before first paint, so dark mode never flashes light.
const themeScript = `try{var t=localStorage.getItem('vault-theme');if(t==='dark'||(!t&&matchMedia('(prefers-color-scheme: dark)').matches))document.documentElement.classList.add('dark')}catch(e){}`

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className={`${sans.variable} ${mono.variable}`} suppressHydrationWarning>
      <head><script dangerouslySetInnerHTML={{ __html: themeScript }} /></head>
      <body className="min-h-screen">{children}</body>
    </html>
  )
}
