/**
 * PATCH /api/workshop/dcw/lines/:id —— 编辑产线(名称/光晕色/描述/控制模式总闸)。
 * controlMode:manual→auto 摘人工审批闸门,须显式 confirm:true(服务端强制;MODE_CONFIRM_REQUIRED)。
 */
import { getRouterParam, readBody } from 'h3'
import { resolveUser } from '@/server/api/workshop/caller'
import { defineApiHandler } from '@/server/utils/response'
import { getDcwController } from '@/server/services/workshop/dcw/dcw-controller'
import { getDcwLineRepo } from '@/server/services/workshop/dcw/dcw-line.repo'
import { recordOps } from '@/server/services/workshop/ops/ops'
import { recordModeAudit } from '@/server/services/workshop/dcw/recipe-exceptions'
import { isLineManager } from '@/server/services/workshop/permissions'
import { AppError, ErrorCodes } from '@/server/utils/errors'
import type { LineInput } from '#shared/dcw-protocol'

export default defineApiHandler(async (event) => {
  // 产线元数据编辑：超级管理员或产线管理者(owner/manager grant)；普通 operate 仅可启停/写控
  const user = resolveUser(event)
  const id = getRouterParam(event, 'id')!
  const current = getDcwLineRepo().byId(id)
  if (!current) throw new AppError(404, ErrorCodes.NOT_FOUND, `产线不存在: ${id}`)
  if (!isLineManager(user, id, current.ownerUserId)) {
    throw new AppError(403, 'LINE_MANAGER_REQUIRED', `编辑产线「${current.name}」需要超级管理员或该产线管理者权限`)
  }
  const body = await readBody<Partial<LineInput>>(event) ?? {}
  const line = getDcwController().updateLine(id, body)
  if (body.controlMode !== undefined) {
    recordModeAudit({ scope: 'line', scopeId: id, toMode: line.controlMode, actor: user.id, confirm: (body as { confirm?: boolean }).confirm === true, promptVersion: 'MODE_POLICY_BLOCK v1' })
  }
  // 改线名/描述/控制模式总闸都是产线域变更(controlMode 直接改变人工审批闸门)
  const changed = Object.keys(body)
  recordOps({
    actor: user.id, actorName: user.name, actorKind: 'user',
    action: 'line.update', kind: 'line', targetKind: 'line', targetId: id,
    lineId: id,
    summary: `编辑产线「${line.name}」(${changed.join('/') || '无变更'})`,
    detail: { keys: changed },
  })
  return { line }
})
