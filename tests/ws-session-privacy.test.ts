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
import { peerCanReceiveSession, peerSessionScopes, filterSnapshotBySessions, type WsPeer } from '../server/api/workshop/ws/shared'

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
