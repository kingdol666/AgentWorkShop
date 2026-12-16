/**
 * 提取请求头里的 Bearer token(兼容 AxiosHeaders 与普通对象)。
 *
 * 注意 AxiosHeaders#toString() 返回 "Authorization: Bearer xxx" 而非裸 token,
 * 401 重试比较时必须取头值本身,否则会误以为 token 已变化而用同一个死 token 重放。
 */
export function authorizationHeaderToken(headers: unknown): string {
  if (!headers || typeof headers !== 'object') return ''
  const candidate = headers as {
    get?: (name: string) => unknown
    Authorization?: unknown
    authorization?: unknown
  }
  let raw: unknown
  if (typeof candidate.get === 'function') {
    raw = candidate.get('Authorization') ?? candidate.get('authorization')
  }
  if (raw === undefined) raw = candidate.Authorization ?? candidate.authorization
  if (Array.isArray(raw)) raw = raw[0]
  if (typeof raw !== 'string') return ''
  return raw.replace(/^Bearer\s+/i, '').trim()
}
