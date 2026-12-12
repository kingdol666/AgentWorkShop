/**
 * GET /api/workshop/notification-prefs —— 本人通知外送偏好(R33 Stream D3)。
 *
 * 应用内通知永远开启(无开关,不返回开关位);本端点只暴露可选外送通道。
 * 未配置时 webhookUrl 为空串(前端如实呈现「未配置推送通道」,不伪造可用)。
 * 无 email 传输通道 —— 本产品不提供,未来也不要加。
 */
import { defineApiHandler } from '../../../utils/response'
import { resolveUser } from '../caller'
import { getWorkshopManager } from '../../../plugins/workshop'
import { getNotificationPrefs } from '../../../services/workshop/notify/notification-prefs-service'

export default defineApiHandler(async (event) => {
  const user = resolveUser(event)
  return getNotificationPrefs(getWorkshopManager().deps.db, user.id)
})
