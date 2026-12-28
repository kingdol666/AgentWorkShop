/**
 * SchedulerLoopTick —— 内部:回合推进 / 监督节流指纹 / 收口判定
 * (拆分层,承 SchedulerLoopState;方法体与原文件逐行一致)
 */
import { SchedulerLoopState } from './state'
import type { SupervisionSnapshot } from '../../agents/agent-interface'
import { IDLE_TICK_CAP_MS, LEAD_DECISION_RETRY_MS, log } from './helpers'
import { isLegacyRecoveryHeld } from '../task-engine/legacy-recovery'
import { resolveRootTask, rootBudgetRenewal, rootEntryBudgetMs, ROOT_BUDGET_MAX_MS } from '../task-engine/root-budget'
import { recordOrphanWriteAudit } from '../manager/orphan-write-audit'
import { TERMINAL_TASK_STATES } from '../../types/task'
import { findModeTask } from '../execution-mode'
import { isOrdinaryRoot } from '../task-engine/policy'
import { workshopSettings } from '../../settings'
import { DEFAULT_ROOT_TIMEOUT_MS } from '../../../../../shared/config/workshop-defaults'

/** 根硬上限判定：hard_deadline_at 优先，缺省 createdAt+ROOT_BUDGET_MAX_MS。 */
function rootHardExpired(root: { hardDeadlineAt?: string, createdAt?: string }, now: number): boolean {
  const declared = Date.parse(root.hardDeadlineAt ?? '')
  if (Number.isFinite(declared)) return declared <= now
  const created = Date.parse(root.createdAt ?? '')
  return Number.isFinite(created) && created + ROOT_BUDGET_MAX_MS <= now
}

export abstract class SchedulerLoopTick extends SchedulerLoopState {
  /** HITL 等待豁免登记:同一根任务只发一次顺延日志(落定后清理) */
  protected hitlDeferred = new Set<string>()
  /** 每个根被 HITL 顺延的次数(上限后恢复 ROOT_TIMEOUT,避免 hold 模式永久挂起) */
  protected hitlDeferrals = new Map<string, number>()
  protected async runRound(): Promise<void> {
    const generation = this.lifecycleGeneration
    this.running = true
    try {
      // P1(2026-11-10 实测复现):过期收口此前在 tickRound 内(持 lead execLock)——
      // lead 监督回合(真实 LLM)长时间持锁或被反复外部取消重启时,过期判定被饿死:
      // deadline 已过 30+ 分钟的 WORKING 根永不 ROOT_TIMEOUT(报告 round2 §2 带 deadline 证据)。
      // 过期判定不依赖 LLM,也不需要 lead 执行锁 —— 解耦到锁外本地执行;
      // 本轮有收口动作则跳过监督回合(收口本身会触发任务事件唤醒下一轮)。
      const snapshot = this.collectSnapshot()
      if (await this.enforceRootDeadlines(snapshot)) return
      if (generation !== this.lifecycleGeneration) return
      // P1(2026-12-05 实机复现):上面的过期判定只在「回合开始」执行；一旦 lead 监督
      // 回合长时间持有 execLock（真实 LLM/HITL 等待），本轮 runRound 会一直 await，
      // 期间没有任何 enforce —— deadline 过期后 complete_task 被预算闸拒绝、续期不落库。
      // 在持锁等待期间挂一个独立的 deadline 巡检（不依赖 lead 锁），保证长回合中
      // 仍能按进度/审批续期或收口；回合结束后立刻清除。
      let deadlineCheckBusy = false
      const deadlineWatch = setInterval(() => {
        if (deadlineCheckBusy || !this.started || generation !== this.lifecycleGeneration) return
        deadlineCheckBusy = true
        void this.enforceRootDeadlines(this.collectSnapshot())
          .catch(err => log.error(`[SchedulerLoop:${this.lead.agentId}] 长回合 deadline 巡检失败:`, err))
          .finally(() => { deadlineCheckBusy = false })
      }, 15_000)
      deadlineWatch.unref?.()
      try {
        await this.lead.withExecLock(() => generation === this.lifecycleGeneration ? this.tickRound() : Promise.resolve())
      }
      finally {
        clearInterval(deadlineWatch)
      }
    }
    catch (err) {
      log.error(`[SchedulerLoop:${this.lead.agentId}] 一轮调度失败:`, err)
    }
    finally {
      this.running = false
      // Release the tracked promise before a pending wake starts the next round.
      // Otherwise launchRound sees the just-finished promise and drops the wake.
      this.activeRound = null
      if (this.started) {
        if (this.pendingWake) {
          // 事件驱动:执行期间有新信号 → 立即下一轮(节奏不退避)
          this.pendingWake = false
          this.launchRound()
        }
        else {
          // 定时驱动:空闲退避(指纹不变 → 间隔翻倍至 8s 上限;有事件 wake() 即刻打断)
          this.scheduleNext(Math.min(this.tickMs * 2 ** this.idleStreak, IDLE_TICK_CAP_MS))
        }
      }
    }
  }

  /**
   * 根任务过期收口(锁外本地执行,不依赖 lead 监督回合):
   * 普通根任务绝对 deadline 优先于 Lead supervise，防止旧决策在超时后继续派发。
   * 排队根豁免(2026-10-05 实测缺陷修复):deadline 语义是「执行预算」而非「提交后总时长」,
   * 预算刷新发生在入场(dispatch SUBMITTED→WORKING)时刻 —— 因此**从未入场的排队根**
   * (SUBMITTED 且非 activeRoot)不应参与过期判定,否则前序根占住执行位时,
   * 后面从未运行的任务会被静默判死(实测:同一工作包两次入队两次 ROOT_TIMEOUT)。
   *
   * 返回 true = 本轮有收口/顺延动作(调用方据此跳过监督回合)。
   */
  protected async enforceRootDeadlines(snapshot: SupervisionSnapshot): Promise<boolean> {
    const generation = this.lifecycleGeneration
    let expiredRoots = snapshot.tasks.filter(task =>
      !isLegacyRecoveryHeld(task) && !this.legacyBlocked(task.id)
      && isOrdinaryRoot(task)
      && !TERMINAL_TASK_STATES[task.state]
      // 暂停叠加层：暂停根不参与过期处决（人工决定继续/终止/完成）
      && !task.pausedAt
      && task.deadlineAt
      && Date.parse(task.deadlineAt) <= Date.now()
      // SUBMITTED = 从未入场(入场即 WORKING),deadline 语义是执行预算而非提交后总时长,
      // 预算刷新发生在入场时刻 —— 因此一切 SUBMITTED 根都不参与过期判定。
      // 旧条件只豁免「非队头」的排队根:队头 SUBMITTED 根(=activeRootId 指向者)在
      // lead 入场饥饿时(2026-10-06 组合大考实测)照样被处决 —— 饿死 15 分钟后被
      // ROOT_TIMEOUT 收口,与 D1 入场缺陷叠加成"必死"组合。入场兜底见 manager
      // rescueStaleRoots:两者配合后,SUBMITTED 根要么被兜底唤醒入场,要么被用户显式处理。
      && task.state !== 'SUBMITTED')
    if (expiredRoots.length === 0) return false
    // HITL 等待豁免(鲁棒性增强):频道内有待批审批(整包方案/单参下发)时,根任务
    // 执行预算顺延一个 root_timeout,不做 ROOT_TIMEOUT 收口 —— 审批自身有 fail-closed
    // 超时(security.recipe_dispatch_timeout_ms),人类思考期不应处决整棵任务树。
    // 豁免仅在「有待批」时生效;审批落定(批准执行/超时关闭)后预算仍耗尽则照常收口。
    // 2026-10-28:此前的 listPending() 无任何过滤 —— 任意 channel 的一张待批单都会让
    // 本 channel 的每个超期根每 tick 顺延并提前 return(不派发/不判超时);hold 模式下
    // 一张无人处理的单可让全平台调度永久停摆。现在只统计本 channel 成员的待批。
    const hitlRootIds = await (async () => {
      const roots = new Set<string>()
      try {
        const { getToolApprovals } = await import('../../agents/tool-approvals')
        const memberIds = new Set(snapshot.members.map(m => m.agentId))
        const approvals = getToolApprovals()
        for (const approval of approvals.listPending()) {
          if (!memberIds.has(approval.agentId)) continue
          const taskId = approvals.taskIdOf(approval.id)
          if (!taskId) continue
          const root = resolveRootTask(id => this.lead.taskEngine.get(id), taskId)
          if (root) roots.add(root.id)
        }
      }
      catch { /* no approval service: no deferral */ }
      return roots
    })()
    if (generation !== this.lifecycleGeneration) return false
    const engine = this.lead.taskEngine
    if (typeof engine.listLite === 'function') {
      const latest = engine.listLite(this.channelRuntime.channelId)
      const byId = new Map(latest.map(task => [task.id, task]))
      expiredRoots = expiredRoots.filter((root) => {
        const current = byId.get(root.id)
        return current && !this.legacyBlocked(root.id) && !isLegacyRecoveryHeld(current)
          && current.state === root.state && current.deadlineAt === root.deadlineAt
          && current.assignmentGeneration === root.assignmentGeneration && current.executionLeaseId === root.executionLeaseId
      })
    }
    if (expiredRoots.length === 0) return false
    const MAX_HITL_DEFERRALS = 3
    const deferrable = expiredRoots.filter(r => hitlRootIds.has(r.id)
      && (this.hitlDeferrals.get(r.id) ?? 0) < MAX_HITL_DEFERRALS)
    if (deferrable.length > 0) {
      // 2026-10-30 修复:原实现要求「全部可顺延」(deferrable.length === expiredRoots.length)
      // 才顺延 —— 只要有一根达顺延上限,连仍受审批保护的根一起 ROOT_TIMEOUT 处决,
      // 留下悬空审批单(人类随后批准,决议落在已死树上,审批面无任务可归)。
      // 改为逐根分流:可顺延的刷新预算(消耗一次顺延),已达上限的照常收口 ——
      // 与"人类思考期不应处决受审批保护的树"语义逐根对齐。
      // 2026-11-30 评审:顺延此前用全局默认且不封顶 —— 改为按创建预算(rootEntryBudgetMs)
      // 并受 createdAt+6h 硬上限约束。
      const deferredIds = new Set(deferrable.map(r => r.id))
      for (const root of deferrable) {
        this.hitlDeferrals.set(root.id, (this.hitlDeferrals.get(root.id) ?? 0) + 1)
        const entryBudget = rootEntryBudgetMs(
          root,
          Math.max(10_000, Number(workshopSettings().root_timeout_ms) || DEFAULT_ROOT_TIMEOUT_MS),
        )
        const createdMs = Date.parse(root.createdAt ?? '')
        const capMs = Number.isFinite(createdMs) ? createdMs + ROOT_BUDGET_MAX_MS : Number.POSITIVE_INFINITY
        const budget = new Date(Math.min(Date.now() + entryBudget, capMs)).toISOString()
        if (!this.hitlDeferred.has(root.id)) {
          this.hitlDeferred.add(root.id)
          log.warn(`[SchedulerLoop:${this.lead.agentId}] 根任务 ${root.id.slice(0, 8)} 预算耗尽,但本频道有 HITL 待批 —— 执行预算顺延至 ${budget}(第 ${this.hitlDeferrals.get(root.id)}/${MAX_HITL_DEFERRALS} 次)`)
        }
        try {
          // 能力探测(mirror execute.ts):极简 TaskEngine 替身可能缺 refreshDeadline,缺失时跳过
          const engine = this.lead.taskEngine as { refreshDeadline?: (id: string, iso: string) => unknown }
          engine.refreshDeadline?.(root.id, budget)
        }
        catch { /* 任务恰好终态:下一 tick 自然收敛 */ }
      }
      for (const root of expiredRoots) {
        if (deferredIds.has(root.id)) continue
        // 硬上限优先：到期转可恢复暂停，不直接 FAILED（人工决定继续/终止/完成）
        if (rootHardExpired(root, Date.now()) && typeof this.lead.taskEngine.pauseTaskTree === 'function') {
          const paused = this.lead.taskEngine.pauseTaskTree(root.id, this.lead.agentId, 'HARD_DEADLINE')
          for (const task of paused) {
            this.channelRuntime.getAgents().find(a => a.agentId === task.assigneeId)?.abortTask?.(task.id)
          }
          this.hitlDeferrals.delete(root.id)
          this.hitlDeferred.delete(root.id)
          continue
        }
        const closed = this.lead.taskEngine.timeoutTree(root.id, this.lead.agentId)
        for (const task of closed) {
          this.channelRuntime.getAgents().find(a => a.agentId === task.assigneeId)?.abortTask?.(task.id)
        }
        recordOrphanWriteAudit(root, closed)
        // 已收口的根清掉顺延记账(与下方全清语义一致,只是范围收窄到本轮处决的根)
        this.hitlDeferrals.delete(root.id)
        this.hitlDeferred.delete(root.id)
      }
      this.lead.refreshStatus()
      return true
    }
    this.hitlDeferred.clear()
    this.hitlDeferrals.clear()
    const engineForReap = this.lead.taskEngine
    for (const root of expiredRoots) {
      // 按进度续期（P0-1 剩余）：树内近期有真实更新 → 续一小段，不误杀健康长任务。
      const renewal = rootBudgetRenewal({ root, tasks: snapshot.tasks })
      if (renewal) {
        try {
          engineForReap.refreshDeadline?.(root.id, renewal.deadlineAt)
          log.warn(`[SchedulerLoop:${this.lead.agentId}] 根任务 ${root.id.slice(0, 8)} ${renewal.detail}，deadline → ${renewal.deadlineAt}`)
        }
        catch { /* 任务恰好终态：下一 tick 自然收敛 */ }
        continue
      }
      if (rootHardExpired(root, Date.now()) && typeof engineForReap.pauseTaskTree === 'function') {
        const paused = engineForReap.pauseTaskTree(root.id, this.lead.agentId, 'HARD_DEADLINE')
        for (const task of paused) {
          this.channelRuntime.getAgents().find(a => a.agentId === task.assigneeId)?.abortTask?.(task.id)
        }
        continue
      }
      const closed = engineForReap.timeoutTree(root.id, this.lead.agentId)
      for (const task of closed) {
        this.channelRuntime.getAgents().find(a => a.agentId === task.assigneeId)?.abortTask?.(task.id)
      }
      recordOrphanWriteAudit(root, closed)
    }
    this.lead.refreshStatus()
    return true
  }

  /** Capture the root lease once so in-place snapshot changes cannot authorize an old turn. */
  protected roundIsCurrent(snapshot: SupervisionSnapshot): () => boolean {
    const generation = this.lifecycleGeneration
    const rootId = snapshot.activeRootId
    const root = rootId ? snapshot.tasks.find(task => task.id === rootId) : undefined
    const rootChannelId = root?.channelId
    const rootAssigneeId = root?.assigneeId
    const leaseAgentId = root?.executionLeaseAgentId
    const assignmentGeneration = root?.assignmentGeneration
    const executionLeaseId = root?.executionLeaseId
    const validSnapshot = !rootId || Boolean(root && !isLegacyRecoveryHeld(root) && rootChannelId === this.channelRuntime.channelId
      && rootAssigneeId === this.lead.agentId && !TERMINAL_TASK_STATES[root.state]
      && leaseAgentId === this.lead.agentId && !root.executionLeaseRevokedAt
      && Number.isSafeInteger(assignmentGeneration) && (assignmentGeneration ?? -1) >= 0 && executionLeaseId)
    return () => {
      if (generation !== this.lifecycleGeneration || this.lead.getState?.() === 'stopped' || !validSnapshot) return false
      if (!rootId) return !this.lead.taskEngine.hasLegacyRecoveryHold?.(this.channelRuntime.channelId)
      const engine = this.lead.taskEngine
      if (this.legacyBlocked(rootId)) return false
      const current = engine.get(rootId)
      return Boolean(current && !isLegacyRecoveryHeld(current) && current.channelId === rootChannelId && current.assigneeId === rootAssigneeId
        && !TERMINAL_TASK_STATES[current.state] && !current.executionLeaseRevokedAt
        && current.executionLeaseAgentId === leaseAgentId
        && current.assignmentGeneration === assignmentGeneration && current.executionLeaseId === executionLeaseId)
    }
  }

  protected async tickRound(): Promise<void> {
    this.tick += 1
    const snapshot = this.collectSnapshot()
    if (snapshot.activeRootId && this.legacyBlocked(snapshot.activeRootId)) return
    const stillCurrent = this.roundIsCurrent(snapshot)
    if (!stillCurrent()) return
    // 状态 Map 生命周期修剪:终态/已删任务的条目随轮清理(长会话内存有界)。
    // progressSeen 全程只增不减;notified/lastProgress/loopCompletedTaskIds 统一按任务集收敛。
    const liveIds = new Set(snapshot.tasks.map(t => t.id))
    for (const map of [this.progressSeen, this.lastProgress]) {
      for (const key of map.keys()) {
        if (!liveIds.has(key)) map.delete(key)
      }
    }
    for (const key of this.notified) {
      if (!liveIds.has(key)) this.notified.delete(key)
    }
    for (const key of this.loopCompletedTaskIds) {
      if (!liveIds.has(key)) this.loopCompletedTaskIds.delete(key)
    }
    // 空闲判定指纹(与 supervise 节流同源):任务/成员/邮件信号均未变 → 退避
    const fp = this.superviseFingerprint(snapshot)
    if (fp === this.lastRoundFingerprint) this.idleStreak++
    else {
      this.idleStreak = 0
      this.lastRoundFingerprint = fp
    }

    // 检测当前活跃的执行模式
    const modeTask = findModeTask(snapshot.tasks, this.lead.agentId)
    if (modeTask) {
      this.activeMode = modeTask.mode
      this.activeModeConfig = modeTask.config
    }

    // loop 模式:检测主任务完成 → 触发循环控制器
    this.checkLoopCompletion(snapshot)

    const decisions = await this.decide(snapshot, stillCurrent)
    for (const decision of decisions) {
      if (!stillCurrent()) break
      try {
        this.execute(decision)
      }
      catch (err) {
        log.error(`[SchedulerLoop:${this.lead.agentId}] 执行决策失败:`, decision, err)
      }
    }
  }

  /**
   * supervise 智能节流(token 效率,纯指纹驱动):任务/成员/邮件变化才请求 Lead；
   * 规则引擎仅负责故障恢复，不承担常规派单或父任务验收。首轮必跑。
   */
  protected superviseFingerprint(snapshot: SupervisionSnapshot): string {
    const tasks = snapshot.tasks
      .map(t => `${t.id}:${t.state}:${t.assigneeId}:${t.assignmentGeneration ?? ''}:${t.executionLeaseId ?? ''}:${t.executionLeaseAgentId ?? ''}:${t.executionLeaseRevokedAt ?? ''}:${isLegacyRecoveryHeld(t)}`)
      .sort()
      .join('|')
    const members = snapshot.members
      .map(m => `${m.agentId}:${m.state}:${m.queued ?? 0}`)
      .sort()
      .join('|')
    const mailTop = snapshot.mail?.[0]?.messageId ?? ''
    return `${tasks}#${members}#${mailTop}`
  }

  protected shouldSupervise(snapshot: SupervisionSnapshot): boolean {
    if (this.lead.supervise === null) return false // no Lead decision capability: recovery only
    // 没有可监督对象时不得启动 supervise:新频道激活/纯群聊消息场景下 snapshot
    // 无任务、无成员在忙/排队,这次回合却会与 lead 信箱消费共享同一把 execLock ——
    // 实测首条群聊消息被压到 10min 停滞看门狗。信箱消息由 AgentRuntime 消费循环处理,
    // 调度监督只在确有任务/成员工作需要编排时介入。
    const hasActionableWork = snapshot.tasks.some(t => !TERMINAL_TASK_STATES[t.state])
      || snapshot.members.some(m => m.state === 'busy' || (m.queued ?? 0) > 0)
    // 首轮空监督会抢占 execLock:新频道激活后调度器立刻跑一次 supervise,若无开放
    // 任务/成员工作,这次回合没有监督对象却会压住 lead 信箱消费(实测首条消息被压到
    // 10min 看门狗)。首轮只在确有开放任务/成员工作时介入;后续 tick 仍按邮件/指纹
    // 变化触发(新邮件可能是尚未落成任务的人类指令)。
    if (this.lastSuperviseAt === 0) return hasActionableWork
    const fingerprint = this.superviseFingerprint(snapshot)
    if (fingerprint !== this.lastFingerprint) {
      const [, previousMembers, previousMail] = this.lastFingerprint.split('#')
      const [, currentMembers, currentMail] = fingerprint.split('#')
      const activeRoot = snapshot.activeRootId ? snapshot.tasks.find(t => t.id === snapshot.activeRootId) : null
      const activeRootAlive = Boolean(activeRoot) && !TERMINAL_TASK_STATES[activeRoot!.state]
      const terminalTaskOnlyChange = snapshot.tasks.every(task => TERMINAL_TASK_STATES[task.state])
        && !activeRootAlive
        && previousMembers === currentMembers
        && previousMail === currentMail
      if (!terminalTaskOnlyChange) return true
    }

    // Retry incomplete acceptance periodically, including the WORKING parent state
    // used after the final child completes.
    if (this.hasReviewableParent(snapshot)) {
      if (Date.now() - this.lastCloseOutAt >= 30_000) {
        this.lastCloseOutAt = Date.now()
        return true
      }
      return false
    }

    // Failed/empty triage does not trigger blind dispatch. Retry the Lead after backoff.
    // activeRootId 只排除「仍活跃」的根:它指向的根已终态(如 ROOT_TIMEOUT)时不得再排除
    // 其他未规划根 —— 否则中止回合遗留的 SUBMITTED 根会因指纹不变而永无重试,直到新根超时。
    const activeRoot = snapshot.activeRootId ? snapshot.tasks.find(t => t.id === snapshot.activeRootId) : null
    const activeRootAlive = Boolean(activeRoot) && !TERMINAL_TASK_STATES[activeRoot!.state]
    const hasUnplannedLeadRoot = snapshot.tasks.some((task) => {
      if (task.parentId || task.assigneeId !== this.lead.agentId) return false
      if (snapshot.activeRootId && activeRootAlive && task.id !== snapshot.activeRootId) return false
      if (task.state !== 'SUBMITTED' && task.state !== 'WORKING') return false
      return !snapshot.tasks.some(child => child.parentId === task.id)
    })
    return hasUnplannedLeadRoot && Date.now() - this.lastSuperviseAt >= LEAD_DECISION_RETRY_MS
  }

  protected lastCloseOutAt = 0

  /** 存在子任务已全部终态但尚未由 Lead 明确验收的父任务。
   *  口径=「全部终态即提醒」:失败/取消分支此刻正是需要 Lead 行动的信号——
   *  Lead 拥有 supersede(显式替代)工具可处置后再收口(整改计划阶段1 F2)。 */
  protected hasReviewableParent(snapshot: SupervisionSnapshot): boolean {
    return snapshot.tasks.some((t) => {
      if ((t.state !== 'WAITING' && t.state !== 'WORKING') || t.assigneeId !== this.lead.agentId) return false
      if (snapshot.activeRootId && t.id !== snapshot.activeRootId) return false
      const children = snapshot.tasks.filter(c => c.parentId === t.id)
      if (children.length === 0) return false
      return children.every(c => TERMINAL_TASK_STATES[c.state] === true)
    })
  }
}
