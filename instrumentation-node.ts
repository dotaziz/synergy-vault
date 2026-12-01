import { getVault } from './lib/server'

// Node-only startup: apply migrations, then sweep expired pending versions and scheduled
// destructions every five minutes. A database that is down at start does not stop the
// server: /api/health reports 503 and the next request retries.
async function sweep() {
  try {
    await (await getVault()).sweep()
  } catch (error) {
    console.error('[vault] startup or sweep failed:', error instanceof Error ? error.message : error)
  }
}

await sweep()
setInterval(() => void sweep(), 5 * 60 * 1000).unref()
