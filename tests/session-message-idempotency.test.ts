import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { isAbsolute, join } from 'node:path'
import { H3Event } from 'h3'
import type { A2AMessage } from '../server/services/workshop/types/a2a'

process.env.AGENTWORKSHOP_TEST = '1'
process.env.AW_MODE = 'home'

const { openWorkshopDb } = await import('../server/services/workshop/db/database')
const { createChannelRepo } = await import('../server/services/workshop/db/channel.repo')
const { createAgentRepo } = await import('../server/services/workshop/db/agent.repo')
const { createChannelAgentRepo } = await import('../server/services/workshop/db/channel-agent.repo')
const { createTaskRepo } = await import('../server/services/workshop/db/task.repo')
const { createMemoryRepo } = await import('../server/services/workshop/db/memory.repo')
const { createChannelEventRepo } = await import('../server/services/workshop/db/channel-event.repo')
const { createTeamRepo } = await import('../server/services/workshop/db/team.repo')
const { createTeamMemberRepo } = await import('../server/services/workshop/db/team-member.repo')
const { createMessageRepo } = await import('../server/services/workshop/db/message.repo')
const { createSubscriptionRepo } = await import('../server/services/workshop/db/subscription.repo')
const { createChannelSessionRepo } = await import('../server/services/workshop/db/channel-session.repo')
const { createAgentChannelManager } = await import('../server/services/workshop/runtime/manager')
const { createAgentImpl } = await import('../server/services/workshop/agents/factory')

function fixture() {
  const db = openWorkshopDb(':memory:')
  const channels = createChannelRepo(db)
  const agents = createAgentRepo(db)
  const channelAgents = createChannelAgentRepo(db)
  const tasks = createTaskRepo(db)
  const messages = createMessageRepo(db)
  const channel = channels.create({ name: 'session idempotency', ownerUserId: 'user-1' })
  const base = channelAgents.create({ channelId: channel.id, templateId: null, name: 'lead', harness: 'mock', role: 'lead' })
  const clone = channelAgents.create({ channelId: channel.id, templateId: null, name: 'lead·session·1', harness: 'mock', role: 'worker' })
  channels.update(channel.id, { leadAgentId: base.id })
  const session = createChannelSessionRepo(db).create({
    channelId: channel.id,
    title: 'idempotency session',
    memberMap: { [base.id]: clone.id },
    createdBy: 'user-1',
  })
  const manager = createAgentChannelManager({
    repos: {
      channels,
      agents,
      channelAgents,
      messages,
      subscriptions: createSubscriptionRepo(db),
      tasks,
      memories: createMemoryRepo(db),
      channelEvents: createChannelEventRepo(db),
      teams: createTeamRepo(db),
      teamMembers: createTeamMemberRepo(db),
    },
    implFactory: createAgentImpl,
    db,
  })
  return { db, manager, messages, channel, session, clone }
}

test('manager mailbox poll, ack, and runtime wiring honor recovery admission', async () => {
  const f = fixture()
  try {
    f.db.prepare(`INSERT INTO tasks (id, channel_id, assignee_id, title, state, root_queue_seq, close_reason, created_at, updated_at)
      VALUES (?, ?, ?, ?, 'WORKING', 1, '[LEGACY_EXECUTION_RECOVERY_REQUIRED]', '2026-01-01', '2026-01-01')`)
      .run('held-task', f.channel.id, f.clone.id, 'held-task')
    const add = (id: string, metadata: Record<string, unknown>) => f.messages.create({
      id, channelId: f.channel.id, taskId: 'held-task', toAgentId: f.clone.id, role: 'ROLE_USER', parts: [{ text: id }], metadata,
    })
    add('held-assignment', { 'x-aw-task-kind': 'assign' })
    add('ordinary-chat', { 'x-aw-from-label': 'user' })
    assert.deepEqual((await f.manager.pollMailbox(f.channel.id, f.clone.id, 1)).map(m => m.messageId), ['ordinary-chat'])
    f.manager.ackMailbox(f.channel.id, f.clone.id, ['held-assignment', 'ordinary-chat'])
    assert.deepEqual(Object.fromEntries(f.db.prepare('SELECT id, state FROM messages WHERE id IN (?, ?)').all('held-assignment', 'ordinary-chat')
      .map(row => [row.id, row.state])), { 'held-assignment': 'pending', 'ordinary-chat': 'consumed' })

    const manager = f.manager as unknown as { ensureAgentRuntime: (channelId: string, agentId: string) => { deps: { mailbox: import('../server/services/workshop/runtime/mailbox').Mailbox } } | undefined }
    const runtime = manager.ensureAgentRuntime(f.channel.id, f.clone.id)
    assert.ok(runtime)
    const mailbox = runtime.deps.mailbox
    add('runtime-chat', { 'x-aw-from-label': 'user' })
    assert.deepEqual((await mailbox.peek(1)).map(m => m.messageId), ['runtime-chat'])
    assert.equal(mailbox.claim('held-assignment'), null)
    assert.equal(f.db.prepare('SELECT state FROM messages WHERE id = ?').get('held-assignment')?.state, 'pending')
    const chatToken = mailbox.claim('runtime-chat')
    assert.ok(chatToken)
    assert.equal(mailbox.markConsumed('runtime-chat', chatToken), true)
  }
  finally {
    await f.manager.shutdown()
    f.db.close()
  }
})

test('session attachments resolve for the uploader only and paths exist only in the harness request', async () => {
  const privateData = mkdtempSync(join(tmpdir(), 'aw-chat-files-'))
  const previousDataDir = process.env.AW_DATA_DIR
  process.env.AW_DATA_DIR = privateData
  const f = fixture()
  try {
    const { storeSessionAttachment } = await import('../server/services/workshop/sessions/chat-attachments')
    const scope = { channelId: f.channel.id, sessionId: f.session.id, userId: 'user-1' }
    const uploaded = await storeSessionAttachment(scope, new File(['fixture'], '../sample.txt', { type: 'text/plain' }))
    assert.match(uploaded.id, /^[a-f\d-]{36}$/)
    assert.deepEqual(uploaded, { id: uploaded.id, name: 'sample.txt', size: 7, mimeType: 'text/plain' })
    const input = {
      channelId: scope.channelId, sessionId: scope.sessionId, actor: { id: scope.userId, role: 'user' },
      text: '', attachmentIds: [uploaded.id], clientMessageId: 'attachment-test',
    }
    const otherSession = createChannelSessionRepo(f.db).create({ channelId: f.channel.id, title: 'Other', memberMap: {}, createdBy: 'user-1' })
    await assert.rejects(f.manager.sendSessionMessage({ ...input, actor: { id: 'admin-2', role: 'admin' } }), { code: 'ATTACHMENT_UNAVAILABLE' })
    await assert.rejects(f.manager.sendSessionMessage({ ...input, sessionId: otherSession.id }), { code: 'ATTACHMENT_UNAVAILABLE' })
    await assert.rejects(f.manager.sendSessionMessage({ ...input, attachmentIds: ['../workshop.sqlite'] }), { code: 'BAD_REQUEST' })

    const first = await f.manager.sendSessionMessage(input)
    const retry = await f.manager.sendSessionMessage(input)
    assert.equal(first.messageId, retry.messageId)
    const secondFile = await storeSessionAttachment(scope, new File(['second'], 'second.txt'))
    await assert.rejects(f.manager.sendSessionMessage({ ...input, attachmentIds: [secondFile.id] }), { code: 'SESSION_MESSAGE_IDEMPOTENCY_CONFLICT' })
    const timeline = f.manager.listSessionMessages(scope.channelId, scope.sessionId, { limit: 20 })
    const saved = timeline.find(row => row.id === first.messageId)!
    assert.equal(saved.sessionId, scope.sessionId)
    assert.ok(!JSON.stringify(saved).includes(privateData))

    const manager = f.manager as unknown as { ensureAgentRuntime: (channelId: string, agentId: string) => {
      toRequest: (msg: A2AMessage, memory: undefined, session: { id: string, block: string }) => import('../server/services/workshop/agents/agent-interface').AgentRunRequest
    } }
    const runtime = manager.ensureAgentRuntime(scope.channelId, f.clone.id)
    const msg = { messageId: saved.id, contextId: saved.channelId, role: 'ROLE_USER' as const, parts: saved.parts, metadata: saved.metadata }
    const request = runtime.toRequest(msg, undefined, { id: scope.sessionId, block: '' })
    const part = request.message.parts.at(-1)
    assert.ok(part && 'text' in part)
    const attachmentBlock = JSON.parse(part.text.slice(part.text.lastIndexOf('\n') + 1))
    const [{ path }] = attachmentBlock
    assert.ok(isAbsolute(path))
    assert.equal(readFileSync(path, 'utf8'), 'fixture')
    assert.ok(!path.includes(uploaded.name))
    assert.deepEqual(runtime.toRequest(msg, undefined, { id: otherSession.id, block: '' }).message.parts, msg.parts)
    assert.deepEqual(runtime.toRequest({ ...msg, role: 'ROLE_AGENT' }, undefined, { id: scope.sessionId, block: '' }).message.parts, msg.parts)
  }
  finally {
    await f.manager.shutdown()
    f.db.close()
    if (previousDataDir === undefined) delete process.env.AW_DATA_DIR
    else process.env.AW_DATA_DIR = previousDataDir
    rmSync(privateData, { recursive: true, force: true })
  }
})

test('attachment upload parses one file and bounds streamed bodies before parsing', async () => {
  const { readSessionAttachmentFile } = await import('../server/services/workshop/sessions/chat-attachments')
  const url = 'http://localhost/attachments'
  const multipart = (body: FormData) => new H3Event(new Request(url, { method: 'POST', body }))
  const form = new FormData()
  form.append('file', new File(['example'], 'notes.txt', { type: 'text/plain' }))
  assert.equal(await (await readSessionAttachmentFile(multipart(form))).text(), 'example')
  form.append('file', new File(['second'], 'second.txt'))
  await assert.rejects(readSessionAttachmentFile(multipart(form)), { code: 'BAD_REQUEST' })

  const tooLarge = new FormData()
  tooLarge.append('file', new File([new Uint8Array(10 * 1024 * 1024 + 1)], 'large.txt'))
  await assert.rejects(readSessionAttachmentFile(multipart(tooLarge)), { code: 'ATTACHMENT_TOO_LARGE' })
  const oversizedStream = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new Uint8Array(10 * 1024 * 1024 + 64 * 1024 + 1))
      controller.close()
    },
  })
  const streamed = new H3Event(new Request(url, {
    method: 'POST', body: oversizedStream, duplex: 'half',
    headers: { 'content-type': 'multipart/form-data; boundary=limit' },
  } as RequestInit & { duplex: 'half' }))
  await assert.rejects(readSessionAttachmentFile(streamed), { status: 413, code: 'ATTACHMENT_TOO_LARGE' })

  const declaredOversize = new H3Event(new Request(url, {
    method: 'POST',
    headers: { 'content-type': 'multipart/form-data; boundary=limit', 'content-length': '11000000' },
  }))
  await assert.rejects(readSessionAttachmentFile(declaredOversize), { status: 413, code: 'ATTACHMENT_TOO_LARGE' })
})

test('attachment route rejects unauthenticated requests before processing the upload', async () => {
  const { registerHooks } = await import('node:module')
  const hook = registerHooks({
    resolve(specifier, context, nextResolve) {
      if (specifier === '#imports') {
        return { url: 'data:text/javascript,export const useRuntimeConfig = () => ({ public: {} })', shortCircuit: true }
      }
      return nextResolve(specifier, context)
    },
  })
  try {
    const { default: upload } = await import('../server/api/workshop/channels/[id]/sessions/[sid]/attachments.post')
    const event = new H3Event(new Request('http://localhost/attachments', { method: 'POST', body: 'not multipart' }))
    const result = await upload(event)
    assert.equal(event.res.status, 401)
    assert.equal(result.code, 'USER_UNAUTHORIZED')
  }
  finally {
    hook.deregister()
  }
})

test('session endpoint forwards clientMessageId instead of dropping it', () => {
  const source = readFileSync('server/api/workshop/channels/[id]/sessions/[sid]/messages.post.ts', 'utf8')
  assert.match(source, /clientMessageId:\s*body\.clientMessageId/)
})

test('concurrent identical session clientMessageId requests share one atomic message', async () => {
  const f = fixture()
  try {
    const input = {
      channelId: f.channel.id,
      sessionId: f.session.id,
      actor: { id: 'user-1', role: 'user' },
      text: '并发请求应只入队一次',
      clientMessageId: 'session-concurrent-same-1',
    }
    const results = await Promise.all(Array.from({ length: 8 }, () => f.manager.sendSessionMessage(input as never)))
    assert.equal(new Set(results.map(result => result.messageId)).size, 1, '相同 payload 并发请求必须共享同一 messageId')
    assert.equal(new Set(results.map(result => result.toAgentId)).size, 1)
    const rows = f.messages.listRecentByChannel(f.channel.id, 50)
      .filter(row => row.sessionId === f.session.id && row.actorUserId === input.actor.id && row.clientMessageId === input.clientMessageId)
    assert.equal(rows.length, 1, '原子唯一键必须只留下一个 mailbox 行')
  }
  finally {
    await f.manager.shutdown()
    f.db.close()
  }
})

test('concurrent different session payloads deterministically reject the loser with conflict', async () => {
  const f = fixture()
  try {
    const base = {
      channelId: f.channel.id,
      sessionId: f.session.id,
      actor: { id: 'user-1', role: 'user' },
      clientMessageId: 'session-concurrent-conflict-1',
    }
    const results = await Promise.allSettled([
      f.manager.sendSessionMessage({ ...base, text: 'payload-A' } as never),
      f.manager.sendSessionMessage({ ...base, text: 'payload-B' } as never),
    ])
    assert.equal(results.filter(result => result.status === 'fulfilled').length, 1)
    const rejected = results.find(result => result.status === 'rejected')
    assert.ok(rejected && rejected.status === 'rejected')
    assert.equal((rejected.reason as { code?: string }).code, 'SESSION_MESSAGE_IDEMPOTENCY_CONFLICT')
    const rows = f.messages.listRecentByChannel(f.channel.id, 50)
      .filter(row => row.sessionId === f.session.id && row.actorUserId === base.actor.id && row.clientMessageId === base.clientMessageId)
    assert.equal(rows.length, 1, '冲突并发不得产生第二条消息')
  }
  finally {
    await f.manager.shutdown()
    f.db.close()
  }
})

test('human session message is ROLE_USER (recordDialog gate); agent immediate stays ROLE_AGENT', async () => {
  const f = fixture()
  try {
    // 人类会话消息：actor 盖章 + 无 agent 身份 → 必须是 ROLE_USER，
    // 否则回合落定的 recordDialog（只认 ROLE_USER）永不触发——
    // 实机曾因此整条"人类↔Agent 对话沉淀"在会话路径静默失效。
    await f.manager.sendSessionMessage({
      channelId: f.channel.id,
      sessionId: f.session.id,
      actor: { id: 'user-1', role: 'user' },
      text: '记住暗号 dialog-role-probe',
    } as never)
    const human = f.messages.listRecentByChannel(f.channel.id, 20)
      .filter(row => row.sessionId === f.session.id && row.actorUserId === 'user-1')
    assert.ok(human.length >= 1, '会话消息必须落 mailbox')
    assert.equal(human[0]!.role, 'ROLE_USER', `人工会话消息必须是 ROLE_USER,实际 ${human[0]!.role}`)

    // agent 直发（fromAgentId）保持 ROLE_AGENT：peer 语义不受影响
    f.manager.sendImmediateMessage({
      channelId: f.channel.id,
      fromAgentId: f.clone.id,
      toAgentId: f.clone.id,
      parts: [{ text: 'peer probe' }],
      requireReply: false,
    })
    const peer = f.messages.listRecentByChannel(f.channel.id, 20)
      .filter(row => row.sessionId !== f.session.id && row.role === 'ROLE_AGENT')
    assert.ok(peer.length >= 1, 'agent 直发消息必须落 mailbox')
    assert.equal(peer[0]!.role, 'ROLE_AGENT', 'agent 直发必须保持 ROLE_AGENT')
  }
  finally {
    await f.manager.shutdown()
    f.db.close()
  }
})
