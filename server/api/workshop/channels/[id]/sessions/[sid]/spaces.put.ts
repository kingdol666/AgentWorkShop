/**
 * PUT /api/workshop/channels/:id/sessions/:sid/spaces —— 保存本会话生效集。
 * 只接受"期望生效的 spaceId 集合"；服务端换算为 exclude 覆盖（默认全开语义）。
 */
import { getRouterParam, readBody } from 'h3'
import { resolveUser } from '@/server/api/workshop/caller'
import { getWorkshopManager } from '@/server/plugins/workshop'
import { createSpacesRepo } from '@/server/services/workshop/spaces/repo'
import { saveSessionSpaces } from '@/server/services/workshop/spaces/service'
import { AppError } from '@/server/utils/errors'
import { defineApiHandler } from '@/server/utils/response'

export default defineApiHandler(async (event) => {
  const user = resolveUser(event)
  const channelId = getRouterParam(event, 'id') ?? ''
  const sessionId = getRouterParam(event, 'sid') ?? ''
  const body = await readBody(event) as { spaceIds?: unknown } | null
  const spaceIds = body?.spaceIds
  if (!Array.isArray(spaceIds) || spaceIds.some(id => typeof id !== 'string')) {
    throw new AppError(400, 'BAD_REQUEST', 'spaceIds 必须是字符串数组')
  }
  const manager = getWorkshopManager()
  // 选择器改变的是会话级共享设置：只有会话管理者（创建者/频道 owner）可以保存。
  manager.requireSessionManage(channelId, sessionId, user)
  const db = manager.deps.db
  return saveSessionSpaces(db, createSpacesRepo(db), channelId, sessionId, spaceIds as string[], user.id)
})
