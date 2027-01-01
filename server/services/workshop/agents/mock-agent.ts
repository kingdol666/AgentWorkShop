/**
 * MockAgentImpl — harness 无关的 mock 实现(联调/测试用)。
 * worker run 剧本:assign 消息 → status(WORKING) → 按 delayMs 上报 25/50/75 → artifact → completeTask → done。
 * lead supervise 剧本(模式感知,与真实 LLM lead 提示词同构):
 *  - goal:     SUBMITTED 且 assignee 自己 → dispatch 给最久空闲 worker;子任务全完成 →
 *              lead 判定目标是否满足;不满足(goalRejectRounds 次)→ 补充分发新子任务;
 *              满足 → complete 父任务。
 *  - loop:     默认剧本(完成即 complete 父);循环重放由 SchedulerLoop 的 LoopController 接管。
 *  - pipeline: 按 [stages:a->b->c] 严格顺序分阶段分发,阶段 N 完成前不启动 N+1;
 *              全部阶段完成后 complete 父任务,随后 idle(不判定 goal、不重放)。
 *  - 默认:     分发 → 子任务全完成 → complete 父。
 * 失败处理:FAILED → reassign(模式无关)。
 * 权威契约见 docs/superpowers/plans/2026-08-13-agent-workshop-multi-agent.md 核心契约块 T5。
 */
import { randomUUID } from 'node:crypto'
import { runWithExecutionScope } from './execution-scope'
import type {
  AgentEvent,
  AgentInterface,
  AgentRunContext,
  AgentRunRequest,
  SupervisionDecision,
  SupervisionSnapshot,
} from './agent-interface'
import type { A2AArtifact } from '../types/a2a'
import type { WorkspaceTask } from '../types/task'
import { failedRetryReady } from '../types/task'
import { extractTaskMode, synthesizeGoalSummary } from '../runtime/execution-mode'
import { toolBlockDataPart } from '../../../../shared/agent-blocks'

/** 终态(§2.2):COMPLETED / FAILED / CANCELED */
const TERMINAL = new Set(['COMPLETED', 'FAILED', 'CANCELED'])

export const MOCK_SESSION_DISPATCH = 'mock-session-delegation'

/** 成员管理决策(spawn/update/remove;mock lead 经 teamOps 配置在首个 supervise tick 发出) */
type MemberOp = Extract<SupervisionDecision, { kind: 'spawn_agent' | 'update_agent' | 'remove_agent' }>

/** 可中断睡眠:abort 即提前返回(run 循环在每个 sleep 后检查 signal 退出) */
function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal?.aborted) return resolve()
    const t = setTimeout(() => resolve(), ms)
    signal?.addEventListener('abort', () => {
      clearTimeout(t)
      resolve()
    }, { once: true })
  })
}

export class MockAgentImpl implements AgentInterface {
  private readonly delayMs: number
  /** 成员空闲起始时间(最久空闲 worker 排序) */
  private readonly idleSince = new Map<string, number>()

  /** 流式演示开关:worker 剧本分片 yield delta(验证 AEP agent.delta 打字机链路) */
  private readonly streamDemo: boolean

  /** 思考演示开关:回合开始 yield thinking 增量(验证 AEP agent.thinking 思考块链路) */
  private readonly thinkingDemo: boolean

  /** 工具演示开关:回合内发一对结构化工具 start/end(验证工具结果渲染链路) */
  private readonly toolDemo: boolean

  /** 噪声演示开关:回合内发纯标点流/状态帧(验证空行过滤) */
  private readonly noiseDemo: boolean

  /** 思考演示每片间隔(ms;E2E 需要可观测窗口) */
  private readonly thinkingDelayMs: number

  /** 对话剧本延时（人工中断验收需要可观测窗口；缺省 50ms 保持旧行为） */
  private readonly chatDelayMs: number

  /** lead 首个 supervise tick 要发出的成员管理决策(测 SchedulerLoop 决策路径) */
  private readonly teamOps: MemberOp[]

  /** goal 模式:判定"目标不满足"的次数(lead 补充分发该次数后才接受并 complete;0 表示首次即接受) */
  private readonly goalRejectRounds: number

  /** goal 模式:父任务已完成的不满足判定轮次(lead 判断状态记忆) */
  private readonly goalJudged = new Map<string, number>()

  /** 场景系统提示词前缀(由 config.systemPromptPrefix 注入;mock 以状态消息透出以便验证链路) */
  private readonly systemPromptPrefix: string

  constructor(config: Record<string, unknown> = {}) {
    this.delayMs = typeof config.delayMs === 'number' ? config.delayMs : 300
    this.streamDemo = config.streamDemo === true
    this.thinkingDemo = config.thinkingDemo === true
    this.toolDemo = config.toolDemo === true
    this.noiseDemo = config.noiseDemo === true
    this.thinkingDelayMs = typeof config.thinkingDelayMs === 'number' && config.thinkingDelayMs >= 0 ? config.thinkingDelayMs : 60
    this.chatDelayMs = typeof config.chatDelayMs === 'number' && config.chatDelayMs >= 0 ? config.chatDelayMs : 50
    this.teamOps = Array.isArray(config.teamOps) ? config.teamOps as MemberOp[] : []
    this.goalRejectRounds = typeof config.goalRejectRounds === 'number' && config.goalRejectRounds >= 0
      ? Math.floor(config.goalRejectRounds)
      : 0
    this.systemPromptPrefix = typeof config.systemPromptPrefix === 'string' ? config.systemPromptPrefix : ''
  }

  async* run(request: AgentRunRequest, ctx: AgentRunContext): AsyncIterable<AgentEvent> {
    const kind = request.message.metadata?.['x-aw-task-kind']
    // 会话 lead 在频道内仍为 worker，其根任务和子任务回执走信箱，不由基础 lead 代管。
    if (ctx.role === 'worker' && ctx.session && (kind === 'assign' || kind === 'child-completed')) {
      const taskId = request.taskId ?? request.message.taskId
      const pending = request.message.metadata?.['x-aw-pending-handoffs']
      if (kind === 'child-completed' && Array.isArray(pending)) {
        for (const { worker, id } of pending) {
          await ctx.workspace.sendMessage({
            toAgentId: worker,
            parts: [{ text: '已核对子任务交接。' }],
            metadata: { 'x-aw-in-reply-to': id },
          })
        }
      }
      if (taskId && await this.sessionLeadTurn(taskId, ctx)) return
    }
    // worker: assign 消息 → 执行任务剧本;lead: 主任务由 supervise 调度循环处理,assign 消息 no-op
    if (kind === 'assign' && ctx.role === 'worker') {
      yield* this.workerScript(request, ctx)
      return
    }
    // worker/lead: 同事点对点消息（或人类 session 消息，仅有 from-label）→ 按触发器语义回复
    if (!kind && (request.fromAgentId || typeof request.message.metadata?.['x-aw-from-label'] === 'string')) {
      if (!request.message.metadata?.['x-aw-handoff']) yield* this.peerScript(request, ctx)
      return
    }
    // v17 人类群聊请求:入站 metadata 盖有 x-aw-requester-user-id(群聊 @Agent)。
    // 真实 harness 会把这条 prompt 交给模型并产出文本回复,平台再经 platformReply
    // 写回群聊事实表并自动 @提问者;mock 作为确定性测试替身必须同构,
    // 否则群聊「@Agent → 公开回复 → 定向通知」链路在无 LLM 环境下无法端到端验证。
    if (!kind && !request.fromAgentId
      && typeof request.message.metadata?.['x-aw-requester-user-id'] === 'string') {
      yield* this.chatScript(request, ctx)
      return
    }
    // child-completed 及其它消息:no-op(父任务汇总由调度循环完成)
  }

  /**
   * 注入 v2 验收锚点：从 session block 提取装配档位特征并编成标签。
   * 让 E2E 能断言「Session Context 块真的随 AgentRunRequest 进了 harness」，
   * 以及压缩世代/分层是否按预期演进（brief/recent/earlier 层存在性 + generation）。
   */
  private sessionCtxTag(request: AgentRunRequest): string {
    const block = request.session?.block
    if (!block) return ''
    const brief = block.includes('## Session Context (authoritative)') ? 1 : 0
    const recent = block.includes('### 近期对话') ? 1 : 0
    const earlier = block.includes('### 早期上下文') ? 1 : 0
    const gen = (block.match(/generation=(\d+)/) ?? [])[1] ?? '0'
    return ` <ctx brief=${brief} recent=${recent} earlier=${earlier} gen=${gen}>`
  }

  /**
   * 人类群聊请求剧本:回一条面向提问者的公开回复。
   *
   * 回复文本刻意带上源群聊消息 id 与提问者显示名,使 E2E 能断言
   * 「Agent 回复确实对应这一条提问、这一位提问者」,而不是靠时间接近猜测。
   */
  private async* chatScript(request: AgentRunRequest, ctx: AgentRunContext): AsyncGenerator<AgentEvent, void, unknown> {
    const meta = request.message.metadata ?? {}
    const fromLabel = String(meta['x-aw-from-label'] ?? '提问者')
    const sourceId = String(meta['x-aw-source-chat-message-id'] ?? '')
    const text = request.message.parts
      .map(p => ('text' in p ? p.text : 'data' in p ? JSON.stringify(p.data) : ''))
      .join('\n')
    yield { kind: 'status', status: { state: 'WORKING', timestamp: new Date().toISOString() } }
    if (this.thinkingDemo) {
      // 思考演示:phase 标记 + 逐段 thinking 增量 + 段尾 end(runtime 聚合为 agent.thinking 快照)
      yield { kind: 'status', status: { state: 'WORKING', timestamp: new Date().toISOString(), phase: 'thinking_started' } }
      for (const piece of ['先确认请求涉及的对象…', '再核对当前上下文与约束…', '最后给出结论与下一步…']) {
        yield { kind: 'thinking', thinking: { text: piece } }
        await sleep(this.thinkingDelayMs, ctx.signal)
        if (ctx.signal?.aborted) return
      }
      yield { kind: 'thinking', thinking: { text: '', end: true } }
    }
    if (this.toolDemo) {
      // 工具演示:仅发结构化 AgentBlock(start/end),不发工具文本行 ——
      // mock 的工具面契约(harness-capability-contract)要求它不冒充工具执行方;
      // 这里只作渲染夹具,端到端仍走真实结构化块通道。
      const tool = { kind: 'agent.tool' as const, v: 1 as const, harness: 'mock', tool: 'read', callId: 'demo-call' }
      yield {
        kind: 'status',
        status: {
          state: 'WORKING',
          timestamp: new Date().toISOString(),
          message: {
            messageId: randomUUID(), contextId: ctx.channelId, role: 'ROLE_AGENT',
            parts: [toolBlockDataPart({ ...tool, phase: 'start', argsPreview: 'notes/today.md', text: 'read' })],
          },
        },
      }
      await sleep(this.chatDelayMs, ctx.signal)
      if (ctx.signal?.aborted) return
      yield {
        kind: 'status',
        status: {
          state: 'WORKING',
          timestamp: new Date().toISOString(),
          message: {
            messageId: randomUUID(), contextId: ctx.channelId, role: 'ROLE_AGENT',
            parts: [toolBlockDataPart({
              ...tool,
              phase: 'end',
              status: 'ok',
              resultPreview: '文本结果（42 字符）',
              resultSummary: { kind: 'text', count: 42 },
              text: 'read',
            })],
          },
        },
      }
    }
    if (this.noiseDemo) {
      // 噪声演示:纯标点状态帧 + 纯标点 delta(时间线必须不出现空行)。
      yield {
        kind: 'status',
        status: {
          state: 'WORKING',
          timestamp: new Date().toISOString(),
          message: { messageId: randomUUID(), contextId: ctx.channelId, role: 'ROLE_AGENT', parts: [{ text: '.' }] },
        },
      }
      yield { kind: 'delta', delta: { text: '.' } }
    }
    await sleep(this.chatDelayMs, ctx.signal)
    if (ctx.signal?.aborted) return
    // 点对点触发器([mock:peer:<agentId>]):群聊回合内向同 channel 成员发起
    // require-reply 点对点消息 —— 端到端验证 agent↔agent 协作链路(确定性测试替身)
    const peerTarget = (text.match(/\[mock:peer:([^\s\]]+)\]/) ?? [])[1]
    if (peerTarget) {
      await ctx.workspace.sendMessage({
        toAgentId: peerTarget,
        parts: [{ text: `[mock:peer] ${ctx.agentId} 请求核对协作数据` }],
        metadata: { 'x-aw-require-reply': 'true' },
      })
    }
    yield {
      kind: 'message',
      message: {
        messageId: `chat-reply-${randomUUID()}`,
        contextId: ctx.channelId,
        role: 'ROLE_AGENT',
        parts: [{ text: `@${fromLabel} mock 群聊回复(${ctx.agentId}):已处理「${text.slice(0, 80)}」;source=${sourceId.slice(0, 8)}${this.sessionCtxTag(request)}` }],
      },
    }
    yield { kind: 'done' }
  }

  /** 复用确定性决策，实际派发和验收仍经过会话权限、FIFO、预算及租约校验。 */
  private async sessionLeadTurn(taskId: string, ctx: AgentRunContext): Promise<boolean> {
    const sessionId = ctx.session?.id
    if (!sessionId) return false
    const root = await ctx.workspace.getTask(taskId)
    if (root.parentId || root.assigneeId !== ctx.agentId || root.sessionId !== sessionId || root.source === 'project') return false
    const members = (await ctx.workspace.listAgents()).filter(m => m.sessionId === sessionId && m.enabled !== 0)
    if (!members.some(m => m.id === ctx.agentId && m.sessionRole === 'lead')) return false
    // 模拟负责人不得自动唤醒实际模型或其他会话。无模拟同事时保持单人成果路径。
    const workers = members.filter(m => m.sessionRole === 'worker' && m.harness === 'mock')
    if (!workers.length || (!extractTaskMode(root) && !this.mockRequiresDelegation(root))) return false
    const children = (await ctx.workspace.listTasks()).filter(t => t.parentId === root.id && t.sessionId === sessionId)
    const now = Date.now()
    const snapshot: SupervisionSnapshot = {
      tick: 0, now, activeRootId: root.id, tasks: [root, ...children], pendingChildren: {},
      members: workers.map(m => ({ agentId: m.id, name: m.name, role: 'worker', state: 'idle' })),
    }
    const decisions: SupervisionDecision[] = []
    this.planRoot(root, snapshot, [...snapshot.members], now, decisions)
    for (const decision of decisions) {
      if (ctx.signal.aborted) break
      if (decision.kind === 'dispatch') await ctx.workspace.dispatchTask({ ...decision, routeReason: MOCK_SESSION_DISPATCH })
      else if (decision.kind === 'complete') await ctx.workspace.completeTask(root.id, decision.artifacts)
    }
    return true
  }

  private planRoot(task: WorkspaceTask, snapshot: SupervisionSnapshot, pool: SupervisionSnapshot['members'], now: number, decisions: SupervisionDecision[]): void {
    const mode = extractTaskMode(task)?.mode
    if (mode === 'goal') this.goalScript(task, snapshot, pool, now, decisions)
    else if (mode === 'pipeline') this.pipelineScript(task, snapshot, pool, now, decisions)
    else if (mode === 'loop') this.loopScript(task, snapshot, pool, now, decisions)
    else this.defaultScript(task, snapshot, pool, now, decisions)
  }

  /** lead 调度决策:观察快照 → 返回决策(模式感知;goal/pipeline 专属剧本,loop/默认共用剧本) */
  async supervise(snapshot: SupervisionSnapshot, ctx: AgentRunContext): Promise<SupervisionDecision[]> {
    const decisions: SupervisionDecision[] = []
    const now = snapshot.now
    this.refreshIdle(snapshot, now)
    // 团队管理剧本:首个 tick 发出 teamOps 决策(spawn/update/remove;发完即清)
    if (this.teamOps.length > 0) {
      decisions.push(...this.teamOps.splice(0))
    }
    // 本轮空闲池:选中即移出,防止一轮内把多个任务分给同一个 worker
    const pool = snapshot.members.filter(m => m.role === 'worker' && m.state === 'idle')

    // 模式感知调度:只处理 assignee 自己的任务(lead 名下的主任务)
    for (const task of snapshot.tasks) {
      if (task.assigneeId !== ctx.agentId) continue
      this.planRoot(task, snapshot, pool, now, decisions)
    }

    // FAILED 且重试次数 < 3 → reassign 给空闲 worker(模式无关)
    // 回退窗:与规则引擎同源 —— 避免 worker 尚未消费新 assign 就被下一次重试换 lease。
    for (const task of snapshot.tasks) {
      // 2026-10-30 修复:与规则引擎(rules.ts)同源补齐两道守卫 —— 根任务是 lead 编排
      // 记录不得改派给 worker;ROOT_TIMEOUT 已是超时收口结果,不能被重试规则重新派发。
      if (!task.parentId) continue
      if (task.closeReason === 'ROOT_TIMEOUT') continue
      if (task.state === 'FAILED' && task.retryCount < 3 && failedRetryReady(task, now)) {
        const worker = this.pickWorker(pool, now, task.assigneeId)
        if (worker) {
          decisions.push({ kind: 'reassign', taskId: task.id, toAgentId: worker.agentId })
        }
      }
    }

    return decisions
  }

  /**
   * goal 剧本:子任务全完成 → lead 判定目标是否满足。
   * 不满足(判定轮次未达 goalRejectRounds)→ 补充分发新子任务;
   * 满足 → complete 父任务。判定是确定性的(goalRejectRounds 次否决后接受)。
   */
  private goalScript(
    task: WorkspaceTask,
    snapshot: SupervisionSnapshot,
    pool: SupervisionSnapshot['members'],
    now: number,
    decisions: SupervisionDecision[],
  ): void {
    const children = snapshot.tasks.filter(t => t.parentId === task.id)
    const required = extractTaskMode(task)?.config.requiredWorkerIds
    if (required?.length && !TERMINAL.has(task.state)) {
      if (children.some(child => child.state !== 'COMPLETED')) return
      const next = required.find(id => !children.some(child => child.assigneeId === id))
      if (next) {
        const index = pool.findIndex(m => m.agentId === next)
        if (index >= 0) {
          pool.splice(index, 1)
          decisions.push({
            kind: 'dispatch', parentTaskId: task.id, assigneeId: next,
            title: `${task.title} - 指定协作 ${required.indexOf(next) + 1}`,
            description: '请独立完成分配的工作并提交验收成果。',
          })
        }
        return
      }
    }
    if ((task.state === 'SUBMITTED' || task.state === 'WORKING') && children.length === 0) {
      const worker = this.pickWorker(pool, now)
      if (worker) {
        decisions.push({
          kind: 'dispatch',
          parentTaskId: task.id,
          assigneeId: worker.agentId,
          title: task.title,
          description: task.description,
        })
      }
      return
    }
    if ((task.state !== 'WAITING' && task.state !== 'WORKING') || children.length === 0) return
    // 有子任务在跑(或失败走 FAILED 重试路径)→ 不判定
    if (!children.every(c => c.state === 'COMPLETED')) return

    const judged = this.goalJudged.get(task.id) ?? 0
    if (judged < this.goalRejectRounds) {
      // 仅在真正派发出补充子任务时才消耗一次判定轮次:无空闲 worker 时跳过本轮,
      // 下一轮再判 —— 「判定不满 N 次」应等于「实际补发了 N 轮工作」,否则
      // 短暂的空池(worker 收尾中)会白白烧掉一次评审,目标被提前接受、缺口真实丢失
      // (与 omp LLM lead 的语义对齐:空决策的 supervise 轮不推进任何状态)。
      const worker = this.pickWorker(pool, now)
      if (!worker) return
      this.goalJudged.set(task.id, judged + 1)
      const criteria = extractTaskMode(task)?.config.goalCriteria ?? '任务描述中的需求'
      decisions.push({
        kind: 'dispatch',
        parentTaskId: task.id,
        assigneeId: worker.agentId,
        title: `${task.title} - 目标补充第 ${judged + 1} 轮`,
        description: `[goal 缺口补充] 评审结论:目标尚未满足(标准:${criteria})。请基于既有成果继续补齐。`,
      })
      return
    }
    this.goalJudged.delete(task.id)
    // 目标满足判定后必须产出总结性输出(goal-summary),lead 的"收口"交付物
    // (共享 synthesizeGoalSummary —— 与 omp lead prompt 模板 / 平台保底合成同构)
    const criteria = extractTaskMode(task)?.config.goalCriteria ?? '任务描述中的需求'
    const artifacts = [synthesizeGoalSummary(task, children, criteria)]
    if (required?.length) artifacts.push(this.summarize(task, children))
    decisions.push({ kind: 'complete', taskId: task.id, artifacts })
  }

  /**
   * pipeline 剧本:按 [stages:...] 严格顺序分阶段分发。
   * 阶段 N 完成前不启动 N+1;全部阶段完成 → complete 父任务,随后 idle(不判定 goal、不重放)。
   * 无阶段定义时退化为默认剧本(单次分发 → 完成 → idle)。
   */
  private pipelineScript(
    task: WorkspaceTask,
    snapshot: SupervisionSnapshot,
    pool: SupervisionSnapshot['members'],
    now: number,
    decisions: SupervisionDecision[],
  ): void {
    if (task.state !== 'SUBMITTED' && task.state !== 'WORKING' && task.state !== 'WAITING') return
    const children = snapshot.tasks.filter(t => t.parentId === task.id)
    // 有阶段在执行中 → 等待,不推进
    if (children.some(c => !TERMINAL.has(c.state))) return

    const stages = extractTaskMode(task)?.config.stages ?? []
    const allCompleted = children.length > 0 && children.every(c => c.state === 'COMPLETED')

    if (stages.length === 0) {
      if (children.length === 0) {
        const worker = this.pickWorker(pool, now)
        if (worker) {
          decisions.push({
            kind: 'dispatch',
            parentTaskId: task.id,
            assigneeId: worker.agentId,
            title: task.title,
            description: task.description,
          })
        }
      }
      else if (allCompleted) {
        decisions.push({ kind: 'complete', taskId: task.id, artifacts: [this.summarize(task, children)] })
      }
      return
    }

    // 有失败子任务 → FAILED 重试路径接管,不推进阶段
    if (children.length && !allCompleted) return
    if (children.length >= stages.length) {
      // 所有阶段完成 → 汇总交付,之后 idle
      decisions.push({ kind: 'complete', taskId: task.id, artifacts: [this.summarize(task, children)] })
      return
    }
    // 顺序执行保证:children 全完成且按序创建 → children.length 即已完成阶段数
    const next = stages[children.length]!
    const prevParts = children.flatMap(c => c.artifacts.flatMap(a => a.parts))
    const index = next.assigneeId ? pool.findIndex(m => m.agentId === next.assigneeId) : -1
    const worker = next.assigneeId
      ? (index < 0 ? undefined : pool.splice(index, 1)[0])
      : this.pickWorker(pool, now)
    if (worker) {
      decisions.push({
        kind: 'dispatch',
        parentTaskId: task.id,
        assigneeId: worker.agentId,
        title: `Stage ${children.length + 1}: ${next.name}`,
        description: `[pipeline 阶段 ${children.length + 1}/${stages.length}] ${next.description || next.name}`,
        parts: prevParts.length > 0
          ? [{ text: `上一阶段成果:\n${prevParts.filter(p => 'text' in p).map(p => p.text).join('\n')}` }]
          : undefined,
      })
    }
  }

  /**
   * 默认无模式任务：Lead 先按用户请求判断复杂度，简单任务直接交付；复杂任务拆分、
   * 检查 worker 交付物并形成有序验收摘要。此逻辑只用于确定性 mock harness 测试。
   */
  private defaultScript(
    task: WorkspaceTask,
    snapshot: SupervisionSnapshot,
    pool: SupervisionSnapshot['members'],
    now: number,
    decisions: SupervisionDecision[],
  ): void {
    const children = snapshot.tasks.filter(t => t.parentId === task.id)
    if ((task.state === 'SUBMITTED' || task.state === 'WORKING') && children.length === 0) {
      if (!this.mockRequiresDelegation(task)) {
        decisions.push({
          kind: 'complete',
          taskId: task.id,
          artifacts: [{
            artifactId: randomUUID(),
            name: 'lead-direct-answer',
            parts: [{ text: `Lead 直接处理简单任务：「${task.title}」。${task.description ?? ''}`.trim() }],
          }],
        })
        return
      }

      const workerCount = Math.min(2, pool.length)
      for (let index = 0; index < workerCount; index++) {
        const worker = this.pickWorker(pool, now)
        if (!worker) break
        const title = workerCount > 1
          ? `${task.title} — 子任务 ${index + 1}/${workerCount}`
          : `${task.title} — worker 执行与交付`
        const focus = workerCount > 1
          ? (index === 0 ? '分析需求与形成第一部分结果' : '独立核对约束、验证第一部分并形成第二部分结果')
          : '完成专业工作并产出可核对的交付物'
        decisions.push({
          kind: 'dispatch',
          parentTaskId: task.id,
          assigneeId: worker.agentId,
          title,
          description: [
            `主任务：${task.title}`,
            `主需求：${task.description ?? task.title}`,
            `本子任务目标：${focus}`,
            '输出：给出结论、依据及明确限制，写入 deliverable artifact。',
            '验收标准：内容直接回应分配目标；结论与依据相互一致；不可完成项需说明原因。',
          ].join('\n'),
        })
      }
      return
    }

    if (children.length === 0 || children.some(c => c.state !== 'COMPLETED')) return

    // 数组沿用数据库创建顺序，Lead 的验收与最终摘要按子任务顺序确定性生成。
    const accepted = children.map((child, index) => {
      const deliverables = child.artifacts
        .filter(a => a.name !== 'input')
        .flatMap(a => a.parts.map(p => 'text' in p ? p.text.trim() : JSON.stringify(p)))
        .filter(Boolean)
      return `验收 ${index + 1}/${children.length}｜${child.title}：${deliverables.join('；')}`
    })
    if (accepted.some(line => line.endsWith('：'))) return
    decisions.push({
      kind: 'complete',
      taskId: task.id,
      artifacts: [{ artifactId: randomUUID(), name: 'lead-acceptance-summary', parts: accepted.map(text => ({ text })) }],
    })
  }

  /** loop 是用户显式指定的执行模式，不走普通请求复杂度判断。 */
  private loopScript(
    task: WorkspaceTask,
    snapshot: SupervisionSnapshot,
    pool: SupervisionSnapshot['members'],
    now: number,
    decisions: SupervisionDecision[],
  ): void {
    const children = snapshot.tasks.filter(t => t.parentId === task.id)
    if ((task.state === 'SUBMITTED' || task.state === 'WORKING') && children.length === 0) {
      const worker = this.pickWorker(pool, now)
      if (worker) {
        decisions.push({ kind: 'dispatch', parentTaskId: task.id, assigneeId: worker.agentId, title: task.title, description: task.description })
      }
      return
    }
    if (children.length > 0 && children.every(c => c.state === 'COMPLETED')) {
      decisions.push({ kind: 'complete', taskId: task.id, artifacts: [this.summarize(task, children)] })
    }
  }

  private mockRequiresDelegation(task: WorkspaceTask): boolean {
    const source = [task.title, task.description, ...task.artifacts.flatMap(a => a.parts.map(p => 'text' in p ? p.text : ''))].join('\n')
    if (/\[mock:simple\]/i.test(source)) return false
    if (/\[mock:complex\]/i.test(source)) return true
    return /拆分|分解|并行|分别|多阶段|多部分|对比分析|综合分析|调研|实现|设计并验证|端到端|多个交付|独立核对|跨模块|complex|parallel|multi[- ]step|implement|design and verify/i.test(source)
      || source.trim().length > 240
  }

  /** 汇总子任务成果为父任务 artifact(lead 交付物):展开各子任务 artifact 的 parts */
  private summarize(task: WorkspaceTask, children: SupervisionSnapshot['tasks']): A2AArtifact {
    return {
      artifactId: randomUUID(),
      name: 'summary',
      parts: [
        ...children.flatMap(c => c.artifacts.flatMap(a => a.parts)),
        { text: `汇总:${children.map(c => c.title).join(' + ')}` },
      ],
    }
  }

  /** worker 剧本:assign 消息 → 执行 + 上报进度 + 产出成果 + 完成 */
  private async* workerScript(request: AgentRunRequest, ctx: AgentRunContext): AsyncGenerator<AgentEvent, void, unknown> {
    const taskId = request.taskId ?? (request.message.metadata?.['x-aw-task-id'] as string | undefined)
    if (!taskId) return
    // 场景系统提示注入:mock 无 LLM,prompt 以首条状态消息透出(验证 config.systemPromptPrefix 已到达 harness)
    if (this.systemPromptPrefix) {
      yield {
        kind: 'status',
        status: {
          state: 'WORKING',
          message: {
            messageId: `scenario-${randomUUID()}`,
            contextId: ctx.channelId,
            role: 'ROLE_AGENT',
            parts: [{ text: `[场景系统提示已注入]\n${this.systemPromptPrefix}` }],
          },
          timestamp: new Date().toISOString(),
        },
      }
    }
    // Session Context 注入锚点:session 块以首条状态消息透出(验证平台装配真的随请求到达 harness)
    if (request.session?.block) {
      yield {
        kind: 'status',
        status: {
          state: 'WORKING',
          message: {
            messageId: `session-ctx-${randomUUID()}`,
            contextId: ctx.channelId,
            role: 'ROLE_AGENT',
            parts: [{ text: `[Session 上下文已注入]\n${request.session.block}` }],
          },
          timestamp: new Date().toISOString(),
        },
      }
    }
    yield { kind: 'status', status: { state: 'WORKING', timestamp: new Date().toISOString() } }
    // 失败注入([mock:fail]):首个进度上报后产出 error 事件——任务转 FAILED,
    // 供调度器 reassign/重试/取消链路的确定性测试;不产出任何交付物。
    const source = [request.message.parts.map(p => ('text' in p ? p.text : '')).join('\n')].join('\n')
    for (const p of [25, 50, 75]) {
      await sleep(this.delayMs, ctx.signal)
      // 中断即收束:stop 后事件流必须 promptly 结束,否则 runtime.stop() 的 loopPromise
      // 等待会拖住 HTTP stop 请求(实测 mock delayMs=600s 时 stop 端点无限悬挂)
      if (ctx.signal?.aborted) return
      await ctx.workspace.reportTask({ taskId, progress: p })
      if (p === 25 && /\[mock:fail\]/i.test(source)) {
        yield { kind: 'error', error: { code: 'MOCK_FAIL', message: `[mock:fail] 注入失败:${ctx.agentId} 无法处理该任务` } }
        return
      }
    }
    if (this.thinkingDemo) {
      yield { kind: 'status', status: { state: 'WORKING', timestamp: new Date().toISOString(), phase: 'thinking_started' } }
      for (const piece of ['读取任务目标…', '规划执行步骤…']) {
        yield { kind: 'thinking', thinking: { text: piece } }
        await sleep(this.thinkingDelayMs, ctx.signal)
        if (ctx.signal?.aborted) return
      }
      yield { kind: 'thinking', thinking: { text: '', end: true } }
    }
    if (this.streamDemo) {
      // 分片流式增量(打字机链路演示;每片 40ms)
      for (const piece of ['正在分析任务…', '检索上下文并规划步骤…', '执行核心改动…', '自检验证…', '完成。']) {
        yield { kind: 'delta', delta: { text: piece } }
        await sleep(40)
      }
    }
    const artifact: A2AArtifact = {
      artifactId: randomUUID(),
      name: 'result',
      parts: [{ text: `mock 成果(${ctx.agentId})` }],
    }
    yield { kind: 'artifact', artifact }
    const lead = request.message.metadata?.['x-aw-handoff-lead']
    if (typeof lead === 'string') {
      await runWithExecutionScope(ctx.executionScope, () => ctx.workspace.sendMessage({
        toAgentId: lead, parts: artifact.parts, metadata: { 'x-aw-require-reply': 'true' },
      }))
    }
    await ctx.workspace.completeTask(taskId, [artifact])
    yield { kind: 'done', final: { taskId } }
  }

  /**
   * 点对点消息剧本(lead 与 worker 通用):
   * 触发器 metadata['x-aw-require-reply']='true' → 必须回执:
   * 回复含执行结果 + 对方所需内容,in_reply_to 关联原消息,require-reply='false'(不再需要响应)。
   * 无触发器 → 不回复(信息性消息)。
   */
  private async* peerScript(request: AgentRunRequest, ctx: AgentRunContext): AsyncGenerator<AgentEvent, void, unknown> {
    const fromId = request.fromAgentId
    // 人类 session 消息：没有 fromAgentId，但有 x-aw-from-label；走同构的 chatScript
    // （真实 harness 由 peerTurn 处理，mock 作为确定性替身必须能回执）。
    if (!fromId) {
      if (typeof request.message.metadata?.['x-aw-from-label'] === 'string') {
        yield* this.chatScript(request, ctx)
      }
      return
    }
    const requireReply = request.message.metadata?.['x-aw-require-reply'] === 'true'
    yield { kind: 'status', status: { state: 'WORKING', timestamp: new Date().toISOString() } }
    if (requireReply) {
      const text = request.message.parts
        .map(p => ('text' in p ? p.text : 'data' in p ? JSON.stringify(p.data) : ''))
        .join('\n')
      // 跨 Channel 来信:发送方不是本 channel 成员,回复须走 lead 级跨 Channel 发送(回源 channel)
      const crossChannel = request.message.metadata?.['x-aw-cross-channel'] === 'true'
      const fromChannel = request.message.metadata?.['x-aw-from-channel']
      if (crossChannel && typeof fromChannel === 'string') {
        await ctx.workspace.sendCrossChannelMessage({
          toChannelId: fromChannel,
          parts: [{ text: `mock 跨Channel回复(${ctx.agentId}):已处理「${text.slice(0, 60)}」。执行结果:完成;你所需的内容已包含在本回复中。本回复不需要再响应。` }],
          inReplyTo: request.message.messageId,
        })
        yield { kind: 'done' }
        return
      }
      await ctx.workspace.sendMessage({
        toAgentId: fromId,
        parts: [{ text: `mock 回复(${ctx.agentId}):已处理「${text.slice(0, 60)}」。执行结果:完成;你所需的内容已包含在本回复中。本回复不需要再响应。` }],
        metadata: {
          'x-aw-in-reply-to': request.message.messageId,
          'x-aw-require-reply': 'false',
        },
      })
    }
    yield { kind: 'done' }
  }

  private refreshIdle(snapshot: SupervisionSnapshot, now: number): void {
    for (const m of snapshot.members) {
      if (m.state === 'idle') {
        if (!this.idleSince.has(m.agentId)) this.idleSince.set(m.agentId, now)
      }
      else {
        this.idleSince.delete(m.agentId)
      }
    }
  }

  /** 从本轮空闲池选最优 worker 并消费(队列最短优先,空闲最久次之) */
  private pickWorker(
    pool: SupervisionSnapshot['members'],
    now: number,
    exclude?: string,
  ): SupervisionSnapshot['members'][number] | undefined {
    const idx = pool.findIndex(w => w.agentId !== exclude)
    if (idx < 0) return undefined
    let best = idx
    for (let i = idx + 1; i < pool.length; i++) {
      const a = pool[i]!
      const b = pool[best]!
      const byQueue = (a.queued ?? 0) - (b.queued ?? 0)
      const byIdle = (this.idleSince.get(a.agentId) ?? now) - (this.idleSince.get(b.agentId) ?? now)
      if (byQueue < 0 || (byQueue === 0 && byIdle < 0)) best = i
    }
    return pool.splice(best, 1)[0]
  }
}
