import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

/** A disposable PostgreSQL cluster on a Unix socket, for integration tests. */
export function startPostgres() {
  const dir = mkdtempSync(path.join(tmpdir(), 'synergy-vault-pg-'))
  const data = path.join(dir, 'data')
  const port = 20000 + Math.floor(Math.random() * 20000)
  execFileSync('initdb', ['-D', data, '-A', 'trust', '-U', 'vault', '--no-locale', '-E', 'UTF8'], { stdio: 'ignore' })
  execFileSync('pg_ctl', ['-D', data, '-l', path.join(dir, 'log'), '-w', '-o', `-p ${port} -k ${dir} -c listen_addresses=''`, 'start'], { stdio: 'ignore' })
  return {
    url: `postgresql://vault@localhost/postgres?host=${encodeURIComponent(dir)}&port=${port}`,
    stop() {
      try { execFileSync('pg_ctl', ['-D', data, '-m', 'immediate', 'stop'], { stdio: 'ignore' }) } finally { rmSync(dir, { recursive: true, force: true }) }
    },
  }
}
