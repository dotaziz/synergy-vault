'use client'

import { useEffect, useRef, useState, type ReactNode } from 'react'
import { cn } from '@/lib/utils'

export interface MenuItem { label: string; icon?: ReactNode; onSelect: () => void; danger?: boolean; disabled?: boolean; hidden?: boolean }

/** A small dropdown menu: opens on click, closes on outside click or Escape, arrow keys move between items. */
export function Menu({ trigger, items, align = 'end', label }: { trigger: ReactNode; items: MenuItem[]; align?: 'start' | 'end'; label: string }) {
  const [open, setOpen] = useState(false)
  const root = useRef<HTMLDivElement>(null)
  const visible = items.filter(item => !item.hidden)

  useEffect(() => {
    if (!open) return
    const close = (event: MouseEvent) => { if (!root.current?.contains(event.target as Node)) setOpen(false) }
    document.addEventListener('mousedown', close)
    root.current?.querySelector<HTMLButtonElement>('[role=menuitem]:not(:disabled)')?.focus()
    return () => document.removeEventListener('mousedown', close)
  }, [open])

  function onKeyDown(event: React.KeyboardEvent) {
    if (event.key === 'Escape') { setOpen(false); root.current?.querySelector<HTMLButtonElement>('[aria-haspopup]')?.focus() }
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return
    event.preventDefault()
    const buttons = [...(root.current?.querySelectorAll<HTMLButtonElement>('[role=menuitem]:not(:disabled)') ?? [])]
    const index = buttons.indexOf(document.activeElement as HTMLButtonElement)
    buttons[(index + (event.key === 'ArrowDown' ? 1 : -1) + buttons.length) % buttons.length]?.focus()
  }

  if (!visible.length) return null
  return (
    <div ref={root} className="relative inline-block" onKeyDown={onKeyDown}>
      <button type="button" aria-haspopup="menu" aria-expanded={open} aria-label={label} onClick={event => { event.stopPropagation(); setOpen(!open) }}
        className="inline-flex h-8 items-center justify-center gap-1.5 rounded-md px-2 text-sm text-muted-foreground hover:bg-muted hover:text-foreground">
        {trigger}
      </button>
      {open && (
        <div role="menu" className={cn('absolute z-30 mt-1 min-w-48 rounded-md border border-border bg-card p-1 shadow-xl', align === 'end' ? 'right-0' : 'left-0')}>
          {visible.map(item => (
            <button key={item.label} role="menuitem" type="button" disabled={item.disabled}
              onClick={event => { event.stopPropagation(); setOpen(false); item.onSelect() }}
              className={cn('flex w-full items-center gap-2 rounded px-2.5 py-1.5 text-left text-sm hover:bg-muted focus:bg-muted focus:outline-none disabled:opacity-40',
                item.danger && 'text-gone')}>
              {item.icon}{item.label}
            </button>
          ))}
        </div>
      )}
    </div>
  )
}
