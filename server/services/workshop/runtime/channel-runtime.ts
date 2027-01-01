/**
 * ChannelRuntime — Channel 隔离路由 + 订阅 + 广播 + 懒加载。
 *
 * route 仅在本 channel 内路由消息;订阅关系经 subscriptionRepo。
 * 懒加载:agents map 不含目标时经 loader 回调按需装配(DB 行 → AgentRuntime);
 */
import { createLogger } from '../logger'
import type { A2AMessage } from '../types/a2a'
import type { SubscriptionRepo } from '../db/subscription.repo'
import type { ChannelAgentRepo } from '../db/channel-agent.repo'
import type { AgentRuntimeLike, TaskEngine } from './agent-runtime'

const log = createLogger('workshop.channel')

/** 调度循环结构契约(实现方 T5 SchedulerLoop) */
export interface SchedulerLoopLike {
  start(): void
  wake(): void
  stop(): void
  stopAndWait(): Promise<void>
  setLoopResubmitCallback(fn: (title: string, description: string) => void): void
}

/** 懒加载器:按 agentId 装配 AgentRuntime(未找到/禁用返回 undefined);幂等 */
export type AgentLoader = (agentId: string) => AgentRuntimeLike | undefined

export class ChannelRuntime {
  readonly channelId: string
  private agents = new Map<string, AgentRuntimeLike>()
  private schedulerLoop: SchedulerLoopLike | null = null
  /** All loops ever attached during this ChannelRuntime lifetime; the pointer alone can hide an overwritten loop. */
  private readonly schedulerLoops = new Set<SchedulerLoopLike>()
  private schedulerStopLeaseCount = 0
  private schedulerStopFailureLatched = false
  private schedulerStopBarrier: Promise<void> | null = null
  /** 懒加载回调(manager 注入);未装配的收件人经此按需 wire */
  private loader: AgentLoader | null = null

  constructor(
    channelId: string,
    private deps: { taskEngine: TaskEngine, subscriptionRepo: SubscriptionRepo, channelAgents: ChannelAgentRepo },
    /** 路由成功回调(manager 注入:总线通知 → AEP a2a.message 帧 + 落库)。
     *  经由本回调而非 manager.route 显式通知,是为了让调度器等直呼
     *  channelRuntime.route 的调用方同样产生可见事件(催办消息不再对前端隐身)。 */
    private onRouted: (message: A2AMessage) => void = () => {},
  ) {
    this.channelId = channelId
  }

  /** channel 全部 enabled 实例元信息(含未装配;供快照/调度看到完整团队) */
  listChannelAgents(): Array<{ agentId: string, name: string, role: 'lead' | 'worker', sessionId?: string }> {
    return this.deps.channelAgents
      .listByChannel(this.channelId)
      .filter(m => m.enabled === 1)
      .map(m => ({ agentId: m.id, name: m.name, role: m.role as 'lead' | 'worker', ...(m.sessionId ? { sessionId: m.sessionId } : {}) }))
  }

  /** Live enablement check used immediately before executing a stale scheduler decision. */
  isAgentEnabled(agentId: string): boolean {
    const member = this.deps.channelAgents.findById(agentId)
    return !!member && member.channelId === this.channelId && member.enabled === 1
  }

  setLoader(loader: AgentLoader): void {
    this.loader = loader
  }

  /** 核心路由:解析收件人 → 按需装配 → 按优先级投递(immediate → injectSteer;task → mailbox) */
  /**
   * Channel 信箱路由(本 channel 内):垃圾守卫通过的消息统一落库到收件人
   * mailbox(pending;lead 全览/断线重投/空闲回合作业都以此为准),
   * 实时类消息(immediate 优先级,或带 in_reply_to 的回执)额外注入收件人
   * 运行中的会话(steer 推送,送达即消费)——收件人忙则同轮可见,空闲则由
   * 消费循环按 FIFO 起回合处理。
   * 返回实际投递成功的收件人列表(发送方据此确认"真送达",不再静默丢失)。
   */
  route(message: A2AMessage): string[] {
    if (!this.acceptByGuard(message)) return []
    const meta = message.metadata ?? {}
    const realtime
      = meta['x-aw-msg-priority'] === 'immediate'
        || typeof meta['x-aw-in-reply-to'] === 'string'
    const delivered: string[] = []
    for (const agentId of this.resolveRecipients(message)) {
      const agent = this.ensureAgent(agentId)
      if (!agent) continue
      // 闭箱(停机窗口)不算送达:如实返回未投递,发送方据此可重试/报错,
      // 绝不出现"success + 消息永久丢失"(2026-10-28 审查 C-P1-1)。
      if (!agent.enqueue(message)) continue
      delivered.push(agentId)
      // 空闲收件人即时唤醒消费循环
      if (agent.getState() === 'idle') agent.wakeMailbox()
      if (realtime) agent.injectSteer(message)
    }
    // 实际投递成功的消息才通知总线(a2a.message 可见 + 落库);
    // 守卫拦截/无收件人的消息不产生事件帧(时间线不出现幽灵消息)
    if (delivered.length > 0) this.onRouted(message)
    return delivered
  }

  /**
   * 信箱守卫(垃圾信息拦截):四类消息放行,其余直接丢弃(不落库、不投递)——
   *  ① 平台任务消息(task-kind + 真实存在的任务);
   *  ② 跨 Channel 消息(x-aw-cross-channel 标记 + 源 channel 注明)——
   *    manager.sendCrossChannelMessage 发送时已校验「发送方=源 channel lead +
   *    双方同主 + 目标 lead 在册」并盖服务端标记;REST/工具入参无法伪造;
   *  ③ 声明发送人为本 channel 成员的消息(伪造/已移除成员 → 拒);
   *  ④ 人类经 REST 注入的消息(x-aw-from-label 必须非空)。
   * 防脏信息注入:无主消息与未知发送人的消息没有回执对象,处理它们只会
   * 污染 Agent 上下文,因此拦截并删除。
   */
  private acceptByGuard(message: A2AMessage): boolean {
    const meta = message.metadata ?? {}
    const taskKind = meta['x-aw-task-kind']
    if (taskKind !== undefined) {
      const taskId = meta['x-aw-task-id']
      if (typeof taskId === 'string' && this.deps.taskEngine.get(taskId)) return true
      log.warn(`[ChannelRuntime:${this.channelId.slice(0, 8)}] 拦截无效任务消息(kind=${String(taskKind)} task=${String(taskId)}),已丢弃`)
      return false
    }
    if (meta['x-aw-cross-channel'] === 'true'
      && typeof meta['x-aw-from-channel'] === 'string'
      && meta['x-aw-from-channel'] !== this.channelId) {
      return true
    }
    const from = meta['x-aw-from-agent']
    if (typeof from === 'string' && from.length > 0) {
      const member = this.deps.channelAgents.findByChannelAgent(this.channelId, from)
      if (member && member.enabled === 1) return true
      log.warn(`[ChannelRuntime:${this.channelId.slice(0, 8)}] 拦截非成员/已禁用成员消息(from=${from}),已丢弃`)
      return false
    }
    const label = meta['x-aw-from-label']
    if (typeof label === 'string' && label.length > 0) return true
    log.warn(`[ChannelRuntime:${this.channelId.slice(0, 8)}] 拦截无发送人消息(target=${String(meta['x-aw-target-agent'] ?? '广播')}),已丢弃`)
    return false
  }

  /** 按需装配 agent(loader 幂等);未装配成功返回 undefined */
  private ensureAgent(agentId: string): AgentRuntimeLike | undefined {
    let agent = this.agents.get(agentId)
    if (!agent && this.loader) {
      agent = this.loader(agentId)
      if (agent) this.agents.set(agentId, agent)
    }
    return agent
  }

  /** 唤醒 agent(懒加载感知):未装配则先经 loader 装配再唤醒 */
  wakeAgent(agentId: string): void {
    this.ensureAgent(agentId)?.wakeMailbox()
  }

  addAgent(runtime: AgentRuntimeLike): void {
    this.agents.set(runtime.agentId, runtime)
  }

  /** 永久移除(stop 运行时 + 移出 map;manager.removeAgent 用) */
  async removeAgent(agentId: string): Promise<void> {
    const runtime = this.agents.get(agentId)
    if (runtime) {
      await runtime.stop()
      this.agents.delete(agentId)
    }
  }

  /** 卸载移出(不停 stop;manager.unloadAgent 已 stop;仅删 map 引用) */
  detachAgent(agentId: string): void {
    this.agents.delete(agentId)
  }

  /** 解析目标 agentId 列表(规则见 §5.3;未装配收件人经 loader 按需装配) */
  resolveRecipients(message: A2AMessage): string[] {
    const meta = message.metadata ?? {}
    // ① 点对点:x-aw-target-agent(同 channel 校验,目标不存在忽略)
    const target = meta['x-aw-target-agent']
    if (typeof target === 'string' && target.length > 0) {
      return this.ensureAgent(target) ? [target] : []
    }
    // ② 任务消息:x-aw-task-kind 存在 → 直投 assignee(任务不存在忽略)
    const taskKind = meta['x-aw-task-kind']
    if (taskKind !== undefined) {
      const taskId = meta['x-aw-task-id']
      if (typeof taskId === 'string') {
        const task = this.deps.taskEngine.get(taskId)
        if (task && this.ensureAgent(task.assigneeId)) {
          return [task.assigneeId]
        }
      }
      return []
    }
    // ③ 无 target 普通消息:广播给订阅了发送者的 Agent;发送者 null 广播全部
    const sender = meta['x-aw-from-agent']
    if (sender == null) {
      // 广播仅覆盖已装配的成员(不触发全量懒加载,避免广播唤醒整个 channel)
      return [...this.agents.keys()]
    }
    return this.deps.subscriptionRepo
      .listByTarget(this.channelId, sender as string)
      .map(s => s.agentId)
      .filter(id => this.ensureAgent(id) !== undefined)
  }

  getAgents(): AgentRuntimeLike[] {
    return [...this.agents.values()]
  }

  get lead(): AgentRuntimeLike | null {
    return this.getAgents().find(a => a.role === 'lead') ?? null
  }

  set scheduler(loop: SchedulerLoopLike | null) {
    if (!loop) {
      if (this.schedulerLoop) this.schedulerLoops.delete(this.schedulerLoop)
      this.schedulerLoop = null
      return
    }
    this.schedulerLoop = loop
    this.schedulerLoops.add(loop)
  }

  get scheduler(): SchedulerLoopLike | null {
    return this.schedulerLoop ?? this.schedulerLoops.values().next().value ?? null
  }

  get schedulerStoppingInProgress(): boolean {
    return this.schedulerStopLeaseCount > 0 || this.schedulerStopFailureLatched
  }

  /**
   * Stop every attached loop and return a lease that keeps replacements gated until teardown ends.
   * The owner must release it after dependent runtimes are detached; a stop failure leaves the gate closed.
   */
  async stopSchedulersAndWait(): Promise<() => void> {
    this.schedulerStopLeaseCount += 1
    let released = false
    const release = () => {
      if (released) return
      released = true
      this.schedulerStopLeaseCount = Math.max(0, this.schedulerStopLeaseCount - 1)
    }
    try {
      await this.stopSchedulerBarrier()
    }
    catch (error) {
      release()
      throw error
    }
    return release
  }

  /** Coalesce concurrent stops so one failed barrier cannot race a successful retry's recovery. */
  private stopSchedulerBarrier(): Promise<void> {
    if (this.schedulerStopBarrier) return this.schedulerStopBarrier

    const barrier = (async () => {
      while (this.schedulerLoops.size > 0) {
        const loops = [...this.schedulerLoops]
        const results = await Promise.allSettled(loops.map(loop => loop.stopAndWait()))
        let failure: unknown
        let failed = false
        for (const [index, result] of results.entries()) {
          const loop = loops[index]!
          if (result.status === 'fulfilled') {
            this.schedulerLoops.delete(loop)
          }
          else if (!failed) {
            failed = true
            failure = result.reason
          }
        }
        this.schedulerLoop = this.schedulerLoops.values().next().value ?? null
        if (failed) throw failure
      }
      this.schedulerLoop = null
    })()
      .then(() => {
        // A complete retry proves every still-tracked loop has stopped. Active leases remain held.
        this.schedulerStopFailureLatched = false
      })
      .catch((error: unknown) => {
        // Keep scheduler starts fail-closed until a later complete barrier succeeds.
        this.schedulerStopFailureLatched = true
        throw error
      })
      .finally(() => {
        if (this.schedulerStopBarrier === barrier) this.schedulerStopBarrier = null
      })

    this.schedulerStopBarrier = barrier
    return barrier
  }

  /** 唤醒调度循环(事件驱动) */
  wakeScheduler(): void {
    this.schedulerLoop?.wake()
  }
}
