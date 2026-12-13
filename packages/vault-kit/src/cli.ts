#!/usr/bin/env node
// vault-kit: get secrets at deploy or start-up time.
//   vault-kit env <folder> [--recursive] [--out .env]     write the folder as a .env file (stdout by default)
//   vault-kit get <path>                                  print one value
//   vault-kit run <folder> [--recursive] -- <command...>  run a command with the folder as environment variables
//   vault-kit provision --manifest vault.json             make sure a service's secrets exist (generating them)
// env and run also take --manifest instead of a folder: the service's secrets are provisioned, then used.
// Reads VAULT_URL, VAULT_API_KEY, VAULT_PROJECT (or --project) and VAULT_ENVIRONMENT (or --environment).
// Values never go to the logs.
import { spawn } from 'node:child_process'
import { closeSync, fchmodSync, openSync, readFileSync, writeSync } from 'node:fs'
import { parseManifest, serviceFolder, VaultClient, VaultClientError } from './client.js'
import { envName, formatEnv } from './env.js'

const usage = `Usage:
  vault-kit env <folder> [--recursive] [--out <file>] [--project <id>]
  vault-kit get <path> [--project <id>]
  vault-kit run <folder> [--recursive] [--project <id>] -- <command> [args...]
  vault-kit provision --manifest vault.json --environment <env> [--project <id>]
  vault-kit env --manifest vault.json --environment <env> [--out <file>]
  vault-kit run --manifest vault.json --environment <env> -- <command> [args...]

With --manifest, secrets live in <service>/<environment>/<NAME>; "password" and "key" entries are
generated the first time, "provided" ones must be added in the vault (the command stops and names them).

Environment: VAULT_URL, VAULT_API_KEY, VAULT_PROJECT, VAULT_ENVIRONMENT. The key needs "Can read" on the
folder, or "Can edit" to provision.`

function option(args: string[], name: string) {
  const index = args.indexOf(name)
  if (index === -1) return undefined
  const value = args[index + 1]
  args.splice(index, 2)
  return value
}

function flag(args: string[], name: string) {
  const index = args.indexOf(name)
  if (index === -1) return false
  args.splice(index, 1)
  return true
}

async function main() {
  const separator = process.argv.indexOf('--')
  const args = process.argv.slice(2, separator === -1 ? undefined : separator)
  const command = separator === -1 ? [] : process.argv.slice(separator + 1)
  const action = args.shift()
  if (!action || action === 'help' || action === '--help') { console.log(usage); return }
  const project = option(args, '--project') ?? process.env.VAULT_PROJECT
  const out = option(args, '--out')
  const manifestFile = option(args, '--manifest')
  const environment = option(args, '--environment') ?? process.env.VAULT_ENVIRONMENT
  const recursive = flag(args, '--recursive')
  const target = args.shift()
  const url = process.env.VAULT_URL, apiKey = process.env.VAULT_API_KEY
  if (!url || !apiKey) throw new Error('Set VAULT_URL and VAULT_API_KEY')
  if (!project) throw new Error('Set VAULT_PROJECT or pass --project')
  if (!['get', 'env', 'run', 'provision'].includes(action)) throw new Error(`Unknown command "${action}"\n\n${usage}`)
  if (action === 'provision' && !manifestFile) throw new Error(`provision needs --manifest vault.json\n\n${usage}`)
  if (!target && !manifestFile) throw new Error(`Missing the ${action === 'get' ? 'secret path' : 'folder'}\n\n${usage}`)
  const vault = new VaultClient({ url, apiKey, project })
  const purpose = `vault-kit ${action}${process.env.HOSTNAME ? ` on ${process.env.HOSTNAME}` : ''}`

  if (action === 'get') {
    if (!target) throw new Error(`Missing the secret path\n\n${usage}`)
    process.stdout.write(await vault.get(target, purpose))
    return
  }
  let values: Record<string, string>
  if (manifestFile) {
    let manifest
    try { manifest = parseManifest(JSON.parse(readFileSync(manifestFile, 'utf8'))) } catch (error) { throw new Error(`${manifestFile}: ${error instanceof Error ? error.message : error}`) }
    if (!environment) throw new Error('Pass --environment (or set VAULT_ENVIRONMENT), e.g. production: secrets are kept apart per environment')
    const folder = serviceFolder(manifest.service, environment)
    const result = await vault.provision(folder, manifest.secrets, `${purpose} (${manifest.service} ${environment})`, { allowMissing: action === 'provision' })
    if (action === 'provision') {
      const ready = Object.keys(result.values).filter(name => !result.generated.includes(name))
      console.error(`${project}/${folder}: ${result.generated.length} generated${result.generated.length ? ` (${result.generated.join(', ')})` : ''}, ${ready.length} already set`)
      if (result.missing.length) {
        console.error(`Still needed, add in the vault: ${result.missing.map(name => `${folder}/${name}`).join(', ')}`)
        process.exitCode = 1
      }
      return
    }
    values = result.values
  } else values = await vault.export(target as string, purpose, recursive)
  // Different paths can turn into one name ("db/password" and "DB_PASSWORD"); refuse rather than pick one.
  const byName = new Map<string, string[]>()
  for (const path of Object.keys(values)) byName.set(envName(path), [...(byName.get(envName(path)) ?? []), path])
  const clashes = [...byName].filter(([, paths]) => paths.length > 1)
  if (clashes.length) throw new Error(`These secrets would share an environment variable name: ${clashes.map(([name, paths]) => `${name} (${paths.join(', ')})`).join('; ')}. Rename one in the vault.`)
  const env = Object.fromEntries(Object.entries(values).map(([path, value]) => [envName(path), value]))
  if (action === 'env') {
    if (out) {
      // Readable only by its owner, also when the file already existed with wider permissions: it is
      // emptied on open and narrowed before anything is written to it.
      const fd = openSync(out, 'w', 0o600)
      try { fchmodSync(fd, 0o600); writeSync(fd, formatEnv(env)) } finally { closeSync(fd) }
      console.error(`Wrote ${Object.keys(env).length} values to ${out}`)
    }
    else process.stdout.write(formatEnv(env))
    return
  }
  if (!command.length) throw new Error(`Give the command to run after --\n\n${usage}`)
  // The command gets the values, not the key that fetched them.
  const { VAULT_API_KEY: _key, ...inherited } = process.env
  const child = spawn(command[0], command.slice(1), { stdio: 'inherit', env: { ...inherited, ...env } })
  for (const signal of ['SIGINT', 'SIGTERM'] as const) process.on(signal, () => child.kill(signal))
  child.on('exit', (code, signal) => { process.exitCode = code ?? (signal ? 1 : 0) })
}

main().catch(error => {
  const message = error instanceof VaultClientError ? `${error.message} (${error.code})` : error instanceof Error ? error.message : String(error)
  console.error(`vault-kit: ${message}`)
  process.exitCode = 1
})
