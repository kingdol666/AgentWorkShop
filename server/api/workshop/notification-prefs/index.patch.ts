/**
 * PATCH /api/workshop/notification-prefs —— 保存本人通知外送偏好(R33 Stream D3)。
 * body: { webhookUrl } —— '' 清除配置;否则必须 https 且过平台出站 URL 安全护栏
 * (校验单一源在 notify/notification-prefs-service,与报警 webhook 同口径)。
 */
import { z } from 'zod'
import { readValidatedBody } from 'h3'
import { zValidator } from '../../../utils/validate'
import { defineApiHandler } from '../../../utils/response'
import { resolveUser } from '../caller'
import { getWorkshopManager } from '../../../plugins/workshop'
import { setNotificationPrefs } from '../../../services/workshop/notify/notification-prefs-service'

const patchPrefsSchema = z.object({
  webhookUrl: z.string().max(2048),
})

export default defineApiHandler(async (event) => {
  const user = resolveUser(event)
  const body = await readValidatedBody(event, zValidator(patchPrefsSchema))
  return await setNotificationPrefs(getWorkshopManager().deps.db, user.id, body.webhookUrl)
})
