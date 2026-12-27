/**
 * PUT /api/workshop/permissions —— 批量设置某用户的产线授权(admin 专用)。
 * body: { userId, grants: [{ lineId, mode: 'readonly' | 'operate' | null }] }(null = 撤销)
 * 写后广播 permissions.changed(scene-events)与 permissions:changed(插件钩子)。
 */
import { readValidatedBody } from 'h3'
import { z } from 'zod'
import { resolveUser } from '@/server/api/workshop/caller'
import { zValidator } from '@/server/utils/validate'
import { defineApiHandler } from '@/server/utils/response'
import { userRepository } from '@/server/repositories/user.repository'
import { AppError, ErrorCodes } from '@/server/utils/errors'
import { getDcwLineRepo } from '@/server/services/workshop/dcw/dcw-line.repo'
import { isLineManager, isPrivilegedRole, notifyGrantsChanged } from '@/server/services/workshop/permissions'

// mode 是产线授权封闭枚举(readonly/operate/manager/撤销=null)；manager 仅超级管理员可授予。
const schema = z.object({
  userId: z.string().trim().min(1, 'userId 必填'),
  grants: z.array(z.object({
    lineId: z.string().optional(),
    mode: z.enum(['readonly', 'operate', 'manager']).nullable().optional(),
  })).optional(),
})

export default defineApiHandler(async (event) => {
  const actor = resolveUser(event)
  const admin = isPrivilegedRole(actor)
  const { userId, grants } = await readValidatedBody(event, zValidator(schema))
  if (!userRepository.findById(userId)) {
    throw new AppError(404, ErrorCodes.NOT_FOUND, `用户不存在: ${userId}`)
  }
  const lineRepo = getDcwLineRepo()
  for (const g of grants ?? []) {
    const lineId = String(g.lineId ?? '').trim()
    if (!lineId) continue
    const line = lineRepo.byId(lineId)
    if (!line && !admin) throw new AppError(404, ErrorCodes.NOT_FOUND, `产线不存在: ${lineId}`)
    if (!admin && !isLineManager(actor, lineId, line?.ownerUserId)) {
      throw new AppError(403, 'LINE_MANAGER_REQUIRED', `管理产线「${line?.name ?? lineId}」权限需要超级管理员或该产线管理者权限`)
    }
    if (!admin) {
      if (g.mode === 'manager') throw new AppError(403, 'ADMIN_REQUIRED', '只有超级管理员可以授予/撤销产线管理者(manager)权限')
      if (userId === actor.id) throw new AppError(403, 'LINE_SELF_GRANT_DENIED', '产线管理者不能修改自己的产线权限，请由超级管理员处理')
    }
    userRepository.setGrant(userId, lineId, g.mode ?? null, actor.id)
  }
  notifyGrantsChanged(userId)
  const all = userRepository.listGrants(userId)
  return {
    userId,
    grants: admin
      ? all
      : all.filter((g) => {
          const l = lineRepo.byId(g.lineId)
          return l ? isLineManager(actor, l.id, l.ownerUserId) : false
        }),
  }
})
