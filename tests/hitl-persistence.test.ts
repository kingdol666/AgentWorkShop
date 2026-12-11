/**
 * HITL 持久化守卫(2026-11-10)。
 *
 * 现场:hitl_requests 解析后查不到行,只能在 audit_log 里看到。核实结论:
 *  - 代码里**没有**删除逻辑(retention 不含该表),设计就是"登记 pending → 决策 finalize
 *    终态,行长期保留"(repo 头注释:v17 持久化事实源);
 *  - 缺行来自两处缺口:① 登记期 channelId 解析失败被静默跳过(工具审批不带 channelId);
 *    ② agent-tools/approvals/:id/decide 直接走 tool-approvals.decide(只 resolve 内存),
 *    不经过 hitl-decision → 行停在 pending 后被幻影清账置 failed。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'
import type { HitlRuntimePort } from '../server/services/workshop/agents/hitl-registry'

process.env.AGENTWORKSHOP_TEST = '1'
process.env.AW_MODE = 'home'
process.env.AW_HOME = mkdtempSync(join(tmpdir(), 'aw-hitl-persist-'))

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const { openWorkshopDb } = await import('../server/services/workshop/db/database')
const { createChannelMemberRepo } = await import('../server/services/workshop/db/channel-member.repo')
const { createHitlRequestRepo } = await import('../server/services/workshop/db/hitl-request.repo')
const { configureHitlRuntime, getHitlRegistry } = await import('../server/services/workshop/agents/hitl-registry')

const db = openWorkshopDb(join(process.env.AW_HOME!, 'hitl.sqlite'))
const repo = createHitlRequestRepo(db)
const members = createChannelMemberRepo(db)

const snapshot = { policy: 'owner_only', policyVersion: 1 } as never

const sessionLookups: { name: string, lookup?: HitlRuntimePort['sessionIdOfAgent'], expected: string | null }[] = [
  { name: 'missing', expected: null },
  { name: 'unavailable', lookup: () => { throw new Error('lookup unavailable') }, expected: null },
  { name: 'trusted', lookup: (channelId, agentId) => channelId === 'ch-1' && agentId === 'ag-1' ? 'cs-platform' : null, expected: 'cs-platform' },
]

for (const { name, lookup, expected } of sessionLookups) {
  test(`registry persists the platform session separately (lookup: ${name})`, (t) => {
    const manager = {
      groupChat: { hitl: repo, members },
      listChannelsVisibleTo: () => [],
      ...(lookup && { sessionIdOfAgent: lookup }),
    } as HitlRuntimePort
    configureHitlRuntime(() => manager)
    const registry = getHitlRegistry()
    const id = `h-platform-${name}`
    t.after(() => {
      registry.resolve('omp-dialog', id, 'cancelled')
      configureHitlRuntime(null)
    })
    registry.register({ kind: 'omp-dialog', id, channelId: 'ch-1', agentId: 'ag-1', agentName: 'Agent', title: 'Confirm', sessionId: 'harness-session' })

    const row = repo.findById(id)
    assert.ok(row, 'registration must persist even when the optional session lookup is unavailable')
    assert.equal(row.sessionId, 'harness-session')
    assert.equal(row.platformSessionId, expected)
    assert.equal(registry.find('omp-dialog', id)?.platformSessionId, expected ?? undefined)
  })
}

test('终态留行:finalize 后行仍在,状态与决策载荷可查', () => {
  repo.create({
    id: 'h-approve', kind: 'dcw-approval', requestType: 'approval', channelId: 'ch-1',
    agentId: 'ag-1', title: '配方下发', detail: 'x', options: [], questions: [], schema: {},
    policy: 'owner_only', policySnapshot: snapshot,
  })
  assert.equal(repo.findById('h-approve')?.status, 'pending')
  const ok = repo.finalize('h-approve', 'approved', {
    decision: { via: 'agent-tools/decide', approved: true },
    nativeConfirmed: true,
  })
  assert.equal(ok, true, 'finalize 应命中 pending 行')
  const row = repo.findById('h-approve')!
  assert.equal(row.status, 'approved', '解析后必须留行(不是删除)')
  assert.match(String(row.decisionJson), /agent-tools\/decide/, '决策来源必须可追溯')
  assert.ok(row.resolvedAt, 'resolved_at 必须落值')
})

test('拒绝同样留行;重复 finalize 不改写终态', () => {
  repo.create({
    id: 'h-reject', kind: 'dcw-approval', requestType: 'approval', channelId: 'ch-1',
    agentId: 'ag-1', title: '停线', detail: 'x', options: [], questions: [], schema: {},
    policy: 'owner_only', policySnapshot: snapshot,
  })
  assert.equal(repo.finalize('h-reject', 'rejected', { decision: { via: 'hitl/respond' }, nativeConfirmed: false }), true)
  assert.equal(repo.findById('h-reject')?.status, 'rejected')
  const again = repo.finalize('h-reject', 'approved', { decision: {}, nativeConfirmed: true })
  assert.equal(again, false, '终态不可被二次改写')
  assert.equal(repo.findById('h-reject')?.status, 'rejected')
})

test('a claimed decision can only be finalized or released by its current owner', () => {
  const id = 'h-claim-owner'
  repo.create({ id, kind: 'dcw-approval', requestType: 'approval', channelId: 'ch-1', agentId: 'ag-1', policy: 'owner_only', policySnapshot: snapshot })
  assert.equal(repo.claimPending(id, 'first-claim', 'u-1'), true)
  assert.equal(repo.releaseClaim(id, 'try again', 'first-claim'), true)
  assert.equal(repo.claimPending(id, 'current-claim', 'u-2'), true)
  assert.equal(repo.finalize(id, 'approved', { decisionId: 'first-claim', nativeConfirmed: true }), false)
  assert.equal(repo.releaseClaim(id, 'stale attempt', 'first-claim'), false)
  assert.equal(repo.findById(id)?.decisionId, 'current-claim')
  assert.equal(repo.finalize(id, 'rejected', { decisionId: 'current-claim', nativeConfirmed: true }), true)
  assert.equal(repo.findById(id)?.status, 'rejected')
})

test('历史读面存在且有读授权口径', () => {
  const src = readFileSync(join(ROOT, 'server/api/workshop/hitl/history.get.ts'), 'utf-8')
  assert.match(src, /listRecent/, 'admin 全局历史')
  assert.match(src, /listByChannel/, '按频道历史')
  assert.match(src, /getChannelForUser/, '非 admin 必须过频道可见性')
  assert.match(src, /lineMode/, '按产线 grant 过滤')
})

test('agent-tools 将裁决交给共享服务，并传递入口标记', () => {
  const src = readFileSync(join(ROOT, 'server/api/workshop/agent-tools/approvals/[id]/decide.post.ts'), 'utf-8')
  assert.match(src, /await decideHitlRequest\(/)
  assert.match(src, /source: 'agent-tools\/decide'/)
})

test('登记降级必须留 warn(不再静默跳过)', () => {
  const src = readFileSync(join(ROOT, 'server/services/workshop/agents/hitl-registry.ts'), 'utf-8')
  assert.match(src, /跳过持久化登记/, 'channelId/manager 缺失时必须可观测')
})
