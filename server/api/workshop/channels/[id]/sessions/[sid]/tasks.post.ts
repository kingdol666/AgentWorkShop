/**
 * POST /api/workshop/channels/:id/sessions/:sid/tasks —— 向会话提交任务。
 *
 * 语义：任务根行、assign 消息、后续子任务都继承 session_id，落到该会话的
 * 时间线/任务线；assignee 缺省 = 会话 lead clone，@ 成员时映射到本会话 clone。
 * 与频道级 POST /tasks 的差别是「任务有会话依托」，不是项目任务派发。
 */
import { getRouterParam, readValidatedBody } from 'h3'
import { resolveUser } from '@/server/api/workshop/caller'
import { zValidator } from '@/server/utils/validate'
import { defineApiHandler } from '@/server/utils/response'
import { assertNotMojibake } from '@/server/utils/mojibake-guard'
import { submitTaskSchema } from '@/server/utils/task-submit-schema'
import { getWorkshopManager } from '@/server/plugins/workshop'

export default defineApiHandler(async (event) => {
  const user = resolveUser(event)
  const channelId = getRouterParam(event, 'id')!
  const sessionId = getRouterParam(event, 'sid')!
  const body = await readValidatedBody(event, zValidator(submitTaskSchema))
  assertNotMojibake(body.title, { source: '任务标题' })
  if (body.description) assertNotMojibake(body.description, { source: '任务描述' })
  for (const part of body.parts ?? []) {
    if ('text' in part && typeof part.text === 'string') assertNotMojibake(part.text, { source: '任务正文' })
  }
  return getWorkshopManager().submitSessionTask({
    channelId,
    sessionId,
    actor: { id: user.id, role: user.role },
    title: body.title,
    description: body.description,
    parts: body.parts,
    mode: body.mode,
    modeConfig: body.modeConfig,
    assigneeId: body.assigneeId,
    fromLabel: body.fromLabel ?? user.name,
    budgetMinutes: body.budget_minutes,
    workspaceMentions: body.workspaceMentions,
    clientTaskId: body.clientTaskId,
  })
})
