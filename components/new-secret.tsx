'use client'

import { useEffect, useState, type FormEvent } from 'react'
import { Eye, EyeOff, Wand2 } from 'lucide-react'
import { Button, Dialog, Input, Label, Notice, PathText, Select, Textarea } from '@/components/ui'
import { call, errorText, GENERATED_TYPES, SECRET_TYPES } from '@/lib/client'
import { generateFor } from '@/lib/generate'

const NAME = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,62}$/

/** Adds a secret to the current folder: name, value (typed, pasted or generated), save. */
export function NewSecretDialog({ open, tenant, folder, onClose, onCreated }: {
  open: boolean; tenant: string; folder: string; onClose: () => void; onCreated: (path: string) => void
}) {
  const [name, setName] = useState('')
  const [value, setValue] = useState('')
  const [shown, setShown] = useState(false)
  const [type, setType] = useState<string>('password')
  const [rotation, setRotation] = useState('')
  const [labels, setLabels] = useState('')
  const [multiline, setMultiline] = useState(false)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [created, setCreated] = useState('')
  const path = folder ? `${folder}/${name.trim()}` : name.trim()

  useEffect(() => {
    if (!open) return
    setName(''); setValue(''); setShown(false); setType('password'); setRotation(''); setLabels(''); setMultiline(false)
    setError(''); setCreated(''); setBusy(false)
  }, [open])

  function generate() {
    setValue(generateFor(type))
    setShown(true)
  }

  function parseLabels() {
    return Object.fromEntries(labels.split(',').map(item => item.trim()).filter(Boolean).map(item => {
      const [key, ...rest] = item.split('=')
      return [key.trim().toLowerCase(), rest.join('=').trim()]
    }))
  }

  async function submit(event: FormEvent) {
    event.preventDefault()
    if (created) return onCreated(created)
    if (!NAME.test(name.trim())) return setError('Names use letters, digits, ".", "-" and "_", for example DB_PASSWORD.')
    setBusy(true)
    setError('')
    try {
      await call('secrets.create', { tenant, path, type, labels: parseLabels(), rotationDays: rotation ? Number(rotation) : undefined })
    } catch (failure) {
      setError(errorText(failure))
      setBusy(false)
      return
    }
    try {
      if (value) await call('versions.add', { tenant, path, value, purpose: 'Created in the vault UI' })
      onCreated(path)
    } catch (failure) {
      setCreated(path)
      setError(`The secret was created, but its value was not saved: ${errorText(failure)} Open it to add the value.`)
      setBusy(false)
    }
  }

  return (
    <Dialog open={open} onClose={() => !busy && onClose()} title="New secret" wide>
      <form onSubmit={submit} className="space-y-4">
        {error && <Notice>{error}</Notice>}
        <label className="block">
          <Label>Name</Label>
          <Input required className="font-mono" value={name} onChange={event => setName(event.target.value)} placeholder="DB_PASSWORD" autoComplete="off" spellCheck={false} />
          {name.trim() && <p className="mt-1.5 text-xs text-muted-foreground">Saved as <PathText path={`${tenant}/${path}`} /></p>}
        </label>

        <div>
          <div className="mb-1.5 flex items-center justify-between">
            <span className="text-xs font-medium text-muted-foreground">Value</span>
            <button type="button" className="text-xs text-muted-foreground underline-offset-2 hover:text-foreground hover:underline" onClick={() => setMultiline(!multiline)}>
              {multiline ? 'Single line' : 'Multi-line (certificates, .env files)'}
            </button>
          </div>
          {multiline ? (
            <Textarea value={value} onChange={event => setValue(event.target.value)} placeholder="Paste the value" autoComplete="off" spellCheck={false} />
          ) : (
            <div className="flex gap-2">
              <div className="relative flex-1">
                <Input type={shown ? 'text' : 'password'} className="pr-10 font-mono" value={value} onChange={event => setValue(event.target.value)}
                  placeholder="Type, paste or generate" autoComplete="new-password" spellCheck={false} />
                <button type="button" onClick={() => setShown(!shown)} aria-label={shown ? 'Hide value' : 'Show value'}
                  className="absolute right-2 top-2 rounded p-0.5 text-muted-foreground hover:text-foreground">
                  {shown ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                </button>
              </div>
              {GENERATED_TYPES.includes(type) && <Button type="button" onClick={generate}><Wand2 className="h-4 w-4" />Generate</Button>}
            </div>
          )}
          <p className="mt-1.5 text-xs text-muted-foreground">Leave it empty to add the value later.</p>
        </div>

        <details className="group rounded-md border border-border px-3 py-2">
          <summary className="cursor-pointer text-sm text-muted-foreground group-open:mb-3">More options</summary>
          <div className="grid gap-4 sm:grid-cols-2">
            <label className="block">
              <Label>Type</Label>
              <Select value={type} onChange={event => setType(event.target.value)}>
                {SECRET_TYPES.map(item => <option key={item} value={item}>{item.replace('_', ' ')}</option>)}
              </Select>
            </label>
            <label className="block">
              <Label hint="(days)">Remind to rotate every</Label>
              <Input type="number" min={1} max={3650} value={rotation} onChange={event => setRotation(event.target.value)} placeholder="Never" />
            </label>
            <label className="block sm:col-span-2">
              <Label hint="key=value, comma separated">Labels</Label>
              <Input value={labels} onChange={event => setLabels(event.target.value)} placeholder="env=production, owner=backend" />
            </label>
          </div>
        </details>

        <div className="flex justify-end gap-2">
          <Button type="button" variant="ghost" onClick={onClose} disabled={busy}>Cancel</Button>
          <Button type="submit" variant="primary" busy={busy}>{created ? 'Open secret' : 'Save secret'}</Button>
        </div>
      </form>
    </Dialog>
  )
}
