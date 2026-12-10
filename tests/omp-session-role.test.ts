/**
 * 会话内身份注入回归：harness 构造函数必须把 AgentInfo.sessionRole 带进 identity，
 * 否则 lead clone 的 omp 工具面仍是 worker（R22 实机：模型报“平台无 dispatch_task”）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

process.env.AGENTWORKSHOP_TEST = '1'
process.env.AW_MODE = 'home'

const { OmpRpcAgentImpl } = await import('../server/services/workshop/agents/omp-agent')

test('omp agent identityRole prefers sessionRole over channel role', () => {
  const leadClone = new OmpRpcAgentImpl({
    agentId: 'clone-lead', name: 'Lead clone', role: 'worker', sessionRole: 'lead', channelId: 'ch-1',
  })
  assert.equal((leadClone as unknown as { identityRole(): string }).identityRole(), 'lead')

  const workerClone = new OmpRpcAgentImpl({
    agentId: 'clone-worker', name: 'Worker clone', role: 'worker', sessionRole: 'worker', channelId: 'ch-1',
  })
  assert.equal((workerClone as unknown as { identityRole(): string }).identityRole(), 'worker')

  const baseWorker = new OmpRpcAgentImpl({
    agentId: 'base-worker', name: 'Base worker', role: 'worker', channelId: 'ch-1',
  })
  assert.equal((baseWorker as unknown as { identityRole(): string }).identityRole(), 'worker')
})
