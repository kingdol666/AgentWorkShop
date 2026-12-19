/**
 * POST /api/workshop/channels/:id/sessions/:sid/messages —— 向手工会话发送消息。
 * 语义：投给该 session 的 clone 成员（优先基础 lead 的 clone），requireReply=true，
 * 消息与回执都带 session_id；不是项目任务派发。
 */
import { z } from 'zod'
import { getRouterParam, readValidatedBody } from 'h3'
import { resolveUser } from '@/server/api/workshop/caller'
import { zValidator } from '@/server/utils/validate'
import { defineApiHandler } from '@/server/utils/response'
import { getWorkshopManager } from '@/server/plugins/workshop'
import { sessionAttachmentIds } from '@/server/services/workshop/sessions/chat-attachments'
import { workspaceContextInputSchema, workspaceMentionsInputSchema } from '@/server/services/workshop/sessions/workspace-context'

const schema = z.object({
  text: z.string().trim().max(8000),
  attachmentIds: sessionAttachmentIds.optional(),
  clientMessageId: z.string().min(1).max(200).optional(),
  /** 显式目标（基础成员或会话 clone）；缺省按正文 @ 解析，未命中投 lead clone */
  toAgentId: z.string().trim().min(1).optional(),
  /** 续跑：被中断回合的部分输出消息 id */
  resumeOf: z.string().trim().min(1).max(200).optional(),
  /** R33 工作区绑定（可选）：仍未绑定的会话随本条消息绑定；绑定单向不可改 */
  workspaceId: z.string().trim().min(1).max(80).optional(),
  /** IDE 当前打开文件（工作区相对路径 + 可选行号），服务端校验根内存在后注入提示词 */
  workspaceContext: workspaceContextInputSchema.optional(),
  /** Composer @ 选中的工作区文件/文件夹（相对路径），服务端校验根内存在后注入提示词 */
  workspaceMentions: workspaceMentionsInputSchema.optional(),
}).refine(body => !!body.text || !!body.attachmentIds?.length || !!body.workspaceMentions?.length, 'Message text, attachments, or workspace references are required')

export default defineApiHandler(async (event) => {
  const user = resolveUser(event)
  const channelId = getRouterParam(event, 'id')!
  const sessionId = getRouterParam(event, 'sid')!
  const body = await readValidatedBody(event, zValidator(schema))
  return getWorkshopManager().sendSessionMessage({
    channelId,
    sessionId,
    actor: { id: user.id, role: user.role },
    text: body.text,
    attachmentIds: body.attachmentIds,
    clientMessageId: body.clientMessageId,
    toAgentId: body.toAgentId,
    resumeOf: body.resumeOf,
    workspaceId: body.workspaceId,
    workspaceContext: body.workspaceContext,
    workspaceMentions: body.workspaceMentions,
    fromLabel: user.name,
  })
})
