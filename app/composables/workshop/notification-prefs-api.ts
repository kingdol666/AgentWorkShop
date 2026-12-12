/**
 * 用户通知偏好 —— API 形状隔离层(Stream E2 前端)。
 *
 * 契约(Stream D3):
 *   GET|PATCH /api/workshop/notification-prefs → { webhookUrl }('' = 未配置/清除)
 *   POST      /api/workshop/notification-prefs/test → { ok, status?, error? }(真实投递结果)
 * 站内通知始终开启,没有配置项;没有邮件渠道,本文件也不提供任何邮件形状。
 * 服务端形状如有微调,只改这一个文件。
 */
import { apiFetch } from '~/composables/workshop/apiClient'

export interface NotificationPrefs {
  webhookUrl: string
}

/** 测试推送的真实结果:ok=false 时 error/status 是服务端原样返回的失败原因。 */
export interface WebhookTestResult {
  ok: boolean
  status?: number
  error?: string
}

export function fetchNotificationPrefs(): Promise<NotificationPrefs> {
  return apiFetch<NotificationPrefs>({ base: '', path: '/api/workshop/notification-prefs', retries: 1 })
    .then(prefs => ({ webhookUrl: typeof prefs?.webhookUrl === 'string' ? prefs.webhookUrl : '' }))
}

export function patchNotificationPrefs(webhookUrl: string): Promise<NotificationPrefs> {
  return apiFetch<NotificationPrefs>({
    base: '',
    path: '/api/workshop/notification-prefs',
    init: { method: 'PATCH', body: JSON.stringify({ webhookUrl }) },
  }).then(prefs => ({ webhookUrl: typeof prefs?.webhookUrl === 'string' ? prefs.webhookUrl : '' }))
}

export function testNotificationWebhook(): Promise<WebhookTestResult> {
  return apiFetch<WebhookTestResult>({
    base: '',
    path: '/api/workshop/notification-prefs/test',
    init: { method: 'POST' },
  }).then(res => ({
    ok: res?.ok === true,
    status: typeof res?.status === 'number' ? res.status : undefined,
    error: typeof res?.error === 'string' ? res.error : undefined,
  }))
}
