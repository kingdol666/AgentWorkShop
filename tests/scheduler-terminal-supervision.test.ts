import { test } from 'node:test'
import assert from 'node:assert/strict'
import { SchedulerLoopTick } from '../server/services/workshop/runtime/scheduler-loop/tick'
import { channelSupervision } from '../server/services/workshop/runtime/scheduler-loop/snapshot'
import type { SupervisionSnapshot } from '../server/services/workshop/agents/agent-interface'
import type { SchedulerDecision } from '../server/services/workshop/runtime/scheduler-loop/types'

class TestSchedulerLoop extends SchedulerLoopTick {
  constructor() {
    super({ channelId: 'channel-1' } as never, { agentId: 'lead-1', supervise: async () => [] } as never)
    this.lastSuperviseAt = 1
  }

  remember(snapshot: SupervisionSnapshot): void {
    this.lastFingerprint = this.superviseFingerprint(snapshot)
  }

  resetFirstTick(): void {
    this.lastSuperviseAt = 0
  }

  shouldRun(snapshot: SupervisionSnapshot): boolean {
    return this.shouldSupervise(snapshot)
  }

  protected override checkLoopCompletion(): void {}
  protected override collectSnapshot(): SupervisionSnapshot { return {} as never }
  protected override async decide(): Promise<SchedulerDecision[]> { return [] }
  protected override execute(): void {}
  protected override pickWorker(): SupervisionSnapshot['members'][number] | undefined { return undefined }
  protected override refreshIdle(): void {}
  protected override ruleEngine(): SchedulerDecision[] { return [] }
  protected override async runRound(): Promise<void> {}
}

const snapshot = (state: string, mail: string[] = []): SupervisionSnapshot => ({
  tick: 2,
  activeRootId: 'root-1',
  tasks: [{ id: 'root-1', parentId: null, assigneeId: 'lead-1', state }],
  members: [],
  mail: mail.map(messageId => ({ messageId })),
} as never)

test('会话任务、刚结束的忙碌实例和排队项不会唤醒频道基础 Lead；仍保留规则恢复视图', () => {
  const original = snapshot('WORKING')
  original.tasks[0]!.sessionId = 's1'
  original.members = [{ agentId: 'clone', sessionId: 's1', state: 'busy', queued: 1 } as never]
  assert.equal(channelSupervision(original), null)
  original.activeRootId = null
  original.tasks[0]!.state = 'COMPLETED'
  assert.equal(channelSupervision(original), null)
  const base = snapshot('WORKING')
  base.tasks[0]!.id = 'base'
  original.tasks.push(...base.tasks)
  original.activeRootId = 'base'
  assert.deepEqual(channelSupervision(original)?.tasks.map(t => t.id), ['base'])
  assert.equal(channelSupervision(original)?.members.length, 0)
  assert.equal(original.members.length, 1)
  assert.equal(original.tasks.length, 2)
})

test('terminal-task-only snapshot does not restart lead supervision; new mail and active roots still do', () => {
  const scheduler = new TestSchedulerLoop()
  const working = snapshot('WORKING')
  scheduler.remember(working)

  assert.equal(scheduler.shouldRun(snapshot('CANCELED')), false)
  assert.equal(scheduler.shouldRun(snapshot('CANCELED', ['message-1'])), true)
  assert.equal(scheduler.shouldRun(snapshot('WORKING')), true)
})

test('无可监督对象时不抢 execLock:仅邮件而无任务/成员工作 → false;有任务或成员工作 → true', () => {
  const scheduler = new TestSchedulerLoop()
  scheduler.resetFirstTick()
  const empty = { tick: 0, activeRootId: null, tasks: [], members: [], mail: [] } as never

  assert.equal(scheduler.shouldRun(empty), false, '空频道不得启动 supervision(会压住首条消息)')
  assert.equal(scheduler.shouldRun({ ...empty, mail: [{ messageId: 'm-1' }] } as never), false, '纯群聊邮件由 runtime 消费循环处理,不需要调度监督')
  assert.equal(scheduler.shouldRun({
    ...empty,
    tasks: [{ id: 'root-1', parentId: null, assigneeId: 'lead-1', state: 'SUBMITTED' }],
  } as never), true, '有任务 → 需要监督')
  assert.equal(scheduler.shouldRun({
    ...empty,
    tasks: [{ id: 'root-1', parentId: null, assigneeId: 'lead-1', state: 'CANCELED' }],
  } as never), false, '仅有终态任务 → 无监督对象')
  assert.equal(scheduler.shouldRun({
    ...empty,
    members: [{ agentId: 'w-1', state: 'busy', queued: 0 }],
  } as never), true, '成员忙 → 需要监督')
  assert.equal(scheduler.shouldRun({
    ...empty,
    members: [{ agentId: 'w-1', state: 'idle', queued: 2 }],
  } as never), true, '成员有队列 → 需要监督')
})

// ===== P1(2026-11-10):过期收口解耦到锁外 —— enforceRootDeadlines =====

interface Recorded { timeouts: string[], refreshed: Array<{ id: string, budget: string }> }

function expiryFixture(tasks: Array<Record<string, unknown>>) {
  const rec: Recorded = { timeouts: [], refreshed: [] }
  const scheduler = new TestSchedulerLoop()
  // 注入过期收口依赖(与运行时形状对齐的最小替身)
  ;(scheduler as unknown as { lead: Record<string, unknown> }).lead = {
    agentId: 'lead-1',
    taskEngine: {
      timeoutTree: (id: string) => {
        rec.timeouts.push(id)
        return []
      },
      refreshDeadline: (id: string, budget: string) => {
        rec.refreshed.push({ id, budget })
      },
    },
    refreshStatus: () => {},
  } as never
  ;(scheduler as unknown as { channelRuntime: Record<string, unknown> }).channelRuntime = {
    getAgents: () => [] as Array<{ agentId: string, abortTask?: (id: string) => void }>,
  } as never
  const snap = {
    tick: 1,
    activeRootId: tasks[0]?.id,
    tasks: tasks as never,
    members: [{ agentId: 'lead-1', state: 'idle' }],
    mail: [],
  } as never
  return { scheduler, rec, snap }
}

const past = new Date(Date.now() - 60_000).toISOString()
const future = new Date(Date.now() + 600_000).toISOString()

test('enforceRootDeadlines:超期 WORKING 根被 timeoutTree 收口(锁外可独立执行)', async () => {
  const { scheduler, rec, snap } = expiryFixture([
    { id: 'root-x', parentId: null, assigneeId: 'worker-1', state: 'WORKING', deadlineAt: past },
  ])
  const acted = await scheduler.enforceRootDeadlines(snap)
  assert.equal(acted, true)
  assert.deepEqual(rec.timeouts, ['root-x'])
})

test('enforceRootDeadlines:未超期/SUBMITTED 排队根豁免 —— 不收口不动作', async () => {
  const { scheduler, rec, snap } = expiryFixture([
    { id: 'root-future', parentId: null, assigneeId: 'w', state: 'WORKING', deadlineAt: future },
    { id: 'root-queued', parentId: null, assigneeId: 'w', state: 'SUBMITTED', deadlineAt: past },
  ])
  const acted = await scheduler.enforceRootDeadlines(snap)
  assert.equal(acted, false)
  assert.deepEqual(rec.timeouts, [])
})

test('enforceRootDeadlines:无待批审批 → 超期根照常收口(fail-closed;顺延仅在有 HITL 待批时)', async () => {
  const first = expiryFixture([
    { id: 'root-h', parentId: null, assigneeId: 'w', state: 'WORKING', deadlineAt: past },
  ])
  assert.equal(await first.scheduler.enforceRootDeadlines(first.snap), true)
  assert.deepEqual(first.rec.timeouts, ['root-h'])
  assert.deepEqual(first.rec.refreshed, [], '无待批单:不得刷新预算')
})

test('enforceRootDeadlines:模式任务(modeTask)不参与过期判定', async () => {
  // findModeTask 识别的 loop/goal 模式任务带 [mode:...] 标记(description)→ isOrdinaryRoot=false
  const { scheduler, rec, snap } = expiryFixture([
    { id: 'root-mode', parentId: null, assigneeId: 'w', state: 'WORKING', deadlineAt: past, description: '[mode:loop] 循环作业' },
  ])
  const acted = await scheduler.enforceRootDeadlines(snap)
  assert.equal(acted, false, '模式任务由 LoopController 管理,不被过期收口')
  assert.deepEqual(rec.timeouts, [])
})

test('runRound 顺序回归:withExecLock 永不释放时过期收口仍在锁外执行', async () => {
  // P1 复验顺序回归(2026-11-10 deadline 证据的复现路径):旧实现把过期判定放在
  // tickRound 内(持锁)——lead 长时间持锁(真实 LLM 监督回合)时 ROOT_TIMEOUT 被饿死。
  // 锁存根:永不 resolve,并记录是否被进入(证明过期收口不依赖锁)。
  let lockEntered = false
  const { scheduler, rec, snap } = expiryFixture([
    { id: 'root-stuck', parentId: null, assigneeId: 'worker-1', state: 'WORKING', deadlineAt: past },
  ])
  ;(scheduler as unknown as { collectSnapshot: () => unknown }).collectSnapshot = () => snap
  ;(scheduler as unknown as { lead: Record<string, unknown> }).lead = {
    ...(scheduler as unknown as { lead: Record<string, unknown> }).lead,
    withExecLock: (_fn: () => unknown) => {
      lockEntered = true
      return new Promise(() => {}) // 永不释放:模拟监督回合卡死
    },
  } as never
  // 调基类 runRound(绕过测试子类的 no-op override)
  await Promise.race([
    SchedulerLoopTick.prototype.runRound.call(scheduler),
    new Promise<never>((_, reject) => {
      const t = setTimeout(() => reject(new Error('runRound 阻塞在 withExecLock —— 过期收口被饿死(顺序回退)'), 2000))
      t.unref?.()
    }),
  ])
  assert.deepEqual(rec.timeouts, ['root-stuck'], '锁被永久持有时过期根仍被收口')
  assert.equal(lockEntered, false, '收口动作不得进入执行锁')
})
