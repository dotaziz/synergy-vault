'use client'

import Link from 'next/link'
import { useParams, usePathname } from 'next/navigation'
import { useEffect, useState, type ReactNode } from 'react'
import { BookOpen, ChevronRight, FolderLock, History, LogOut, PanelLeft, Plus, Search, Users } from 'lucide-react'
import { GuillocheBand } from '@/components/brand/guilloche'
import { Logo } from '@/components/brand/logo'
import { CommandPalette } from '@/components/command-palette'
import { useMe } from '@/components/me'
import { ProjectDialog } from '@/components/project-dialog'
import { ThemeToggle } from '@/components/theme-toggle'
import { folderHref, useVaultData } from '@/components/vault-data'
import { cn } from '@/lib/utils'

// Same frame as the Synergy Afriq support desk: white sidebar with the security-print brand block,
// a cyan bar on the active item, the person and theme toggle at the foot, and a slim top bar.

export function Shell({ children }: { children: ReactNode }) {
  const me = useMe()
  const pathname = usePathname()
  const [searching, setSearching] = useState(false)
  const [mobileOpen, setMobileOpen] = useState(false)
  const [collapsed, setCollapsed] = useState(false)
  const anyAdmin = me.grants.some(grant => grant.role === 'admin')
  const globalAdmin = me.grants.some(grant => grant.role === 'admin' && grant.tenant === '*' && grant.prefix === '')

  useEffect(() => {
    try { setCollapsed(localStorage.getItem('vault-sidebar') === 'collapsed') } catch { /* default: expanded */ }
    function onKey(event: KeyboardEvent) {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') { event.preventDefault(); setSearching(true) }
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'b') { event.preventDefault(); toggleCollapsed() }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  useEffect(() => { setMobileOpen(false) }, [pathname])

  function toggleCollapsed() {
    setCollapsed(current => {
      try { localStorage.setItem('vault-sidebar', current ? 'expanded' : 'collapsed') } catch { /* ignore */ }
      return !current
    })
  }

  async function signOut() {
    await fetch('/api/session', { method: 'DELETE' }).catch(() => undefined)
    window.location.assign('/login')
  }

  const sidebar = (compact: boolean) => (
    <nav aria-label="Vault" className="flex h-full flex-col">
      <div className={cn('relative overflow-hidden border-b border-border', compact ? 'px-2 py-4' : 'p-4 pb-4 pt-5')}>
        {!compact && <GuillocheBand className="pointer-events-none absolute inset-0 h-full w-full [mask-image:linear-gradient(to_right,transparent_68%,black_95%)]" />}
        <Link href="/" className={cn('relative flex items-center gap-3', compact && 'justify-center')}>
          <Logo size={compact ? 32 : 40} />
          {!compact && (
            <span className="flex flex-col leading-tight">
              <span className="text-base font-semibold text-foreground">Synergy Afriq</span>
              <span className="text-xs text-muted-foreground">Vault</span>
            </span>
          )}
        </Link>
      </div>

      <div className={cn('min-h-0 flex-1 overflow-y-auto custom-scrollbar', compact ? 'px-2 py-4' : 'px-3 py-5')}>
        <button onClick={() => setSearching(true)} title="Search (Ctrl K)"
          className={cn('mb-4 flex h-9 w-full items-center gap-2 rounded-md border border-input bg-card text-sm text-muted-foreground hover:bg-accent', compact ? 'justify-center' : 'px-3')}>
          <Search className="h-4 w-4 shrink-0" />
          {!compact && <><span className="flex-1 text-left">Search</span><kbd className="rounded border border-border px-1.5 font-mono text-[11px]">Ctrl K</kbd></>}
        </button>
        <ul className="space-y-1">
          <NavItem href="/" icon={FolderLock} label="Projects" compact={compact} active={pathname === '/'} />
          {!compact && <li><ProjectTree globalAdmin={globalAdmin} /></li>}
          {anyAdmin && <NavItem href="/audit" icon={History} label="Activity log" compact={compact} active={pathname.startsWith('/audit')} />}
          {globalAdmin && <NavItem href="/admin" icon={Users} label="People & access" compact={compact} active={pathname.startsWith('/admin')} />}
          <NavItem href="/docs" icon={BookOpen} label="API docs" compact={compact} active={pathname.startsWith('/docs')} />
        </ul>
      </div>

      <div className={cn('border-t border-border', compact ? 'p-2' : 'p-4')}>
        <div className={cn('flex items-center gap-3', compact && 'flex-col gap-2')}>
          <Initials name={me.name} />
          {!compact && (
            <div className="min-w-0 flex-1">
              <p className="truncate text-xs font-semibold text-foreground">{me.name}</p>
              <p className="truncate text-[11px] text-muted-foreground">{globalAdmin ? 'Administrator' : 'Staff'}</p>
            </div>
          )}
          <div className={cn('flex items-center gap-1', compact && 'flex-col')}>
            <ThemeToggle />
            <button onClick={() => void signOut()} title="Sign out" aria-label="Sign out"
              className="rounded-lg p-2 text-muted-foreground transition-colors hover:bg-gone-soft hover:text-gone">
              <LogOut className="h-4 w-4" />
            </button>
          </div>
        </div>
      </div>
    </nav>
  )

  return (
    <div className="flex min-h-screen">
      <aside className={cn('sticky top-0 hidden h-screen shrink-0 border-r border-border bg-sidebar transition-[width] md:block', collapsed ? 'w-16' : 'w-64')}>
        {sidebar(collapsed)}
      </aside>

      {mobileOpen && (
        <div className="fixed inset-0 z-40 md:hidden">
          <div className="absolute inset-0 bg-[#0f1828]/50" onClick={() => setMobileOpen(false)} />
          <div className="absolute inset-y-0 left-0 w-72 max-w-[85vw] bg-sidebar">{sidebar(false)}</div>
        </div>
      )}

      <div className="flex min-w-0 flex-1 flex-col">
        <header className="sticky top-0 z-10 flex h-16 shrink-0 items-center justify-between gap-2 border-b border-border bg-background px-4 md:px-6">
          <button onClick={() => (window.matchMedia('(min-width: 768px)').matches ? toggleCollapsed() : setMobileOpen(true))}
            className="-ml-1 rounded-lg p-2 text-muted-foreground hover:bg-accent hover:text-foreground" aria-label="Toggle sidebar" title="Toggle sidebar (Ctrl B)">
            <PanelLeft className="h-4 w-4" />
          </button>
          <div className="flex items-center gap-1">
            <button onClick={() => setSearching(true)} className="rounded-lg p-2 text-muted-foreground hover:bg-accent hover:text-foreground md:hidden" aria-label="Search"><Search className="h-4 w-4" /></button>
            <ThemeToggle className="md:hidden" />
          </div>
        </header>
        <main className="mx-auto flex w-full max-w-[1600px] min-h-0 flex-1 flex-col gap-6 p-4 md:p-8">{children}</main>
      </div>
      <CommandPalette open={searching} onClose={() => setSearching(false)} />
    </div>
  )
}

function NavItem({ href, icon: Icon, label, active, compact }: { href: string; icon: typeof FolderLock; label: string; active: boolean; compact: boolean }) {
  return (
    <li>
      <Link href={href} aria-current={active ? 'page' : undefined} title={compact ? label : undefined}
        className={cn('relative flex h-9 items-center gap-3 rounded-md text-sm transition-colors', compact ? 'justify-center' : 'px-3',
          active ? 'bg-accent font-medium text-primary before:absolute before:inset-y-1.5 before:left-0 before:w-[3px] before:rounded-full before:bg-brand' : 'text-foreground/75 hover:bg-accent hover:text-foreground')}>
        <Icon className={cn('h-4 w-4 shrink-0', !active && 'opacity-70')} />
        {!compact && <span>{label}</span>}
      </Link>
    </li>
  )
}

export function Initials({ name, className }: { name?: string | null; className?: string }) {
  const parts = (name || '?').split(/[\s._-]+/).filter(Boolean)
  const text = ((parts[0]?.[0] ?? '') + (parts[1]?.[0] ?? '')).toUpperCase() || '?'
  return <span aria-hidden="true" className={cn('flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-border text-[11px] font-bold text-muted-foreground', className)}>{text}</span>
}

/** Projects, with the open project's folders as an expandable tree. */
function ProjectTree({ globalAdmin }: { globalAdmin: boolean }) {
  const data = useVaultData()
  const params = useParams<{ project?: string; folder?: string[] }>()
  const current = params.project ? decodeURIComponent(params.project) : ''
  const folder = (params.folder ?? []).map(decodeURIComponent).join('/')
  const [creating, setCreating] = useState(false)

  useEffect(() => { if (!data.projects) void data.loadProjects().catch(() => undefined) }, [data])
  useEffect(() => { if (current && !data.folders[current]) void data.loadProject(current).catch(() => undefined) }, [current, data])

  return (
    <div className="mb-1 ml-5 border-l border-border pl-2">
      {data.projects === null ? <p className="px-2 py-1 text-xs text-muted-foreground">Loading…</p> : (
        <ul className="space-y-0.5">
          {data.projects.map(project => {
            const open = project.name === current
            return (
              <li key={project.name}>
                <Link href={folderHref(project.name)} aria-current={open && !folder ? 'page' : undefined}
                  className={cn('flex h-8 items-center rounded-md px-2 text-[13px] hover:bg-accent', open ? 'font-medium text-primary' : 'text-foreground/75', open && !folder && 'bg-accent')}>
                  <span className="truncate">{project.title ?? project.name}</span>
                </Link>
                {open && <FolderTree project={project.name} folders={data.folders[project.name] ?? []} parent="" current={folder} depth={1} />}
              </li>
            )
          })}
          {globalAdmin && (
            <li>
              <button onClick={() => setCreating(true)} className="flex h-8 w-full items-center gap-1.5 rounded-md px-2 text-[13px] text-muted-foreground hover:bg-accent hover:text-foreground">
                <Plus className="h-3.5 w-3.5" />New project
              </button>
            </li>
          )}
        </ul>
      )}
      <ProjectDialog open={creating} onClose={() => setCreating(false)} onCreated={id => { setCreating(false); void data.loadProjects(); window.location.assign(folderHref(id)) }} />
    </div>
  )
}

function FolderTree({ project, folders, parent, current, depth }: { project: string; folders: string[]; parent: string; current: string; depth: number }) {
  const children = folders.filter(path => (path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '') === parent)
  if (!children.length) return null
  return (
    <ul>
      {children.map(path => {
        // Folders on the way to the current one stay open; others open when visited.
        const expanded = current === path || current.startsWith(`${path}/`)
        const hasChildren = folders.some(item => item.startsWith(`${path}/`))
        return (
          <li key={path}>
            <Link href={folderHref(project, path)} aria-current={current === path ? 'page' : undefined} style={{ paddingLeft: `${0.25 + depth * 0.75}rem` }}
              className={cn('flex h-7 items-center gap-1 rounded-md pr-2 font-mono text-xs hover:bg-accent', current === path ? 'bg-accent font-semibold text-primary' : 'text-muted-foreground')}>
              <ChevronRight className={cn('h-3 w-3 shrink-0 transition-transform', expanded && 'rotate-90', !hasChildren && 'opacity-0')} />
              <span className="truncate">{path.split('/').pop()}</span>
            </Link>
            {expanded && <FolderTree project={project} folders={folders} parent={path} current={current} depth={depth + 1} />}
          </li>
        )
      })}
    </ul>
  )
}
