import { getRequestHeader, type H3Event } from 'h3'
import { AppError } from '../../../utils/errors'

export async function readWorkspaceJson(event: H3Event, maxBytes: number, operation: 'save' | 'create'): Promise<unknown> {
  const tooLarge = () => new AppError(413, 'SESSION_WORKSPACE_BODY_TOO_LARGE', `Workspace ${operation} body is too large`)
  if (Number(getRequestHeader(event, 'content-length')) > maxBytes) throw tooLarge()

  // Nitro uses H3 v1 on Node; the in-process API tests use H3 v2 Fetch events.
  const iterator = event.node?.req?.iterator({ destroyOnReturn: false })
  const reader = iterator ? undefined : event.req?.body?.getReader()
  const chunks: Uint8Array[] = []
  let bytes = 0
  try {
    while (true) {
      const chunk = await (iterator?.next() ?? reader?.read())
      if (!chunk || chunk.done) break
      bytes += chunk.value.byteLength
      if (bytes > maxBytes) {
        await iterator?.return?.()
        void reader?.cancel().catch(() => {})
        throw tooLarge()
      }
      chunks.push(chunk.value)
    }
  }
  finally {
    reader?.releaseLock()
  }
  try {
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks, bytes)))
  }
  catch {
    throw new AppError(400, `SESSION_WORKSPACE_INVALID_${operation.toUpperCase()}`, `Expected a valid JSON workspace ${operation} body`)
  }
}
