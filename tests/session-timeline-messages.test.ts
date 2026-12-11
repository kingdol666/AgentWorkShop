/**
 * 会话时间线（2026-11-29）：
 *  1) 人类消息 @ 指名会话成员 → 投给该成员的 clone（不再一律投 lead）；
 *  2) listSessionMessages 按会话归属（session_id + clone from/to）返回正序历史；
 *  3) root 任务完成 → 落一条「任务结果」时间线行（幂等、state=consumed、不经信箱）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { A2AMessage } from '../server/services/workshop/types/a2a'

process.env.AGENTWORKSHOP_TEST = '1'
process.env.AW_MODE = 'home'
process.env.AW_HOME = mkdtempSync(join(tmpdir(), 'aw-session-timeline-'))

const { openWorkshopDb } = await import('../server/services/workshop/db/database')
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
const { pickSessionMentionTarget, sessionMentionCandidates } = await import('../server/services/workshop/runtime/manager/session-target')

type ManagerInternals = {
  getTaskEngine: () => {
    create: (input: Record<string, unknown>) => { id: string, state: string }
    transition: (taskId: string, state: string, by: string) => { id: string, state: string }
    complete: (taskId: string, artifacts?: unknown[]) => { id: string, state: string }
  }
  publishSessionTaskResult: (channelId: string, taskId: string) => { messageId: string } | null
}

function fixture(implFactory = createAgentImpl) {
  const db = openWorkshopDb(':memory:')
  const repos = {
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
  const channel = repos.channels.create({ name: 'session timeline', ownerUserId: 'user-1' })
  const leadBase = repos.channelAgents.create({ channelId: channel.id, templateId: null, name: '调度主管', harness: 'mock', role: 'lead' })
  const workerBase = repos.channelAgents.create({ channelId: channel.id, templateId: null, name: '工艺工程师', harness: 'mock', role: 'worker' })
  repos.channels.update(channel.id, { leadAgentId: leadBase.id })
  const manager = createAgentChannelManager({ db, repos, implFactory })
  return { db, repos, manager, channel, leadBase, workerBase }
}

test('mention candidates map base names to the session clone and prefer the longest name', () => {
  const rows = [
    { id: 'base-lead', name: '调度主管', enabled: 1 },
    { id: 'clone-lead', name: '调度主管·session·1', enabled: 1 },
    { id: 'base-worker', name: '工艺工程师', enabled: 1 },
    { id: 'clone-worker', name: '工艺工程师·session·1', enabled: 1 },
  ]
  const candidates = sessionMentionCandidates(rows, { 'base-lead': 'clone-lead', 'base-worker': 'clone-worker' })
  assert.equal(pickSessionMentionTarget('@工艺工程师·session·1 你好', candidates)?.agentId, 'clone-worker')
  assert.equal(pickSessionMentionTarget('@工艺工程师 你好', candidates)?.agentId, 'clone-worker')
  assert.equal(pickSessionMentionTarget('请 @调度主管 看一下', candidates)?.agentId, 'clone-lead')
  assert.equal(pickSessionMentionTarget('没有点名成员', candidates), null)
  assert.equal(pickSessionMentionTarget('@不存在的成员 你好', candidates), null)
})

test('session message is delivered to the mentioned clone and listed with session scope', async (t) => {
  const f = fixture()
  t.after(async () => {
    await f.manager.shutdown()
    f.db.close()
  })
  const session = await f.manager.createChannelSession({ channelId: f.channel.id, actor: { id: 'user-1', role: 'user' }, title: 's1' })
  const leadClone = session.members.find(m => m.baseAgentId === f.leadBase.id)?.cloneId
  const workerClone = session.members.find(m => m.baseAgentId === f.workerBase.id)?.cloneId
  assert.ok(leadClone && workerClone)
  const workerName = f.repos.channelAgents.findByChannelAgent(f.channel.id, workerClone)?.name
  assert.ok(workerName)

  const toWorker = await f.manager.sendSessionMessage({
    channelId: f.channel.id,
    sessionId: session.sessionId,
    actor: { id: 'user-1', role: 'user' },
    text: `@${workerName} 你好，你是谁=`,
    clientMessageId: 'mention-worker-1',
  })
  assert.equal(toWorker.toAgentId, workerClone, '@worker 必须投给 worker 的 clone')
  assert.equal(toWorker.toAgentName, workerName)

  const noMention = await f.manager.sendSessionMessage({
    channelId: f.channel.id,
    sessionId: session.sessionId,
    actor: { id: 'user-1', role: 'user' },
    text: '没有点名，默认找 Leader',
    clientMessageId: 'mention-none-1',
  })
  assert.equal(noMention.toAgentId, leadClone, '未点名 → 默认投会话 Leader clone')
  const humanRow = f.repos.messages.listBySession(f.channel.id, session.sessionId, [leadClone, workerClone], 50)
    .find(row => row.id === noMention.messageId)
  assert.ok(humanRow)
  assert.equal(humanRow!.toAgentId, leadClone)
  assert.equal(humanRow!.role, 'ROLE_USER')

  // 显式目标：基础 lead 映射到会话 lead clone（消息模式首条同链路）
  const toLead = await f.manager.sendSessionMessage({
    channelId: f.channel.id,
    sessionId: session.sessionId,
    actor: { id: 'user-1', role: 'user' },
    text: '请 lead 应答',
    toAgentId: f.leadBase.id,
    clientMessageId: 'explicit-lead-1',
  })
  assert.equal(toLead.toAgentId, leadClone, '显式 lead → lead 的 clone')

  // 落库归属：人类消息行 session_id 盖章 + to_agent = worker clone
  const rows = f.repos.messages.listBySession(f.channel.id, session.sessionId, [leadClone, workerClone], 50)
  const mentioned = rows.find(row => row.id === toWorker.messageId)
  assert.ok(mentioned)
  assert.equal(mentioned.sessionId, session.sessionId)
  assert.equal(mentioned.toAgentId, workerClone)

  // 事件型回执（平台代投）落库即终态，且按会话归属可查
  const reply = f.repos.messages.create({
    id: 'reply-1',
    channelId: f.channel.id,
    sessionId: session.sessionId,
    fromAgentId: workerClone,
    toAgentId: null,
    role: 'ROLE_AGENT',
    parts: [{ text: '我是工艺工程师·session·1' }],
    metadata: { 'x-aw-from-agent': workerClone, 'x-aw-relayed': 'true', 'x-aw-in-reply-to': toWorker.messageId },
    state: 'consumed',
  })
  assert.equal(reply.state, 'consumed')

  const listed = f.manager.listSessionMessages(f.channel.id, session.sessionId, { limit: 50 })
  const listedIds = listed.map(item => item.id)
  assert.ok(listedIds.includes(toWorker.messageId), '人类消息必须在会话时间线里')
  assert.ok(listedIds.indexOf('reply-1') > listedIds.indexOf(toWorker.messageId), '回执必须排在其来源消息之后')
  const replyItem = listed.find(item => item.id === 'reply-1')
  assert.equal(replyItem?.state, 'consumed')
  assert.equal(replyItem?.sessionId, session.sessionId)

  // 另一个会话的行不得混入
  const other = await f.manager.createChannelSession({ channelId: f.channel.id, actor: { id: 'user-1', role: 'user' }, title: 's2' })
  await f.manager.sendSessionMessage({
    channelId: f.channel.id,
    sessionId: other.sessionId,
    actor: { id: 'user-1', role: 'user' },
    text: '另一个会话',
    clientMessageId: 'other-session-1',
  })
  const scoped = f.manager.listSessionMessages(f.channel.id, session.sessionId, { limit: 100 })
  assert.ok(scoped.every(item => item.sessionId === session.sessionId || item.sessionId === null))
})

test('runtime relay persists the latest keyed assistant final, correlated to the original request', { timeout: 5000 }, async (t) => {
  const f = fixture((agent) => {
    const impl = createAgentImpl(agent)
    impl.run = async function* (_request, ctx) {
      yield { kind: 'delta', delta: { text: 'Draft answer. Draft answer.' } }
      for (const [messageId, text] of [['first', 'Earlier final.'], ['edited', 'Please reply. Edited final.'], ['empty', '  ']] as const) {
        yield {
          kind: 'status',
          status: {
            state: 'WORKING', timestamp: new Date().toISOString(), runId: 'run-1', messageId,
            message: {
              messageId, contextId: ctx.channelId, role: 'ROLE_AGENT', parts: [{ text }],
              metadata: { 'x-aw-assistant-final': 'true' },
            },
          },
        }
      }
      yield { kind: 'done' }
    }
    return impl
  })
  t.after(async () => {
    await f.manager.shutdown()
    f.db.close()
  })
  const actor = { id: 'user-1', role: 'user' as const }
  const session = await f.manager.createChannelSession({ channelId: f.channel.id, actor, title: 'relay scope' })
  const workerClone = session.members.find(m => m.baseAgentId === f.workerBase.id)?.cloneId
  assert.ok(workerClone)

  const relays: Array<{ message: A2AMessage, source: A2AMessage }> = []
  t.after(f.manager.subscribeChannelEvents(f.channel.id, (event, source) => {
    if (event.kind === 'message' && event.message.metadata?.['x-aw-relayed'] === 'true') {
      relays.push({ message: event.message, source })
    }
  }))
  const notification = Promise.withResolvers<{
    message: A2AMessage
    timeline: ReturnType<typeof f.manager.listSessionMessages>
  }>()
  t.after(f.manager.subscribeChannelMessages(f.channel.id, (message) => {
    if (message.metadata?.['x-aw-relayed'] === 'true') {
      notification.resolve({ message, timeline: f.manager.listSessionMessages(f.channel.id, session.sessionId, { limit: 50 }) })
    }
  }))

  const request = await f.manager.sendSessionMessage({
    channelId: f.channel.id,
    sessionId: session.sessionId,
    actor,
    text: 'Please reply.',
    toAgentId: f.workerBase.id,
  })
  const { message, timeline } = await notification.promise
  assert.equal(relays.length, 1)
  const relay = relays[0]!
  assert.equal(relay.message.role, 'ROLE_AGENT')
  assert.equal(relay.source.contextId, f.channel.id)
  assert.equal(relay.source.metadata?.['x-aw-from-agent'], workerClone)
  assert.equal(relay.source.metadata?.['x-aw-session-id'], session.sessionId)
  assert.equal(relay.message.metadata?.['x-aw-in-reply-to'], request.messageId)
  assert.deepEqual(relay.message.parts, [{ text: 'Edited final.' }])

  // The published mailbox reply is already durable; correlation uses the source message, not the relay's own ID.
  const saved = timeline.find(row => row.id === message.messageId)
  assert.ok(saved)
  assert.equal(saved.state, 'consumed')
  assert.equal(saved.fromAgentId, workerClone)
  assert.equal(saved.toAgentId, null)
  assert.equal(saved.sessionId, session.sessionId)
  assert.equal(saved.metadata?.['x-aw-relayed'], 'true')
  assert.equal(saved.metadata?.['x-aw-in-reply-to'], request.messageId)
  assert.deepEqual(saved.parts, relay.message.parts)
  assert.ok(timeline.some((row, i) => row.id === request.messageId && i < timeline.indexOf(saved)))
})

test('completed root task in a session emits one task-result timeline row', async (t) => {
  const f = fixture()
  t.after(async () => {
    await f.manager.shutdown()
    f.db.close()
  })
  const session = await f.manager.createChannelSession({ channelId: f.channel.id, actor: { id: 'user-1', role: 'user' }, title: 's3' })
  const workerClone = session.members.find(m => m.baseAgentId === f.workerBase.id)?.cloneId
  assert.ok(workerClone)

  const internals = f.manager as unknown as ManagerInternals
  const engine = internals.getTaskEngine()
  const created = engine.create({
    channelId: f.channel.id,
    creatorId: '',
    assigneeId: workerClone,
    title: '你好，你是谁=',
    parts: [{ text: '你好，你是谁=' }],
  })
  engine.transition(created.id, 'WORKING', 'system')
  engine.complete(created.id, [
    { artifactId: 'a1', name: 'deliverable', parts: [{ text: '我是工艺工程师·session·1，承接点检作业。' }] },
  ])

  const result = f.repos.messages.findTaskResultMessage(f.channel.id, created.id)
  assert.ok(result, 'root 任务完成必须落任务结果行')
  assert.equal(result.state, 'consumed')
  assert.equal(result.sessionId, session.sessionId)
  assert.equal(result.fromAgentId, workerClone)
  assert.match(result.partsJson, /我是工艺工程师/)
  assert.match(result.metadataJson, /"x-aw-task-result":"true"/)

  // 幂等：重复发布不再落行
  assert.equal(internals.publishSessionTaskResult(f.channel.id, created.id), null)
  const count = f.db.prepare(`SELECT count(*) AS c FROM messages WHERE task_id = ? AND json_extract(metadata_json, '$."x-aw-task-result"') = 'true'`).get(created.id) as { c: number }
  assert.equal(count.c, 1)
})
