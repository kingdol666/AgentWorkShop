/**
 * POST /api/workshop/notification-prefs/test —— 发送一条测试通知(R33 Stream D3)。
 *
 * 使用**已保存**的 webhook 配置(先保存再测试);未配置 → 400。返回**真实**外送结果
 * `{ ok, status?, error? }`:失败(网络/非 2xx/SSRF 拒绝)时 ok=false 并带原因,
 * 绝不把失败包装成成功;最多 3 次尝试与正式外送同口径(单一源在 notification-prefs-service)。
 */
import { defineApiHandler } from '../../../utils/response'
import { resolveUser } from '../caller'
import { getWorkshopManager } from '../../../plugins/workshop'
import { sendNotificationTest } from '../../../services/workshop/notify/notification-prefs-service'

export default defineApiHandler(async (event) => {
  const user = resolveUser(event)
  return await sendNotificationTest(getWorkshopManager().deps.db, user.id)
})
