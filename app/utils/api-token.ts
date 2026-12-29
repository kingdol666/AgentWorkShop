const g = globalThis as typeof globalThis & { __awApiToken?: string }

// 浏览器重新登录也会更换会话，即使前后都没有 Bearer。迟到的 401 只属于发请求时的会话。
let revision = 0

export function sessionRevision(): number {
  return revision
}

/** 显式 API-token 登录的短生命周期凭据；浏览器 session 不写入此处。 */
export function readApiToken(): string | null {
  return g.__awApiToken ?? null
}

export function setApiToken(token: string | null): void {
  revision++
  g.__awApiToken = token || undefined
}
