'use client'

import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react'
import { Check, X } from 'lucide-react'
import { cn } from '@/lib/utils'

interface Toast { id: number; text: string; tone: 'ok' | 'error' }
const Context = createContext<(text: string, tone?: 'ok' | 'error') => void>(() => undefined)

/** Short confirmations such as "Copied", announced to screen readers. */
export function ToastProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<Toast[]>([])
  const layer = useRef<HTMLDivElement>(null)

  // Open dialogs sit in the browser's top layer; re-showing a popover puts the toasts above them.
  useEffect(() => {
    const element = layer.current as (HTMLDivElement & { showPopover?: () => void; hidePopover?: () => void }) | null
    if (!element?.showPopover) return
    try {
      if (element.matches(':popover-open')) element.hidePopover?.()
      if (toasts.length) element.showPopover()
    } catch { /* popover unsupported: the fixed position still works without dialogs */ }
  }, [toasts])
  const show = useCallback((text: string, tone: 'ok' | 'error' = 'ok') => {
    const id = Date.now() + Math.random()
    setToasts(current => [...current.slice(-2), { id, text, tone }])
    setTimeout(() => setToasts(current => current.filter(toast => toast.id !== id)), tone === 'error' ? 6000 : 2200)
  }, [])
  return (
    <Context.Provider value={show}>
      {children}
      <div ref={layer} popover="manual" aria-live="polite" className="pointer-events-none fixed inset-x-0 bottom-4 top-auto z-50 m-0 flex w-full flex-col items-center gap-2 overflow-visible border-0 bg-transparent p-0">
        {toasts.map(toast => (
          <div key={toast.id} className={cn('flex items-center gap-2 rounded-md px-3.5 py-2 text-sm font-medium shadow-lg',
            toast.tone === 'ok' ? 'bg-foreground text-background' : 'bg-gone text-white')}>
            {toast.tone === 'ok' ? <Check className="h-4 w-4" /> : <X className="h-4 w-4" />}{toast.text}
          </div>
        ))}
      </div>
    </Context.Provider>
  )
}

export function useToast() { return useContext(Context) }
