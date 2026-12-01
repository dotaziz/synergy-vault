'use client'

import Link from 'next/link'
import { Suspense, use, useCallback, useEffect, useMemo, useState, type FormEvent } from 'react'
import { usePathname, useRouter, useSearchParams } from 'next/navigation'
import { ArrowUp, ChevronRight, Copy, Download, Folder, FolderOpen, FolderPlus, KeyRound, MoreHorizontal, Plus, Search, Trash2, Upload } from 'lucide-react'
import { Menu } from '@/components/menu'
import { useMe } from '@/components/me'
import { NewSecretDialog } from '@/components/new-secret'
import { SecretPanel } from '@/components/secret-panel'
import { useToast } from '@/components/toast'
import { Badge, Button, Dialog, Input, Label, Notice, Textarea } from '@/components/ui'
import { EmptyListRow, ListPane, ListRow, MasterDetail, PageHeader, Tile } from '@/components/workspace'
import { folderHref, projectTitle, useVaultData } from '@/components/vault-data'
import { call, can, errorText } from '@/lib/client'
import { formatEnv, parseEnv } from '@/lib/env'
import { formatDay } from '@/lib/utils'

const parentOf = (path: string) => path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : ''
const nameOf = (path: string) => path.slice(path.lastIndexOf('/') + 1)
const isUnder = (path: string, folder: string) => !folder || path.startsWith(`${folder}/`)

type DialogKind = 'secret' | 'folder' | 'import' | 'download' | 'delete-folder' | null

function Explorer({ params }: { params: Promise<{ project: string; folder?: string[] }> }) {
  const route = use(params)
  const tenant = decodeURIComponent(route.project)
  const folder = (route.folder ?? []).map(decodeURIComponent).join('/')
  const me = useMe()
  const data = useVaultData()
  const toast = useToast()
  const router = useRouter()
  const pathname = usePathname()
  const search = useSearchParams()
  const selected = search.get('secret')

  const [revealed, setRevealed] = useState<Record<string, string>>({})
  const [query, setQuery] = useState('')
  const [error, setError] = useState('')
  const [dialog, setDialog] = useState<DialogKind>(null)

  const refresh = useCallback(() => {
    setError('')
    void data.loadProject(tenant).catch(failure => setError(errorText(failure)))
    void data.loadProjects().catch(() => undefined)
  }, [data, tenant])

  // Load once per project; the sidebar may already have.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { if (!data.secrets[tenant]) refresh(); if (!data.projects) void data.loadProjects().catch(() => undefined) }, [tenant])
  useEffect(() => { setQuery('') }, [folder])

  // "n" adds a secret, "/" jumps to the filter, as in most developer tools.
  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      const target = event.target as HTMLElement
      if (['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName) || target.isContentEditable || event.ctrlKey || event.metaKey || document.querySelector('dialog[open]')) return
      if (event.key === '/') { event.preventDefault(); document.getElementById('folder-filter')?.focus() }
      if (event.key === 'n' && mayCreate) { event.preventDefault(); setDialog('secret') }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  })

  const secrets = data.secrets[tenant]
  const loadedFolders = data.folders[tenant]
  const folders = useMemo(() => loadedFolders ?? [], [loadedFolders])
  const view = useMemo(() => {
    const all = secrets ?? []
    const words = query.toLowerCase().split(/\s+/).filter(Boolean)
    if (words.length) {
      const matches = (text: string) => words.every(word => text.toLowerCase().includes(word))
      return {
        folders: folders.filter(path => isUnder(path, folder) && matches(path)),
        secrets: all.filter(secret => isUnder(secret.path, folder) && matches([secret.path, secret.type, ...Object.entries(secret.labels).map(([key, value]) => `${key}=${value}`)].join(' '))),
        searching: true,
      }
    }
    return { folders: folders.filter(path => parentOf(path) === folder), secrets: all.filter(secret => parentOf(secret.path) === folder), searching: false }
  }, [secrets, folders, folder, query])

  const href = (path: string) => folderHref(tenant, path)
  const select = (path: string) => router.replace(`${pathname}?secret=${encodeURIComponent(path)}`, { scroll: false })
  const clearSelection = useCallback(() => router.replace(pathname, { scroll: false }), [router, pathname])
  const countUnder = (path: string) => (secrets ?? []).filter(secret => secret.path.startsWith(`${path}/`)).length
  const crumbs = folder ? folder.split('/').map((segment, index, all) => ({ name: segment, path: all.slice(0, index + 1).join('/') })) : []
  const mayCreate = can(me, 'create', tenant, folder ? `${folder}/new` : 'new')
  const relative = (path: string) => folder ? path.slice(folder.length + 1) : path
  const title = projectTitle(data.projects, tenant)
  const description = folder ? undefined : data.projects?.find(project => project.name === tenant)?.description ?? undefined
  const directSecrets = (secrets ?? []).filter(secret => parentOf(secret.path) === folder && secret.latest)
  const total = view.folders.length + view.secrets.length

  async function copy(path: string) {
    try {
      let value = revealed[path]
      if (value === undefined) {
        value = (await call<{ value: string }>('versions.access', { tenant, path, purpose: 'Copied in the vault UI' })).value
        setRevealed(current => ({ ...current, [path]: value as string }))
      }
      await navigator.clipboard.writeText(value)
      toast(`Copied ${nameOf(path)}`)
    } catch (failure) {
      toast(failure instanceof Error && failure.name === 'NotAllowedError' ? 'The browser blocked copying' : errorText(failure), 'error')
    }
  }

  const breadcrumb = (
    <nav aria-label="Breadcrumb" className="flex flex-wrap items-center gap-1 text-sm text-muted-foreground">
      <Link href="/" className="hover:text-foreground">Projects</Link>
      <ChevronRight className="h-3.5 w-3.5" aria-hidden="true" />
      {crumbs.length ? <Link href={href('')} className="hover:text-foreground">{title}</Link> : <span className="text-foreground">{title}</span>}
      {crumbs.map((crumb, index) => (
        <span key={crumb.path} className="flex items-center gap-1">
          <ChevronRight className="h-3.5 w-3.5" aria-hidden="true" />
          {index === crumbs.length - 1 ? <span className="font-mono text-foreground">{crumb.name}</span> : <Link href={href(crumb.path)} className="font-mono hover:text-foreground">{crumb.name}</Link>}
        </span>
      ))}
    </nav>
  )

  const list = (
    <ListPane inputId="folder-filter" search={query} onSearch={setQuery}
      searchPlaceholder={folder ? `Search ${nameOf(folder)} and its folders` : 'Search this project'}
      footer={secrets ? `${view.secrets.length} ${view.secrets.length === 1 ? 'secret' : 'secrets'}${view.folders.length ? `, ${view.folders.length} ${view.folders.length === 1 ? 'folder' : 'folders'}` : ''}` : undefined}>
      {folder && !view.searching && (
        <ListRow onClick={() => router.push(href(parentOf(folder)))} title=".." subtitle={parentOf(folder) ? `Up to ${nameOf(parentOf(folder))}` : `Up to ${title}`}
          leading={<Tile><ArrowUp className="h-4 w-4" /></Tile>} />
      )}
      {view.folders.map(path => (
        <ListRow key={`folder:${path}`} onClick={() => router.push(href(path))} title={<span className="font-mono">{view.searching ? relative(path) : nameOf(path)}</span>}
          subtitle={`${countUnder(path)} ${countUnder(path) === 1 ? 'secret' : 'secrets'}`}
          leading={<Tile className="bg-accent text-primary"><Folder className="h-4 w-4" /></Tile>} trailing={<ChevronRight className="h-4 w-4 text-muted-foreground" />} />
      ))}
      {view.secrets.map(secret => {
        const due = secret.nextRotationAt && new Date(secret.nextRotationAt).getTime() <= Date.now()
        return (
          <ListRow key={secret.path} selected={selected === secret.path} onClick={() => select(secret.path)}
            leading={<Tile><KeyRound className="h-4 w-4" /></Tile>}
            title={<span className="font-mono">{view.searching ? relative(secret.path) : nameOf(secret.path)}</span>}
            subtitle={`${secret.type.replace('_', ' ')}${secret.latest ? `, version ${secret.latest}` : ', no value yet'}, updated ${formatDay(secret.updatedAt)}`}
            meta={(secret.pending > 0 || due || !secret.latest) ? <>{!secret.latest && !secret.pending && <Badge tone="pending">needs a value</Badge>}{secret.pending > 0 && <Badge tone="pending">waiting to be applied</Badge>}{due && <Badge tone="pending">rotation due</Badge>}</> : undefined}
            trailing={secret.latest && can(me, 'access', tenant, secret.path)
              ? <Button size="sm" variant="ghost" onClick={() => void copy(secret.path)} aria-label={`Copy ${nameOf(secret.path)}`} title="Copy value"><Copy className="h-3.5 w-3.5" /></Button>
              : undefined} />
        )
      })}
      {secrets === undefined && <EmptyListRow icon={<KeyRound className="h-8 w-8" />} title="Loading…" />}
      {secrets !== undefined && total === 0 && (
        view.searching
          ? <EmptyListRow icon={<Search className="h-8 w-8" />} title="Nothing found" hint="Try a different name, type or label." />
          : <EmptyListRow icon={<FolderOpen className="h-8 w-8" />} title="This folder is empty" hint={mayCreate ? 'Add a secret, import a .env file, or make a folder.' : undefined}
              action={mayCreate ? <>
                <Button size="sm" variant="primary" onClick={() => setDialog('secret')}><Plus className="h-3.5 w-3.5" />Add a secret</Button>
                <Button size="sm" onClick={() => setDialog('import')}><Upload className="h-3.5 w-3.5" />Import .env</Button>
              </> : undefined} />
      )}
    </ListPane>
  )

  const detail = selected
    ? <SecretPanel key={selected} tenant={tenant} path={selected} onChanged={refresh} onClose={clearSelection} />
    : (
      <div className="flex flex-1 flex-col items-center justify-center gap-2 p-10 text-center">
        <KeyRound className="h-8 w-8 text-muted-foreground/60" />
        <p className="text-sm font-medium">Select a secret</p>
        <p className="max-w-xs text-xs text-muted-foreground">Its value, history and activity show here. Use the copy button in the list to grab a value without opening it.</p>
      </div>
    )

  return (
    <>
      <PageHeader above={breadcrumb} title={folder ? <span className="font-mono">{nameOf(folder)}</span> : title} description={description}
        actions={<>
          <Menu label="More actions" trigger={<><MoreHorizontal className="h-4 w-4" /><span className="hidden sm:inline">More</span></>} items={[
            { label: 'New folder', icon: <FolderPlus className="h-4 w-4" />, onSelect: () => setDialog('folder'), hidden: !mayCreate },
            { label: 'Import from .env', icon: <Upload className="h-4 w-4" />, onSelect: () => setDialog('import'), hidden: !mayCreate },
            { label: 'Download as .env', icon: <Download className="h-4 w-4" />, onSelect: () => setDialog('download'), disabled: !directSecrets.length },
            { label: 'Delete this folder', icon: <Trash2 className="h-4 w-4" />, onSelect: () => setDialog('delete-folder'), danger: true, hidden: !folder || !mayCreate },
          ]} />
          {mayCreate && <Button variant="primary" onClick={() => setDialog('secret')} title="New secret (n)"><Plus className="h-4 w-4" />New secret</Button>}
        </>} />
      {error && <Notice>{error}</Notice>}

      <MasterDetail storageKey="vault-explorer" list={list} detail={detail} showDetailOnMobile={!!selected} />

      <NewSecretDialog open={dialog === 'secret'} tenant={tenant} folder={folder} onClose={() => setDialog(null)}
        onCreated={path => { setDialog(null); toast('Saved'); refresh(); select(path) }} />
      <NewFolderDialog open={dialog === 'folder'} tenant={tenant} folder={folder} onClose={() => setDialog(null)}
        onCreated={path => { setDialog(null); refresh(); router.push(href(path)) }} />
      <ImportDialog open={dialog === 'import'} tenant={tenant} folder={folder} existing={(secrets ?? []).map(secret => secret.path)} onClose={() => setDialog(null)}
        onDone={count => { setDialog(null); toast(`Imported ${count} ${count === 1 ? 'secret' : 'secrets'}`); refresh() }} />
      <DownloadDialog open={dialog === 'download'} tenant={tenant} folder={folder} count={directSecrets.length} onClose={() => setDialog(null)} />
      <DeleteFolderDialog open={dialog === 'delete-folder'} tenant={tenant} folder={folder} onClose={() => setDialog(null)}
        onDeleted={() => { setDialog(null); toast('Folder deleted'); refresh(); router.push(href(parentOf(folder))) }} />
    </>
  )
}

function useDialogForm(open: boolean) {
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  useEffect(() => { if (open) { setError(''); setBusy(false) } }, [open])
  async function run(work: () => Promise<void>) {
    setBusy(true)
    setError('')
    try { await work() } catch (failure) { setError(errorText(failure)); setBusy(false) }
  }
  return { error, busy, run }
}

function NewFolderDialog({ open, tenant, folder, onClose, onCreated }: { open: boolean; tenant: string; folder: string; onClose: () => void; onCreated: (path: string) => void }) {
  const form = useDialogForm(open)
  const [name, setName] = useState('')
  useEffect(() => { if (open) setName('') }, [open])
  const clean = name.trim().replace(/^\/+|\/+$/g, '')
  const path = folder ? `${folder}/${clean}` : clean
  return (
    <Dialog open={open} onClose={() => !form.busy && onClose()} title="New folder">
      <form onSubmit={(event: FormEvent) => { event.preventDefault(); void form.run(async () => { await call('folders.create', { tenant, path }); onCreated(path) }) }} className="space-y-4">
        {form.error && <Notice>{form.error}</Notice>}
        <label className="block">
          <Label hint="use / to create nested folders at once">Name</Label>
          <Input required className="font-mono" value={name} onChange={event => setName(event.target.value)} placeholder="production" spellCheck={false} />
        </label>
        {folder && <p className="text-xs text-muted-foreground">Created inside <span className="font-mono">{folder}</span>.</p>}
        <div className="flex justify-end gap-2">
          <Button type="button" variant="ghost" onClick={onClose} disabled={form.busy}>Cancel</Button>
          <Button type="submit" variant="primary" busy={form.busy}>Create folder</Button>
        </div>
      </form>
    </Dialog>
  )
}

/** Paste a .env file; new names become secrets, existing ones get a new value. */
function ImportDialog({ open, tenant, folder, existing, onClose, onDone }: { open: boolean; tenant: string; folder: string; existing: string[]; onClose: () => void; onDone: (count: number) => void }) {
  const form = useDialogForm(open)
  const [text, setText] = useState('')
  const [progress, setProgress] = useState(0)
  useEffect(() => { if (open) { setText(''); setProgress(0) } }, [open])
  const parsed = useMemo(() => parseEnv(text), [text])
  const pathOf = (name: string) => folder ? `${folder}/${name}` : name
  const updates = parsed.entries.filter(entry => existing.includes(pathOf(entry.name))).length

  async function readFile(file: File | undefined) {
    if (file) setText(await file.text())
  }

  return (
    <Dialog open={open} onClose={() => !form.busy && onClose()} title="Import from .env" wide>
      <form onSubmit={event => { event.preventDefault(); void form.run(async () => {
        let done = 0
        for (const entry of parsed.entries) {
          const path = pathOf(entry.name)
          await call('secrets.ensure', { tenant, path, type: /KEY|TOKEN|SECRET/i.test(entry.name) && !/PASSWORD|PASS$/i.test(entry.name) ? 'api_key' : 'password' })
            .catch(async failure => { if (!(failure instanceof Error && /exists as a/.test(failure.message))) throw failure })
          await call('versions.add', { tenant, path, value: entry.value, purpose: 'Imported from a .env file in the vault UI' })
          setProgress(++done)
        }
        onDone(done)
      }) }} className="space-y-4">
        {form.error && <Notice>{form.error}{progress > 0 && ` (${progress} saved before the error)`}</Notice>}
        <p className="text-sm text-muted-foreground">Paste the file or choose it. Each line becomes a secret in <span className="font-mono">{folder || 'the project root'}</span>; names that already exist get the new value, and their old value stays in History.</p>
        <Textarea className="min-h-40 text-sm" value={text} onChange={event => setText(event.target.value)} placeholder={'DB_HOST=10.0.0.4\nDB_PASSWORD=…\nJWT_SECRET=…'} spellCheck={false} />
        <input type="file" accept=".env,text/plain" onChange={event => void readFile(event.target.files?.[0])} className="block text-sm text-muted-foreground file:mr-3 file:rounded-md file:border file:border-input file:bg-card file:px-3 file:py-1.5 file:text-sm" />
        {text && (
          <p className="text-sm">
            {parsed.entries.length} found: {parsed.entries.length - updates} new, {updates} updated.
            {parsed.problems.length > 0 && <span className="block text-xs text-gone">Skipped: {parsed.problems.slice(0, 3).join('; ')}{parsed.problems.length > 3 ? ` and ${parsed.problems.length - 3} more` : ''}.</span>}
          </p>
        )}
        <div className="flex justify-end gap-2">
          <Button type="button" variant="ghost" onClick={onClose} disabled={form.busy}>Cancel</Button>
          <Button type="submit" variant="primary" busy={form.busy} disabled={!parsed.entries.length}>
            {form.busy ? `Importing ${progress} of ${parsed.entries.length}` : `Import ${parsed.entries.length || ''}`.trim()}
          </Button>
        </div>
      </form>
    </Dialog>
  )
}

function DownloadDialog({ open, tenant, folder, count, onClose }: { open: boolean; tenant: string; folder: string; count: number; onClose: () => void }) {
  const form = useDialogForm(open)
  const toast = useToast()
  return (
    <Dialog open={open} onClose={() => !form.busy && onClose()} title="Download as .env">
      <div className="space-y-4">
        {form.error && <Notice>{form.error}</Notice>}
        <Notice tone="warn">The file holds {count} {count === 1 ? 'value' : 'values'} in plain text. Delete it once you are done, and never commit it.</Notice>
        <p className="text-sm text-muted-foreground">Includes the secrets directly in <span className="font-mono">{folder || 'the project root'}</span>, not those in folders inside it. The download is recorded in the activity log.</p>
        <div className="flex justify-end gap-2">
          <Button variant="ghost" onClick={onClose} disabled={form.busy}>Cancel</Button>
          <Button variant="primary" busy={form.busy} onClick={() => void form.run(async () => {
            const { values } = await call<{ values: Record<string, string> }>('secrets.export', { tenant, prefix: folder || undefined, recursive: false, purpose: 'Downloaded as .env in the vault UI' })
            const link = document.createElement('a')
            link.href = URL.createObjectURL(new Blob([formatEnv(values)], { type: 'text/plain' }))
            link.download = `${(folder || tenant).replace(/\//g, '-')}.env`
            link.click()
            URL.revokeObjectURL(link.href)
            toast('Downloaded')
            onClose()
          })}><Download className="h-4 w-4" />Download</Button>
        </div>
      </div>
    </Dialog>
  )
}

function DeleteFolderDialog({ open, tenant, folder, onClose, onDeleted }: { open: boolean; tenant: string; folder: string; onClose: () => void; onDeleted: () => void }) {
  const form = useDialogForm(open)
  return (
    <Dialog open={open} onClose={() => !form.busy && onClose()} title={`Delete ${nameOf(folder)}?`}>
      <div className="space-y-4">
        {form.error && <Notice>{form.error}</Notice>}
        <p className="text-sm text-muted-foreground">Only empty folders can be deleted. Empty folders inside it are deleted too.</p>
        <div className="flex justify-end gap-2">
          <Button variant="ghost" onClick={onClose} disabled={form.busy}>Cancel</Button>
          <Button variant="danger" busy={form.busy} onClick={() => void form.run(async () => { await call('folders.delete', { tenant, path: folder }); onDeleted() })}><Trash2 className="h-4 w-4" />Delete folder</Button>
        </div>
      </div>
    </Dialog>
  )
}

export default function ExplorerPage({ params }: { params: Promise<{ project: string; folder?: string[] }> }) {
  return <Suspense><Explorer params={params} /></Suspense>
}
