/**
 * POST /api/workshop/channel-templates/:id/instantiate —— 实例化 Channel 模板 → 新建 channel(属主 = 操作者)。
 * 可见性:属主 / public(含内置)/ admin 可实例化;他人 private → 403。
 * body.name 可选(缺省用模板名)。
 */
import { z } from 'zod'
import { assertNotMojibakeFields } from '@/server/utils/mojibake-guard'
import { getRouterParam, readValidatedBody } from 'h3'
import { zValidator } from '../../../../utils/validate'
import { defineApiHandler } from '../../../../utils/response'
import { resolveUser } from '../../caller'
import { getWorkshopManager, ensureLeadSchedulerLoop } from '../../../../plugins/workshop'

const instantiateSchema = z.object({
  name: z.string().min(1).optional(),
  channelMode: z.enum(['generic', 'production_line_integrated']).optional(),
  scene: z.record(z.unknown()).optional(),
  promptVariables: z.record(z.unknown()).optional(),
  /** 附加到模板场景提示词的工况上下文(创建时一次写入,避免创建后 PATCH 触发运行时重装) */
  scenarioPrompt: z.string().optional(),
  objective: z.record(z.unknown()).optional(),
  toolProfile: z.enum(['legacy', 'hybrid_twin', 'aml_training', 'aml_optimization', 'exp-miner', 'line-doctor']).optional(),
  controlPolicy: z.enum(['recommendation_only', 'hitl_governed', 'bounded_auto']).optional(),
  providerId: z.string().min(1).optional(),
  providerVersion: z.string().min(1).optional(),
  providerHash: z.string().min(1).optional(),
  scenePackId: z.string().min(1).optional(),
  optimizationMode: z.enum(['exploration', 'aml']).optional(),
  boundModelId: z.string().min(1).optional(),
  enableKnowledgeBase: z.boolean().optional(),
  /** v18:实例化即绑定产线(只读扩权:成员可读该线日志/配方/历史/状态;写仍走节点授权) */
  bindLineId: z.string().min(1).optional(),
})

export default defineApiHandler(async (event) => {
  const templateId = getRouterParam(event, 'id')!
  const user = resolveUser(event)
  const body = await readValidatedBody(event, zValidator(instantiateSchema))
  assertNotMojibakeFields({ name: body.name, scenarioPrompt: body.scenarioPrompt }, { sourcePrefix: '频道' })
  const manager = getWorkshopManager()
  const result = await manager.instantiateChannelTemplate(templateId, user, body.name, { channelMode: body.channelMode ?? (body.bindLineId ? 'production_line_integrated' : undefined), scenarioPrompt: body.scenarioPrompt, scene: body.scene, promptVariables: body.promptVariables, objective: body.objective, toolProfile: body.toolProfile, controlPolicy: body.controlPolicy, providerId: body.providerId, providerVersion: body.providerVersion, providerHash: body.providerHash, scenePackId: body.scenePackId, optimizationMode: body.optimizationMode, boundModelId: body.boundModelId, enableKnowledgeBase: body.enableKnowledgeBase })
  // 模板含 lead 时直接启动调度循环(可提交任务)
  if (result.leadAgentId) {
    ensureLeadSchedulerLoop(manager, result.channelId)
  }
  // v18:实例化即绑定产线(新频道 owner = 实例化者;产线存在性在 bindChannelLine 内校验)
  if (body.bindLineId) {
    await manager.bindChannelLine(result.channelId, body.bindLineId)
  }
  // 常驻事件录制器(与 channels.post 同口径):确保无人 WS 订阅前事件也已持久化
  const { ensureStream } = await import('../../ws')
  ensureStream(manager, result.channelId)
  // 与 POST /channels 同口径:模板实例化出的频道必须能在 console 默认工作区被发现。
  // 缺这一步时 onboarding/模板频道只存在于 channels 表,workspace_channels 无行,
  // `/workshop/w/:wsId` 作用域的 console 看不到它(2026-12-04 BOPET 验收复现)。
  const mounted = manager.ensureChannelWorkspaceMount(user.id, result.channelId)
  return { ...result, workspaceId: mounted.id, workspaceName: mounted.name }
})
