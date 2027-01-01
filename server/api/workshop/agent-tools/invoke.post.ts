/**
 * POST /api/workshop/agent-tools/invoke —— 工具调用 HTTP 桥。
 * 全量 host tool 分发(协作/任务/记忆/工业全族,与 omp set_host_tools 同源):
 * manager.invokeHostTool → impl.dispatchHostTool(共享 host-tool-bridge)。
 *
 * 鉴权(双通道,**两条都必须自证身份**):
 *  - agent 自证:x-aw-agent-token 头(channel_agents.token)→ 该 token 必须属于
 *    body.agentId 本身,否则 401(与 list.get.ts 同口径);
 *  - 仪表盘用户:authorization Bearer(resolveUser)→ 必须能访问该 agent 所属 channel
 *    (channel 属主,或 admin),否则 403。
 * 早先用户路径只做 resolveUser 就把 body.agentId 透传给 manager.invokeHostTool,
 * 而 manager 的 token 校验是 `input.token !== undefined` 才生效 —— 不带 agent token 时
 * 校验被整段跳过,于是**任意登录用户可冒用任意 agent 调工具**(继承其节点绑定与 channel)。
 * body: { agentId, tool, args }
 */
import { readValidatedBody, getHeader } from 'h3'
import { z } from 'zod'
import { resolveUser } from '@/server/api/workshop/caller'
import { defineApiHandler } from '@/server/utils/response'
import { AppError } from '@/server/utils/errors'
import { zValidator } from '@/server/utils/validate'
import { getWorkshopManager } from '@/server/plugins/workshop'
import { validateSaveMemoryArgs } from '@/server/services/workshop/agents/host-tool-bridge/tools/memory-args'
import { startAsyncInvocation } from '@/server/services/workshop/agents/tool-invocation-store'
import type { AgentChannelManager } from '@/server/services/workshop/runtime/manager'

/**
 * 工具桥入参:agentId/tool 形状是硬契约(非空;tool 名只允许 [a-z0-9_])。
 * args 保持开放对象(各工具自有 schema,由 host-tool-bridge 逐工具校验),
 * 但拒绝数组/标量 —— 过去会被当作对象透传进 dispatch。
 */
const invokeSchema = z.object({
  agentId: z.string().trim().min(1, 'agentId required'),
  tool: z.string().trim().min(1, 'tool required').regex(/^[a-z0-9_]{1,64}$/, 'tool 名只能是 [a-z0-9_] 且不超过 64 字符'),
  args: z.record(z.string(), z.unknown()).optional().default({}),
  /** true = 不等待工具（含 HITL 审批/长任务）完成，立即返回 invocation_id 供轮询 */
  async: z.boolean().optional(),
})

/**
 * manager 依赖仓储视图。
 * 公开面没有「按 id 取 channel 行(含 ownerUserId、不抛错)」的等价方法:
 * getChannelForUser 对遗留公共 channel(owner NULL)判放行、对缺失行抛 404,
 * 与本路由「非属主一律 403」的既有口径不同,故直接读 manager.deps.repos
 * (AgentChannelManager 的 deps 已声明为 public readonly —— 见其构造函数;
 *  原写法用 `as unknown as { deps }` 断言绕过 private,现已不需要)。
 */
function reposOf(manager: AgentChannelManager): AgentChannelManager['deps']['repos'] {
  return manager.deps.repos
}

export default defineApiHandler(async (event) => {
  const agentToken = getHeader(event, 'x-aw-agent-token')
  const dispatchTurn = getHeader(event, 'x-aw-dispatch-turn')
  if (dispatchTurn !== undefined && !agentToken) throw new AppError(401, 'UNAUTHORIZED', 'MCP 执行回合缺少成员凭证')
  // 用户路径:必须校验「该用户可支配该 agent」(桥路径由 token 自证兜底)
  let user = null
  if (!agentToken) user = resolveUser(event)
  const { agentId, tool, args, async: asyncMode } = await readValidatedBody(event, zValidator(invokeSchema))
  // 工具级硬契约在 HTTP 边界先拒绝:参数不合法时不能进入运行时再以 200 + isError 返回,
  // 否则调用方(脚本/外部系统)会把“缺 title”误判为写入成功。
  if (tool === 'save_memory') {
    const invalid = validateSaveMemoryArgs(args)
    if (invalid) throw new AppError(400, 'VALIDATION_ERROR', invalid)
  }
  const manager = getWorkshopManager()
  if (agentToken) {
    const resolved = manager.resolveAgentByToken(String(agentToken))
    if (!resolved || resolved.agentId !== agentId) {
      throw new AppError(401, 'UNAUTHORIZED', 'agent token 校验失败(与 agentId 不匹配)')
    }
  }
  else if (user) {
    const repos = reposOf(manager)
    const row = repos.channelAgents.findById(agentId)
    if (!row) throw new AppError(404, 'NOT_FOUND', `agent 不存在: ${agentId}`)
    if (user.role !== 'admin') {
      const channel = repos.channels.findById(row.channelId)
      if (!channel || channel.ownerUserId !== user.id) {
        throw new AppError(403, 'SCOPE_VIOLATION', '该 agent 不属于当前用户,无权代为调用其工具')
      }
    }
  }
  const run = () => manager.invokeHostTool({ agentId, tool, args, token: agentToken || undefined, dispatchTurn })
  if (asyncMode === true) {
    // 审批/长任务在后台挂起等待（审批超时由平台自动取消），HTTP 立即返回 invocation_id
    const invocation = startAsyncInvocation({ agentId, tool }, run)
    return {
      invocation: {
        ...invocation,
        poll: `/api/workshop/agent-tools/invocations/${invocation.id}`,
      },
    }
  }
  const result = await run()
  return { result }
})
