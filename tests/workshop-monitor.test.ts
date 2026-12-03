import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { AgentChannelManager } from '../server/services/workshop/runtime/manager'
import { monitorChannel } from '../server/services/workshop/runtime/monitor'

test('monitor summary describes an emitted interruption', (t) => {
  let emit!: Parameters<AgentChannelManager['subscribeChannelEvents']>[1]
  const manager: Pick<AgentChannelManager, 'subscribeChannelEvents' | 'subscribeTaskEvents' | 'subscribeAgentStatus'> = {
    subscribeChannelEvents(_channelId, listener) {
      emit = listener
      return () => {}
    },
    subscribeTaskEvents: () => () => {},
    subscribeAgentStatus: () => () => {},
  }
  const monitor = monitorChannel(manager as AgentChannelManager, 'channel-1')
  t.after(() => monitor.stop())

  emit({ kind: 'interrupted', interrupted: { messageId: 'reply-1', reason: 'USER_INTERRUPT' } }, {
    messageId: 'request-1', contextId: 'channel-1', role: 'ROLE_USER', parts: [],
    metadata: { 'x-aw-producing-agent': 'agent-1' },
  })

  assert.match(monitor.summary(), /agent\.event\s+agent-1 interrupted\(USER_INTERRUPT\)/)
})
