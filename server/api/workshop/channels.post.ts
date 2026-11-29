/**
 * POST /api/workshop/channels —— 创建 channel(可带 leadAgent 定义与 workspace)(设计文档 §6.2)。
 * - workspace 缺省 → data/workspaces/<channelId>(自动创建目录)
 * - 创建 lead 后同步启动其 SchedulerLoop(与 plugin 启动恢复同路径)
 */
import { z } from 'zod'
import { assertNotMojibakeFields } from '@/server/utils/mojibake-guard'
import { resolveUser } from './caller'
import { readValidatedBody } from 'h3'
import { zValidator } from '../../utils/validate'
import { defineApiHandler } from '../../utils/response'
import { getWorkshopManager, ensureLeadSchedulerLoop } from '../../plugins/workshop'
import { assertSpawnConfigAllowed } from '../../services/workshop/agents/harness-spawn-policy'

const createChannelSchema = z.object({
  name: z.string().min(1, 'name 必填'),
  channelMode: z.enum(['generic', 'production_line_integrated']).optional(),
  description: z.string().optional(),
  /** channel 级作业场景 prompt(注入全部成员 harness;用户场景 × 系统设计组合) */
  scenarioPrompt: z.string().optional(),
  /** 创建时绑定产线(可选;须对该线有 grant,admin 天然放行;不绑 = 纯协作频道) */
  lineId: z.string().trim().optional(),
  /** channel 独立工作目录(omp 子进程 cwd);缺省 data/workspaces/<channelId> */
  workspace: z.string().optional(),
  /**
   * 显式挂载到某个 workspace(实体 id)。缺省自动建/挂 owner 的「默认工作区」,
   * 保证 REST/脚本创建的频道能被 console(`/workshop/w/:wsId`)直接发现。
   */
  workspaceId: z.string().trim().min(1).max(64).optional(),
  /** 团队级插件开关(创建时即写入;未选中的插件其工具不注入该团队 Agent) */
  plugins: z
    .array(z.object({
      name: z.string().min(1),
      enabled: z.boolean(),
    }))
    .optional(),
  leadAgent: z
    .object({
      name: z.string().min(1, 'leadAgent.name 必填'),
      harness: z.string().min(1, 'leadAgent.harness 必填'),
      config: z.record(z.string(), z.unknown()).optional(),
    })
    .optional(),
})

export default defineApiHandler(async (event) => {
  const user = resolveUser(event)
  const body = await readValidatedBody(event, zValidator(createChannelSchema))
  assertNotMojibakeFields({ name: body.name, description: body.description, scenarioPrompt: body.scenarioPrompt }, { sourcePrefix: '频道' })
  assertNotMojibakeFields({ 'leadAgent.name': body.leadAgent?.name }, { sourcePrefix: '频道' })
  // 启动面收权(2026-10-28):lead harness 的 command/args/cwd/env 只有 admin 能指定
  if (body.leadAgent) assertSpawnConfigAllowed(body.leadAgent.harness, body.leadAgent.config, user)
  const manager = getWorkshopManager()
  // 权限模型 v3:创建时绑线的前置校验必须在建频道**之前** —— 否则 404/403 已经抛出,
  // 频道却已落库、挂进工作区可见,重试只会堆积孤儿频道(2026-11-23 发版审查)。
  if (body.lineId) {
    const [{ requireLineMode }, { getDcwLineRepo }] = await Promise.all([
      import('../../services/workshop/permissions'),
      import('../../services/workshop/dcw/dcw-line.repo'),
    ])
    if (!getDcwLineRepo().byId(body.lineId)) {
      const { AppError, ErrorCodes } = await import('../../utils/errors')
      throw new AppError(404, ErrorCodes.NOT_FOUND, `产线不存在: ${body.lineId}`)
    }
    requireLineMode(user, body.lineId, 'readonly')
  }
  const result = await manager.createChannel({
    name: body.name,
    // 绑线频道默认 integrated:工业工具/四层限界/产线上下文按生产模式装配;
    // 调用方显式传 generic 时仍尊重(纯协作/观察频道)。
    channelMode: body.channelMode ?? (body.lineId ? 'production_line_integrated' : undefined),
    description: body.description,
    scenarioPrompt: body.scenarioPrompt,
    workspace: body.workspace,
    leadAgent: body.leadAgent,
    ownerUserId: user.id,
    actor: user,
    // console 是 workspace 作用域;REST/脚本入口默认保证频道可见(可显式指定 workspaceId)
    mountToDefaultWorkspace: true,
    workspaceId: body.workspaceId,
  })
  // 团队级插件开关:创建时即写入(未选中的插件其工具不注入该团队 Agent)
  if (Array.isArray(body.plugins) && body.plugins.length) {
    const { getPluginHost, pluginManifest } = await import('@/server/services/workshop/plugins/host.mjs')
    const registered = new Set(getPluginHost() ? pluginManifest().filter(p => p.enabled).map(p => p.name) : [])
    const { getChannelPluginsRepo } = await import('@/server/services/workshop/db/channel-plugins.repo')
    getChannelPluginsRepo().setMany(
      result.channelId,
      body.plugins.filter(p => p && typeof p.name === 'string' && registered.has(p.name)),
    )
  }
  // 权限模型 v3:创建时绑线(可选)——授权已在建频道前校验,这里只做实际绑定
  if (body.lineId) {
    await manager.bindChannelLine(result.channelId, body.lineId)
  }
  // 全时事件录制:新 channel 即时建立常驻流(server 驱动落库,与订阅者无关)
  const { ensureStream } = await import('./ws')
  ensureStream(manager, result.channelId)
  if (result.leadAgentId) {
    ensureLeadSchedulerLoop(manager, result.channelId)
  }
  return result
})
