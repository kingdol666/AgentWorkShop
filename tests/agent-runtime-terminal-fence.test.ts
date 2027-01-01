import type { A2AMessage } from '../server/services/workshop/types/a2a'
import type { WorkspaceTask } from '../server/services/workshop/types/task'
import type { AgentEvent, AgentInfo, AgentInterface, AgentRunContext } from '../server/services/workshop/agents/agent-interface'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

process.env.AGENTWORKSHOP_TEST = '1'
process.env.AW_MODE = 'home'
process.env.AW_HOME = mkdtempSync(join(tmpdir(), 'aw-terminal-fence-'))

const { openWorkshopDb } = await import('../server/services/workshop/db/database')
const { createUserRepo } = await import('../server/services/workshop/db/user.repo')
const { createChannelRepo } = await import('../server/services/workshop/db/channel.repo')
const { createAgentRepo } = await import('../server/services/workshop/db/agent.repo')
const { createChannelAgentRepo } = await import('../server/services/workshop/db/channel-agent.repo')
const { createTaskRepo } = await import('../server/services/workshop/db/task.repo')
const { createMemoryRepo } = await import('../server/services/workshop/db/memory.repo')
const { createChannelEventRepo } = await import('../server/services/workshop/db/channel-event.repo')
const { createChannelTemplateRepo } = await import('../server/services/workshop/db/channel-template.repo')
const { createTeamRepo } = await import('../server/services/workshop/db/team.repo')
const { createTeamMemberRepo } = await import('../server/services/workshop/db/team-member.repo')
const { createMessageRepo } = await import('../server/services/workshop/db/message.repo')
const { createSubscriptionRepo } = await import('../server/services/workshop/db/subscription.repo')
const { createScheduledTaskRepo } = await import('../server/services/workshop/db/scheduled-task.repo')
const { createChatMessageRepo } = await import('../server/services/workshop/db/chat-message.repo')
const { createOutboxRepo } = await import('../server/services/workshop/db/outbox.repo')
const { createAgentChannelManager } = await import('../server/services/workshop/runtime/manager')
const { createAgentImpl } = await import('../server/services/workshop/agents/factory')

function fixture(ownerUserId = 'user-1') {
  const db = openWorkshopDb(':memory:')
  const repos = {
    users: createUserRepo(db),
    channels: createChannelRepo(db),
    agents: createAgentRepo(db),
    channelAgents: createChannelAgentRepo(db),
    tasks: createTaskRepo(db),
    memories: createMemoryRepo(db),
    channelEvents: createChannelEventRepo(db),
    channelTemplates: createChannelTemplateRepo(db),
    teams: createTeamRepo(db),
    teamMembers: createTeamMemberRepo(db),
    messages: createMessageRepo(db),
    subscriptions: createSubscriptionRepo(db),
    schedules: createScheduledTaskRepo(db),
    chatMessages: createChatMessageRepo(db),
    outbox: createOutboxRepo(db),
  }
  const channel = repos.channels.create({ name: 'terminal abort', ownerUserId })
  const lead = repos.channelAgents.create({ channelId: channel.id, templateId: null, name: 'lead', harness: 'mock', role: 'lead' })
  repos.channels.update(channel.id, { leadAgentId: lead.id })
  const manager = createAgentChannelManager({ db, repos, implFactory: createAgentImpl })
  return { db, repos, manager, channel, lead }
}

const { AgentRuntime } = await import('../server/services/workshop/runtime/agent-runtime')
const { Mailbox } = await import('../server/services/workshop/runtime/mailbox')
const { runtimeKey } = await import('../server/services/workshop/runtime/manager/helpers')
const { fenceToMetadata, issueLeaseFields } = await import('../server/services/workshop/runtime/task-engine/lease')

class Runtime extends AgentRuntime {
  runMessage(msg: A2AMessage) {
    assert.ok(this.deps.mailbox.enqueue(msg))
    const token = this.deps.mailbox.claim(msg.messageId)
    assert.ok(token)
    return this.processMessage(msg, token)
  }
}

for (const mode of ['failed', 'canceled', 'completed', 'renewed'] as const) {
  test(`session task settlement targets only the original in-flight lease (${mode})`, { timeout: 20_000 }, async (t) => {
    const { db, manager, repos, channel, lead } = fixture()
    const hooks = manager as unknown as {
      getTaskEngine(): import('../server/services/workshop/runtime/task-engine').TaskEngine
      agentIndex: Map<string, InstanceType<typeof Runtime>>
      ensureChannelActive(): void
    }
    const channelId = channel.id
    const actor = { id: 'user-1', role: 'user' }
    const worker = repos.channelAgents.create({ channelId, templateId: null, name: 'dev', role: 'worker', harness: 'mock' })
    const extra = repos.channelAgents.create({ channelId, templateId: null, name: 'QA', role: 'worker', harness: 'mock' })
    const { sessionId, members } = await manager.createChannelSession({ channelId, actor })
    const leader = members.find(m => m.baseAgentId === lead.id)!.cloneId
    t.mock.method(hooks, 'ensureChannelActive', () => {})
    db.prepare('UPDATE channel_agents SET harness=? WHERE id=?').run('aw-pi', leader)
    const engine = hooks.getTaskEngine()
    const release = Promise.withResolvers<undefined>()
    const inflight: Array<Promise<void>> = []
    const keys: string[] = []
    t.after(async () => {
      release.resolve(undefined)
      await Promise.all(inflight)
      for (const key of keys) hooks.agentIndex.delete(key)
      await manager.shutdown()
      db.close()
    })

    async function run(task: WorkspaceTask) {
      const agentId = task.assigneeId
      const started = Promise.withResolvers<AbortSignal>()
      const events: AgentEvent[] = []
      const runtime = new Runtime(
        { id: agentId, channelId, name: agentId, role: 'worker', harness: 'aw-pi', config: {} } as AgentInfo,
        { async* run(_req: unknown, ctx: AgentRunContext) {
          started.resolve(ctx.signal)
          await release.promise
          yield { kind: 'delta', delta: { text: 'late output' } }
        } } as unknown as AgentInterface,
        {
          mailbox: new Mailbox(repos.messages, channelId, agentId, () => {}),
          taskEngine: engine,
          bus: { emit: (event: AgentEvent) => events.push(event), notifyAgent() {}, wakeScheduler() {} } as never,
          workspace: {} as never,
          trustedSessionId: sessionId,
        },
      )
      const key = runtimeKey(channelId, agentId)
      hooks.agentIndex.set(key, runtime)
      keys.push(key)
      const done = runtime.runMessage({
        messageId: 'run-' + task.id, contextId: channelId, taskId: task.id, role: 'ROLE_USER',
        parts: [{ text: 'run' }], metadata: { 'x-aw-session-id': sessionId, 'x-aw-task-kind': 'assign', ...fenceToMetadata(task) },
      })
      inflight.push(done)
      const signal = await Promise.race([started.promise, done.then(() => assert.fail('task never started'))])
      return { runtime, signal, events }
    }

    const root = engine.create({ channelId, sessionId, creatorId: actor.id, assigneeId: leader, title: 'Root' })
    engine.transition(root.id, 'WORKING', leader)
    const active = await run(root)
    assert.equal(active.runtime.abortTask(root.id, { generation: 1, leaseId: root.executionLeaseId }), false)
    assert.equal(active.runtime.abortTask(root.id, { generation: 0, leaseId: 'other' }), false)
    assert.equal(active.runtime.abortTask('unrelated', { generation: 0, leaseId: root.executionLeaseId }), false)
    assert.equal(active.signal.aborted, false)
    if (mode === 'completed') {
      engine.complete(root.id, [{ artifactId: 'result', name: 'out', parts: [{ text: 'delivery' }] }])
      assert.equal(active.signal.aborted, false, 'success must not interrupt normal tool settlement')
      return
    }

    const child = engine.dispatch(root, { assigneeId: worker.id, title: 'Child' })
    engine.transition(child.id, 'WORKING', child.assigneeId)
    const dev = await run(child)
    let descendant: Awaited<ReturnType<typeof run>> | undefined
    if (mode === 'canceled') {
      // Restore a nested branch directly, as current session policy limits new dispatches to one level.
      const grandchild = engine.create({
        channelId, sessionId, creatorId: child.assigneeId, parentId: child.id, title: 'Grandchild',
        assigneeId: members.find(m => m.baseAgentId === extra.id)!.cloneId,
      })
      engine.transition(grandchild.id, 'WORKING', grandchild.assigneeId)
      descendant = await run(grandchild)
      engine.cancel(child.id, 'system')
    }
    else engine.transition(child.id, 'FAILED', child.assigneeId)
    assert.equal(dev.signal.aborted, true)
    if (mode === 'renewed') repos.tasks.update(root.id, issueLeaseFields(1, leader))
    await Promise.resolve()
    if (mode === 'renewed') {
      assert.equal(engine.get(root.id)?.state, 'WAITING')
      assert.equal(active.signal.aborted, false, 'queued settlement must not close a renewed lease')
      return
    }
    assert.equal(engine.get(root.id)?.closeReason, mode === 'failed' ? 'SESSION_CHILD_FAILED' : 'SESSION_CHILD_CANCELED')
    assert.equal(active.signal.aborted, true)
    if (descendant) assert.equal(descendant.signal.aborted, true)
    release.resolve(undefined)
    await Promise.all(inflight)
    for (const item of [active, dev, descendant]) {
      if (item) assert.equal(item.events.some(event => event.kind === 'delta'), false)
    }
  })
}
