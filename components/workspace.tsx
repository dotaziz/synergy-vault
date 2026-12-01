'use client'

import { useEffect, useState, type ReactNode } from 'react'
import { ArrowLeft, Search } from 'lucide-react'
import { ResizableHandle, ResizablePanel, ResizablePanelGroup } from '@/components/resizable'
import { cn } from '@/lib/utils'

// Workspace building blocks shared with the Synergy Afriq support desk (components/admin/master-detail there).

export function useIsMobile() {
  const [mobile, setMobile] = useState(false)
  useEffect(() => {
    const query = window.matchMedia('(max-width: 767px)')
    const update = () => setMobile(query.matches)
    update()
    query.addEventListener('change', update)
    return () => query.removeEventListener('change', update)
  }, [])
  return mobile
}

/** Page title row shared by pages. */
export function PageHeader({ title, description, actions, above }: { title: ReactNode; description?: ReactNode; actions?: ReactNode; above?: ReactNode }) {
  return (
    <div className="space-y-1">
      {above}
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div className="min-w-0">
          <h1 className="break-words text-2xl font-semibold tracking-tight">{title}</h1>
          {description && <p className="text-sm text-muted-foreground">{description}</p>}
        </div>
        {actions && <div className="flex items-center gap-2">{actions}</div>}
      </div>
    </div>
  )
}

/**
 * Resizable list | detail workspace. Pane sizes persist per `storageKey`.
 * On small screens only one pane shows: the detail when `showDetailOnMobile`, else the list.
 */
export function MasterDetail({ list, detail, storageKey, showDetailOnMobile = false, listDefaultSize = 36 }: {
  list: ReactNode; detail: ReactNode; storageKey: string; showDetailOnMobile?: boolean; listDefaultSize?: number
}) {
  const mobile = useIsMobile()
  const frame = 'min-h-[26rem] flex-1 overflow-hidden rounded-lg border border-border bg-card md:h-[calc(100dvh-13rem)] md:flex-none'
  if (mobile) return <div className={cn(frame, 'flex')}><div className="flex min-w-0 flex-1 flex-col">{showDetailOnMobile ? detail : list}</div></div>
  return (
    <div className={frame}>
      {/* Fixed ids: the library otherwise uses React's useId, and finds its group in the DOM by that id.
          An id that differs from the rendered element (e.g. after a hydration mismatch) crashes the page. */}
      <ResizablePanelGroup id={`${storageKey}-group`} direction="horizontal" autoSaveId={storageKey}>
        <ResizablePanel id={`${storageKey}-list`} order={1} defaultSize={listDefaultSize} minSize={22} maxSize={55}>
          <div className="flex h-full min-h-0 flex-col">{list}</div>
        </ResizablePanel>
        <ResizableHandle id={`${storageKey}-handle`} />
        <ResizablePanel id={`${storageKey}-detail`} order={2} defaultSize={100 - listDefaultSize} minSize={40}>
          <div className="flex h-full min-w-0 flex-col">{detail}</div>
        </ResizablePanel>
      </ResizablePanelGroup>
    </div>
  )
}

/** List pane with a search box, optional toolbar, scrolling body and footer. */
export function ListPane({ search, onSearch, searchPlaceholder, inputId, toolbar, footer, children }: {
  search: string; onSearch: (value: string) => void; searchPlaceholder: string; inputId?: string; toolbar?: ReactNode; footer?: ReactNode; children: ReactNode
}) {
  return (
    <>
      <div className="space-y-2 border-b border-border p-3">
        <div className="relative">
          <Search className="absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
          <input id={inputId} value={search} onChange={event => onSearch(event.target.value)} placeholder={searchPlaceholder} aria-label={searchPlaceholder}
            className="h-9 w-full rounded-md border border-input bg-card pl-8 pr-3 text-sm placeholder:text-muted-foreground focus-visible:border-ring focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/40 dark:bg-input/30" />
        </div>
        {toolbar}
      </div>
      <ul className="custom-scrollbar flex-1 overflow-y-auto">{children}</ul>
      {footer && <div className="border-t border-border px-4 py-2 text-[11px] text-muted-foreground">{footer}</div>}
    </>
  )
}

export function ListRow({ selected, onClick, leading, title, subtitle, trailing, meta }: {
  selected?: boolean; onClick: () => void; leading?: ReactNode; title: ReactNode; subtitle?: ReactNode; trailing?: ReactNode; meta?: ReactNode
}) {
  return (
    <li className={cn('relative flex items-center border-b border-border transition-colors', selected ? 'bg-primary/[0.06]' : 'hover:bg-muted/50')}>
      {selected && <span className="absolute inset-y-0 left-0 w-0.5 bg-primary" />}
      <button type="button" onClick={onClick} aria-current={selected ? 'true' : undefined} className="flex min-w-0 flex-1 items-center gap-3 px-4 py-3 text-left">
        {leading}
        <div className="min-w-0 flex-1">
          <p className="truncate text-sm font-medium text-foreground">{title}</p>
          {subtitle && <p className="truncate text-xs text-muted-foreground">{subtitle}</p>}
          {meta && <div className="mt-1.5 flex flex-wrap items-center gap-2 text-[11px] text-muted-foreground">{meta}</div>}
        </div>
      </button>
      {trailing && <div className="shrink-0 pr-3">{trailing}</div>}
    </li>
  )
}

export function EmptyListRow({ icon, title, hint, action }: { icon: ReactNode; title: string; hint?: string; action?: ReactNode }) {
  return (
    <li className="flex flex-col items-center gap-2 px-6 py-16 text-center">
      <span className="text-muted-foreground/60">{icon}</span>
      <p className="text-sm font-medium">{title}</p>
      {hint && <p className="text-xs text-muted-foreground">{hint}</p>}
      {action && <div className="mt-2 flex flex-wrap justify-center gap-2">{action}</div>}
    </li>
  )
}

/** Header for the detail pane: title, description, actions, and a back button on mobile. */
export function DetailHeader({ title, description, actions, onBack }: { title: ReactNode; description?: ReactNode; actions?: ReactNode; onBack?: () => void }) {
  const mobile = useIsMobile()
  return (
    <header className="flex flex-wrap items-center gap-x-4 gap-y-2 border-b border-border px-6 py-4">
      {mobile && onBack && (
        <button onClick={onBack} aria-label="Back to list" className="-ml-2 rounded-md p-2 text-muted-foreground hover:bg-accent"><ArrowLeft className="h-4 w-4" /></button>
      )}
      <div className="min-w-0 flex-1">
        <h2 className="truncate text-base font-semibold">{title}</h2>
        {description && <p className="text-xs text-muted-foreground">{description}</p>}
      </div>
      {actions && <div className="flex items-center gap-2">{actions}</div>}
    </header>
  )
}

/** Icon tile used as the leading element of list rows. */
export function Tile({ children, className }: { children: ReactNode; className?: string }) {
  return <span className={cn('flex h-8 w-8 shrink-0 items-center justify-center rounded-md bg-muted text-muted-foreground', className)}>{children}</span>
}
