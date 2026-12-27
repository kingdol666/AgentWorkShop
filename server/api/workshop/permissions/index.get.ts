/**
 * GET /api/workshop/permissions —— 产线授权管理面(admin 专用)。
 * 返回全量产线 + 全部用户(基本信息 + 各自 channels + 当前产线授权)。
 * 单查询批量取 grants(不逐用户 N+1);requireAdmin 已含鉴权,不重复 resolve。
 */
import { resolveUser } from '@/server/api/workshop/caller'
import { defineApiHandler } from '@/server/utils/response'
import { userRepository } from '@/server/repositories/user.repository'
import { getWorkshopManager } from '@/server/plugins/workshop'
import { getDcwController } from '@/server/services/workshop/dcw/dcw-controller'
import { isLineManager, isPrivilegedRole } from '@/server/services/workshop/permissions'
import { AppError } from '@/server/utils/errors'

export default defineApiHandler(async (event) => {
  const user = resolveUser(event)
  const allLines = getDcwController().listLines()
  const admin = isPrivilegedRole(user)
  const lines = admin ? allLines : allLines.filter(l => isLineManager(user, l.id, l.ownerUserId))
  if (!admin && lines.length === 0) throw new AppError(403, 'ADMIN_REQUIRED', '该操作需要管理员或产线管理者权限')
  const managedIds = new Set(lines.map(l => l.id))
  const manager = getWorkshopManager()
  const users = userRepository.listAll()
  const grantsByUser = new Map<string, Array<{ lineId: string, mode: string, grantedBy: string | null, grantedAt: string }>>()
  for (const g of userRepository.allGrants()) {
    if (!managedIds.has(g.lineId)) continue
    const list = grantsByUser.get(g.userId) ?? []
    list.push({ lineId: g.lineId, mode: g.mode, grantedBy: g.grantedBy, grantedAt: g.grantedAt })
    grantsByUser.set(g.userId, list)
  }
  const out = users.map(u => ({
    ...u,
    channels: admin
      ? manager.listChannelsForUser(u.id).map(c => ({ id: c.id, name: c.name, createdAt: c.createdAt }))
      : [],
    grants: grantsByUser.get(u.id) ?? [],
  }))
  return { lines, users: out, scope: admin ? 'all' : 'managed', canAssignManager: admin }
})
