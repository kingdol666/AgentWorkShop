/**
 * /api/plugins/:name/** —— 插件自注册 API 的转发层(exact-match)。
 * 插件经 ctx.route(method, path, handler) 注册;handler(event) 返回值由 nitro 序列化。
 * 鉴权:插件在入口声明 auth:'user' | 'admin' | 'agent-or-user' | 'none' 时由转发层统一校验。
 *   安全默认 = 'user'(default-deny):未声明的插件不再匿名暴露,须显式声明 'none' 才开放
 *   (公网部署基线;确需匿名的只读面由插件作者显式声明并承担暴露责任)。
 * 错误隔离:插件 handler 抛错 → 结构化日志(带插件归属)+ 干净 500 信封,不裸传堆栈。
 */
import { defineEventHandler, createError, readBody, setResponseStatus } from 'h3'
import { getPluginHost } from '@/server/services/workshop/plugins/host.mjs'
import { AppError } from '@/server/utils/errors'
import { captureServerError } from '@/server/services/workshop/ops/error-ledger'
import { resolveUser, resolveAgentOrUser, requireAdmin } from '../../workshop/caller'

export default defineEventHandler(async (event) => {
  const host = getPluginHost()
  if (!host) throw createError({ statusCode: 503, statusMessage: 'plugin host not ready' })
  const name = String(event.context.params?.name ?? '')
  const path = '/' + (event.context.params?.path ?? '').replace(/^\/+/, '')
  const rec = host.plugins.get(name)
  // 声明式鉴权门:在进入插件 handler 前统一校验(禁用插件的路由表已不含其路由,天然 404)
  const authMode = String(rec?.auth ?? 'user')
  if (authMode !== 'none') {
    try {
      if (authMode === 'admin') await requireAdmin(event)
      else if (authMode === 'agent-or-user') await resolveAgentOrUser(event)
      else {
        const user = await resolveUser(event)
        // 身份下传到插件 handler(只给 id/角色,不含凭据):写路由需要做 admin/角色闸门
        ;(event as unknown as Record<string, unknown>).awUser = { id: user.id, role: user.role, name: user.name }
      }
    }
    catch (err) {
      // 保留 403/401 等业务语义;未知鉴权依赖异常不得伪装成 401 或泄露原始 message
      if (err instanceof AppError) {
        throw createError({ statusCode: err.status, statusMessage: err.message })
      }
      console.error(`[plugins] 鉴权解析失败 [${name}] ${event.method} /api/plugins/${name}${path}:`, err instanceof Error ? err.message : String(err))
      captureServerError(event, err)
      setResponseStatus(event, 500)
      return { code: 'INTERNAL_ERROR', message: '插件路由鉴权失败', data: null }
    }
  }
  const handler = host.routes.resolve(name, event.method, path)
  if (!handler) {
    throw createError({ statusCode: 404, statusMessage: `plugin route not found: ${event.method} /api/plugins/${name}${path}` })
  }
  // 预读 body 挂到 event(插件 handler 无 h3 导入能力,经 event.awBody 消费)
  const awBody = await readBody(event).catch(() => undefined)
  ;(event as unknown as Record<string, unknown>).awBody = awBody
  try {
    return await handler(event)
  }
  catch (err) {
    // 问题日志:插件归属 + 路由 + 原始原因(运维按 name 即可定位到具体插件目录)
    const reason = err instanceof Error ? err.message : String(err)
    host.logger?.error?.(`插件路由处理失败 [${name}] ${event.method} /api/plugins/${name}${path}: ${reason}`)
    // 对外只暴露插件归属与笼统文案,不把原始错误细节(路径/SQL/凭据形态)带出插件边界;
    // 显式入错误台账(不抛 createError,避免与 Nitro hook 重复记账)。
    captureServerError(event, err)
    setResponseStatus(event, 500)
    return { code: 'INTERNAL_ERROR', message: `插件路由处理失败(${name})`, data: null }
  }
})
