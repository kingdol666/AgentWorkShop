/**
 * PATCH /api/workshop/schedules/:id —— 更新定时任务(v16 + R33 once)。
 * 改触发参数(mode/intervalMs/dailyTime/runAt)即重算 next_run_at;
 * enabled 0/1 走状态机(停用置 disabled;启用重置连续失败并重新计时)。
 * once 模式(R33):runAt 为 ISO instant(UTC);done 后 run-now 不再启用。
 */
import { z } from 'zod'
import { getRouterParam, readValidatedBody } from 'h3'
import { zValidator } from '../../../utils/validate'
import { defineApiHandler } from '../../../utils/response'
import { resolveUser } from '../caller'
import { getWorkshopManager } from '../../../plugins/workshop'

const patchScheduleSchema = z.object({
  name: z.string().min(1).optional(),
  title: z.string().min(1).optional(),
  description: z.string().optional(),
  mode: z.enum(['interval', 'daily', 'once']).optional(),
  intervalMs: z.number().int().min(60_000).max(2_592_000_000).optional(),
  dailyTime: z.string().regex(/^([01]\d|2[0-3]):([0-5]\d)$/, 'dailyTime 须为 HH:MM(24 小时制)').optional(),
  /** 一次性触发时刻(once 模式;ISO instant,≥ now+60s 且 ≤ now+365d) */
  runAt: z.string().refine(v => !Number.isNaN(Date.parse(v)), 'runAt 须为合法 ISO 时间戳').optional(),
  enabled: z.union([z.literal(0), z.literal(1)]).optional(),
  maxConsecutiveFailures: z.number().int().min(0).max(999).optional(),
})

export default defineApiHandler(async (event) => {
  const id = getRouterParam(event, 'id')!
  const user = resolveUser(event)
  const body = await readValidatedBody(event, zValidator(patchScheduleSchema))
  return getWorkshopManager().updateSchedule(id, user, body)
})
