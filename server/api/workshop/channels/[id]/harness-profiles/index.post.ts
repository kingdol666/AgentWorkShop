/**
 * POST /api/workshop/channels/:id/harness-profiles —— 新建 Harness Profile 版本（WP-B1）。
 *
 * body: { overlay?: string, pins?: string[], origin?: object }
 * 权限：channel owner/admin。**一律落 candidate** —— active 只能经 promote（→shadow→active，
 * 且 active 必须引用已落库的 benchRunId）。
 * 旧实现接受 activate:true 直接写 active，绕过 candidate→shadow→active 与 bench 门，
 * 还会跳过 supersedeActive 造成同频道双 active（2026-11-10 审计）。
 * 纪律：超限（overlay>800 字符 / pins>5）→ 400 拒绝，不静默截断。
 */
import { z } from 'zod'
import { getRouterParam, readValidatedBody } from 'h3'
import { zValidator } from '../../../../../utils/validate'
import { AppError } from '../../../../../utils/errors'
import { defineApiHandler } from '../../../../../utils/response'
import { getWorkshopManager } from '../../../../../plugins/workshop'
import { resolveUser } from '../../../caller'
import { getAmlRuntime } from '../../../../../services/workshop/aml/runtime'
import { OVERLAY_MAX_CHARS, PINS_MAX, createHarnessProfileRepo } from '../../../../../services/workshop/experience/harness-profile'

const schema = z.object({
  overlay: z.string().max(OVERLAY_MAX_CHARS, `overlay 上限 ${OVERLAY_MAX_CHARS} 字符`).optional(),
  pins: z.array(z.string().min(1)).max(PINS_MAX, `pins 上限 ${PINS_MAX} 条`).optional(),
  origin: z.record(z.string(), z.unknown()).optional(),
})

export default defineApiHandler(async (event) => {
  const channelId = getRouterParam(event, 'id')!
  const user = resolveUser(event)
  const manager = getWorkshopManager()
  const ch = manager.getChannelForUser(channelId, user.id)
  manager.requireChannelWritableForUser(ch.id, user.id, 'channel')
  const body = await readValidatedBody(event, zValidator(schema))
  const repo = createHarnessProfileRepo(getAmlRuntime().db)
  try {
    const created = repo.create({
      channelId,
      layers: { overlay: body.overlay ?? '', pins: body.pins ?? [] },
      origin: { source: 'rest', ...(body.origin ?? {}) },
      createdBy: user.id,
      status: 'candidate',
    })
    return { profile: created }
  }
  catch (err) {
    if (err instanceof AppError) throw err
    console.error('[harness-profiles] 创建失败:', err)
    throw new AppError(500, 'HARNESS_PROFILE_CREATE_FAILED', '创建 Harness Profile 失败')
  }
})
