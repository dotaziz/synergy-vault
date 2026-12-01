'use client'

import { forwardRef, useEffect, useRef, useState, type ButtonHTMLAttributes, type InputHTMLAttributes, type ReactNode, type SelectHTMLAttributes, type TextareaHTMLAttributes } from 'react'
import { Check, Copy, Eye, EyeOff, Loader2, X } from 'lucide-react'
import { cn } from '@/lib/utils'

type Variant = 'primary' | 'secondary' | 'ghost' | 'danger'
const VARIANTS: Record<Variant, string> = {
  primary: 'bg-primary text-primary-foreground hover:bg-primary/90',
  secondary: 'border border-input bg-card hover:bg-accent',
  ghost: 'text-muted-foreground hover:bg-accent hover:text-foreground',
  danger: 'border border-gone/40 bg-card text-gone hover:bg-gone-soft',
}

export const Button = forwardRef<HTMLButtonElement, ButtonHTMLAttributes<HTMLButtonElement> & { variant?: Variant; size?: 'sm' | 'md'; busy?: boolean }>(
  function Button({ className, variant = 'secondary', size = 'md', busy, disabled, children, ...props }, ref) {
    return (
      <button ref={ref} disabled={disabled || busy} className={cn(
        'inline-flex items-center justify-center gap-1.5 rounded-md font-medium transition-colors disabled:pointer-events-none disabled:opacity-50',
        size === 'sm' ? 'h-8 px-3 text-xs' : 'h-9 px-4 text-sm', VARIANTS[variant], className)} {...props}>
        {busy && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
        {children}
      </button>
    )
  })

const field = 'w-full rounded-md border border-input bg-card px-3 text-sm placeholder:text-muted-foreground focus-visible:border-ring focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/40 disabled:opacity-50 dark:bg-input/30'

export const Input = forwardRef<HTMLInputElement, InputHTMLAttributes<HTMLInputElement>>(function Input({ className, ...props }, ref) {
  return <input ref={ref} className={cn(field, 'h-9', className)} {...props} />
})

export function Textarea({ className, ...props }: TextareaHTMLAttributes<HTMLTextAreaElement>) {
  return <textarea className={cn(field, 'min-h-24 py-2 font-mono', className)} {...props} />
}

export function Select({ className, children, ...props }: SelectHTMLAttributes<HTMLSelectElement>) {
  return <select className={cn(field, 'h-9', className)} {...props}>{children}</select>
}

export function Label({ children, hint }: { children: ReactNode; hint?: ReactNode }) {
  return (
    <span className="mb-1.5 block text-xs font-medium text-muted-foreground">
      {children}{hint && <span className="ml-1 font-normal opacity-80">{hint}</span>}
    </span>
  )
}

const BADGES: Record<string, string> = {
  enabled: 'bg-ok-soft text-ok',
  pending: 'bg-brass-soft text-brass-ink',
  disabled: 'bg-muted text-muted-foreground',
  destroyed: 'bg-gone-soft text-gone line-through decoration-1',
  ok: 'bg-ok-soft text-ok',
  denied: 'bg-brass-soft text-brass-ink',
  error: 'bg-gone-soft text-gone',
}

export function Badge({ children, tone }: { children: ReactNode; tone?: string }) {
  return <span className={cn('inline-flex w-fit items-center whitespace-nowrap rounded-full px-2 py-0.5 text-xs font-medium', BADGES[tone ?? ''] ?? 'bg-muted text-muted-foreground')}>{children}</span>
}

/** A secret path: quiet slashes, the final name in heavy ink. Paths are the vault's main identifier. */
export function PathText({ path, size = 'md' }: { path: string; size?: 'md' | 'lg' }) {
  const segments = path.split('/')
  const last = segments.pop()
  return (
    // Lines break after a slash; a single segment splits only if it cannot fit on a line at all.
    <span className={cn('font-mono [overflow-wrap:anywhere]', size === 'lg' ? 'text-xl leading-snug sm:text-2xl' : 'text-sm')}>
      {segments.map((segment, index) => (
        <span key={index} className="text-muted-foreground">{segment}<span className="px-[0.15em] opacity-50">/</span><wbr /></span>
      ))}
      <span className="font-semibold text-foreground">{last}</span>
    </span>
  )
}

export function Card({ className, children }: { className?: string; children: ReactNode }) {
  return <section className={cn('rounded-lg border border-border bg-card', className)}>{children}</section>
}

export function Notice({ tone = 'error', children }: { tone?: 'error' | 'info' | 'warn'; children: ReactNode }) {
  const tones = { error: 'border-gone/30 bg-gone-soft text-gone', info: 'border-border bg-muted text-muted-foreground', warn: 'border-brass/30 bg-brass-soft text-brass-ink' }
  return <div role={tone === 'error' ? 'alert' : 'status'} className={cn('rounded-md border px-3 py-2 text-sm', tones[tone])}>{children}</div>
}

/** A modal built on <dialog>, so focus trapping and Escape come from the browser. */
export function Dialog({ open, onClose, title, children, wide }: { open: boolean; onClose: () => void; title: string; children: ReactNode; wide?: boolean }) {
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const dialog = ref.current
    if (!dialog) return
    if (open && !dialog.open) {
      dialog.showModal()
      // showModal focuses the close button; start on the first field instead.
      dialog.querySelector<HTMLElement>('form input:not([type=checkbox]):not(:disabled), form textarea, form button[type=submit]')?.focus()
    }
    if (!open && dialog.open) dialog.close()
  }, [open])
  return (
    <dialog ref={ref} onClose={onClose} onCancel={onClose}
      className={cn('!my-auto w-[calc(100%-2rem)] rounded-lg border border-border bg-card p-0 text-foreground shadow-lg backdrop:bg-[#0f1828]/50', wide ? 'max-w-2xl' : 'max-w-md')}>
      {open && (
        <div className="p-5">
          <div className="mb-4 flex items-center justify-between gap-4">
            <h2 className="text-base font-semibold">{title}</h2>
            <button onClick={onClose} aria-label="Close" className="rounded p-1 text-muted-foreground hover:bg-muted hover:text-foreground"><X className="h-4 w-4" /></button>
          </div>
          {children}
        </div>
      )}
    </dialog>
  )
}

/** A panel that slides in from the right, built on <dialog> like Dialog. */
export function Drawer({ open, onClose, label, children }: { open: boolean; onClose: () => void; label: string; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const dialog = ref.current
    if (!dialog) return
    if (open && !dialog.open) dialog.showModal()
    if (!open && dialog.open) dialog.close()
  }, [open])
  return (
    <dialog ref={ref} aria-label={label} onClose={onClose} onCancel={onClose}
      className="fixed inset-y-0 left-auto right-0 !m-0 h-dvh max-h-none w-full max-w-2xl border-l border-border bg-background p-0 text-foreground shadow-lg backdrop:bg-[#0f1828]/40 sm:w-[min(42rem,92vw)]">
      {open && children}
    </dialog>
  )
}

export function CopyButton({ value, label = 'Copy' }: { value: string; label?: string }) {
  const [state, setState] = useState<'idle' | 'copied' | 'blocked'>('idle')
  async function copy() {
    try {
      await navigator.clipboard.writeText(value)
      setState('copied')
    } catch {
      // Clipboard blocked by the browser: the value stays visible to select by hand.
      setState('blocked')
    }
    setTimeout(() => setState('idle'), 2500)
  }
  const copied = state === 'copied'
  return (
    <Button type="button" size="sm" variant="ghost" onClick={copy} aria-label={label}>
      {copied ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}{copied ? 'Copied' : state === 'blocked' ? 'Select to copy' : label}
    </Button>
  )
}

/** Shows a secret value masked, with reveal and copy. */
export function SecretValue({ value }: { value: string }) {
  const [shown, setShown] = useState(false)
  return (
    <div className="flex items-start gap-1 rounded-md border border-primary/30 bg-accent p-1.5 pl-3">
      <code className="min-w-0 flex-1 whitespace-pre-wrap break-all py-1 font-mono text-[15px] text-foreground">{shown ? value : '•'.repeat(Math.min(value.length, 20))}</code>
      <Button type="button" size="sm" variant="ghost" onClick={() => setShown(!shown)} aria-label={shown ? 'Hide' : 'Show'}>
        {shown ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
      </Button>
      <CopyButton value={value} />
    </div>
  )
}

export function Empty({ children }: { children: ReactNode }) {
  return <p className="px-4 py-10 text-center text-sm text-muted-foreground">{children}</p>
}
