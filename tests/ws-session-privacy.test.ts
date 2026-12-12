/**
 * WS 会话隐私（plan §7.4 / O22-O30）：传输层必须按 peer 可读 session 过滤，
 * 不能只靠前端 selectedSessionId 过滤。
 *
 * 直接验证两个纯函数：
 *  - peerCanReceiveSession：私有会话帧只发给有授权的 peer；Channel 级帧（无 sessionId）恒可发；
 *  - filterSnapshotBySessions：成员快照裁剪掉其它会话的 agents/tasks/queue/messages，
 *    并移除混合了其它会话的 Channel rootQueue。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import { peerCanReceiveSession, peerSessionScopes, filterSnapshotBySessions, type ChannelStream, type WsPeer } from '../server/api/workshop/ws/shared'
import { redactScheduleHitlPayload, type AepEnvelope } from '../shared/workshop-protocol'
import type { AgentChannelManager } from '../server/services/workshop/runtime/manager'
import { createChannelRepo } from '../server/services/workshop/db/channel.repo'
import { createChannelMemberRepo } from '../server/services/workshop/db/channel-member.repo'
import { openWorkshopDb } from '../server/services/workshop/db/database'

function peer(): WsPeer {
  return { send() {}, close() {} }
}

test('WS-P1 私有会话帧只发给有授权的 peer；Channel 级帧恒可发', () => {
  const a = peer()
  const b = peer()
  const unknown = peer()
  peerSessionScopes.set(a, { channelId: 'ch-1', all: true, sessions: new Set() })
  peerSessionScopes.set(b, { channelId: 'ch-1', all: false, sessions: new Set(['s1']) })

  assert.equal(peerCanReceiveSession(a, 'ch-1', 's2'), true, 'owner/admin 可看全部会话')
  assert.equal(peerCanReceiveSession(b, 'ch-1', 's1'), true)
  assert.equal(peerCanReceiveSession(b, 'ch-1', 's2'), false, '普通成员不得接收未授权会话帧')
  assert.equal(peerCanReceiveSession(b, 'ch-1', null), true, 'Channel 级帧（无 sessionId）恒可发')
  assert.equal(peerCanReceiveSession(b, 'ch-other', 's1'), false, '不同 channel 的 scope 不生效')
  assert.equal(peerCanReceiveSession(unknown, 'ch-1', 's1'), false, '未知 peer 不得接收会话帧')
})

test('WS-P2 成员快照按可读 session 裁剪（agents/tasks/queue/messages + rootQueue）', () => {
  const snapshot = {
    channelId: 'ch-1',
    agents: [
      { agentId: 'a1', sessionId: 's1' },
      { agentId: 'a2', sessionId: 's2' },
      { agentId: 'base', sessionId: null },
    ],
    tasks: [
      { id: 't1', sessionId: 's1' },
      { id: 't2', sessionId: 's2' },
      { id: 'legacy' },
    ],
    queue: [
      { agentId: 'a1', sessionId: 's1' },
      { agentId: 'a2', sessionId: 's2' },
    ],
    messages: [
      { id: 'm1', metadata: { 'x-aw-session-id': 's1' } },
      { id: 'm2', metadata: { 'x-aw-session-id': 's2' } },
      { id: 'm3', metadata: {} },
    ],
    rootQueue: { activeRootId: 't2' },
  }
  const filtered = filterSnapshotBySessions(snapshot as unknown as Record<string, unknown>, new Set(['s1'])) as Record<string, unknown>
  assert.deepEqual((filtered.agents as Array<{ agentId: string }>).map(a => a.agentId), ['a1', 'base'], '其它会话的 agent 不得进入快照')
  assert.deepEqual((filtered.tasks as Array<{ id: string }>).map(t => t.id), ['t1', 'legacy'], '其它会话的任务不得进入快照')
  assert.deepEqual((filtered.queue as Array<{ agentId: string }>).map(q => q.agentId), ['a1'])
  assert.deepEqual((filtered.messages as Array<{ id: string }>).map(m => m.id), ['m1', 'm3'])
  assert.equal(filtered.rootQueue, undefined, 'Channel rootQueue 混合其它会话，成员视图必须移除')
})

test('only the current owner receives targeted schedule requests; channel audit and settlements still fan out', async (t) => {
  // Nitro provides this alias in production; no server is booted by the test.
  const hooks = registerHooks({
    resolve(specifier, context, nextResolve) {
      if (specifier === '#imports') {
        return { url: 'data:text/javascript,export const useRuntimeConfig = () => ({ public: {} })', shortCircuit: true }
      }
      return nextResolve(specifier, context)
    },
  })
  t.after(() => hooks.deregister())
  const { bindHitlSubscription } = await import('../server/api/workshop/ws/subscriptions')
  const { userRepository } = await import('../server/repositories/user.repository')
  const { configureHitlRuntime, getHitlRegistry, SCHEDULE_HITL_POLICY } = await import('../server/services/workshop/agents/hitl-registry')
  const { bindUserPeer, unbindUserPeer } = await import('../server/services/workshop/runtime/user-notification-hub')
  const { createHitlRequestRepo } = await import('../server/services/workshop/db/hitl-request.repo')
  const { createChannelEventRepo } = await import('../server/services/workshop/db/channel-event.repo')
  const { createNotificationRepo } = await import('../server/services/workshop/db/notification.repo')
  const { ManagerNotifications } = await import('../server/services/workshop/runtime/manager/notifications')
  const db = openWorkshopDb(':memory:')
  const channels = createChannelRepo(db)
  const members = createChannelMemberRepo(db)
  const { id: channelId } = channels.create({ name: 'schedule approvals', ownerUserId: 'old-owner', approvalPolicy: 'any_member' })
  for (const userId of ['old-owner', 'new-owner', 'member']) {
    members.upsert({ channelId, userId, role: 'member', status: 'active' })
  }
  t.mock.method(userRepository, 'listIdsByRole', () => ['admin'])
  const notifications = createNotificationRepo(db)
  const manager = {
    deps: { repos: { channels } },
    groupChat: { members, hitl: createHitlRequestRepo(db) },
    notificationRepo: notifications,
    notifyUser: ManagerNotifications.prototype.notifyUser,
    listChannelsVisibleTo: () => channels.list(),
    sessionIdOfAgent: () => null,
  } as unknown as AgentChannelManager
  configureHitlRuntime(() => manager)
  t.after(() => configureHitlRuntime(null))
  const deliveries = new Map<string, AepEnvelope[]>()
  const peers = new Set<WsPeer>()
  for (const userId of ['old-owner', 'new-owner', 'member', 'admin']) {
    const frames: AepEnvelope[] = []
    deliveries.set(userId, frames)
    const socket: WsPeer = { send: frame => frames.push(JSON.parse(String(frame))), close() {} }
    bindUserPeer(socket, userId)
    if (userId !== 'admin') peers.add(socket)
    t.after(() => unbindUserPeer(socket))
  }
  const stream: ChannelStream = {
    channelId, seq: 0, ring: [], ringBytes: 0, peers, unsubs: [], hitlUnsub: null,
    busRef: null, dbBuffer: [], dbFlushTimer: null,
  }
  const registry = getHitlRegistry()
  const kind = 'dcw-approval'
  t.after(() => {
    stream.hitlUnsub?.()
    if (stream.dbFlushTimer) clearTimeout(stream.dbFlushTimer)
    for (const id of ['schedule', 'legacy-schedule', 'unowned-schedule', 'ordinary']) registry.resolve(kind, id, 'cancelled')
    db.close()
  })
  bindHitlSubscription(manager, stream)
  channels.update(channelId, { ownerUserId: 'new-owner' })

  const request = (id: string, title: string, policyOverride?: typeof SCHEDULE_HITL_POLICY, detail = 'Schedule executable detail') => registry.register({
    id, kind, channelId, agentId: 'ag-1', title, detail, policyOverride,
  })
  const targeted = (type: string, id: string) => [...deliveries].filter(([, frames]) => frames.some(frame =>
    frame.seq === 0 && frame.type === type && (frame.payload as { id: string }).id === id,
  )).map(([userId]) => userId)

  request('schedule', 'Schedule approval', SCHEDULE_HITL_POLICY)
  assert.deepEqual(targeted('hitl.request', 'schedule'), ['new-owner'])
  registry.resolve(kind, 'schedule', 'answered')
  assert.deepEqual(targeted('hitl.resolved', 'schedule'), ['old-owner', 'new-owner', 'member', 'admin'])
  const audit = [[1, 'hitl.request'], [2, 'hitl.resolved']]
  assert.deepEqual(stream.ring.map(({ e }) => [e.seq, e.type]), audit)
  assert.deepEqual(stream.dbBuffer.map(e => [e.seq, e.type]), audit)
  assert.deepEqual(deliveries.get('member')!.filter(e => e.seq > 0).map(e => [e.seq, e.type]), audit)
  const memberRequest = deliveries.get('member')!.find(e => e.seq === 1)!
  assert.equal((memberRequest.payload as { detail?: unknown }).detail, undefined, 'member live audit must omit executable detail')
  assert.equal((memberRequest.payload as { payload?: unknown }).payload, undefined, 'member live audit must omit executable definition')
  const storedRequest = stream.dbBuffer.find(e => e.seq === 1)!
  assert.equal((storedRequest.payload as { detail?: unknown }).detail, undefined, 'durable live buffer must omit executable detail')
  assert.equal((storedRequest.payload as { payload?: unknown }).payload, undefined, 'durable live buffer must omit executable definition')
  assert.equal((deliveries.get('new-owner')!.find(e => e.seq === 0 && e.type === 'hitl.request')!.payload as { detail: string }).detail, 'Schedule executable detail', 'owner delivery retains full detail')
  assert.equal(manager.groupChat.hitl.find(kind, 'schedule')?.detail, 'Schedule executable detail', 'owner REST source retains full detail')
  const eventRepo = createChannelEventRepo(db)
  eventRepo.insert(channelId, { seq: 99, type: 'hitl.request', at: new Date().toISOString(), agentId: 'ag-1', taskId: null,
    payload: { kind, id: 'replay-schedule', title: 'Schedule approval', policy: SCHEDULE_HITL_POLICY, detail: 'replay-secret', payload: { title: 'execute this' } } })
  const replay = eventRepo.listRecent(channelId, 1)[0]!
  const replayPayload = redactScheduleHitlPayload(kind, replay.payload) as { detail?: unknown, payload?: unknown }
  assert.equal(replayPayload.detail, undefined, 'durable member replay projection must omit detail')
  assert.equal(replayPayload.payload, undefined, 'durable member replay projection must omit executable definition')

  request('legacy-schedule', '定时任务删除审批')
  assert.deepEqual(targeted('hitl.request', 'legacy-schedule'), ['new-owner'])
  for (const userId of deliveries.keys()) {
    const ids = notifications.listRecent(userId).filter(row => row.type === 'hitl_request').map(row => row.hitlId)
    assert.deepEqual(ids.sort(), userId === 'new-owner' ? ['legacy-schedule', 'schedule'] : [])
  }
  request('ordinary', 'Ordinary approval')
  assert.deepEqual(targeted('hitl.request', 'ordinary'), ['old-owner', 'new-owner', 'member', 'admin'])
  channels.update(channelId, { ownerUserId: null })
  request('unowned-schedule', 'Schedule approval', SCHEDULE_HITL_POLICY)
  assert.deepEqual(targeted('hitl.request', 'unowned-schedule'), [])
})

test('user-targeted approvals and decisions honor platform session scope', async (t) => {
  const hooks = registerHooks({
    resolve(specifier, context, nextResolve) {
      if (specifier === '#imports') {
        return { url: 'data:text/javascript,export const useRuntimeConfig = () => ({ public: {} })', shortCircuit: true }
      }
      return nextResolve(specifier, context)
    },
  })
  t.after(() => hooks.deregister())
  const { bindHitlSubscription } = await import('../server/api/workshop/ws/subscriptions')
  const { userRepository } = await import('../server/repositories/user.repository')
  const { configureHitlRuntime, getHitlRegistry } = await import('../server/services/workshop/agents/hitl-registry')
  const { assertCanDecideHitlChannel } = await import('../server/services/workshop/agents/hitl-decision')
  const { bindUserPeer, unbindUserPeer } = await import('../server/services/workshop/runtime/user-notification-hub')
  const { createHitlRequestRepo } = await import('../server/services/workshop/db/hitl-request.repo')
  const { createNotificationRepo } = await import('../server/services/workshop/db/notification.repo')
  const { ManagerNotifications } = await import('../server/services/workshop/runtime/manager/notifications')
  const db = openWorkshopDb(':memory:')
  const channels = createChannelRepo(db)
  const members = createChannelMemberRepo(db)
  const { id: channelId } = channels.create({ name: 'session scoped approvals', ownerUserId: 'owner', approvalPolicy: 'any_member' })
  for (const userId of ['owner', 's-member', 'member', 'admin']) {
    members.upsert({ channelId, userId, role: 'member', status: 'active' })
  }
  t.mock.method(userRepository, 'listIdsByRole', () => ['admin'])
  const notifications = createNotificationRepo(db)
  // 'sess-1' 的会话成员是 owner 与 s-member；member 只是频道成员，无会话读权。
  const manager = {
    deps: { repos: { channels } },
    groupChat: { members, hitl: createHitlRequestRepo(db) },
    notificationRepo: notifications,
    notifyUser: ManagerNotifications.prototype.notifyUser,
    listChannelsVisibleTo: () => channels.list(),
    requireChannelMember: (id: string, actor: { id: string }) => {
      if (!members.findOne(id, actor.id)) throw new Error('不是该 Channel 的群成员')
      return { ownerUserId: 'owner' }
    },
    requireCanApprove: () => {},
    sessionIdOfAgent: (_channelId: string, agentId: string) => (agentId === 'ag-1' ? 'sess-1' : null),
    requireSessionRead: (_channelId: string, _sessionId: string, actor: { id: string, role?: string }) => {
      if (actor.id === 'owner' || actor.id === 's-member' || actor.id === 'admin') return {}
      throw Object.assign(new Error('无权读取该会话'), { status: 403, code: 'SESSION_FORBIDDEN' })
    },
  } as unknown as AgentChannelManager
  configureHitlRuntime(() => manager)
  t.after(() => configureHitlRuntime(null))

  const deliveries = new Map<string, AepEnvelope[]>()
  const peers = new Set<WsPeer>()
  for (const userId of ['owner', 's-member', 'member', 'admin']) {
    const frames: AepEnvelope[] = []
    deliveries.set(userId, frames)
    const socket: WsPeer = { send: frame => frames.push(JSON.parse(String(frame))), close() {} }
    bindUserPeer(socket, userId)
    if (userId !== 'admin') peers.add(socket)
    t.after(() => unbindUserPeer(socket))
  }
  const stream: ChannelStream = {
    channelId, seq: 0, ring: [], ringBytes: 0, peers, unsubs: [], hitlUnsub: null,
    busRef: null, dbBuffer: [], dbFlushTimer: null,
  }
  const registry = getHitlRegistry()
  t.after(() => {
    stream.hitlUnsub?.()
    if (stream.dbFlushTimer) clearTimeout(stream.dbFlushTimer)
    registry.resolve('dcw-approval', 'scoped', 'cancelled')
    db.close()
  })
  bindHitlSubscription(manager, stream)

  registry.register({ id: 'scoped', kind: 'dcw-approval', channelId, agentId: 'ag-1', title: 'Scoped approval', detail: 'scoped detail' })
  const targeted = (type: string, id: string) => [...deliveries].filter(([, frames]) => frames.some(frame =>
    frame.seq === 0 && frame.type === type && (frame.payload as { id: string }).id === id,
  )).map(([userId]) => userId)
  assert.deepEqual(
    targeted('hitl.request', 'scoped').sort(),
    ['admin', 'owner', 's-member'],
    '普通频道成员不得收到他人私有会话的定向审批',
  )
  registry.resolve('dcw-approval', 'scoped', 'cancelled')
  assert.deepEqual(
    targeted('hitl.resolved', 'scoped').sort(),
    ['admin', 'owner', 's-member'],
    '落定帧与请求帧同一会话范围',
  )

  const acting = (id: string, role = 'user') => ({ id, role })
  // 频道层资格不受影响：无会话归属时 any_member 全员可裁决
  assert.doesNotThrow(() => assertCanDecideHitlChannel(channelId, acting('member')))
  assert.throws(() => assertCanDecideHitlChannel(channelId, acting('member'), { platformSessionId: 'sess-1' }),
    (err: { code?: string }) => err.code === 'SESSION_FORBIDDEN', '无会话读权不得裁决 session-scoped 待办')
  assert.doesNotThrow(() => assertCanDecideHitlChannel(channelId, acting('s-member'), { platformSessionId: 'sess-1' }))
  assert.doesNotThrow(() => assertCanDecideHitlChannel(channelId, acting('admin', 'admin'), { platformSessionId: 'sess-1' }))
})
