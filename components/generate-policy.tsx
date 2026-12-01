'use client'

import { Input, Label, Select } from '@/components/ui'

export interface PolicyState { length: number; symbols: boolean; bytes: number; encoding: string }

export function policyFor(type: string, state: PolicyState) {
  return type === 'password' || type === 'login' ? { length: state.length, symbols: state.symbols } : { bytes: state.bytes, encoding: state.encoding }
}

/** Generation options: length and symbols for passwords, size and encoding for keys. */
export function GeneratePolicyFields({ type, value, onChange }: { type: string; value: PolicyState; onChange: (next: PolicyState) => void }) {
  if (type === 'password' || type === 'login') {
    return (
      <div className="flex flex-wrap items-end gap-4">
        <label className="block w-28">
          <Label hint="(12 to 256)">Length</Label>
          <Input type="number" min={12} max={256} required value={value.length} onChange={event => onChange({ ...value, length: Number(event.target.value) })} />
        </label>
        <label className="flex h-9 items-center gap-2 text-sm">
          <input type="checkbox" checked={value.symbols} onChange={event => onChange({ ...value, symbols: event.target.checked })} className="h-4 w-4 accent-foreground" />
          Include symbols
        </label>
      </div>
    )
  }
  return (
    <div className="flex flex-wrap items-end gap-4">
      <label className="block w-28">
        <Label hint="(16 to 512)">Bytes</Label>
        <Input type="number" min={16} max={512} required value={value.bytes} onChange={event => onChange({ ...value, bytes: Number(event.target.value) })} />
      </label>
      <label className="block w-36">
        <Label>Encoding</Label>
        <Select value={value.encoding} onChange={event => onChange({ ...value, encoding: event.target.value })}>
          <option value="base64url">base64url</option><option value="base64">base64</option><option value="hex">hex</option>
        </Select>
      </label>
    </div>
  )
}
