import { getRouterParam } from 'h3'
import { resolveUser } from '@/server/api/workshop/caller'
import { defineApiHandler } from '@/server/utils/response'
import { AppError, ErrorCodes } from '@/server/utils/errors'
import { getDcwLineRepo } from '@/server/services/workshop/dcw/dcw-line.repo'
import { isLineManager, isPrivilegedRole } from '@/server/services/workshop/permissions'
import { userRepository } from '@/server/repositories/user.repository'

export default defineApiHandler(async (event) => {
  const user = resolveUser(event)
  const id = getRouterParam(event, 'id') ?? ''
  const line = getDcwLineRepo().byId(id)
  if (!line) throw new AppError(404, ErrorCodes.NOT_FOUND, `产线不存在: ${id}`)
  if (!isLineManager(user, id, line.ownerUserId)) {
    throw new AppError(403, 'LINE_MANAGER_REQUIRED', `查看产线权限需要超级管理员或该产线管理者权限`)
  }
  const userGrants = userRepository.allGrants().filter(g => g.lineId === id)
  const byUser = new Map(userGrants.map(g => [g.userId, g]))
  const users = userRepository.listAll().map(u => ({
    id: u.id, name: u.name, email: u.email, role: u.role,
    mode: byUser.get(u.id)?.mode ?? 'none',
    grantedBy: byUser.get(u.id)?.grantedBy ?? null,
    grantedAt: byUser.get(u.id)?.grantedAt ?? null,
  }))
  return { line: { id: line.id, name: line.name, ownerUserId: line.ownerUserId ?? null, controlMode: line.controlMode }, users, canAssignManager: isPrivilegedRole(user) }
})
