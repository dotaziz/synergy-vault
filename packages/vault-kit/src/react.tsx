'use client'
/** @jsxImportSource react */

import { createContext, useCallback, useContext, useEffect, useId, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import { generatePassword, type GenerateOptions } from './generate.js'
import { DEFAULT_ENDPOINT, KIT_HEADER, type KitInfo, type KitRequest, type KitSecret, type KitStatus } from './protocol.js'

export { generatePassword }
export type { GenerateOptions, KitInfo, KitSecret, KitStatus }

// Browser half of the vault kit. It talks only to your app's own route (createVaultHandler), never to
// the vault directly, so no key ever reaches the browser. Import '@synergyafriq/vault/styles.css'
// once, or style the vk-* classes yourself.

export class VaultKitError extends Error {
  constructor(message: string, readonly status: number, readonly code: string) { super(message) }
}

interface KitApi {
  status: KitStatus | null
  list: (prefix: string) => Promise<KitSecret[]>
  info: (path: string) => Promise<KitInfo>
  read: (path: string) => Promise<string>
  save: (path: string, value: string, options?: { type?: string; note?: string }) => Promise<{ version: number }>
}

const Context = createContext<KitApi | null>(null)

const REQUEST_TIMEOUT_MS = 15_000

async function send<T>(endpoint: string, body: KitRequest): Promise<T> {
  const controller = new AbortController()
  // Covers the body as well as the headers, so a stalled request cannot leave a field busy forever.
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS)
  try {
    let response: Response
    let data: { error?: { message?: string; code?: string } } | null
    try {
      response = await fetch(endpoint, { method: 'POST', credentials: 'same-origin', signal: controller.signal, headers: { 'Content-Type': 'application/json', [KIT_HEADER]: '1' }, body: JSON.stringify(body) })
      data = await response.json().catch(() => (controller.signal.aborted ? Promise.reject(new Error('timed out')) : null))
    } catch {
      throw new VaultKitError(controller.signal.aborted ? 'The vault did not answer in time' : 'The vault could not be reached', 0, 'network')
    }
    if (!response.ok) throw new VaultKitError(data?.error?.message ?? `Request failed (${response.status})`, response.status, data?.error?.code ?? 'unknown')
    if (!data) throw new VaultKitError('The vault sent a response that could not be read', response.status, 'invalid_response')
    return data as T
  } finally {
    clearTimeout(timer)
  }
}

/** Wrap your app (or one form) once. `endpoint` is where you mounted createVaultHandler. */
export function VaultKitProvider({ endpoint = DEFAULT_ENDPOINT, children }: { endpoint?: string; children: ReactNode }) {
  const [status, setStatus] = useState<KitStatus | null>(null)
  useEffect(() => {
    let active = true
    send<KitStatus>(endpoint, { op: 'status' }).then(result => { if (active) setStatus(result) }).catch(() => { if (active) setStatus({ ok: false, canList: false, canWrite: false, prefixes: [] }) })
    return () => { active = false }
  }, [endpoint])
  const api = useMemo<KitApi>(() => ({
    status,
    list: async prefix => (await send<{ secrets: KitSecret[] }>(endpoint, { op: 'list', prefix })).secrets,
    info: path => send<KitInfo>(endpoint, { op: 'info', path }),
    read: async path => (await send<{ value: string }>(endpoint, { op: 'read', path })).value,
    save: (path, value, options = {}) => send<{ version: number }>(endpoint, { op: 'save', path, value, type: options.type, note: options.note }),
  }), [endpoint, status])
  return <Context.Provider value={api}>{children}</Context.Provider>
}

/** Low-level access to the kit: status, list, read and save. */
export function useVaultKit() {
  const api = useContext(Context)
  if (!api) throw new Error('Wrap your form in <VaultKitProvider>')
  return api
}

export type SecretSource = 'empty' | 'typed' | 'generated' | 'vault'

/** Where the field's value lives in the vault; useVaultSecret fills this in. */
export interface VaultOrigin {
  path: string
  state: 'checking' | 'filled' | 'saved-unreadable' | 'new' | 'unavailable'
  version?: number | null
  updatedAt?: string
}

export interface VaultSecretFieldProps {
  label: string
  value: string
  onChange: (value: string, source: SecretSource) => void
  /** Shows where the value comes from or will be saved; passed by useVaultSecret's `field`. */
  origin?: VaultOrigin
  /** Offer Generate. Pass false for values issued elsewhere, such as API tokens. */
  generate?: GenerateOptions | false
  /** Warn when shorter than this. */
  minLength?: number
  /** Offer "Fill from vault" with the secrets in this folder. */
  browsePrefix?: string
  placeholder?: string
  disabled?: boolean
  required?: boolean
  name?: string
  id?: string
  /** Classes for the wrapper and the input, to match your app's own form styles. */
  className?: string
  inputClassName?: string
  multiline?: boolean
}

/** A secret input with Generate, Fill from vault, Show and Copy. It never saves on its own; see useVaultSecret. */
export function VaultSecretField(props: VaultSecretFieldProps) {
  const { label, value, onChange, origin, generate = {}, minLength, browsePrefix, placeholder, disabled, required, name, className, inputClassName, multiline } = props
  const kit = useContext(Context)
  const autoId = useId()
  const id = props.id ?? autoId
  const [visible, setVisible] = useState(false)
  const [picking, setPicking] = useState(false)
  const [options, setOptions] = useState<KitSecret[] | null>(null)
  const [message, setMessage] = useState('')
  const [busy, setBusy] = useState(false)
  const canBrowse = !!browsePrefix && !!kit?.status?.ok && kit.status.canList
  const tooShort = !!minLength && value.length > 0 && value.length < minLength

  // The list belongs to one folder and one kit: drop it when either changes, so the picker never
  // offers names from somewhere else.
  useEffect(() => { setOptions(null); setPicking(false) }, [browsePrefix, kit])

  function flash(text: string) {
    setMessage(text)
    setTimeout(() => setMessage(current => (current === text ? '' : current)), 2500)
  }

  async function togglePicker() {
    if (!kit || !browsePrefix) return
    setPicking(open => !open)
    if (options) return
    setBusy(true)
    try { setOptions(await kit.list(browsePrefix)) } catch (error) { flash(error instanceof Error ? error.message : 'Could not list secrets'); setPicking(false) } finally { setBusy(false) }
  }

  async function fill(path: string) {
    if (!kit) return
    setBusy(true)
    try { onChange(await kit.read(path), 'vault'); setPicking(false); flash('Filled from the vault') } catch (error) { flash(error instanceof Error ? error.message : 'Could not read the secret') } finally { setBusy(false) }
  }

  async function copy() {
    try { await navigator.clipboard.writeText(value); flash('Copied') } catch { flash('Copy is blocked; select the value instead') }
  }

  const inputProps = {
    id, name, required, disabled, placeholder, value, spellCheck: false, autoComplete: 'new-password',
    'aria-invalid': tooShort || undefined,
    className: ['vk-input', inputClassName].filter(Boolean).join(' '),
  }

  return (
    <div className={['vk-field', className].filter(Boolean).join(' ')}>
      <label htmlFor={id} className="vk-label">{label}</label>
      <div className="vk-control">
        {multiline
          ? <textarea {...inputProps} rows={5} onChange={event => onChange(event.target.value, event.target.value ? 'typed' : 'empty')} style={visible ? undefined : ({ WebkitTextSecurity: 'disc' } as CSSProperties)} />
          : <input {...inputProps} type={visible ? 'text' : 'password'} onChange={event => onChange(event.target.value, event.target.value ? 'typed' : 'empty')} />}
        <div className="vk-actions">
          {generate !== false && <button type="button" className="vk-button" disabled={disabled} onClick={() => { onChange(generatePassword(generate), 'generated'); setVisible(true) }} title="Generate a strong value">Generate</button>}
          {canBrowse && <button type="button" className="vk-button" disabled={disabled || busy} aria-expanded={picking} onClick={() => void togglePicker()} title="Fill from the vault">Vault</button>}
          <button type="button" className="vk-button" disabled={!value} onClick={() => setVisible(show => !show)} aria-label={visible ? `Hide ${label}` : `Show ${label}`}>{visible ? 'Hide' : 'Show'}</button>
          <button type="button" className="vk-button" disabled={!value} onClick={() => void copy()} aria-label={`Copy ${label}`}>Copy</button>
        </div>
      </div>
      {picking && (
        <ul className="vk-picker" role="listbox" aria-label="Secrets in the vault">
          {busy && <li className="vk-hint">Loading…</li>}
          {!busy && options?.length === 0 && <li className="vk-hint">Nothing in {browsePrefix} yet.</li>}
          {!busy && options?.map(option => (
            <li key={option.path} role="option" aria-selected={false}>
              <button type="button" onClick={() => void fill(option.path)}>
                <span className="vk-path">{option.path}</span>
                {option.version !== null && <span className="vk-hint">v{option.version}</span>}
              </button>
            </li>
          ))}
        </ul>
      )}
      {origin && <OriginLine origin={origin} />}
      {tooShort && <p className="vk-error">At least {minLength} characters.</p>}
      {message && <p className="vk-hint" role="status">{message}</p>}
    </div>
  )
}

function day(value?: string) {
  if (!value) return ''
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? '' : date.toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' })
}

function OriginLine({ origin }: { origin: VaultOrigin }) {
  const where = <span className="vk-path">{origin.path}</span>
  const text = {
    checking: <>Checking the vault for {where}…</>,
    filled: <>From the vault: {where}{origin.version ? `, version ${origin.version}` : ''}{origin.updatedAt ? `, saved ${day(origin.updatedAt)}` : ''}.</>,
    'saved-unreadable': <>A value is saved in the vault at {where}, but you are not allowed to view it.</>,
    new: <>Not in the vault yet. It will be saved to {where} when you submit.</>,
    unavailable: <>The vault is unavailable, so {where} could not be checked.</>,
  }[origin.state]
  return <p className={`vk-origin vk-origin-${origin.state}`} role="status">{text}</p>
}

export interface UseVaultSecretOptions {
  /** Where the value lives in the vault project, e.g. `servers/acme-sql-01/databases/payroll/password`. */
  path: string
  /** Secret type in the vault. Default 'password'. */
  type?: string
  /**
   * Fill the field from the vault when the form opens, if a value is saved at `path` (default true).
   * The read is logged in the vault as "<person> via <app>: filled a form field".
   */
  autoFill?: boolean
  /** When nothing is saved at `path` yet, start with a generated value, e.g. { length: 32 }. */
  autoGenerate?: GenerateOptions
}

/**
 * State for one VaultSecretField plus `save()` to call after your form succeeds:
 *
 *   const password = useVaultSecret({ path: `servers/${server}/databases/${db}/password`, autoGenerate: { length: 32 } })
 *   <VaultSecretField label="Password" {...password.field} minLength={16} />
 *   onSubmit: await createDatabase({ password: password.value }); await password.save()
 *
 * If a value is already saved at the path, the field fills itself and says where it came from;
 * otherwise it says where the value will be saved.
 */
export function useVaultSecret({ path, type = 'password', autoFill = true, autoGenerate }: UseVaultSecretOptions) {
  const kit = useVaultKit()
  const [value, setValue] = useState('')
  const [source, setSource] = useState<SecretSource>('empty')
  const [origin, setOrigin] = useState<VaultOrigin>({ path, state: autoFill ? 'checking' : 'new' })
  const saved = useRef<string | null>(null)
  // A save already on its way. A second submit of the same value (a double click) joins it instead of
  // storing the value twice.
  const inflight = useRef<{ value: string; promise: Promise<{ version: number }> } | null>(null)
  const touched = useRef(false)
  const generateKey = autoGenerate ? JSON.stringify(autoGenerate) : ''
  const currentPath = useRef(path)

  useEffect(() => {
    // A new path is a different secret: forget the old value and any save of it, so it can neither be
    // shown as this one nor counted as already saved here.
    if (currentPath.current !== path) {
      currentPath.current = path
      setValue(''); setSource('empty'); saved.current = null; inflight.current = null
    }
    touched.current = false
    if (!autoFill) { setOrigin({ path, state: 'new' }); return }
    if (!kit.status) { setOrigin({ path, state: 'checking' }); return }
    if (!kit.status.ok || !kit.status.canList) { setOrigin({ path, state: 'unavailable' }); return }
    let active = true
    setOrigin({ path, state: 'checking' })
    ;(async () => {
      const info = await kit.info(path)
      if (!active) return
      if (!info.exists || !info.version) {
        setOrigin({ path, state: 'new' })
        // Offer a strong value for a new secret, unless the person already typed one.
        if (autoGenerate && !touched.current) { setValue(generatePassword(JSON.parse(generateKey))); setSource('generated') }
        return
      }
      try {
        const current = await kit.read(path)
        if (!active || touched.current) return
        setValue(current); setSource('vault'); saved.current = current
        setOrigin({ path, state: 'filled', version: info.version, updatedAt: info.updatedAt })
      } catch {
        if (active) setOrigin({ path, state: 'saved-unreadable', version: info.version, updatedAt: info.updatedAt })
      }
    })().catch(() => { if (active) setOrigin({ path, state: 'unavailable' }) })
    return () => { active = false }
    // generateKey stands in for autoGenerate, which callers usually pass as a new object each render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [kit, path, autoFill, generateKey])

  const onChange = useCallback((next: string, from: SecretSource) => { touched.current = true; setValue(next); setSource(from) }, [])

  /** Stores the value as a new vault version, unless it came from the vault unchanged. Returns null when nothing was saved. */
  const save = useCallback(async (note?: string) => {
    if (!value || source === 'vault' || value === saved.current) return null
    if (inflight.current?.value === value) return inflight.current.promise
    // No await before this line: a second call in the same tick must see the first one here.
    const promise = kit.save(path, value, { type, note }).then(result => {
      // Ignore a save that finishes after the field moved to another path.
      if (currentPath.current === path) {
        saved.current = value
        setOrigin({ path, state: 'filled', version: result.version, updatedAt: new Date().toISOString() })
      }
      return result
    })
    inflight.current = { value, promise }
    try { return await promise } finally { if (inflight.current?.promise === promise) inflight.current = null }
  }, [kit, path, type, value, source])

  return { value, source, origin, setValue: onChange, save, field: { value, onChange, origin } }
}
