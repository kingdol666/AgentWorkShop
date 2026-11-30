/**
 * POST /api/workshop/channel-templates/:id/clone —— 复制 Channel 模板 → 新模板(私有副本)。
 * 照搬:场景 prompt + 工作目录 + lead + 成员(含 AgentPrefab 绑定快照);可见性强制 private,属主 = 操作者。
 * 用途:同一套编排按产线分化——复制出新模板后各自实例化并绑不同产线/节点/配方/产品。
 * 权限:模板可读即可复制(requireTemplateReadable);内联成员 spawn 配置与「创建模板」同一收权面,
 * 非 admin 不能借复制获得带 command/args/cwd/env 的模板副本。
 */
import { z } from 'zod'
import { assertNotMojibakeFields } from '@/server/utils/mojibake-guard'
import { AppError, ErrorCodes } from '../../../../utils/errors'
import { getRouterParam, readValidatedBody } from 'h3'
import { zValidator } from '../../../../utils/validate'
import { defineApiHandler } from '../../../../utils/response'
import { resolveUser } from '../../caller'
import { getWorkshopManager } from '../../../../plugins/workshop'
import { assertSpawnConfigAllowed } from '../../../../services/workshop/agents/harness-spawn-policy'

const cloneSchema = z.object({
  name: z.string().min(1).optional(),
})

export default defineApiHandler(async (event) => {
  const templateId = getRouterParam(event, 'id')!
  const user = resolveUser(event)
  const body = await readValidatedBody(event, zValidator(cloneSchema))
  const manager = getWorkshopManager()
  const tpl = manager.getChannelTemplate(templateId)
  if (!tpl) throw new AppError(404, ErrorCodes.NOT_FOUND, `Channel 模板不存在: ${templateId}`)
  const name = (body.name ?? `${tpl.name}-副本`).trim()
  assertNotMojibakeFields({ name }, { sourcePrefix: '频道模板' })
  if (tpl.lead) assertSpawnConfigAllowed(tpl.lead.harness, tpl.lead.config, user)
  for (const m of tpl.members ?? []) {
    if ('inline' in m) assertSpawnConfigAllowed(m.inline.harness, m.inline.config, user)
  }
  return manager.cloneChannelTemplate(templateId, user, name)
})
