import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readFileSync } from 'node:fs'
import { openWorkshopDb } from '../server/services/workshop/db/database'
import { createChannelRepo } from '../server/services/workshop/db/channel.repo'
import { createChannelAgentRepo } from '../server/services/workshop/db/channel-agent.repo'
import { ManagerRuntimeWiring } from '../server/services/workshop/runtime/manager/runtime-wiring'

process.env.AGENTWORKSHOP_TEST = '1'

const key = (channelId: string, agentId: string): string => `${channelId}\u0000${agentId}`

function fixture(role: 'lead' | 'worker') {
  const db = openWorkshopDb(':memory:')
  const channels = createChannelRepo(db)
  const agents = createChannelAgentRepo(db)
  const channel = channels.create({ name: 'rebuild' })
  const member = agents.create({ channelId: channel.id, templateId: null, name: role, harness: 'omp', role, config: {} })
  const manager = Object.create(ManagerRuntimeWiring.prototype) as Record<string, unknown>
  manager.deps = { db, repos: { channelAgents: agents } }
  manager.agentIndex = new Map([[key(channel.id, member.id), { getState: () => 'idle' }]])
  manager.appliedRuntimeRevisions = new Map([[key(channel.id, member.id), 0]])
  manager.pendingRuntimeRebuilds = new Map()
  return { db, channel, member, manager }
}

test('a pending rebuild forces the next-turn reload check for a wired worker', () => {
  const f = fixture('worker')
  try {
    const manager = f.manager as {
      requestRuntimeRebuild: (channelId: string, agentId: string, reason?: string) => boolean
      runtimeRevisionChanged: (channelId: string, agentId: string) => boolean
    }
    assert.equal(manager.runtimeRevisionChanged(f.channel.id, f.member.id), false)
    assert.equal(manager.requestRuntimeRebuild(f.channel.id, f.member.id, 'bindings'), true)
    assert.equal(manager.runtimeRevisionChanged(f.channel.id, f.member.id), true)
  }
  finally {
    f.db.close()
  }
})

test('rebuild requests are refused for leads and unwired runtimes', () => {
  const lead = fixture('lead')
  try {
    const manager = lead.manager as { requestRuntimeRebuild: (channelId: string, agentId: string) => boolean }
    assert.equal(manager.requestRuntimeRebuild(lead.channel.id, lead.member.id), false)
    assert.equal(manager.requestRuntimeRebuild(lead.channel.id, 'missing'), false)
  }
  finally {
    lead.db.close()
  }
})

test('hot swap clears the pending flag only after the new runtime is wired', () => {
  const source = readFileSync(new URL('../server/services/workshop/runtime/manager/runtime-wiring.ts', import.meta.url), 'utf8')
  const wireAt = source.indexOf('const fresh = this.wireMember(row)')
  const clearAt = source.indexOf('pendingRuntimeRebuilds?.delete(key)', wireAt)
  assert.ok(wireAt > 0 && clearAt > wireAt, 'pending flag must be cleared after a successful wire, so a failed wire retries next turn')
  const sourceSupervise = readFileSync(new URL('../server/services/workshop/runtime/agent-runtime/supervise.ts', import.meta.url), 'utf8')
  assert.match(sourceSupervise, /runtimeReloadRequested\?\.\(\)/)
  // 热切换默认不是消息执行失败：用 releaseClaim（不计 attempts），不能吃掉重试预算。
  assert.match(sourceSupervise, /releaseClaim\(msg\.messageId, claimToken\)/)
  // R23 有界升级：连续 wire 失败达到阈值后才允许 requeue（attempts 预算→dead-letter 可见终态），
  // 防止永久性 wire 失败（如 Prefab 能力被停用）把消息打成永 pending 的静默 livelock。
  // requeue 在本文件只允许出现在升级守卫之内，且守卫必须由失败计数触发。
  const requeueUses = sourceSupervise.match(/requeue\(msg\.messageId, claimToken\)/g) ?? []
  assert.ok(requeueUses.length <= 1, 'requeue must stay a single, bounded escalation path')
  assert.match(sourceSupervise, /hotReloadFailureStreak \+= 1[\s\S]{0,200}?>= HOT_RELOAD_FAILURE_ESCALATE_AFTER[\s\S]{0,200}?requeue\(msg\.messageId, claimToken\)/)
  assert.match(sourceSupervise, /HOT_RELOAD_FAILURE_ESCALATE_AFTER = 5/)
  // 正常消费一拍必须清零失败计数，瞬时失败不得累积误升级。
  assert.match(sourceSupervise, /hotReloadFailureStreak = 0/)
  // 未安装新 runtime 时旧循环必须继续，不能退出成僵尸。
  assert.match(sourceSupervise, /swapped !== false/)
  // 热切换失败不得落回旧配置执行（claim 已释放），也不能空转：退避后 continue
  // （R23 有界升级块位于日志与退避之间，窗口放宽到 800 字符）。
  assert.match(sourceSupervise, /热切换失败[\s\S]{0,800}?setTimeout\(resolve, 1000\)[\s\S]{0,80}?continue/)
})

test('omp exposes a live tool-surface refresh entry', () => {
  const source = readFileSync(new URL('../server/services/workshop/agents/omp-agent/helpers.ts', import.meta.url), 'utf8')
  assert.match(source, /export function refreshLiveOmpToolSurfaces\(\)/)
})
