/**
 * 用户通知外送偏好服务(R33 Stream D3)。
 *
 * GET|PATCH /notification-prefs 与 POST /notification-prefs/test 三个路由共用本模块:
 * 校验(https-only + SSRF 护栏)、持久化、测试外送的单一事实源,便于在 nitro 之外
 * 直接单测(与 net/ssrf 同纪律:护栏逻辑不藏在路由层)。
 */
import { AppError } from '../../../utils/errors'
import type { DatabaseSync } from 'node:sqlite'
import { createNotificationPrefsRepo } from '../db/notification-prefs.repo'
import { allowPrivateOutbound, assertSafeHttpUrl } from '../net/ssrf'
import { pushWebhookPayload } from './webhook-push'

export interface NotificationPrefsView {
  webhookUrl: string
}

/** 本人当前外送偏好(应用内通知永远开启,无开关位;未配置 = 空串,如实呈现) */
export function getNotificationPrefs(db: DatabaseSync, userId: string): NotificationPrefsView {
  return { webhookUrl: createNotificationPrefsRepo(db).get(userId).webhookUrl }
}

/**
 * 保存本人 webhook 地址。'' 清除配置;否则必须 https 且过平台出站 URL 安全护栏
 * (私网/环回默认拒绝,仅 AW_ALLOW_PRIVATE_OUTBOUND=1 显式放行,与报警 webhook 同口径)。
 */
export async function setNotificationPrefs(db: DatabaseSync, userId: string, rawUrl: string): Promise<NotificationPrefsView> {
  const url = rawUrl.trim()
  if (url !== '') {
    let parsed: URL
    try {
      parsed = new URL(url)
    }
    catch {
      throw new AppError(400, 'BAD_REQUEST', 'webhookUrl 不是合法 URL')
    }
    // https-only:通知可能携带任务标题等业务上下文,明文 HTTP 不放行(测试端点同口径)
    if (parsed.protocol !== 'https:') {
      throw new AppError(400, 'BAD_REQUEST', `webhookUrl 仅支持 https(当前 ${parsed.protocol})`)
    }
    try {
      await assertSafeHttpUrl(url, { label: '通知 webhook', allowPrivateHost: allowPrivateOutbound() ? 'true' : 'false' })
    }
    catch (err) {
      throw new AppError(400, 'BAD_REQUEST', err instanceof Error ? err.message : String(err))
    }
  }
  createNotificationPrefsRepo(db).set(userId, url)
  return { webhookUrl: url }
}

/**
 * 向已保存的 webhook 发送一条测试通知,返回**真实**外送结果(ok/status/error)。
 * 失败绝不包装成成功;未配置 → 400 WEBHOOK_NOT_CONFIGURED。
 */
export async function sendNotificationTest(db: DatabaseSync, userId: string): Promise<{ ok: boolean, status?: number, error?: string }> {
  const url = createNotificationPrefsRepo(db).get(userId).webhookUrl.trim()
  if (url === '') throw new AppError(400, 'WEBHOOK_NOT_CONFIGURED', '尚未配置 webhook 地址;请先在设置中保存后再测试')
  const result = await pushWebhookPayload(
    {
      kind: 'schedule_test',
      text: `[AgentWorkShop] 通知测试:您的 webhook 外送配置可用。收到本条即代表定时任务结果外送通道正常。`,
      meta: { test: true, userId, sentAt: new Date().toISOString() },
    },
    url,
  )
  return result.ok
    ? { ok: true, ...(result.status !== undefined ? { status: result.status } : {}) }
    : { ok: false, ...(result.status !== undefined ? { status: result.status } : {}), ...(result.error ? { error: result.error } : {}) }
}
