'use client'

import { useCallback, useEffect, useState, type FormEvent } from 'react'
import { RefreshCw } from 'lucide-react'
import { useMe } from '@/components/me'
import { Badge, Button, Card, Empty, Input, Label, Notice, Select } from '@/components/ui'
import { call, describeAction, errorText } from '@/lib/client'
import { PageHeader } from '@/components/workspace'
import { formatDate } from '@/lib/utils'

interface Entry {
  id: number; at: string; principalId: string; principalName: string | null; tenant: string | null; path: string | null; version: number | null
  action: string; result: string; purpose: string | null; detail: string | null; sourceIp: string | null
}

export default function AuditPage() {
  const me = useMe()
  const global = me.grants.some(grant => grant.role === 'admin' && grant.tenant === '*')
  const adminTenants = [...new Set(me.grants.filter(grant => grant.role === 'admin' && grant.tenant !== '*').map(grant => grant.tenant))]
  const [tenants, setTenants] = useState<string[]>(global ? ['*'] : adminTenants)
  const [tenant, setTenant] = useState(global ? '*' : adminTenants[0] ?? '')
  const [path, setPath] = useState('')
  const [entries, setEntries] = useState<Entry[] | null>(null)
  const [names, setNames] = useState<Record<string, string>>({})
  const [error, setError] = useState('')

  useEffect(() => {
    if (!global) return
    call<{ tenants: { name: string }[] }>('tenants.list').then(result => setTenants(['*', ...result.tenants.map(item => item.name)])).catch(() => undefined)
    call<{ principals: { id: string; name: string }[] }>('principals.list')
      .then(result => setNames(Object.fromEntries(result.principals.map(item => [item.id, item.name])))).catch(() => undefined)
  }, [global])

  const load = useCallback(async (filterPath: string) => {
    if (!tenant) return
    setEntries(null)
    setError('')
    try {
      const result = await call<{ entries: Entry[] }>('audit.list', { tenant, path: filterPath.trim() || undefined, limit: 500 })
      setEntries(result.entries)
    } catch (failure) {
      setError(errorText(failure))
      setEntries([])
    }
  }, [tenant])

  // Reload when the tenant changes; the path filter applies on submit.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { void load(path) }, [load])

  function submit(event: FormEvent) {
    event.preventDefault()
    void load(path)
  }

  return (
    <div className="space-y-4">
      <PageHeader title="Activity log" description="Every read and change, including refused ones. Entries are chained together, so tampering with the log is detectable." />
      {!tenant && <Notice tone="info">Only administrators read the audit log.</Notice>}
      {tenant && (
        <form onSubmit={submit} className="flex flex-wrap items-end gap-3">
          <label className="block">
            <Label>Project</Label>
            <Select className="w-auto min-w-40" value={tenant} onChange={event => setTenant(event.target.value)}>
              {tenants.map(item => <option key={item} value={item}>{item === '*' ? 'All projects' : item}</option>)}
            </Select>
          </label>
          <label className="block min-w-60 flex-1">
            <Label>Exact secret path</Label>
            <Input className="font-mono" value={path} onChange={event => setPath(event.target.value)} placeholder="backend/production/DB_PASSWORD" />
          </label>
          <Button type="submit">Filter</Button>
          <Button type="button" variant="ghost" onClick={() => void load(path)} aria-label="Refresh"><RefreshCw className="h-4 w-4" /></Button>
        </form>
      )}
      {error && <Notice>{error}</Notice>}
      {tenant && (
        <Card>
          {entries === null ? <Empty>Loading…</Empty> : entries.length === 0 ? <Empty>No entries.</Empty> : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead className="text-left text-xs text-muted-foreground">
                  <tr className="border-b border-border">
                    <th className="px-4 py-2 font-medium">When</th><th className="px-4 py-2 font-medium">Who</th><th className="px-4 py-2 font-medium">Action</th>
                    <th className="px-4 py-2 font-medium">Secret</th><th className="px-4 py-2 font-medium">Result</th><th className="px-4 py-2 font-medium">Reason</th>
                  </tr>
                </thead>
                <tbody>
                  {entries.map(entry => (
                    <tr key={entry.id} className="border-b border-border align-top last:border-0">
                      <td className="whitespace-nowrap px-4 py-2 text-muted-foreground">{formatDate(entry.at)}</td>
                      <td className="px-4 py-2">{entry.principalName ?? names[entry.principalId] ?? entry.principalId}<div className="text-xs text-muted-foreground">{entry.sourceIp ?? ''}</div></td>
                      <td className="whitespace-nowrap px-4 py-2">{describeAction(entry.action, entry.version)}</td>
                      <td className="px-4 py-2 font-mono text-xs">{entry.tenant ? `${entry.tenant}/` : ''}{entry.path ?? ''}</td>
                      <td className="px-4 py-2"><Badge tone={entry.result}>{entry.result}</Badge></td>
                      <td className="max-w-sm px-4 py-2 text-muted-foreground">{entry.purpose ?? ''}{entry.detail && <div className={entry.result === 'ok' ? 'text-xs' : 'text-xs text-gone'}>{entry.detail}</div>}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Card>
      )}
    </div>
  )
}
