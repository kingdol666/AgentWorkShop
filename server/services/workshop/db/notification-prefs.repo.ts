/**
 * 用户级通知外送偏好(user_notification_prefs;R33 Stream D)。
 *
 * 应用内通知永远开启(无开关);本表只管「可选外送通道」——目前唯一通道是
 * 个人 webhook(钉钉/企微/飞书机器人兼容;见 notify/webhook-push)。webhook_url
 * 空串 = 未配置(外送标记为 skipped,如实呈现,不伪造已送达)。
 * 建表在 open.ts 的 ensureUserNotificationPrefsTable(幂等);repo 只做读写。
 */
import type { DatabaseSync } from 'node:sqlite'

export interface UserNotificationPrefs {
  userId: string
  webhookUrl: string
  updatedAt: string
}

export type NotificationPrefsRepo = ReturnType<typeof createNotificationPrefsRepo>

export function createNotificationPrefsRepo(db: DatabaseSync) {
  const selectByUser = db.prepare(`SELECT user_id AS userId, webhook_url AS webhookUrl, updated_at AS updatedAt FROM user_notification_prefs WHERE user_id = ?`)
  const upsert = db.prepare(
    `INSERT INTO user_notification_prefs (user_id, webhook_url, updated_at) VALUES (?, ?, ?)
     ON CONFLICT(user_id) DO UPDATE SET webhook_url = excluded.webhook_url, updated_at = excluded.updated_at`,
  )

  return {
    get(userId: string): UserNotificationPrefs {
      const row = selectByUser.get(userId) as unknown as UserNotificationPrefs | undefined
      // 无行 = 默认:未配置外送(空 URL);不落行,避免全量用户都写一行
      return row ?? { userId, webhookUrl: '', updatedAt: '' }
    },

    set(userId: string, webhookUrl: string): UserNotificationPrefs {
      const at = new Date().toISOString()
      upsert.run(userId, webhookUrl, at)
      return { userId, webhookUrl, updatedAt: at }
    },
  }
}
