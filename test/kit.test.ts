import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createElement } from 'react'
import { renderToString } from 'react-dom/server'
import { VaultClient, VaultClientError } from '../packages/vault-kit/src/client'
import { generatePassword } from '../packages/vault-kit/src/generate'
// The React half is tested as built (dist), exactly as apps receive it; npm test builds it first.
import { VaultKitProvider, VaultSecretField } from '../packages/vault-kit/dist/react.js'
import { createVaultHandler } from '../packages/vault-kit/src/server'

/** A fake vault that records calls. */
function fakeVault() {
  const calls: Array<{ operation: string; body: Record<string, unknown> }> = []
  const values = new Map<string, string>([['backend/production/DB_PASSWORD', 'current-password'], ['other/SECRET', 'not-yours']])
  const client = {
    async health() { return true },
    async call<T>(operation: string, body: Record<string, unknown>): Promise<T> {
      calls.push({ operation, body })
      if (operation === 'secrets.list') return { secrets: [...values.keys()].map(path => ({ path, type: 'password', latest: 1, updatedAt: '2026-11-26' })) } as T
      if (operation === 'versions.access') {
        const value = values.get(body.path as string)
        if (!value) throw new VaultClientError('Secret not found', 404, 'not_found')
        return { value, version: 1 } as T
      }
      if (operation === 'secrets.get') {
        if (!values.has(body.path as string)) throw new VaultClientError('Secret not found', 404, 'not_found')
        return { type: 'password', latest: 1, updatedAt: '2026-11-26' } as T
      }
      if (operation === 'secrets.ensure') return { created: true } as T
      if (operation === 'versions.add') { values.set(body.path as string, body.value as string); return { version: 2 } as T }
      throw new VaultClientError('boom: svk_secret_key_leak', 500, 'internal')
    },
  }
  return { client, calls, values }
}

const request = (body: unknown, headers: Record<string, string> = { 'x-vault-kit': '1' }) =>
  new Request('http://app.test/api/vault-kit', { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) })

function setup(role: 'admin' | 'operator' | 'none' = 'admin') {
  const vault = fakeVault()
  const handler = createVaultHandler({
    client: vault.client, project: 'payroll-app', prefixes: ['backend'], appName: 'Synergy Deployer',
    authorize: ({ action }) => role === 'none' ? false : role === 'operator' && action !== 'list' ? false : { actor: 'ama@synergyafriq.com' },
  })
  return { handler, ...vault }
}

test('fields can read and save only inside the configured folders, as the signed-in person', async () => {
  const { handler, calls, values } = setup()
  const status = await (await handler(request({ op: 'status' }))).json()
  assert.deepEqual(status, { ok: true, canList: true, canWrite: true, prefixes: ['backend'] })

  const listed = await (await handler(request({ op: 'list', prefix: 'backend' }))).json()
  assert.deepEqual(listed.secrets.map((secret: { path: string }) => secret.path), ['backend/production/DB_PASSWORD'], 'secrets outside the folders are filtered out')

  const read = await (await handler(request({ op: 'read', path: 'backend/production/DB_PASSWORD' }))).json()
  assert.equal(read.value, 'current-password')
  assert.equal(calls.find(call => call.operation === 'versions.access')?.body.purpose, 'ama@synergyafriq.com via Synergy Deployer: filled a form field')

  const saved = await handler(request({ op: 'save', path: 'backend/production/NEW_TOKEN', value: 'tok_123', type: 'api_key', note: 'connected billing' }))
  assert.equal(saved.status, 200)
  assert.equal(values.get('backend/production/NEW_TOKEN'), 'tok_123')
  assert.deepEqual(calls.filter(call => call.operation !== 'secrets.list' && call.operation !== 'versions.access').map(call => call.operation), ['secrets.ensure', 'versions.add'])
  assert.equal(calls.at(-1)?.body.purpose, 'ama@synergyafriq.com via Synergy Deployer: connected billing')

  assert.equal((await handler(request({ op: 'read', path: 'other/SECRET' }))).status, 404, 'paths outside the folders do not exist for this app')

  // Fields look up their own path when the form opens: details only, never the value.
  assert.deepEqual(await (await handler(request({ op: 'info', path: 'backend/production/DB_PASSWORD' }))).json(), { exists: true, path: 'backend/production/DB_PASSWORD', type: 'password', version: 1, updatedAt: '2026-11-26' })
  assert.deepEqual(await (await handler(request({ op: 'info', path: 'backend/production/NOT_YET' }))).json(), { exists: false, path: 'backend/production/NOT_YET' })
  assert.equal((await handler(request({ op: 'info', path: 'other/SECRET' }))).status, 404, 'no peeking outside the folders')
  assert.equal((await handler(request({ op: 'read', path: 'backend/../other/SECRET' }))).status, 400)
})

test('the app decides who may read and write', async () => {
  const operator = setup('operator')
  assert.equal((await operator.handler(request({ op: 'list', prefix: 'backend' }))).status, 200)
  assert.equal((await operator.handler(request({ op: 'read', path: 'backend/production/DB_PASSWORD' }))).status, 403)
  assert.equal((await operator.handler(request({ op: 'save', path: 'backend/production/X', value: 'v' }))).status, 403)
  assert.equal(operator.calls.some(call => call.operation === 'versions.access' || call.operation === 'versions.add'), false, 'refused requests never reach the vault')
  const nobody = setup('none')
  assert.deepEqual(await (await nobody.handler(request({ op: 'status' }))).json(), { ok: false, canList: false, canWrite: false, prefixes: ['backend'] })
})

test('cross-site requests, bad input and vault errors are handled without leaking anything', async () => {
  const { handler } = setup()
  assert.equal((await handler(request({ op: 'status' }, {}))).status, 400, 'the kit header is required')
  assert.equal((await handler(new Request('http://app.test/api/vault-kit'))).status, 405)
  assert.equal((await handler(request({ op: 'nope' }))).status, 400)
  assert.equal((await handler(request({ op: 'save', path: 'backend/X', value: '' }))).status, 400)
  const broken = createVaultHandler({
    client: { health: async () => true, call: async () => { throw new VaultClientError('boom: svk_secret_key_leak', 500, 'internal') } },
    project: 'payroll-app', prefixes: ['backend'], appName: 'Test', authorize: () => ({ actor: 'a' }),
  })
  const response = await broken(request({ op: 'read', path: 'backend/X' }))
  assert.equal(response.status, 503)
  assert.doesNotMatch(await response.text(), /svk_|boom/, 'vault errors are not passed to the browser')
  assert.throws(() => createVaultHandler({ project: 'p', prefixes: [], appName: 'a', authorize: () => false }), /prefixes/)
})

test('generated values and the field render', () => {
  const value = generatePassword({ length: 24 })
  assert.equal(value.length, 24)
  assert.match(value, /[a-z]/); assert.match(value, /[A-Z]/); assert.match(value, /[2-9]/)
  assert.doesNotMatch(value, /[0O1lI]/, 'no look-alike characters')
  assert.throws(() => generatePassword({ length: 8 }))
  const html = renderToString(createElement(VaultKitProvider, null, createElement(VaultSecretField, { label: 'Database password', value: '', onChange: () => undefined, minLength: 16 })))
  assert.match(html, /Database password/)
  assert.match(html, /type="password"/)
  assert.match(html, />Generate</)
})

test('the command line turns folders into valid environment variables', async () => {
  const { envName, formatEnv } = await import('../packages/vault-kit/src/env')
  assert.equal(envName('DB_PASSWORD'), 'DB_PASSWORD')
  assert.equal(envName('db/password'), 'DB_PASSWORD', 'nested paths become underscores')
  assert.equal(envName('api.v2-token'), 'API_V2_TOKEN')
  assert.equal(envName('2fa/secret'), '_2FA_SECRET', 'names never start with a digit')
  assert.equal(formatEnv({ B: 'plain', A: 'has space', C: 'say "hi"\nnext' }), 'A="has space"\nB=plain\nC="say \\"hi\\"\\nnext"\n')
})

test('provision: one call returns every value; missing "provided" secrets stop with their names', async () => {
  const { VaultClient, serviceFolder, parseManifest } = await import('../packages/vault-kit/src/client')
  assert.equal(serviceFolder('Payroll API', 'Production'), 'payroll-api/production')
  assert.throws(() => serviceFolder('', 'production'))
  assert.throws(() => parseManifest({ service: 'x' }), /secrets/)
  assert.throws(() => parseManifest({ secrets: { A: 'password' } }), /service/)
  const sent: Array<Record<string, unknown>> = []
  const answer = (missing: string[]) => async (_url: string | URL | Request, init?: RequestInit) => {
    sent.push(JSON.parse(String(init?.body)))
    return Response.json({ tenant: 'payroll-app', folder: 'payroll-api/production', values: { DB_PASSWORD: 'p' }, versions: { DB_PASSWORD: 1 }, generated: ['DB_PASSWORD'], missing })
  }
  const ok = new VaultClient({ url: 'https://vault.test', apiKey: 'svk_x', project: 'payroll-app', fetch: answer([]) as typeof fetch })
  const result = await ok.provision('payroll-api/production', { DB_PASSWORD: 'password' }, 'deploy')
  assert.deepEqual(result.values, { DB_PASSWORD: 'p' })
  assert.deepEqual(sent[0], { tenant: 'payroll-app', folder: 'payroll-api/production', secrets: { DB_PASSWORD: 'password' }, purpose: 'deploy' })
  const short = new VaultClient({ url: 'https://vault.test', apiKey: 'svk_x', project: 'payroll-app', fetch: answer(['STRIPE_KEY']) as typeof fetch })
  await assert.rejects(short.provision('payroll-api/production', { STRIPE_KEY: 'provided' }), (error: VaultClientError) => error.code === 'missing_values' && error.message.includes('payroll-app/payroll-api/production/STRIPE_KEY'))
  assert.equal((await short.provision('payroll-api/production', { STRIPE_KEY: 'provided' }, undefined, { allowMissing: true })).missing[0], 'STRIPE_KEY')
})

test('CLI: run --manifest provisions the service and starts it with the values', async () => {
  const { createServer } = await import('node:http')
  const { execFile } = await import('node:child_process')
  const { mkdtempSync, writeFileSync, rmSync } = await import('node:fs')
  const { tmpdir } = await import('node:os')
  const path = await import('node:path')
  const bodies: Array<Record<string, unknown>> = []
  const server = createServer((request, response) => {
    let text = ''
    request.on('data', chunk => { text += chunk })
    request.on('end', () => {
      bodies.push({ url: request.url, ...JSON.parse(text) })
      response.setHeader('Content-Type', 'application/json')
      response.end(JSON.stringify({ tenant: 'payroll-app', folder: 'payroll-api/production', values: { DB_PASSWORD: 'from-vault', JWT_SECRET: 'k' }, versions: {}, generated: [], missing: [] }))
    })
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  const dir = mkdtempSync(path.join(tmpdir(), 'vault-kit-'))
  try {
    const manifest = path.join(dir, 'vault.json')
    writeFileSync(manifest, JSON.stringify({ service: 'Payroll API', secrets: { DB_PASSWORD: 'password', JWT_SECRET: 'key' } }))
    const port = (server.address() as { port: number }).port
    const output = await new Promise<string>((resolve, reject) => execFile(process.execPath, [
      path.resolve('packages/vault-kit/dist/cli.js'), 'run', '--manifest', manifest, '--environment', 'production', '--',
      process.execPath, '-e', 'process.stdout.write(process.env.DB_PASSWORD + "," + process.env.JWT_SECRET)',
    ], { encoding: 'utf8', env: { ...process.env, VAULT_URL: `http://127.0.0.1:${port}`, VAULT_API_KEY: 'svk_x', VAULT_PROJECT: 'payroll-app' } }, (error, stdout, stderr) => error ? reject(new Error(stderr || error.message)) : resolve(stdout)))
    assert.equal(output, 'from-vault,k')
    assert.equal(bodies[0].url, '/api/v1/secrets.provision')
    assert.equal(bodies[0].folder, 'payroll-api/production')
  } finally {
    server.close(); rmSync(dir, { recursive: true, force: true })
  }
})

test('client: https only (except localhost), never follows redirects, and an unreadable success is an error', async () => {
  assert.throws(() => new VaultClient({ url: 'http://vault.example.com', apiKey: 'svk_x' }), /https/)
  assert.ok(new VaultClient({ url: 'http://localhost:4100', apiKey: 'svk_x' }))
  assert.ok(new VaultClient({ url: 'http://127.0.0.1:4100', apiKey: 'svk_x' }))
  let seen: RequestInit | undefined
  const client = new VaultClient({ url: 'https://vault.test', apiKey: 'svk_x', project: 'p', retries: 0, fetch: (async (_url: unknown, init?: RequestInit) => { seen = init; return new Response('<html>proxy error</html>', { status: 200 }) }) as typeof fetch })
  await assert.rejects(client.call('versions.add', {}), (error: VaultClientError) => error.code === 'invalid_response')
  assert.equal(seen?.redirect, 'error')
})

test('client: the timeout also covers a body that never finishes', async () => {
  const stalled = (async (_url: unknown, init?: RequestInit) => new Response(new ReadableStream({
    start(controller) { controller.enqueue(new TextEncoder().encode('{"value":')); init?.signal?.addEventListener('abort', () => controller.error(new Error('aborted'))) },
  }), { status: 200 })) as typeof fetch
  const client = new VaultClient({ url: 'https://vault.test', apiKey: 'svk_x', project: 'p', retries: 0, timeoutMs: 200, fetch: stalled })
  await assert.rejects(client.call('versions.add', {}), (error: VaultClientError) => error.code === 'unreachable' && /timed out/.test(error.message))
})

test('put sends expectedLatest with the new version only, and omits it when not given', async () => {
  const bodies: Array<{ operation: string; body: Record<string, unknown> }> = []
  const fetch = (async (url: string, init: { body: string }) => {
    const operation = new URL(url).pathname.split('/').pop()!
    bodies.push({ operation, body: JSON.parse(init.body) })
    const result = operation === 'secrets.ensure' ? { path: 'a/b', type: 'password', created: false } : { version: 4, etag: 'e' }
    return new Response(JSON.stringify(result), { status: 200, headers: { 'content-type': 'application/json' } })
  }) as unknown as typeof globalThis.fetch
  const client = new VaultClient({ url: 'https://vault.example.com', apiKey: 'svk_test_key', project: 'synergy', fetch, retries: 0 })
  await client.put('a/b', 'value-1234567890', 'copy', 'password', { expectedLatest: 3 })
  await client.put('a/b', 'value-1234567890', 'copy')
  assert.deepEqual(bodies.map(item => item.operation), ['secrets.ensure', 'versions.add', 'secrets.ensure', 'versions.add'])
  assert.equal(bodies[0].body.expectedLatest, undefined, 'not sent to secrets.ensure')
  assert.equal(bodies[1].body.expectedLatest, 3)
  assert.ok(!('expectedLatest' in bodies[3].body))
})
