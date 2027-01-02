import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { getAgentNodeBindingRepo } from '../server/services/workshop/agents/node-bindings.repo'
import { applyDelegation, planDelegation, revokeDelegation } from '../server/services/workshop/agents/node-delegation'
import { runWithExecutionScope, type ExecutionScope } from '../server/services/workshop/agents/execution-scope'
import { handleGrantNodes, handleRevokeNodes } from '../server/services/workshop/agents/host-tool-bridge/tools/team-delegation'
import { handleDispatchTask } from '../server/services/workshop/agents/host-tool-bridge/tools/tasks'
import type { AgentWorkspace } from '../server/services/workshop/agents/agent-interface'

const tag = randomUUID().slice(0, 8)
const leadId = `nbtest-lead-${tag}`
const workerId = `nbtest-worker-${tag}`
const otherId = `nbtest-other-${tag}`

const members = [
  { id: leadId, role: 'lead' as const, enabled: 1 },
  { id: workerId, role: 'worker' as const, enabled: 1 },
  { id: otherId, role: 'worker' as const, enabled: 1 },
]

function cleanup(): void {
  const repo = getAgentNodeBindingRepo()
  repo.removeAgent(leadId)
  repo.removeAgent(workerId)
  repo.removeAgent(otherId)
}

test('delegation fails closed when node is outside the lead binding surface', () => {
  assert.throws(
    () => planDelegation({ leaderAgentId: leadId, channelId: 'c1', targetAgentId: workerId, nodeIds: ['node-ghost'], members }),
    (err: unknown) => (err as { code?: string }).code === 'DELEGATION_NOT_OWNED',
  )
})

test('delegation refused for non-lead caller and for lead-to-self', () => {
  assert.throws(
    () => planDelegation({ leaderAgentId: workerId, channelId: 'c1', targetAgentId: otherId, nodeIds: ['n1'], members }),
    (err: unknown) => (err as { code?: string }).code === 'DELEGATION_NOT_LEAD',
  )
  assert.throws(
    () => planDelegation({ leaderAgentId: leadId, channelId: 'c1', targetAgentId: leadId, nodeIds: ['n1'], members }),
    (err: unknown) => (err as { code?: string }).code === 'VALIDATION_ERROR',
  )
})

// 2027-01-02 实机缺陷：会话 Lead 克隆频道 role 仍是 worker，team_grant_nodes 三次全被 DELEGATION_NOT_LEAD 拒绝。
test('session lead clone delegates within its own session only; worker clones and cross-session targets are refused', () => {
  cleanup()
  const repo = getAgentNodeBindingRepo()
  const sessionA = 'sess-a', sessionB = 'sess-b'
  const leadClone = `nbtest-leadclone-${tag}`, workerClone = `nbtest-workerclone-${tag}`, otherLeadClone = `nbtest-leadclone2-${tag}`, otherWorkerClone = `nbtest-workerclone2-${tag}`
  const sessionMembers = [
    ...members,
    { id: leadClone, role: 'worker' as const, sessionRole: 'lead' as const, sessionId: sessionA, enabled: 1 },
    { id: workerClone, role: 'worker' as const, sessionRole: 'worker' as const, sessionId: sessionA, enabled: 1 },
    { id: otherLeadClone, role: 'worker' as const, sessionRole: 'lead' as const, sessionId: sessionB, enabled: 1 },
    { id: otherWorkerClone, role: 'worker' as const, sessionRole: 'worker' as const, sessionId: sessionB, enabled: 1 },
  ]
  const cloneIds = [leadClone, workerClone, otherLeadClone, otherWorkerClone]
  const repoCleanup = () => {
    for (const id of cloneIds) repo.removeAgent(id)
  }
  try {
    repoCleanup()
    repo.bind(leadClone, 'node-s', 'dcw', 'manual')
    const plan = planDelegation({ leaderAgentId: leadClone, channelId: 'c1', targetAgentId: workerClone, nodeIds: ['node-s'], members: sessionMembers })
    const bindings = applyDelegation(plan, leadClone)
    assert.equal(bindings.length, 1)
    assert.equal(bindings[0]?.grantedByAgentId, leadClone)
    // 同会话内收回
    assert.equal(revokeDelegation({ leaderAgentId: leadClone, targetAgentId: workerClone, nodeIds: ['node-s'], members: sessionMembers })[0]?.revoked, true)
    assert.equal(repo.find(workerClone, 'node-s', 'dcw'), undefined)
    // 不能授给其它会话的 clone / 频道基础成员 / 另一会话的 lead clone
    for (const target of [otherWorkerClone, otherLeadClone, workerId]) {
      assert.throws(
        () => planDelegation({ leaderAgentId: leadClone, channelId: 'c1', targetAgentId: target, nodeIds: ['node-s'], members: sessionMembers }),
        (err: unknown) => (err as { code?: string }).code === 'DELEGATION_CROSS_SESSION',
      )
      assert.equal(repo.find(target, 'node-s', 'dcw'), undefined)
    }
    assert.throws(
      () => revokeDelegation({ leaderAgentId: leadClone, targetAgentId: otherWorkerClone, nodeIds: ['node-s'], members: sessionMembers }),
      (err: unknown) => (err as { code?: string }).code === 'DELEGATION_CROSS_SESSION',
    )
    // 会话 worker clone 仍然不是 lead
    assert.throws(
      () => planDelegation({ leaderAgentId: workerClone, channelId: 'c1', targetAgentId: leadClone, nodeIds: ['node-s'], members: sessionMembers }),
      (err: unknown) => (err as { code?: string }).code === 'DELEGATION_NOT_LEAD',
    )
    // 频道基础 lead 的行为不变：可授给频道内任意 worker（含会话 clone）
    repo.bind(leadId, 'node-base', 'daq', 'manual')
    assert.equal(applyDelegation(planDelegation({ leaderAgentId: leadId, channelId: 'c1', targetAgentId: workerClone, nodeIds: ['node-base'], members: sessionMembers }), leadId).length, 1)
    // 会话 lead clone 不能授给自己
    assert.throws(
      () => planDelegation({ leaderAgentId: leadClone, channelId: 'c1', targetAgentId: leadClone, nodeIds: ['node-s'], members: sessionMembers }),
      (err: unknown) => (err as { code?: string }).code === 'VALIDATION_ERROR',
    )
  }
  finally {
    repoCleanup()
    cleanup()
  }
})

test('grant copies kind/tuning with provenance; mode defaults to manual (never inherits auto)', () => {
  cleanup()
  const repo = getAgentNodeBindingRepo()
  repo.bind(leadId, 'node-a', 'dcw', 'manual', { step: 2, note: '温度设定' })
  repo.bind(leadId, 'node-a', 'daq', 'auto')
  repo.bind(leadId, 'node-b', 'daq', 'auto')

  const plan = planDelegation({ leaderAgentId: leadId, channelId: 'c1', targetAgentId: workerId, nodeIds: ['node-a', 'node-b'], members })
  assert.equal(plan.grants.length, 3) // node-a 的 dcw+daq 两种 + node-b 的 daq
  const bindings = applyDelegation(plan, leadId)
  assert.equal(bindings.length, 3)
  assert.ok(bindings.every(b => b.grantedByAgentId === leadId && b.grantedAt))
  const dcwA = bindings.find(b => b.nodeId === 'node-a' && b.kind === 'dcw')
  assert.equal(dcwA?.mode, 'manual')
  assert.equal(dcwA?.tuning?.step, 2)
  // 2026-10-28 审查 B-P1-3:缺省不再继承 lead 的 auto —— 委派不得静默摘闸门
  const daqA = bindings.find(b => b.nodeId === 'node-a' && b.kind === 'daq')
  assert.equal(daqA?.mode, 'manual')
  assert.ok(bindings.every(b => b.mode === 'manual'), '缺省委派必须全部 manual')

  // 显式 mode=auto 必须带 confirm:true(摘除逐次人工审批)
  assert.throws(
    () => planDelegation({ leaderAgentId: leadId, channelId: 'c1', targetAgentId: workerId, nodeIds: ['node-a'], members, mode: 'auto' }),
    (err: unknown) => (err as { code?: string }).code === 'DELEGATION_MODE_CONFIRM_REQUIRED',
  )
  const plan2 = planDelegation({ leaderAgentId: leadId, channelId: 'c1', targetAgentId: workerId, nodeIds: ['node-a'], members, mode: 'auto', confirm: true })
  applyDelegation(plan2, leadId)
  const after = repo.find(workerId, 'node-a', 'dcw')
  assert.equal(after?.mode, 'auto')

  // 重复授予不建重复行
  const before = repo.byAgent(workerId).length
  applyDelegation(planDelegation({ leaderAgentId: leadId, channelId: 'c1', targetAgentId: workerId, nodeIds: ['node-a', 'node-b'], members }), leadId)
  assert.equal(repo.byAgent(workerId).length, before)
  cleanup()
})

test('revoke takes back granted nodes; refuses nodes neither granted nor held by lead', () => {
  cleanup()
  const repo = getAgentNodeBindingRepo()
  repo.bind(leadId, 'node-a', 'dcw', 'manual')
  applyDelegation(planDelegation({ leaderAgentId: leadId, channelId: 'c1', targetAgentId: workerId, nodeIds: ['node-a'], members }), leadId)
  // worker 自己(或他人)绑的、lead 既没授予也不持有的节点
  repo.bind(workerId, 'node-x', 'daq', 'auto')

  const results = revokeDelegation({ leaderAgentId: leadId, targetAgentId: workerId, nodeIds: ['node-a', 'node-x'], members })
  assert.equal(results.find(r => r.nodeId === 'node-a')?.revoked, true)
  assert.equal(results.find(r => r.nodeId === 'node-x')?.revoked, false)
  assert.equal(repo.find(workerId, 'node-a', 'dcw'), undefined)
  assert.ok(repo.find(workerId, 'node-x', 'daq'))
  cleanup()
})

test('active scoped and unscoped delegation paths remain usable', async () => {
  const repo = getAgentNodeBindingRepo()
  const identity = { agentId: leadId, channelId: 'c1', role: 'lead' as const, name: 'lead' }
  const scope: ExecutionScope = {
    agentId: leadId, channelId: 'c1', signal: new AbortController().signal, assertActive: () => {},
  }
  const ws = { listAgents: async () => members }
  try {
    for (const executionScope of [scope, undefined]) {
      cleanup()
      repo.bind(leadId, 'node-active', 'dcw', 'manual')
      await runWithExecutionScope(executionScope, async () => {
        const args = { agent_id: workerId, node_ids: ['node-active'] }
        assert.equal((await handleGrantNodes(identity, args, ws)).isError, undefined)
        assert.ok(repo.find(workerId, 'node-active', 'dcw'))
        assert.equal((await handleRevokeNodes(identity, args, ws)).isError, undefined)
        assert.equal(repo.find(workerId, 'node-active', 'dcw'), undefined)
      })
    }
  }
  finally {
    cleanup()
  }
})

test('combined dispatch and node grant fails closed without changing existing bindings', async () => {
  const repo = getAgentNodeBindingRepo()
  const identity = { agentId: leadId, channelId: 'c1', role: 'lead' as const, name: 'lead' }
  let dispatched = false
  const ws = {
    listTasks: async () => [],
    listAgents: async () => members,
    dispatchTask: async () => {
      dispatched = true
      return { id: 'child' }
    },
  } as unknown as AgentWorkspace
  cleanup()
  repo.bind(leadId, 'node-dispatch', 'dcw', 'manual')
  const existing = repo.bind(workerId, 'node-existing', 'dcw', 'manual')
  const before = structuredClone(existing)
  try {
    for (const scope of [undefined, {
      taskId: 'root', agentId: leadId, channelId: 'c1', assignmentGeneration: 1,
      executionLeaseId: 'lease', signal: new AbortController().signal, assertActive: () => {},
    } satisfies ExecutionScope]) {
      for (const key of ['grant_node_ids', 'grantNodeIds']) {
        const result = await runWithExecutionScope(scope, () => handleDispatchTask({
          assignee_id: workerId, title: 'inspect', [key]: ['node-dispatch', 'node-existing'], grant_mode: 'auto', grant_confirm: true,
        }, ws, identity))
        assert.equal(result.isError, true)
        assert.match(result.text, /原子/)
        assert.equal(dispatched, false)
        assert.equal(repo.find(workerId, 'node-dispatch', 'dcw'), undefined)
        assert.deepEqual(repo.find(workerId, 'node-existing', 'dcw'), before)
      }
    }
  }
  finally {
    cleanup()
  }
})

test('delegation mutations reject scopes invalidated while listing members', async () => {
  const repo = getAgentNodeBindingRepo()
  const identity = { agentId: leadId, channelId: 'c1', role: 'lead' as const, name: 'lead' }
  for (const operation of ['grant', 'revoke'] as const) {
    cleanup()
    repo.bind(leadId, 'node-race', 'dcw', 'manual')
    if (operation === 'revoke') {
      applyDelegation(planDelegation({ leaderAgentId: leadId, channelId: 'c1', targetAgentId: workerId, nodeIds: ['node-race'], members }), leadId)
    }
    const controller = new AbortController()
    let generation = 1
    let resume!: () => void
    let started!: () => void
    const waiting = new Promise<void>((resolve) => {
      started = resolve
    })
    const gate = new Promise<void>((resolve) => {
      resume = resolve
    })
    const scope: ExecutionScope = {
      taskId: 'root', agentId: leadId, channelId: 'c1', assignmentGeneration: 1,
      executionLeaseId: 'lease', signal: controller.signal,
      assertActive: () => {
        if (controller.signal.aborted || generation !== 1) throw new Error('stale scope')
      },
    }
    const ws = {
      listAgents: async () => {
        started()
        await gate
        return members
      },
    }
    const args = { agent_id: workerId, node_ids: ['node-race'], mode: 'auto', confirm: true }
    const pending = runWithExecutionScope(scope, () => {
      switch (operation) {
        case 'grant': return handleGrantNodes(identity, args, ws)
        case 'revoke': return handleRevokeNodes(identity, args, ws)
      }
    })
    await waiting
    if (operation === 'grant') controller.abort()
    else generation = 2
    resume()
    const result = await pending
    assert.equal(result.isError, true)
    const binding = repo.find(workerId, 'node-race', 'dcw')
    if (operation === 'grant') assert.equal(binding, undefined)
    else assert.equal(binding?.mode, 'manual')
  }
  cleanup()
})
