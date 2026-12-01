'use client'

import { useEffect, useState, type FormEvent } from 'react'
import { Button, Dialog, Input, Label, Notice, Select, Textarea } from '@/components/ui'
import { call, errorText } from '@/lib/client'

/** "Payroll App" -> "payroll-app". */
function slug(title: string) {
  return title.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 63)
}

export function ProjectDialog({ open, onClose, onCreated }: { open: boolean; onClose: () => void; onCreated: (id: string) => void }) {
  const [title, setTitle] = useState('')
  const [id, setId] = useState('')
  const [idEdited, setIdEdited] = useState(false)
  const [description, setDescription] = useState('')
  const [kind, setKind] = useState('client')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    if (open) { setTitle(''); setId(''); setIdEdited(false); setDescription(''); setKind('client'); setError(''); setBusy(false) }
  }, [open])

  async function submit(event: FormEvent) {
    event.preventDefault()
    setBusy(true)
    setError('')
    try {
      await call('projects.create', { id, title, description, kind })
      onCreated(id)
    } catch (failure) {
      setError(errorText(failure))
      setBusy(false)
    }
  }

  return (
    <Dialog open={open} onClose={() => !busy && onClose()} title="New project">
      <form onSubmit={submit} className="space-y-4">
        {error && <Notice>{error}</Notice>}
        <label className="block">
          <Label>Name</Label>
          <Input required value={title} onChange={event => { setTitle(event.target.value); if (!idEdited) setId(slug(event.target.value)) }} placeholder="Payroll App" />
        </label>
        <label className="block">
          <Label hint="used in paths and by applications; cannot change later">Project id</Label>
          <Input required className="font-mono" value={id} onChange={event => { setId(event.target.value); setIdEdited(true) }} placeholder="payroll-app" />
        </label>
        <label className="block">
          <Label hint="optional">Description</Label>
          <Textarea className="min-h-16 font-sans" value={description} onChange={event => setDescription(event.target.value)} placeholder="What the project is and who looks after it" />
        </label>
        <label className="block">
          <Label>Belongs to</Label>
          <Select value={kind} onChange={event => setKind(event.target.value)}>
            <option value="client">A client</option>
            <option value="internal">Synergy (internal)</option>
          </Select>
        </label>
        <div className="flex justify-end gap-2">
          <Button type="button" variant="ghost" onClick={onClose} disabled={busy}>Cancel</Button>
          <Button type="submit" variant="primary" busy={busy}>Create project</Button>
        </div>
      </form>
    </Dialog>
  )
}
