/** Builds a .env file; values that need it are double-quoted with escapes. */
export function formatEnv(values: Record<string, string>) {
  return Object.keys(values).sort().map(name => {
    const value = values[name]
    const safe = /^[A-Za-z0-9_./:@+=-]*$/.test(value)
    return `${name}=${safe ? value : `"${value.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, '\\n').replace(/\r/g, '\\r')}"`}`
  }).join('\n') + '\n'
}

/** Folder paths become valid variable names: "db/PASSWORD" -> "DB_PASSWORD". */
export function envName(relativePath: string) {
  return relativePath.replace(/[^A-Za-z0-9_]+/g, '_').replace(/^(\d)/, '_$1').toUpperCase()
}
