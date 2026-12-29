import { message } from 'ant-design-vue'
import { useUserStore } from '~/stores/workshop/user'
import { useAuthUiStore } from '~/stores/workshop/auth-ui'
import { readApiToken, sessionRevision, setApiToken } from './api-token'

const g = globalThis as typeof globalThis & { __awShown401?: boolean }

/** 只返回显式 API-token 登录的内存凭据；浏览器 session 由 HttpOnly cookie 自动发送。 */
export function readAuthToken(): string | null {
  return readApiToken()
}

/** API token 登录成功时由用户 store 设置；不写入浏览器存储。 */
export function setApiAuthToken(token: string | null): void {
  setApiToken(token)
}

export function handleAuthExpired(requestRevision: number): void {
  if (!import.meta.client || requestRevision !== sessionRevision()) return
  const app = tryUseNuxtApp()
  if (!app) return
  const user = useUserStore(app.$pinia)
  // 匿名探测、首次建号、并发请求返回的重复 401 均不能重置正在填写的登录框。
  if (!user.isLoggedIn && !readAuthToken()) return
  setApiAuthToken(null)
  user.$reset()
  user.sessionReady = true
  if (!g.__awShown401) {
    g.__awShown401 = true
    message.error('登录已过期，请重新登录')
    setTimeout(() => {
      g.__awShown401 = false
    }, 3000)
  }
  useAuthUiStore(app.$pinia).openLogin('expired')
}
