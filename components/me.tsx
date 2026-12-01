'use client'

import { createContext, useContext, type ReactNode } from 'react'
import type { Me } from '@/lib/client'

const MeContext = createContext<Me | null>(null)

export function MeProvider({ me, children }: { me: Me; children: ReactNode }) {
  return <MeContext.Provider value={me}>{children}</MeContext.Provider>
}

export function useMe() {
  const me = useContext(MeContext)
  if (!me) throw new Error('useMe is used outside the signed-in layout')
  return me
}
