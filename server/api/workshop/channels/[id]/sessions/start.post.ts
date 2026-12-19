/**
 * POST /api/workshop/channels/:id/sessions/start —— 开启对话（建会话 + 首条消息/任务）。
 *
 * 会话驱动的唯一入口：人类在「未选中会话」的对话页把消息发给 Agent 时，客户端
 * 不再需要“先建会话再发消息”的两段式调用 —— 本端点原子地完成：
 *   ① 从频道基础成员克隆出会话实例组（同 POST /sessions）；
 *   ② 首条 chat/message 投给会话 clone，或首条 task 落成带 session_id 的根任务；
 *   ③ 首条失败则回收空会话，避免留下无内容的 active 会话。
 *
 * body: { kind, text?, title?, productId?, memoryPolicy?, toAgentId?, clientMessageId?, task? }
 * 返回: { sessionId, title, members, messageId?, toAgentId?, toAgentName?, task? }
 */
import { z } from 'zod'
import { getRouterParam, readValidatedBody } from 'h3'
import { resolveUser } from '@/server/api/workshop/caller'
import { zValidator } from '@/server/utils/validate'
import { defineApiHandler } from '@/server/utils/response'
import { assertNotMojibake } from '@/server/utils/mojibake-guard'
import { submitTaskSchema } from '@/server/utils/task-submit-schema'
import { workspaceContextInputSchema, workspaceMentionsInputSchema } from '@/server/services/workshop/sessions/workspace-context'
import { getWorkshopManager } from '@/server/plugins/workshop'

const schema = z.object({
  kind: z.enum(['chat', 'message', 'task']),
  /** chat/message 正文（task 模式下可缺省） */
  text: z.string().trim().max(8000).optional(),
  /** 会话标题（缺省取首行/任务标题） */
  title: z.string().max(120).optional(),
  /** 集成产线会话必须选定已绑定产品；单产品频道可缺省（服务端自动沿用） */
  productId: z.string().trim().min(1).optional(),
  memoryPolicy: z.enum(['session', 'shared']).optional(),
  /** 会话共享可见性（缺省 private；channel=频道公开） */
  visibility: z.enum(['private', 'channel']).optional(),
  /** 绑定的用户工作目录（session_work_projects.id） */
  workProjectId: z.string().trim().min(1).max(80).optional(),
  /** R33 工作区绑定（可选；workspace 存在/归属/频道挂载由服务端校验，绑定单向不可改） */
  workspaceId: z.string().trim().min(1).max(80).optional(),
  /** 显式目标（基础成员或会话 clone；缺省 @ 解析/lead clone） */
  toAgentId: z.string().trim().min(1).optional(),
  clientMessageId: z.string().min(1).max(200).optional(),
  /** IDE 当前打开文件上下文（工作区相对路径 + 可选行号） */
  workspaceContext: workspaceContextInputSchema.optional(),
  /** Composer @ 选中的工作区文件/文件夹（相对路径） */
  workspaceMentions: workspaceMentionsInputSchema.optional(),
  /** task 模式的首条任务 */
  task: submitTaskSchema.optional(),
})

export default defineApiHandler(async (event) => {
  const user = resolveUser(event)
  const channelId = getRouterParam(event, 'id')!
  const body = await readValidatedBody(event, zValidator(schema))
  if (body.text) assertNotMojibake(body.text, { source: '会话首条消息' })
  if (body.title) assertNotMojibake(body.title, { source: '会话标题' })
  if (body.task) {
    assertNotMojibake(body.task.title, { source: '任务标题' })
    if (body.task.description) assertNotMojibake(body.task.description, { source: '任务描述' })
    for (const part of body.task.parts ?? []) {
      if ('text' in part && typeof part.text === 'string') assertNotMojibake(part.text, { source: '任务正文' })
    }
  }
  return getWorkshopManager().startSessionConversation({
    channelId,
    actor: { id: user.id, role: user.role },
    kind: body.kind,
    text: body.text,
    title: body.title,
    productId: body.productId,
    memoryPolicy: body.memoryPolicy,
    visibility: body.visibility,
    workProjectId: body.workProjectId,
    workspaceId: body.workspaceId,
    toAgentId: body.toAgentId,
    clientMessageId: body.clientMessageId,
    workspaceContext: body.workspaceContext,
    workspaceMentions: body.workspaceMentions,
    fromLabel: user.name,
    task: body.task
      ? {
          title: body.task.title,
          description: body.task.description,
          parts: body.task.parts,
          mode: body.task.mode,
          modeConfig: body.task.modeConfig,
          assigneeId: body.task.assigneeId,
          budgetMinutes: body.task.budget_minutes,
          workspaceMentions: body.task.workspaceMentions,
        }
      : undefined,
  })
})
