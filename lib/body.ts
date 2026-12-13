import 'server-only'

export class BodyTooLarge extends Error {
  constructor(readonly limit: number) { super(`Request bodies are limited to ${Math.round(limit / 1024)} KB`) }
}

/**
 * Reads a request body as text, stopping as soon as it passes `limit` bytes. A declared Content-Length
 * is checked first, but a chunked body has none, so the stream itself is counted too.
 */
export async function readBody(request: Request, limit: number): Promise<string> {
  const declared = Number(request.headers.get('content-length'))
  if (declared > limit) throw new BodyTooLarge(limit)
  if (!request.body) return ''
  const reader = request.body.getReader()
  const chunks: Uint8Array[] = []
  let size = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    size += value.byteLength
    if (size > limit) {
      await reader.cancel().catch(() => undefined)
      throw new BodyTooLarge(limit)
    }
    chunks.push(value)
  }
  return Buffer.concat(chunks).toString('utf8')
}

/** A JSON object body of at most `limit` bytes; anything else becomes an empty object. */
export async function readJsonObject(request: Request, limit: number): Promise<Record<string, unknown>> {
  const text = await readBody(request, limit)
  try {
    const parsed: unknown = text ? JSON.parse(text) : {}
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed as Record<string, unknown> : {}
  } catch {
    return {}
  }
}
