import { readFile } from 'node:fs/promises'
import path from 'node:path'

export const runtime = 'nodejs'

/** The dependency-free TypeScript client, so developers can download it from the API docs page. */
export async function GET() {
  try {
    const source = await readFile(path.join(process.cwd(), 'packages', 'vault-kit', 'src', 'client.ts'), 'utf8')
    return new Response(source, { headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Content-Disposition': 'attachment; filename="vault-client.ts"', 'Cache-Control': 'no-cache' } })
  } catch (error) {
    console.error('[vault] client download failed:', error)
    return Response.json({ error: { code: 'internal', message: 'The client library is not available on this server' } }, { status: 500 })
  }
}
