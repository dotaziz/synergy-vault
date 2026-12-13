// .env import and download. Browser safe.

export interface EnvEntry { name: string; value: string; line: number }
export interface EnvParse { entries: EnvEntry[]; problems: string[] }

const NAME = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,62}$/

/** Parses KEY=value lines: comments, blank lines and "export " are ignored, quotes are removed. */
export function parseEnv(text: string): EnvParse {
  const entries = new Map<string, EnvEntry>()
  const problems: string[] = []
  const lines = text.replace(/\r\n?/g, '\n').split('\n')
  for (let index = 0; index < lines.length; index++) {
    const raw = lines[index].trim()
    if (!raw || raw.startsWith('#')) continue
    const line = raw.replace(/^export\s+/, '')
    const equals = line.indexOf('=')
    if (equals < 1) { problems.push(`Line ${index + 1} has no NAME=value`); continue }
    const name = line.slice(0, equals).trim()
    let value = line.slice(equals + 1).trim()
    if (!NAME.test(name)) { problems.push(`Line ${index + 1}: "${name}" is not a usable name`); continue }
    const quote = value[0]
    if ((quote === '"' || quote === "'") && value.length >= 2 && value.endsWith(quote)) {
      value = value.slice(1, -1)
      // One pass, so an escaped backslash before "n" (a Windows path such as C:\\new) stays a backslash.
      if (quote === '"') value = value.replace(/\\([\\"nr])/g, (_, char: string) => char === 'n' ? '\n' : char === 'r' ? '\r' : char)
    } else {
      // An unquoted value ends at a " #" comment.
      value = value.replace(/\s+#.*$/, '')
    }
    if (!value) { problems.push(`Line ${index + 1}: ${name} has no value`); continue }
    entries.set(name, { name, value, line: index + 1 })
  }
  return { entries: [...entries.values()], problems }
}

/** Builds a .env file; values that need it are double-quoted with escapes. */
export function formatEnv(values: Record<string, string>) {
  return Object.keys(values).sort().map(name => {
    const value = values[name]
    const safe = /^[A-Za-z0-9_./:@+=-]*$/.test(value)
    return `${name}=${safe ? value : `"${value.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, '\\n').replace(/\r/g, '\\r')}"`}`
  }).join('\n') + '\n'
}
