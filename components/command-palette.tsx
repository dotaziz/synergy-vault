'use client'

import { useEffect, useMemo, useRef, useState } from 'react'
import { useRouter } from 'next/navigation'
import { Folder, FolderLock, KeyRound, Loader2, Search } from 'lucide-react'
import { folderHref, secretHref, useVaultData } from '@/components/vault-data'
import { cn } from '@/lib/utils'

interface Result { key: string; kind: 'project' | 'folder' | 'secret'; title: string; detail: string; href: string }

/** Ctrl+K / Cmd+K: find any project, folder or secret by name across every project. */
export function CommandPalette({ open, onClose }: { open: boolean; onClose: () => void }) {
  const router = useRouter()
  const data = useVaultData()
  const dialog = useRef<HTMLDialogElement>(null)
  const [query, setQuery] = useState('')
  const [active, setActive] = useState(0)
  const [loading, setLoading] = useState(false)

  useEffect(() => {
    const element = dialog.current
    if (!element) return
    if (open && !element.open) {
      element.showModal()
      setQuery(''); setActive(0); setLoading(true)
      void data.loadAll().finally(() => setLoading(false))
    }
    if (!open && element.open) element.close()
    // Reload only when the palette opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open])

  const results = useMemo<Result[]>(() => {
    const words = query.toLowerCase().split(/\s+/).filter(Boolean)
    const matches = (text: string) => words.every(word => text.toLowerCase().includes(word))
    const all: Result[] = []
    for (const project of data.projects ?? []) {
      const title = project.title ?? project.name
      all.push({ key: `p:${project.name}`, kind: 'project', title, detail: 'Project', href: folderHref(project.name) })
      for (const folder of data.folders[project.name] ?? []) all.push({ key: `f:${project.name}:${folder}`, kind: 'folder', title: folder.split('/').pop()!, detail: `${title} / ${folder}`, href: folderHref(project.name, folder) })
      for (const secret of data.secrets[project.name] ?? []) all.push({ key: `s:${project.name}:${secret.path}`, kind: 'secret', title: secret.path.split('/').pop()!, detail: `${title} / ${secret.path}`, href: secretHref(project.name, secret.path) })
    }
    const found = words.length ? all.filter(item => matches(`${item.title} ${item.detail}`)) : all.filter(item => item.kind === 'project')
    // Secrets first when searching: they are what people look for most.
    const order = { secret: 0, folder: 1, project: 2 }
    return (words.length ? found.sort((a, b) => order[a.kind] - order[b.kind]) : found).slice(0, 40)
  }, [data.projects, data.folders, data.secrets, query])

  function go(result: Result | undefined) {
    if (!result) return
    onClose()
    router.push(result.href)
  }

  function onKeyDown(event: React.KeyboardEvent) {
    if (event.key === 'ArrowDown') { event.preventDefault(); setActive(index => Math.min(index + 1, results.length - 1)) }
    if (event.key === 'ArrowUp') { event.preventDefault(); setActive(index => Math.max(index - 1, 0)) }
    if (event.key === 'Enter') { event.preventDefault(); go(results[active]) }
  }

  const icons = { project: <FolderLock className="h-4 w-4 text-primary" />, folder: <Folder className="h-4 w-4 text-primary" />, secret: <KeyRound className="h-4 w-4 text-muted-foreground" /> }

  return (
    <dialog ref={dialog} onClose={onClose} onCancel={onClose} aria-label="Search the vault"
      className="mt-[12vh] w-[calc(100%-2rem)] max-w-xl rounded-lg border border-border bg-card p-0 text-foreground shadow-2xl backdrop:bg-[#16202e]/50">
      {open && (
        <div onKeyDown={onKeyDown}>
          <div className="flex items-center gap-3 border-b border-border px-4">
            <Search className="h-4 w-4 text-muted-foreground" />
            <input autoFocus value={query} onChange={event => { setQuery(event.target.value); setActive(0) }} placeholder="Find a secret, folder or project"
              className="h-12 flex-1 bg-transparent text-[15px] outline-none placeholder:text-muted-foreground" aria-label="Search" role="combobox" aria-expanded="true" aria-controls="palette-results" />
            {loading && <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" />}
          </div>
          <ul id="palette-results" role="listbox" className="max-h-[50vh] overflow-y-auto p-1.5">
            {results.length === 0 && <li className="px-3 py-6 text-center text-sm text-muted-foreground">{loading ? 'Loading…' : 'Nothing found.'}</li>}
            {results.map((result, index) => (
              <li key={result.key} role="option" aria-selected={index === active}>
                <button type="button" onMouseMove={() => setActive(index)} onClick={() => go(result)}
                  className={cn('flex w-full items-center gap-3 rounded-md px-3 py-2 text-left', index === active && 'bg-muted')}>
                  {icons[result.kind]}
                  <span className="min-w-0 flex-1">
                    <span className={cn('block truncate text-sm font-medium', result.kind !== 'project' && 'font-mono')}>{result.title}</span>
                    <span className="block truncate text-xs text-muted-foreground">{result.detail}</span>
                  </span>
                </button>
              </li>
            ))}
          </ul>
          <p className="border-t border-border px-4 py-2 text-xs text-muted-foreground">Arrow keys to move, Enter to open, Esc to close</p>
        </div>
      )}
    </dialog>
  )
}
