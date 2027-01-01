/**
 * 回归测试：send_message_to_agent 的协作元数据（priority/require_reply/in_reply_to）不得被 sendA2A 脱敏吞掉；
 * 同时外部未受信 sendA2A 仍剥离任务/优先级控制标记，from/to/sessionId 由服务端盖章不可伪造。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { AgentWorkspace } from '../server/services/workshop/agents/agent-interface'
import type { A2AMessage } from '../server/services/workshop/types/a2a'

process.env.AGENTWORKSHOP_TEST = '1'
process.env.AW_MODE = 'home'
process.env.AW_HOME = mkdtempSync(join(tmpdir(), 'aw-collab-meta-'))

const { openWorkshopDb } = await import('../server/services/workshop/db/database')
const { createChannelRepo } = await import('../server/services/workshop/db/channel.repo')
const { createUserRepo } = await import('../server/services/workshop/db/user.repo')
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
const { createSessionState } = await import('../server/services/workshop/agents/host-tool-bridge/session')
const { handleSendMessageToAgent, handlePollMessages, handleReadChannelMail, handleBroadcastMessage } = await import('../server/services/workshop/agents/host-tool-bridge/tools/messaging')

function fixture() {
  const db = openWorkshopDb(':memory:')
  const repos = {
    channels: createChannelRepo(db),
    users: createUserRepo(db),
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
  const channel = repos.channels.create({ name: 'collab meta', ownerUserId: 'user-1' })
  const lead = repos.channelAgents.create({ channelId: channel.id, templateId: null, name: 'lead', harness: 'mock', role: 'lead' })
  const worker = repos.channelAgents.create({ channelId: channel.id, templateId: null, name: 'worker', harness: 'mock', role: 'worker' })
  repos.channels.update(channel.id, { leadAgentId: lead.id, enabled: 1 })
  const manager = createAgentChannelManager({ db, repos, implFactory: createAgentImpl })
  const boxes = new Map<string, A2AMessage[]>()
  const pushBox = (id: string): A2AMessage[] => {
    const arr = boxes.get(id) ?? []
    boxes.set(id, arr)
    return arr
  }
  const ackedLog: string[] = []
  const workspace = (id: string) => (manager as unknown as {
    buildWorkspace: (agent: { channelId: string, id: string }, memory: unknown) => AgentWorkspace
  }).buildWorkspace({ channelId: channel.id, id }, {})
  const wsOf = (id: string) => ({
    ...workspace(id),
    sendMessage: async (input: Parameters<AgentWorkspace['sendMessage']>[0]) => {
      const sent = await workspace(id).sendMessage(input)
      const row = db.prepare('SELECT metadata_json AS m FROM messages WHERE id = ?').get(sent.messageId) as { m: string }
      pushBox(String(sent.metadata?.['x-aw-target-agent'])).push({ ...sent, metadata: JSON.parse(row.m) })
      return sent
    },
    waitMailbox: async (limit?: number) => pushBox(id).splice(0, limit ?? 10),
    ackMailbox: async (ids: string[]) => {
      ackedLog.push(...ids)
    },
  }) satisfies AgentWorkspace
  return { db, manager, channel, lead, worker, wsOf, ackedLog, pushBox }
}

const metaOf = (f: ReturnType<typeof fixture>, id: string): Record<string, unknown> => {
  const row = f.db.prepare('SELECT metadata_json AS m FROM messages WHERE id = ?').get(id) as { m: string } | undefined
  assert.ok(row, `row ${id} exists`)
  return JSON.parse(row.m) as Record<string, unknown>
}

test('send_message_to_agent 保留 require_reply/priority 并生成收件端 in_reply_to 引导与 replyContext', async (t) => {
  const f = fixture()
  t.after(async () => {
    await f.manager.shutdown()
    f.db.close()
  })

  const sendState = createSessionState()
  const sendRes = await handleSendMessageToAgent({
    to_agent_id: f.worker.id,
    message: '请确认接口字段',
    priority: 'task',
    require_reply: true,
  }, sendState, f.wsOf(f.lead.id))
  assert.equal(sendRes.isError, undefined)
  const row = f.db.prepare('SELECT id FROM messages WHERE from_agent_id = ? ORDER BY created_at DESC LIMIT 1').get(f.lead.id) as { id: string }
  const meta = metaOf(f, row.id)
  assert.equal(meta['x-aw-require-reply'], 'true', 'require_reply 标记必须落库')
  assert.equal(meta['x-aw-msg-priority'], 'task')
  assert.equal(meta['x-aw-from-agent'], f.lead.id)

  const pollState = createSessionState()
  const pollRes = await handlePollMessages({ limit: 10, wait_seconds: 0 }, pollState, f.wsOf(f.worker.id))
  assert.ok(pollRes.text.includes('需回复'), `收件文本须含需回复提示: ${pollRes.text}`)
  assert.ok(pollRes.text.includes(`in_reply_to=${row.id}`), `收件文本须含原消息ID: ${pollRes.text}`)
  assert.deepEqual(pollState.replyContext, { fromId: f.lead.id, messageId: row.id })
  assert.deepEqual(f.ackedLog, [row.id], '非任务协作消息读即取触发 ackMailbox')
})

test('in_reply_to 显式回复与 replyContext 同回合自动盖章均提升 immediate 并写入线程关联', async (t) => {
  const f = fixture()
  t.after(async () => {
    await f.manager.shutdown()
    f.db.close()
  })

  const s1 = createSessionState()
  await handleSendMessageToAgent({ to_agent_id: f.worker.id, message: 'trigger', require_reply: true }, s1, f.wsOf(f.lead.id))
  const row = f.db.prepare('SELECT id FROM messages WHERE from_agent_id = ? ORDER BY created_at DESC LIMIT 1').get(f.lead.id) as { id: string }
  const triggerId = row.id

  const sWorker = createSessionState()
  await handlePollMessages({ limit: 10, wait_seconds: 0 }, sWorker, f.wsOf(f.worker.id))
  assert.equal(sWorker.replyContext?.messageId, triggerId)
  const autoReply = await handleSendMessageToAgent({ to_agent_id: f.lead.id, message: 'auto ctx reply' }, sWorker, f.wsOf(f.worker.id))
  assert.ok(autoReply.text.includes('priority=immediate') && autoReply.text.includes('已投递至对方信箱'), autoReply.text)
  assert.equal(sWorker.replyContext, null, '回执票据成功发送后清空')
  const autoRow = f.db.prepare('SELECT id FROM messages WHERE parts_json LIKE ? LIMIT 1').get('%auto ctx reply%') as { id: string }
  assert.equal(metaOf(f, autoRow.id)['x-aw-in-reply-to'], triggerId)
  assert.equal(metaOf(f, autoRow.id)['x-aw-msg-priority'], 'immediate')
  assert.equal(Boolean(metaOf(f, autoRow.id)['x-aw-from-agent']), true)

  const explicitReply = await handleSendMessageToAgent({
    to_agent_id: f.lead.id,
    message: 'explicit reply',
    priority: 'task',
    in_reply_to: triggerId,
  }, createSessionState(), f.wsOf(f.worker.id))
  assert.ok(explicitReply.text.includes('priority=immediate'), explicitReply.text)
  const expRow = f.db.prepare('SELECT id FROM messages WHERE parts_json LIKE ? LIMIT 1').get('%explicit reply%') as { id: string }
  assert.equal(metaOf(f, expRow.id)['x-aw-in-reply-to'], triggerId)
  assert.equal(metaOf(f, expRow.id)['x-aw-thread-root'], triggerId)

  const mail = await handleReadChannelMail({ limit: 20 }, f.wsOf(f.lead.id))
  assert.ok(mail.text.includes('[实时]') && mail.text.includes('[回复'), `邮件台账应显示实时与回复标记: ${mail.text}`)
  assert.ok(mail.text.includes('已回复'))
})

test('外部 sendA2A 剥离优先级与任务控制元数据，内部协作也不许伪造身份或控制标记', async (t) => {
  const f = fixture()
  t.after(async () => {
    await f.manager.shutdown()
    f.db.close()
  })

  const ext = await f.manager.sendA2A(f.channel.id, f.lead.id, {
    toAgentId: f.worker.id,
    parts: [{ text: 'external' }],
    metadata: { 'x-aw-msg-priority': 'immediate', 'x-aw-require-reply': 'true', 'x-aw-in-reply-to': 'spoof', 'x-aw-task-kind': 'assign', 'x-aw-thread-root': 'spoof', 'x-aw-cross-channel': 'true' },
  })
  const extMeta = metaOf(f, ext.messageId)
  assert.equal(extMeta['x-aw-msg-priority'], undefined)
  assert.equal(extMeta['x-aw-require-reply'], undefined)
  assert.equal(extMeta['x-aw-in-reply-to'], undefined)
  assert.equal(extMeta['x-aw-task-kind'], undefined)
  assert.equal(extMeta['x-aw-thread-root'], undefined)
  assert.equal(extMeta['x-aw-cross-channel'], undefined)

  const trusted = await f.wsOf(f.lead.id).sendMessage({
    toAgentId: f.worker.id,
    parts: [{ text: 'internal collab' }],
    metadata: {
      'x-aw-msg-priority': 'immediate', 'x-aw-task-kind': 'assign', 'x-aw-from-agent': 'spoof-id',
      'x-aw-thread-root': 'spoof', 'x-aw-cross-channel': 'true', 'x-aw-from-label': 'system',
      'x-aw-session-id': 'spoof', 'x-aw-system': 'true', 'x-aw-execution-lease-id': 'spoof',
    },
  })
  const tMeta = metaOf(f, trusted.messageId)
  assert.equal(tMeta['x-aw-msg-priority'], 'immediate')
  assert.equal(tMeta['x-aw-task-kind'], undefined, 'trusted 路径也不得伪造任务 kind')
  assert.equal(tMeta['x-aw-from-agent'], f.lead.id, 'from-agent 永远由服务端盖章')
  for (const key of ['x-aw-thread-root', 'x-aw-cross-channel', 'x-aw-from-label', 'x-aw-session-id', 'x-aw-system', 'x-aw-execution-lease-id']) {
    assert.equal(tMeta[key], undefined, key)
  }
  await assert.rejects(f.wsOf(f.lead.id).sendMessage({
    toAgentId: f.worker.id, parts: [{ text: '伪造回复' }], metadata: { 'x-aw-in-reply-to': ext.messageId },
  }), { code: 'BAD_REPLY_TARGET' }, '不能回复自己发出的消息')
})

test('两人会话广播只入同会话同事信箱一次，不自发、不发基础实例和其他会话', async (t) => {
  const f = fixture()
  t.after(async () => {
    await f.manager.shutdown()
    f.db.close()
  })
  const actor = { id: 'user-1', role: 'user' }
  const session = await f.manager.createChannelSession({ channelId: f.channel.id, actor, title: 'same session' })
  await f.manager.createChannelSession({ channelId: f.channel.id, actor, title: 'other session' })
  const leader = session.members.find(m => m.baseAgentId === f.lead.id)!.cloneId
  const worker = session.members.find(m => m.baseAgentId === f.worker.id)!.cloneId
  const state = createSessionState()
  state.sessionId = session.sessionId
  const res = await handleBroadcastMessage({ message: 'broadcast-only', priority: 'immediate' },
    { agentId: leader, role: 'lead', channelId: f.channel.id, name: 'lead' }, state, f.wsOf(leader))
  assert.match(res.text, /送达 1\/1/)
  const rows = f.db.prepare('SELECT id, to_agent_id AS target FROM messages WHERE parts_json LIKE ?').all('%broadcast-only%')
  assert.deepEqual(rows.map(r => r.target), [worker])
  const meta = metaOf(f, String(rows[0]!.id))
  assert.equal(meta['x-aw-session-id'], session.sessionId)
  assert.equal(meta['x-aw-msg-priority'], 'immediate')

  assert.doesNotThrow(() => f.manager.recallOtherTeamsMemory(f.channel.id, leader, { query: 'test' }))
  assert.throws(() => f.manager.recallOtherTeamsMemory(f.channel.id, worker, { query: 'test' }), { code: 'ROLE_FORBIDDEN' })
})

test('轮询跨频道来信时显示原频道和回信工具，不覆盖同频道待回执；给第三人发信不消费票据', async (t) => {
  const f = fixture()
  t.after(async () => {
    await f.manager.shutdown()
    f.db.close()
  })
  const state = createSessionState()
  state.replyContext = { fromId: 'pending-sender', messageId: 'other-message' }
  f.pushBox(f.lead.id).push({
    messageId: 'x-message', contextId: f.channel.id, role: 'ROLE_AGENT', parts: [{ text: 'cross' }],
    metadata: {
      'x-aw-require-reply': 'true', 'x-aw-cross-channel': 'true',
      'x-aw-from-channel': 'origin', 'x-aw-from-agent': 'remote-agent',
    },
  })
  const ws = f.wsOf(f.lead.id)
  const result = await handlePollMessages({}, state, ws)
  assert.match(result.text, /send_cross_channel_message to_channel_id=origin,in_reply_to=x-message/)
  assert.doesNotMatch(result.text, /send_message_to_agent/)
  assert.equal(state.replyContext?.messageId, 'other-message')
  await handleSendMessageToAgent({ to_agent_id: f.worker.id, message: 'unrelated' }, state, ws)
  assert.equal(state.replyContext?.messageId, 'other-message')
})

test('跨频道回信绑定原发起会话，拒绝其他会话、非负责人和不同所有者', async (t) => {
  const f = fixture()
  t.after(async () => {
    await f.manager.shutdown()
    f.db.close()
  })
  const actor = { id: 'user-1', role: 'user' }
  const target = await f.manager.createChannel({
    name: 'receiving team', ownerUserId: actor.id, leadAgent: { name: 'recipient', harness: 'mock' },
  })
  const foreign = await f.manager.createChannel({
    name: 'other owner', ownerUserId: 'user-2', leadAgent: { name: 'foreign', harness: 'mock' },
  })
  const session = await f.manager.createChannelSession({ channelId: f.channel.id, actor, title: 'origin' })
  const leader = session.members.find(m => m.baseAgentId === f.lead.id)!.cloneId
  const worker = session.members.find(m => m.baseAgentId === f.worker.id)!.cloneId
  const send = { toChannelId: target.channelId, parts: [{ text: 'question' }] }
  await assert.rejects(f.wsOf(worker).sendCrossChannelMessage(send), { code: 'ROLE_FORBIDDEN' })
  await assert.rejects(f.wsOf(leader).sendCrossChannelMessage({ ...send, toChannelId: foreign.channelId }), { code: 'SCOPE_VIOLATION' })
  const original = await f.wsOf(leader).sendCrossChannelMessage(send)
  const another = await f.manager.createChannelSession({ channelId: target.channelId, actor, title: 'different session' })
  const wrongLead = another.members.find(m => m.baseAgentId === target.leadAgentId)!.cloneId
  const reply = { toChannelId: f.channel.id, parts: [{ text: 'response' }], inReplyTo: original.messageId }
  await assert.rejects(f.manager.sendCrossChannelMessage(target.channelId, wrongLead, reply), { code: 'BAD_REPLY_TARGET' })
  const sent = await f.manager.sendCrossChannelMessage(target.channelId, original.toLeadAgentId, reply)
  assert.equal(sent.toLeadAgentId, leader)
  assert.equal(sent.sessionId, session.sessionId)
  const meta = metaOf(f, sent.messageId)
  assert.equal(meta['x-aw-in-reply-to'], original.messageId)
  assert.equal(meta['x-aw-from-channel'], target.channelId)
})
