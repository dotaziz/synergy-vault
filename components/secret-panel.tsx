'use client'

import { useCallback, useEffect, useState, type FormEvent } from 'react'
import { Check, Copy, Eye, EyeOff, Pencil, RotateCcw, Trash2, Wand2 } from 'lucide-react'
import { useConfirm } from '@/components/confirm'
import { useMe } from '@/components/me'
import { useToast } from '@/components/toast'
import { Badge, Button, Dialog, Empty, Input, Notice, Textarea } from '@/components/ui'
import { DetailHeader } from '@/components/workspace'
import { call, can, describeAction, errorText, GENERATED_TYPES, type SecretDetail, type VersionInfo } from '@/lib/client'
import { generateFor } from '@/lib/generate'
import { cn, formatDate, formatDay } from '@/lib/utils'

// Every read and change is audited with the person's name; these notes say where it happened.
const WHY = { reveal: 'Viewed in the vault UI', copy: 'Copied in the vault UI', edit: 'Changed in the vault UI' }

interface AuditRow { id: number; at: string; principalId: string; principalName: string | null; version: number | null; action: string; result: string; purpose: string | null; detail: string | null }
type Tab = 'value' | 'history' | 'activity'

/** One secret: its value, history and activity, in the explorer's side panel. */
export function SecretPanel({ tenant, path, onChanged, onClose }: { tenant: string; path: string; onChanged: () => void; onClose: () => void }) {
  const me = useMe()
  const toast = useToast()
  const [secret, setSecret] = useState<SecretDetail | null>(null)
  const [error, setError] = useState('')
  const [tab, setTab] = useState<Tab>('value')
  const [value, setValue] = useState<string | null>(null)
  const [shown, setShown] = useState(false)
  const [editing, setEditing] = useState(false)
  const [deleting, setDeleting] = useState(false)
  const [audit, setAudit] = useState<AuditRow[] | null>(null)
  const may = { access: can(me, 'access', tenant, path), add: can(me, 'add', tenant, path), manage: can(me, 'manage', tenant, path), remove: can(me, 'create', tenant, path), audit: can(me, 'administer', tenant, path) }

  const load = useCallback(async () => {
    try {
      setSecret(await call<SecretDetail>('secrets.get', { tenant, path }))
      setError('')
    } catch (failure) {
      setError(errorText(failure))
    }
  }, [tenant, path])

  useEffect(() => { void load() }, [load])
  useEffect(() => {
    if (tab !== 'activity' || !may.audit) return
    call<{ entries: AuditRow[] }>('audit.list', { tenant, path, limit: 100 })
      .then(result => setAudit(result.entries.filter(entry => entry.action !== 'secret.get').slice(0, 40))).catch(() => setAudit([]))
  }, [tab, tenant, path, may.audit, secret?.etag])

  async function changed() {
    await load()
    onChanged()
  }

  async function readValue(purpose: string) {
    if (value !== null) return value
    const result = await call<{ value: string }>('versions.access', { tenant, path, purpose })
    setValue(result.value)
    return result.value
  }

  async function toggleShow() {
    if (shown) return setShown(false)
    try { await readValue(WHY.reveal); setShown(true) } catch (failure) { toast(errorText(failure), 'error') }
  }

  async function copy() {
    try {
      await navigator.clipboard.writeText(await readValue(WHY.copy))
      toast('Copied')
    } catch (failure) {
      toast(failure instanceof Error && failure.name === 'NotAllowedError' ? 'The browser blocked copying' : errorText(failure), 'error')
    }
  }

  if (!secret) {
    return (
      <div className="flex h-full flex-col">
        <DetailHeader title={<span className="font-mono">{path.split('/').pop()}</span>} description={path} onBack={onClose} />
        <div className="p-6">{error ? <Notice>{error}</Notice> : <Empty>Loading…</Empty>}</div>
      </div>
    )
  }

  const current = secret
  const pending = current.versions.filter(version => version.state === 'pending')
  const names = (id: string) => current.names[id] ?? id
  const tabs: { id: Tab; label: string; show: boolean }[] = [
    { id: 'value', label: 'Value', show: true },
    { id: 'history', label: `History (${current.versions.length})`, show: true },
    { id: 'activity', label: 'Activity', show: may.audit },
  ]

  return (
    <div className="flex h-full flex-col">
      <DetailHeader title={<span className="font-mono">{path.split('/').pop()}</span>} onBack={onClose}
        description={`${current.type.replace('_', ' ')} in ${tenant}/${path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : ''}${current.rotationDays ? `, rotate every ${current.rotationDays} days` : ''}`} />
      <div role="tablist" className="flex gap-1 border-b border-border px-4">
        {tabs.filter(item => item.show).map(item => (
          <button key={item.id} role="tab" aria-selected={tab === item.id} onClick={() => setTab(item.id)}
            className={cn('-mb-px border-b-2 px-3 py-2.5 text-sm', tab === item.id ? 'border-primary font-medium text-primary' : 'border-transparent text-muted-foreground hover:text-foreground')}>
            {item.label}
          </button>
        ))}
      </div>

      <div className="custom-scrollbar min-h-0 flex-1 overflow-y-auto p-6">
        {tab === 'value' && (
          <div className="space-y-6">
            {pending.map(version => (
              <PendingNotice key={version.number} version={version} secret={current} creator={names(version.createdBy)} canManage={may.manage} onDone={async () => { setValue(null); setShown(false); await changed() }} />
            ))}

            {editing ? (
              <EditValue secret={current} onCancel={() => setEditing(false)}
                onSaved={async saved => { setEditing(false); setValue(saved); setShown(false); toast('Saved'); await changed() }} />
            ) : current.latest ? (
              <section aria-label="Current value" className="space-y-2">
                <div className="flex items-center justify-between">
                  <h3 className="text-sm font-medium">Current value</h3>
                  <span className="text-xs text-muted-foreground">Version {current.latest}</span>
                </div>
                <div className="flex items-start gap-1 rounded-md border border-primary/30 bg-accent p-1.5 pl-3">
                  <code className="min-w-0 flex-1 whitespace-pre-wrap break-all py-1 font-mono text-[15px]">{shown && value !== null ? value : '••••••••••••••••'}</code>
                  {may.access && <>
                    <Button size="sm" variant="ghost" onClick={() => void toggleShow()} aria-label={shown ? 'Hide value' : 'Show value'}>{shown ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}</Button>
                    <Button size="sm" variant="ghost" onClick={() => void copy()}><Copy className="h-3.5 w-3.5" />Copy</Button>
                  </>}
                </div>
                {may.add && <Button onClick={() => setEditing(true)}><Pencil className="h-4 w-4" />Change value</Button>}
              </section>
            ) : (
              <section className="space-y-3 rounded-md border border-dashed border-input p-4">
                <p className="text-sm text-muted-foreground">No value stored yet. Apps and deploys that need this secret stop with its name until someone adds it here.</p>
                {may.add && <Button variant="primary" onClick={() => setEditing(true)}><Pencil className="h-4 w-4" />Add the value</Button>}
              </section>
            )}

            <dl className="grid grid-cols-[8rem_1fr] gap-x-4 gap-y-2 border-t border-border pt-5 text-sm">
              <dt className="text-muted-foreground">Type</dt><dd>{current.type.replace('_', ' ')}</dd>
              <dt className="text-muted-foreground">Owner</dt><dd>{current.owner === 'client' ? 'The client' : 'Synergy'}</dd>
              {Object.keys(current.labels).length > 0 && <><dt className="text-muted-foreground">Labels</dt><dd className="flex flex-wrap gap-1">{Object.entries(current.labels).map(([key, item]) => <Badge key={key}>{key}={item}</Badge>)}</dd></>}
              {current.rotationDays && <><dt className="text-muted-foreground">Next rotation</dt><dd>{formatDay(current.nextRotationAt)}</dd></>}
              <dt className="text-muted-foreground">Created</dt><dd>{formatDay(current.createdAt)} by {names(current.createdBy)}</dd>
            </dl>

            {may.remove && (
              <div className="border-t border-border pt-5">
                <Button variant="danger" onClick={() => setDeleting(true)}><Trash2 className="h-4 w-4" />Delete secret</Button>
              </div>
            )}
          </div>
        )}

        {tab === 'history' && <HistoryList secret={current} names={names} canManage={may.manage} me={me.id} onChanged={async () => { setValue(null); setShown(false); await changed() }} />}

        {tab === 'activity' && (
          audit === null ? <Empty>Loading…</Empty> : audit.length === 0 ? <Empty>No activity yet.</Empty> : (
            <ul className="space-y-3 text-sm">
              {audit.map(entry => (
                <li key={entry.id} className="flex gap-3">
                  <span className="mt-1.5 h-2 w-2 shrink-0 rounded-full bg-border" aria-hidden="true" />
                  <div className="min-w-0">
                    <p><span className="font-medium">{entry.principalName ?? entry.principalId}</span> <span className="text-muted-foreground">{describeAction(entry.action, entry.version).toLowerCase()}</span>
                      {entry.result !== 'ok' && <span className="ml-2"><Badge tone={entry.result}>{entry.result === 'denied' ? 'refused' : 'failed'}</Badge></span>}</p>
                    <p className="text-xs text-muted-foreground">{formatDate(entry.at)}{entry.purpose && !Object.values(WHY).includes(entry.purpose) ? `, "${entry.purpose}"` : ''}</p>
                  </div>
                </li>
              ))}
            </ul>
          )
        )}
      </div>

      <DeleteSecretDialog open={deleting} tenant={tenant} path={path} onClose={() => setDeleting(false)} onDeleted={() => { setDeleting(false); toast('Deleted'); onChanged(); onClose() }} />
    </div>
  )
}

/** Type, paste or generate a new value; saving makes it the current value at once. */
function EditValue({ secret, onCancel, onSaved }: { secret: SecretDetail; onCancel: () => void; onSaved: (value: string) => Promise<void> }) {
  const [value, setValue] = useState('')
  const [shown, setShown] = useState(false)
  const [note, setNote] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const multiline = secret.type === 'certificate' || secret.type === 'env_bundle' || secret.type === 'ssh_credential'

  async function submit(event: FormEvent) {
    event.preventDefault()
    setBusy(true)
    setError('')
    try {
      await call('versions.add', { tenant: secret.tenant, path: secret.path, value, purpose: note.trim().length >= 3 ? note.trim() : WHY.edit })
      await onSaved(value)
    } catch (failure) {
      setError(errorText(failure))
      setBusy(false)
    }
  }

  return (
    <form onSubmit={submit} className="space-y-3 rounded-md border border-border bg-card p-4">
      <h3 className="text-sm font-medium">{secret.latest ? 'New value' : 'Value'}</h3>
      {error && <Notice>{error}</Notice>}
      {multiline ? (
        <Textarea required autoFocus value={value} onChange={event => setValue(event.target.value)} placeholder="Paste the value" spellCheck={false} />
      ) : (
        <div className="flex gap-2">
          <div className="relative flex-1">
            <Input required autoFocus type={shown ? 'text' : 'password'} className="pr-10 font-mono" value={value} onChange={event => setValue(event.target.value)}
              placeholder="Type, paste or generate" autoComplete="new-password" spellCheck={false} />
            <button type="button" onClick={() => setShown(!shown)} aria-label={shown ? 'Hide value' : 'Show value'} className="absolute right-2 top-2 rounded p-0.5 text-muted-foreground hover:text-foreground">
              {shown ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
            </button>
          </div>
          {GENERATED_TYPES.includes(secret.type) && <Button type="button" onClick={() => { setValue(generateFor(secret.type)); setShown(true) }}><Wand2 className="h-4 w-4" />Generate</Button>}
        </div>
      )}
      <Input value={note} onChange={event => setNote(event.target.value)} placeholder="Note for the history (optional), e.g. Rotated after staff change" maxLength={200} />
      {secret.latest && <p className="text-xs text-muted-foreground">The old value stays in History, so you can restore it if something breaks.</p>}
      <div className="flex gap-2">
        <Button type="submit" variant="primary" busy={busy}>Save</Button>
        <Button type="button" variant="ghost" onClick={onCancel} disabled={busy}>Cancel</Button>
      </div>
    </form>
  )
}

/** A value an application generated but has not confirmed yet. */
function PendingNotice({ version, secret, creator, canManage, onDone }: { version: VersionInfo; secret: SecretDetail; creator: string; canManage: boolean; onDone: () => Promise<void> }) {
  const toast = useToast()
  const [busy, setBusy] = useState(false)
  async function act(operation: 'versions.promote' | 'versions.destroy', purpose: string, done: string) {
    setBusy(true)
    try {
      await call(operation, { tenant: secret.tenant, path: secret.path, version: version.number, etag: secret.etag, purpose })
      toast(done)
      await onDone()
    } catch (failure) {
      toast(errorText(failure), 'error')
    } finally {
      setBusy(false)
    }
  }
  return (
    <div className="space-y-3 rounded-md border border-brass/40 bg-brass-soft p-4 text-sm text-brass-ink">
      <p><span className="font-medium">A new value is waiting to be applied.</span> {creator} created it {formatDate(version.createdAt)}. It becomes current once it is confirmed, and is discarded automatically {version.pendingExpiresAt ? `at ${formatDate(version.pendingExpiresAt)}` : 'after an hour'}.</p>
      {canManage && (
        <div className="flex gap-2">
          <Button size="sm" variant="primary" busy={busy} onClick={() => void act('versions.promote', 'Confirmed in the vault UI', 'Now current')}><Check className="h-3.5 w-3.5" />Make it current</Button>
          <Button size="sm" variant="ghost" disabled={busy} onClick={() => void act('versions.destroy', 'Discarded in the vault UI', 'Discarded')}>Discard</Button>
        </div>
      )}
    </div>
  )
}

/** Every version, newest first, with Restore for older ones. */
function HistoryList({ secret, names, canManage, me, onChanged }: { secret: SecretDetail; names: (id: string) => string; canManage: boolean; me: string; onChanged: () => Promise<void> }) {
  const toast = useToast()
  const confirm = useConfirm()
  const [busy, setBusy] = useState<number | null>(null)
  const [viewing, setViewing] = useState<{ number: number; value: string } | null>(null)
  const versions = [...secret.versions].reverse()

  /** Makes an older version current: enable it, then retire every newer enabled one. */
  async function restore(version: VersionInfo) {
    setBusy(version.number)
    try {
      let etag = secret.etag
      const purpose = `Restored version ${version.number} in the vault UI`
      if (version.state === 'disabled') etag = (await call<{ etag: string }>('versions.enable', { tenant: secret.tenant, path: secret.path, version: version.number, etag, purpose })).etag
      for (const newer of secret.versions.filter(item => item.state === 'enabled' && item.number > version.number)) {
        etag = (await call<{ etag: string }>('versions.disable', { tenant: secret.tenant, path: secret.path, version: newer.number, etag, purpose })).etag
      }
      toast(`Version ${version.number} is current again`)
      await onChanged()
    } catch (failure) {
      toast(errorText(failure), 'error')
    } finally {
      setBusy(null)
    }
  }

  async function view(version: VersionInfo) {
    try {
      const result = await call<{ value: string }>('versions.access', { tenant: secret.tenant, path: secret.path, version: version.number, purpose: `Viewed version ${version.number} in the vault UI` })
      setViewing({ number: version.number, value: result.value })
    } catch (failure) {
      toast(errorText(failure), 'error')
    }
  }

  async function erase(version: VersionInfo) {
    if (!(await confirm({ title: `Erase version ${version.number}?`, body: 'It is erased after the 30-day recovery window and can then no longer be restored.', confirmLabel: 'Erase', danger: true }))) return
    setBusy(version.number)
    try {
      await call('versions.destroy', { tenant: secret.tenant, path: secret.path, version: version.number, etag: secret.etag, purpose: 'Erased in the vault UI' })
      toast('Erase scheduled')
      await onChanged()
    } catch (failure) {
      toast(errorText(failure), 'error')
    } finally {
      setBusy(null)
    }
  }

  if (!versions.length) return <Empty>No versions yet.</Empty>
  return (
    <>
      <ol className="space-y-2">
        {versions.map(version => {
          const isCurrent = version.number === secret.latest
          const status = isCurrent ? 'Current' : version.state === 'pending' ? 'Waiting to be applied' : version.state === 'destroyed' ? 'Erased' : version.destroyAfter ? `Erased on ${formatDay(version.destroyAfter)}` : version.state === 'enabled' ? 'Older, still readable' : 'Previous'
          return (
            <li key={version.number} className={cn('rounded-md border p-3', isCurrent ? 'border-ok/50 bg-ok-soft/40' : 'border-border bg-card')}>
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-medium">Version {version.number}</span>
                <Badge tone={isCurrent ? 'enabled' : version.state === 'pending' ? 'pending' : version.state === 'destroyed' ? 'destroyed' : undefined}>{status}</Badge>
                {Object.entries(secret.aliases).filter(([, number]) => number === version.number).map(([alias]) => <Badge key={alias}>{alias}</Badge>)}
              </div>
              <p className="mt-1 text-xs text-muted-foreground">{formatDate(version.createdAt)} by {names(version.createdBy)}</p>
              {version.purpose && <p className="mt-1.5 text-sm">{version.purpose}</p>}
              <div className="mt-2 flex flex-wrap gap-1">
                {(version.state === 'enabled' || (version.state === 'pending' && version.createdBy === me)) && <Button size="sm" variant="ghost" onClick={() => void view(version)}><Eye className="h-3.5 w-3.5" />View</Button>}
                {canManage && !isCurrent && (version.state === 'disabled' || version.state === 'enabled') && <Button size="sm" busy={busy === version.number} onClick={() => void restore(version)}><RotateCcw className="h-3.5 w-3.5" />Restore</Button>}
                {canManage && version.state === 'disabled' && !version.destroyAfter && <Button size="sm" variant="ghost" disabled={busy !== null} onClick={() => void erase(version)}>Erase</Button>}
              </div>
            </li>
          )
        })}
      </ol>
      <Dialog open={!!viewing} onClose={() => setViewing(null)} title={`Version ${viewing?.number ?? ''}`}>
        {viewing && <code className="block whitespace-pre-wrap break-all rounded-md border border-primary/30 bg-accent p-3 font-mono text-sm">{viewing.value}</code>}
      </Dialog>
    </>
  )
}

function DeleteSecretDialog({ open, tenant, path, onClose, onDeleted }: { open: boolean; tenant: string; path: string; onClose: () => void; onDeleted: () => void }) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const name = path.split('/').pop()
  useEffect(() => { if (open) { setBusy(false); setError('') } }, [open])
  async function remove() {
    setBusy(true)
    try {
      await call('secrets.delete', { tenant, path, purpose: 'Deleted in the vault UI' })
      onDeleted()
    } catch (failure) {
      setError(errorText(failure))
      setBusy(false)
    }
  }
  return (
    <Dialog open={open} onClose={() => !busy && onClose()} title={`Delete ${name}?`}>
      <div className="space-y-4">
        {error && <Notice>{error}</Notice>}
        <p className="text-sm text-muted-foreground">The secret and every saved version are erased now. Apps that still read it will fail. The activity log keeps a record that it existed. While it still holds values, only administrators can delete it.</p>
        <div className="flex justify-end gap-2">
          <Button variant="ghost" onClick={onClose} disabled={busy}>Cancel</Button>
          <Button variant="danger" busy={busy} onClick={() => void remove()}><Trash2 className="h-4 w-4" />Delete</Button>
        </div>
      </div>
    </Dialog>
  )
}
