import axios, {
  type AxiosInstance,
  type AxiosRequestConfig,
  type AxiosResponse,
  type InternalAxiosRequestConfig,
} from 'axios'
import { message } from 'ant-design-vue'
import { readAuthToken, handleAuthExpired } from '~/utils/auth-session'
import { sessionRevision } from '~/utils/api-token'
import { authorizationHeaderToken } from '~/utils/auth-header'
import { emitBackendSignal, isRequestCanceled, isTimeoutReason } from '~/utils/backend-connectivity'

/**
 * HTTP 请求层（基于 axios 封装）
 * - baseURL / timeout 由 config.yml -> api 驱动
 * - 统一请求/响应拦截：注入 token、统一错误提示
 * - 通过 nuxt provide 暴露 $http，并提供 useHttp 组合式入口
 */
export default defineNuxtPlugin(() => {
  const config = useRuntimeConfig().public

  const instance: AxiosInstance = axios.create({
    baseURL: config.apiBase as string,
    timeout: config.apiTimeout as number,
  })

  // 请求拦截：注入鉴权头(token 多通道读取见 app/utils/auth-session.ts,与 apiFetch 共用)
  const revisions = new WeakMap<InternalAxiosRequestConfig, number>()
  instance.interceptors.request.use(
    (req: InternalAxiosRequestConfig) => {
      revisions.set(req, sessionRevision())
      const token = readAuthToken()
      if (token) {
        req.headers.Authorization = `Bearer ${token}`
      }
      return req
    },
    error => Promise.reject(error),
  )

  // 响应拦截：统一解包 + 错误提示
  instance.interceptors.response.use(
    (res: AxiosResponse) => {
      emitBackendSignal({ type: 'request-ok' })
      return res.data
    },
    (error) => {
      const status = Number(error?.response?.status ?? 0)
      const originalMsg = error?.response?.data?.message || error?.message || '请求失败'
      const isTimeout = error?.code === 'ECONNABORTED'
        || /timeout/i.test(String(error?.message ?? ''))
        || isTimeoutReason(error?.config?.signal?.reason)
      // 调用方主动取消(切换项目/卸载组件 abort)不视为后端故障,不弹 Network Error、不触发探活。
      // 但调用方传入的 AbortSignal.timeout() 属于真实超时,必须按 TIMEOUT 探活/重试。
      if (isRequestCanceled(error) && !isTimeout) {
        return Promise.reject(error)
      }
      const networkFailure = !status

      if (status === 401) {
        // 单次自愈重试:cookie 罐驱逐/上下文时序导致的瞬时 401,重读 token 重放一次;
        // 仍 401 才认定凭据真的失效,进入收尾。__awRetry 挂在原 config 上防重试循环。
        const cfg = error?.config as (InternalAxiosRequestConfig & { __awRetry?: boolean }) | undefined
        const requestRevision = cfg && revisions.get(cfg)
        if (requestRevision !== sessionRevision()) return Promise.reject(error)
        const retryToken = readAuthToken()
        const sentToken = authorizationHeaderToken(cfg?.headers)
        if (cfg && !cfg.__awRetry && retryToken && retryToken !== sentToken) {
          cfg.__awRetry = true
          cfg.headers = { ...(cfg.headers ?? {}), Authorization: `Bearer ${retryToken}` } as InternalAxiosRequestConfig['headers']
          return instance.request(cfg)
        }
        // 死 token 收尾(与 apiFetch 共用同一实现:清登录态 + 去重 toast + 登录框)
        handleAuthExpired(requestRevision)
      }
      else if (networkFailure || status >= 500) {
        emitBackendSignal({
          type: 'request-failed',
          code: networkFailure ? (isTimeout ? 'TIMEOUT' : 'NETWORK') : String(error?.response?.data?.code ?? `HTTP_${status}`),
          ...(status ? { status } : {}),
        })
        const friendly = networkFailure
          ? (isTimeout ? '请求超时，正在自动检查后端连接' : '无法连接后端服务，正在尝试自动重连')
          : (originalMsg && originalMsg !== 'Network Error' ? originalMsg : '后端服务暂时不可用，正在检查连接')
        // 调用方可能直接展示 error.message:替换 axios 的裸 "Network Error"。
        // 断连状态由右上角连接提示卡与状态灯统一展示,不再额外弹全屏居中的错误 toast。
        error.message = friendly
      }
      else {
        if (import.meta.client && !error?.config?.silentError) message.error(originalMsg)
      }

      return Promise.reject(error)
    },
  )

  return {
    provide: {
      http: {
        get: <T = unknown>(url: string, params?: object, cfg?: AxiosRequestConfig) =>
          instance.get<unknown, T>(url, { params, ...cfg }),
        post: <T = unknown>(url: string, data?: object, cfg?: AxiosRequestConfig) =>
          instance.post<unknown, T>(url, data, cfg),
        put: <T = unknown>(url: string, data?: object, cfg?: AxiosRequestConfig) =>
          instance.put<unknown, T>(url, data, cfg),
        patch: <T = unknown>(url: string, data?: object, cfg?: AxiosRequestConfig) =>
          instance.patch<unknown, T>(url, data, cfg),
        delete: <T = unknown>(url: string, cfg?: AxiosRequestConfig) =>
          instance.delete<unknown, T>(url, cfg),
        request: <T = unknown>(cfg: AxiosRequestConfig) => instance.request<unknown, T>(cfg),
      },
    },
  }
})
