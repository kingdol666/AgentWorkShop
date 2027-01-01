import assert from 'node:assert/strict'
import test from 'node:test'
import { guardNativeTool } from '../server/services/workshop/agents/aw-pi-agent/kernel/session'
import { runWithExecutionScope, type ExecutionScope } from '../server/services/workshop/agents/execution-scope'

function turn(taskId?: string) {
  const controller = new AbortController()
  const scope: ExecutionScope = {
    taskId, agentId: 'lead', channelId: 'ch', signal: controller.signal,
    assertActive: () => controller.signal.throwIfAborted(),
  }
  return { scope, revoke: () => controller.abort(new Error('stale lease')) }
}

for (const name of ['write', 'edit', 'bash', 'powershell', 'read']) {
  test(`aw-pi ${name} cannot outlive a failed root or borrow the next turn`, async (t) => {
    const old = turn('parent')
    const fresh = turn('other')
    const execute = t.mock.fn(async () => 'ok')
    const tool = guardNativeTool({ name, execute }, { authorizeToolCall: async () => undefined })
    const pending = Promise.withResolvers<undefined>()
    const late = runWithExecutionScope(old.scope, async () => {
      await pending.promise
      return tool.execute()
    })
    old.revoke()
    await runWithExecutionScope(fresh.scope, async () => {
      pending.resolve(undefined)
      await assert.rejects(late, /stale lease/)
      assert.equal(execute.mock.callCount(), 0)
      assert.equal(await tool.execute(), 'ok')
    })
    await assert.rejects(tool.execute(), /缺少执行回合/)
    assert.equal(execute.mock.callCount(), 1)
  })
}

test('aw-pi checks the lease again after permission checks and allows an active ordinary chat', async (t) => {
  const root = turn('parent')
  const execute = t.mock.fn(async () => 'ok')
  const tool = guardNativeTool({ name: 'write', execute }, {
    authorizeToolCall: async () => {
      root.revoke()
      return undefined
    },
  })
  await assert.rejects(runWithExecutionScope(root.scope, () => tool.execute()), /stale lease/)
  assert.equal(execute.mock.callCount(), 0)
  assert.equal(await runWithExecutionScope(turn().scope, () => tool.execute()), 'ok')
})
