import { getRouterParam, readBody } from 'h3'
import { resolveUser } from '@/server/api/workshop/caller'
import { defineApiHandler } from '@/server/utils/response'
import { AppError, ErrorCodes } from '@/server/utils/errors'
import { getDcwLineRepo } from '@/server/services/workshop/dcw/dcw-line.repo'
import { isLineManager, isPrivilegedRole, notifyGrantsChanged } from '@/server/services/workshop/permissions'
import { userRepository } from '@/server/repositories/user.repository'
import { recordOps } from '@/server/services/workshop/ops/ops'

export default defineApiHandler(async (event) => {
  const user = resolveUser(event)
  const id = getRouterParam(event, 'id') ?? ''
  const line = getDcwLineRepo().byId(id)
  if (!line) throw new AppError(404, ErrorCodes.NOT_FOUND, `产线不存在: ${id}`)
  if (!isLineManager(user, id, line.ownerUserId)) {
    throw new AppError(403, 'LINE_MANAGER_REQUIRED', `管理产线权限需要超级管理员或该产线管理者权限`)
  }
  const admin = isPrivilegedRole(user)
  const body = (await readBody(event) ?? {}) as { userId?: string, mode?: string | null, grants?: Array<{ userId?: string, mode?: string | null }> }
  const items = Array.isArray(body.grants) ? body.grants : [{ userId: body.userId, mode: body.mode }]
  if (items.length === 0) throw new AppError(400, ErrorCodes.VALIDATION_ERROR, 'grants 不能为空')
  for (const item of items) {
    const targetId = String(item.userId ?? '').trim()
    const mode = item.mode === null || item.mode === undefined || item.mode === '' ? null : String(item.mode)
    if (!targetId) throw new AppError(400, ErrorCodes.VALIDATION_ERROR, 'userId 必填')
    if (mode !== null && !['readonly', 'operate', 'manager'].includes(mode)) throw new AppError(400, ErrorCodes.VALIDATION_ERROR, `非法产线权限档位: ${String(mode)}`)
    if (!userRepository.findById(targetId)) throw new AppError(404, ErrorCodes.NOT_FOUND, `用户不存在: ${targetId}`)
    if (!admin) {
      if (mode === 'manager') throw new AppError(403, 'ADMIN_REQUIRED', '只有超级管理员可以授予/撤销产线管理者(manager)权限')
      if (targetId === user.id) throw new AppError(403, 'LINE_SELF_GRANT_DENIED', '产线管理者不能修改自己的产线权限，请由超级管理员处理')
    }
    userRepository.setGrant(targetId, id, mode, user.id)
    notifyGrantsChanged(targetId)
    recordOps({
      actor: user.id, actorName: user.name, actorKind: 'user',
      action: 'line.permission', kind: 'line', targetKind: 'line', targetId: id, lineId: id,
      summary: `设置用户 ${targetId} 产线「${line.name}」权限为 ${mode ?? 'none'}`,
      detail: { userId: targetId, mode },
    })
  }
  const grants = userRepository.allGrants().filter(g => g.lineId === id)
  return { lineId: id, grants }
})
