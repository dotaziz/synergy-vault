'use client'

import { createContext, useCallback, useContext, useRef, useState, type ReactNode } from 'react'
import { Button, Dialog } from '@/components/ui'

// In-app confirmation, used instead of the browser's confirm() pop-up.

interface ConfirmOptions { title: string; body?: ReactNode; confirmLabel?: string; danger?: boolean }
type Ask = (options: ConfirmOptions) => Promise<boolean>

const Context = createContext<Ask>(async () => false)

export function ConfirmProvider({ children }: { children: ReactNode }) {
  const [options, setOptions] = useState<ConfirmOptions | null>(null)
  const resolver = useRef<((answer: boolean) => void) | null>(null)

  const ask = useCallback<Ask>(next => new Promise<boolean>(resolve => {
    resolver.current?.(false)
    resolver.current = resolve
    setOptions(next)
  }), [])

  function answer(value: boolean) {
    resolver.current?.(value)
    resolver.current = null
    setOptions(null)
  }

  return (
    <Context.Provider value={ask}>
      {children}
      <Dialog open={!!options} onClose={() => answer(false)} title={options?.title ?? ''}>
        <div className="space-y-5">
          {options?.body && <div className="text-sm text-muted-foreground">{options.body}</div>}
          <div className="flex justify-end gap-2">
            <Button variant="ghost" onClick={() => answer(false)}>Cancel</Button>
            <Button variant={options?.danger ? 'danger' : 'primary'} onClick={() => answer(true)}>{options?.confirmLabel ?? 'Continue'}</Button>
          </div>
        </div>
      </Dialog>
    </Context.Provider>
  )
}

/** Returns a function that shows a confirmation dialog and resolves to the person's answer. */
export function useConfirm() { return useContext(Context) }
