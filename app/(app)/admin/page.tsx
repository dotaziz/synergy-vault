'use client'

import { useCallback, useEffect, useState, type FormEvent } from 'react'
import { Bot, KeyRound, Plus, Users, X } from 'lucide-react'
import { useConfirm } from '@/components/confirm'
import { useMe } from '@/components/me'
import { Initials } from '@/components/shell'
import { useToast } from '@/components/toast'
import { Badge, Button, Dialog, Input, Label, Notice, SecretValue, Select } from '@/components/ui'
import { DetailHeader, EmptyListRow, ListPane, ListRow, MasterDetail, PageHeader, Tile } from '@/components/workspace'
import { call, errorText, OFFERED_ROLES, ROLE_LABELS, type Grant } from '@/lib/client'
import { formatDate } from '@/lib/utils'

interface Tenant { name: string; kind: string }
interface Principal { id: string; name: string; kind: 'staff' | 'application'; email: string | null; status: string; allowedIps: string[]; createdAt: string; lastUsedAt: string | null; grants: Grant[] }
interface IssuedKey { name: string; apiKey: string; note: string }

export default function AdminPage() {
  const me = useMe()
  const toast = useToast()
  const confirm = useConfirm()
  const [tenants, setTenants] = useState<Tenant[] | null>(null)
  const [principals, setPrincipals] = useState<Principal[] | null>(null)
  const [error, setError] = useState('')
  const [issued, setIssued] = useState<IssuedKey | null>(null)
  const [adding, setAdding] = useState(false)
  const [grantFor, setGrantFor] = useState<Principal | null>(null)
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [query, setQuery] = useState('')
  const [kindFilter, setKindFilter] = useState('all')
  const [mobileDetail, setMobileDetail] = useState(false)
  const [editingEmail, setEditingEmail] = useState<Principal | null>(null)

  const load = useCallback(async () => {
    try {
      const [tenantResult, principalResult] = await Promise.all([
        call<{ tenants: Tenant[] }>('tenants.list'), call<{ principals: Principal[] }>('principals.list'),
      ])
      setTenants(tenantResult.tenants)
      setPrincipals(principalResult.principals)
      setError('')
    } catch (failure) {
      setError(errorText(failure))
      setPrincipals([])
    }
  }, [])

  useEffect(() => { void load() }, [load])

  async function act(work: () => Promise<unknown>, done: string) {
    try { await work(); toast(done); await load() } catch (failure) { toast(errorText(failure), 'error') }
  }

  async function rotate(principal: Principal) {
    if (!(await confirm({ title: `Issue a new key for ${principal.name}?`, body: 'The current key keeps working for 24 hours, so there is time to switch.', confirmLabel: 'Issue new key' }))) return
    try {
      const result = await call<{ apiKey: string }>('principals.rotateKey', { principalId: principal.id, overlapHours: 24 })
      setIssued({ name: principal.name, apiKey: result.apiKey, note: 'The previous key stops working in 24 hours.' })
      await load()
    } catch (failure) { toast(errorText(failure), 'error') }
  }

  const text = query.trim().toLowerCase()
  const shown = (principals ?? []).filter(item => (kindFilter === 'all' || item.kind === kindFilter) && (!text || `${item.name} ${item.id} ${item.email ?? ''}`.toLowerCase().includes(text)))
  const selected = principals?.find(item => item.id === selectedId) ?? null
  const projectName = (name: string) => name === '*' ? 'All projects' : tenants?.find(item => item.name === name)?.name ?? name

  const list = (
    <ListPane search={query} onSearch={setQuery} searchPlaceholder="Search people and apps"
      toolbar={
        <div className="flex gap-2">
          <Select className="h-8 flex-1 text-xs" value={kindFilter} onChange={event => setKindFilter(event.target.value)} aria-label="Filter by kind">
            <option value="all">Everyone</option><option value="staff">Staff</option><option value="application">Applications</option>
          </Select>
          <Button size="sm" variant="primary" onClick={() => setAdding(true)}><Plus className="h-3.5 w-3.5" />Add</Button>
        </div>
      }
      footer={principals ? `${shown.length} of ${principals.length}` : undefined}>
      {principals === null && <EmptyListRow icon={<Users className="h-8 w-8" />} title="Loading…" />}
      {shown.map(principal => (
        <ListRow key={principal.id} selected={selectedId === principal.id} onClick={() => { setSelectedId(principal.id); setMobileDetail(true) }}
          leading={principal.kind === 'staff' ? <Initials name={principal.name} className="h-8 w-8 rounded-full bg-muted" /> : <Tile><Bot className="h-4 w-4" /></Tile>}
          title={principal.name}
          subtitle={principal.kind === 'staff' ? principal.email ?? 'No sign-in email yet' : `Application, last used ${principal.lastUsedAt ? formatDate(principal.lastUsedAt) : 'never'}`}
          meta={<>
            <span>{principal.grants.length} {principal.grants.length === 1 ? 'access rule' : 'access rules'}</span>
            {principal.status === 'disabled' && <Badge tone="destroyed">disabled</Badge>}
            {principal.kind === 'staff' && !principal.email && <Badge tone="pending">cannot sign in</Badge>}
          </>} />
      ))}
      {principals && shown.length === 0 && <EmptyListRow icon={<Users className="h-8 w-8" />} title="No one found" hint="Try a different search or filter." />}
    </ListPane>
  )

  const detail = selected ? (
    <div className="flex h-full min-h-0 flex-col">
      <DetailHeader title={selected.name} onBack={() => setMobileDetail(false)}
        description={`${selected.kind === 'staff' ? 'Staff member' : 'Application'}, added ${formatDate(selected.createdAt)}${selected.status === 'disabled' ? ', disabled' : ''}`}
        actions={<>
          {selected.kind === 'application' && <Button size="sm" onClick={() => void rotate(selected)}><KeyRound className="h-3.5 w-3.5" />New key</Button>}
          {selected.id !== me.id && (
            <Button size="sm" variant={selected.status === 'active' ? 'danger' : 'secondary'}
              onClick={() => void act(() => call('principals.setStatus', { principalId: selected.id, status: selected.status === 'active' ? 'disabled' : 'active' }), selected.status === 'active' ? 'Disabled' : 'Enabled')}>
              {selected.status === 'active' ? 'Disable' : 'Enable'}
            </Button>
          )}
        </>} />
      <div className="custom-scrollbar min-h-0 flex-1 overflow-y-auto">
        <section className="grid gap-4 border-b border-border px-6 py-6 lg:grid-cols-[220px_1fr] lg:gap-8">
          <div>
            <h3 className="text-sm font-semibold">Access</h3>
            <p className="mt-1 text-xs text-muted-foreground">Projects and folders this {selected.kind === 'staff' ? 'person' : 'app'} can use.</p>
          </div>
          <div className="max-w-xl space-y-2">
            {selected.grants.length === 0 && <p className="text-sm text-muted-foreground">No access yet.</p>}
            {selected.grants.map(grant => (
              <div key={`${grant.tenant}|${grant.prefix}|${grant.role}`} className="flex items-center gap-3 rounded-md border border-border px-3 py-2">
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-medium">{projectName(grant.tenant)}{grant.prefix && <span className="font-mono font-normal text-muted-foreground"> / {grant.prefix}</span>}</p>
                  <p className="text-xs text-muted-foreground">{ROLE_LABELS[grant.role]?.label ?? grant.role}: {ROLE_LABELS[grant.role]?.help}</p>
                </div>
                <Button size="sm" variant="ghost" aria-label="Remove access"
                  onClick={async () => { if (await confirm({ title: `Remove this access from ${selected.name}?`, body: `${projectName(grant.tenant)}${grant.prefix ? ` / ${grant.prefix}` : ''}: ${ROLE_LABELS[grant.role]?.label ?? grant.role}`, confirmLabel: 'Remove access', danger: true })) void act(() => call('grants.revoke', { principalId: selected.id, ...grant }), 'Access removed') }}>
                  <X className="h-3.5 w-3.5" />
                </Button>
              </div>
            ))}
            <Button size="sm" onClick={() => setGrantFor(selected)}><Plus className="h-3.5 w-3.5" />Give access</Button>
          </div>
        </section>
        {selected.kind === 'staff' ? (
          <section className="grid gap-4 border-b border-border px-6 py-6 lg:grid-cols-[220px_1fr] lg:gap-8">
            <div>
              <h3 className="text-sm font-semibold">Sign-in email</h3>
              <p className="mt-1 text-xs text-muted-foreground">Staff sign in with a one-time link or code sent here. Nobody signs in with a password.</p>
            </div>
            <div className="max-w-xl space-y-3 text-sm">
              {selected.email ? <p className="font-medium">{selected.email}</p> : <Notice tone="warn">No email yet, so {selected.name} cannot sign in.</Notice>}
              <Button size="sm" onClick={() => setEditingEmail(selected)}>{selected.email ? 'Change email' : 'Add email'}</Button>
              <p className="text-xs text-muted-foreground">Last signed in {formatDate(selected.lastUsedAt)}</p>
            </div>
          </section>
        ) : (
          <section className="grid gap-4 border-b border-border px-6 py-6 lg:grid-cols-[220px_1fr] lg:gap-8">
            <div>
              <h3 className="text-sm font-semibold">API key</h3>
              <p className="mt-1 text-xs text-muted-foreground">The vault keeps only a fingerprint of the key. Issue a new one if it is lost.</p>
            </div>
            <dl className="grid max-w-xl grid-cols-[9rem_1fr] gap-x-4 gap-y-2 text-sm">
              <dt className="text-muted-foreground">Key id</dt><dd className="font-mono text-xs leading-5">{selected.id}</dd>
              <dt className="text-muted-foreground">Last used</dt><dd>{formatDate(selected.lastUsedAt)}</dd>
              <dt className="text-muted-foreground">Allowed from</dt><dd>{selected.allowedIps.length ? <span className="font-mono text-xs">{selected.allowedIps.join(', ')}</span> : 'Any address'}</dd>
            </dl>
          </section>
        )}
      </div>
    </div>
  ) : (
    <div className="flex flex-1 flex-col items-center justify-center gap-2 p-10 text-center">
      <Users className="h-8 w-8 text-muted-foreground/60" />
      <p className="text-sm font-medium">Select a person or app</p>
      <p className="max-w-xs text-xs text-muted-foreground">See and change what they can reach, or issue a new key.</p>
    </div>
  )

  return (
    <>
      <PageHeader title="People & access" description="Staff and applications sign in with keys. Access is given per project, optionally limited to one folder." />
      {error && <Notice>{error}</Notice>}
      <MasterDetail storageKey="vault-people" list={list} detail={detail} showDetailOnMobile={mobileDetail && !!selected} />

      <PrincipalDialog open={adding} onClose={() => setAdding(false)}
        onDone={async (key, id) => { setAdding(false); if (key) setIssued(key); else toast('Added. They can sign in with their email.'); setSelectedId(id); await load() }} />
      <EmailDialog principal={editingEmail} onClose={() => setEditingEmail(null)} onDone={async () => { setEditingEmail(null); toast('Email saved'); await load() }} />
      <GrantDialog principal={grantFor} tenants={tenants ?? []} onClose={() => setGrantFor(null)} onDone={async () => { setGrantFor(null); toast('Access given'); await load() }} />

      <Dialog open={!!issued} onClose={() => setIssued(null)} title={`Key for ${issued?.name ?? ''}`}>
        {issued && (
          <div className="space-y-4">
            <Notice tone="warn">This key is shown once. Hand it over now; the vault keeps only a fingerprint.</Notice>
            <SecretValue value={issued.apiKey} />
            <p className="text-xs text-muted-foreground">{issued.note}</p>
            <div className="flex justify-end"><Button variant="primary" onClick={() => setIssued(null)}>Done</Button></div>
          </div>
        )}
      </Dialog>
    </>
  )
}

function useForm(open: boolean) {
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  useEffect(() => { if (open) { setError(''); setBusy(false) } }, [open])
  async function run(event: FormEvent, work: () => Promise<void>) {
    event.preventDefault()
    setBusy(true)
    setError('')
    try { await work() } catch (failure) { setError(errorText(failure)); setBusy(false) }
  }
  return { error, busy, run }
}

function Actions({ busy, label, onClose }: { busy: boolean; label: string; onClose: () => void }) {
  return (
    <div className="flex justify-end gap-2">
      <Button type="button" variant="ghost" onClick={onClose} disabled={busy}>Cancel</Button>
      <Button type="submit" variant="primary" busy={busy}>{label}</Button>
    </div>
  )
}

function PrincipalDialog({ open, onClose, onDone }: { open: boolean; onClose: () => void; onDone: (key: IssuedKey | null, id: string) => Promise<void> }) {
  const form = useForm(open)
  const [name, setName] = useState('')
  const [kind, setKind] = useState('staff')
  const [email, setEmail] = useState('')
  const [ips, setIps] = useState('')
  useEffect(() => { if (open) { setName(''); setEmail(''); setIps('') } }, [open])
  const staff = kind === 'staff'
  return (
    <Dialog open={open} onClose={() => !form.busy && onClose()} title={staff ? 'Add a staff member' : 'Add an application'}>
      <form className="space-y-4" onSubmit={event => form.run(event, async () => {
        const allowedIps = ips.split(/[\s,]+/).map(item => item.trim()).filter(Boolean)
        const result = await call<{ id: string; name: string; apiKey: string }>('principals.create', { name: name.trim(), kind, ...(staff ? { email: email.trim() } : { allowedIps }) })
        // Staff sign in by email, so their key is never shown; applications get theirs once.
        await onDone(staff ? null : { name: result.name, apiKey: result.apiKey, note: 'Next, give it access to the projects it needs.' }, result.id)
      })}>
        {form.error && <Notice>{form.error}</Notice>}
        <label className="block">
          <Label>Kind</Label>
          <Select value={kind} onChange={event => setKind(event.target.value)}><option value="staff">Staff member</option><option value="application">Application</option></Select>
        </label>
        <label className="block"><Label>Name</Label><Input required autoFocus value={name} onChange={event => setName(event.target.value)} placeholder={staff ? 'Ama Mensah' : 'Synergy Deployer'} /></label>
        {staff ? (
          <label className="block">
            <Label hint="they sign in with a link or code sent here">Work email</Label>
            <Input type="email" required value={email} onChange={event => setEmail(event.target.value)} placeholder="ama.mensah@synergyafriq.com" />
          </label>
        ) : (
          <label className="block">
            <Label hint="optional; IPs or IPv4 CIDR ranges">Allowed addresses</Label>
            <Input value={ips} onChange={event => setIps(event.target.value)} placeholder="10.0.0.0/24, 203.0.113.7" />
          </label>
        )}
        <Actions busy={form.busy} label={staff ? 'Add staff member' : 'Create and show key'} onClose={onClose} />
      </form>
    </Dialog>
  )
}

function EmailDialog({ principal, onClose, onDone }: { principal: Principal | null; onClose: () => void; onDone: () => Promise<void> }) {
  const form = useForm(!!principal)
  const [email, setEmail] = useState('')
  useEffect(() => { if (principal) setEmail(principal.email ?? '') }, [principal])
  return (
    <Dialog open={!!principal} onClose={() => !form.busy && onClose()} title={`Sign-in email for ${principal?.name ?? ''}`}>
      <form className="space-y-4" onSubmit={event => form.run(event, async () => {
        await call('principals.setEmail', { principalId: principal!.id, email: email.trim() })
        await onDone()
      })}>
        {form.error && <Notice>{form.error}</Notice>}
        <label className="block"><Label>Work email</Label><Input type="email" required autoFocus value={email} onChange={event => setEmail(event.target.value)} /></label>
        <p className="text-xs text-muted-foreground">Sign-in links already sent to the old address stop working.</p>
        <Actions busy={form.busy} label="Save email" onClose={onClose} />
      </form>
    </Dialog>
  )
}

function GrantDialog({ principal, tenants, onClose, onDone }: { principal: Principal | null; tenants: Tenant[]; onClose: () => void; onDone: () => Promise<void> }) {
  const form = useForm(!!principal)
  const [tenant, setTenant] = useState('')
  const [prefix, setPrefix] = useState('')
  const [role, setRole] = useState<string>('accessor')
  useEffect(() => { if (principal) { setTenant(tenants[0]?.name ?? '*'); setPrefix('') } }, [principal, tenants])
  return (
    <Dialog open={!!principal} onClose={() => !form.busy && onClose()} title={`Give ${principal?.name ?? ''} access`}>
      <form className="space-y-4" onSubmit={event => form.run(event, async () => {
        await call('grants.add', { principalId: principal!.id, tenant, prefix: prefix.trim().replace(/^\/+|\/+$/g, ''), role })
        await onDone()
      })}>
        {form.error && <Notice>{form.error}</Notice>}
        <label className="block">
          <Label>Project</Label>
          <Select value={tenant} onChange={event => setTenant(event.target.value)}>
            {tenants.map(item => <option key={item.name} value={item.name}>{item.name}</option>)}
            <option value="*">All projects</option>
          </Select>
        </label>
        <label className="block">
          <Label hint="optional; empty means the whole project">Folder</Label>
          <Input className="font-mono" value={prefix} onChange={event => setPrefix(event.target.value)} placeholder="backend/production" />
        </label>
        <label className="block">
          <Label>Access</Label>
          <Select value={role} onChange={event => setRole(event.target.value)}>
            {OFFERED_ROLES.map(item => <option key={item} value={item}>{ROLE_LABELS[item].label}: {ROLE_LABELS[item].help}</option>)}
          </Select>
        </label>
        <p className="text-xs text-muted-foreground">Give apps such as the deployer &ldquo;Can edit&rdquo; on their own folder. Keep &ldquo;Full control&rdquo; for the people who manage access.</p>
        <Actions busy={form.busy} label="Give access" onClose={onClose} />
      </form>
    </Dialog>
  )
}
