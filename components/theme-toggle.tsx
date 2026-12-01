'use client'

import { Moon, Sun } from 'lucide-react'
import { cn } from '@/lib/utils'

export function ThemeToggle({ className }: { className?: string }) {
  function toggle() {
    const dark = document.documentElement.classList.toggle('dark')
    try { localStorage.setItem('vault-theme', dark ? 'dark' : 'light') } catch { /* private mode: the choice lasts this page */ }
  }
  return (
    <button onClick={toggle} title="Toggle theme" aria-label="Toggle dark mode"
      className={cn('rounded-lg p-2 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground', className)}>
      <Sun className="h-4 w-4 dark:hidden" /><Moon className="hidden h-4 w-4 dark:block" />
    </button>
  )
}
