// The condition must wrap the import so the edge bundle never pulls in pg.
export async function register() {
  if (process.env.NEXT_RUNTIME === 'nodejs') await import('./instrumentation-node')
}
