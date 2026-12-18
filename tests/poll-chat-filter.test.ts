/**
 * F-3(2026-11-02):人类群聊投递不得被 poll_messages 读即取。
 * R66-F1(2026-12-18):手工会话的人类 require-reply 追问同样不得被 poll 读即取。
 *
 * 人类需回执消息必须走消息回合(processMessage)收尾的 platformReply 才能回写时间线/群聊;
 * poll 的「读即取」认领后,文本只留在 Agent 会话里,用户永远收不到答复
 * (实测:15:15 群聊提问被 lead 的 poll 取走;R66 会话追问被 receipt 回合的 poll 取走,
 * 时间线缺 ROLE_AGENT 终态回复)。
 */
import { test } from 'node:test'
import assert from 'node:assert'

const { isHumanReplyRequest } = await import('../server/services/workshop/types/a2a')

test('F-3/R66-F1: 人类需回执消息识别(群聊投递 + 手工会话 require-reply)', () => {
  assert.equal(
    isHumanReplyRequest({ metadata: { 'x-aw-source-chat-message-id': 'cm-1', 'x-aw-from-label': '用户', 'x-aw-require-reply': 'true' } }),
    true,
    '人类群聊投递 → true',
  )
  assert.equal(
    isHumanReplyRequest({ metadata: { 'x-aw-source-chat-message-id': 'cm-1', 'x-aw-from-label': '用户' } }),
    true,
    '人类群聊投递(无 require-reply) → true',
  )
  assert.equal(
    isHumanReplyRequest({ metadata: { 'x-aw-require-reply': 'true', 'x-aw-from-label': 'R49 Demo Admin', 'x-aw-from-user-id': 'u-1', 'x-aw-session-id': 'cs-1' } }),
    true,
    '手工会话人类 require-reply 追问 → true(不得被 poll 读即取)',
  )
  assert.equal(
    isHumanReplyRequest({ metadata: { 'x-aw-source-chat-message-id': 'cm-1', 'x-aw-from-agent': 'ag-1' } }),
    false,
    'Agent 间消息即使带 source-chat 也不排除',
  )
  assert.equal(
    isHumanReplyRequest({ metadata: { 'x-aw-require-reply': 'true', 'x-aw-from-label': '平台', 'x-aw-from-agent': 'ag-1' } }),
    false,
    'Agent 发起的 require-reply 不算人类回执请求',
  )
  assert.equal(isHumanReplyRequest({ metadata: { 'x-aw-from-label': '用户' } }), false, '无 require-reply 且非群聊投递不排除')
  assert.equal(isHumanReplyRequest({ metadata: { 'x-aw-from-label': '平台', 'x-aw-msg-kind': 'tool-result' } }), false, '平台回执不排除')
  assert.equal(isHumanReplyRequest({}), false, '无 metadata 不排除')
})

test('F-3/R66-F1: poll 过滤后人类需回执消息仍留 pending,任务/协作消息照常可读', () => {
  const list = [
    { messageId: 'a', metadata: { 'x-aw-source-chat-message-id': 'cm-1', 'x-aw-from-label': '用户' } },
    { messageId: 'b', metadata: { 'x-aw-task-kind': 'assign' } },
    { messageId: 'c', metadata: { 'x-aw-from-agent': 'ag-2' } },
    { messageId: 'd', metadata: { 'x-aw-require-reply': 'true', 'x-aw-from-label': 'R49 Demo Admin' } },
  ]
  const kept = list.filter(m => !isHumanReplyRequest(m)).map(m => m.messageId)
  assert.deepEqual(kept, ['b', 'c'], '人类需回执消息(含会话追问)被留下')
})
