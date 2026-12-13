import assert from 'node:assert/strict'
import { test } from 'node:test'
import { formatEnv, parseEnv } from '../lib/env'

test('parses common .env syntax', () => {
  const { entries, problems } = parseEnv([
    '# database', 'export DB_HOST=10.0.0.4', 'DB_PASSWORD="p@ss word#1"', "API_KEY='abc=123'", 'PORT=5432 # default', '', 'BROKEN', 'EMPTY=', 'DB_HOST=10.0.0.5', 'MULTI="a\\nb"',
  ].join('\n'))
  assert.deepEqual(Object.fromEntries(entries.map(entry => [entry.name, entry.value])), {
    DB_HOST: '10.0.0.5', DB_PASSWORD: 'p@ss word#1', API_KEY: 'abc=123', PORT: '5432', MULTI: 'a\nb',
  })
  assert.equal(problems.length, 2)
})

test('formatting round-trips through parsing', () => {
  const values = { SIMPLE: 'abc123', SPACED: 'has space', QUOTED: 'say "hi"', NEWLINE: 'a\nb', SLASH: 'C:\\path', WINDOWS: 'C:\\new\\table', RETURN: 'a\r\nb' }
  const parsed = parseEnv(formatEnv(values))
  assert.deepEqual(Object.fromEntries(parsed.entries.map(entry => [entry.name, entry.value])), values)
})
