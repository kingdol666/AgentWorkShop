/**
 * RSI 跨 Channel 共享经验 + memoryPolicy（WP-A4）。
 * 覆盖：策略门矩阵 / line 绑定门 / 证据锚点门 / 同 owner 授权 / 产线隔离负样本 /
 *       candidate 不外泄 / 成员可读（非 lead-only）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { MemoryStatus } from '../server/services/workshop/db/database'

process.env.AGENTWORKSHOP_TEST = '1'
process.env.AW_MODE = 'home'
process.env.AW_HOME = mkdtempSync(join(tmpdir(), 'aw-rsi-share-'))
delete process.env.AW_BENCH_MODE

const { openWorkshopDb } = await import('../server/services/workshop/db/database')
const { createMemoryRepo } = await import('../server/services/workshop/db/memory.repo')
const { AgentMemory } = await import('../server/services/workshop/runtime/memory')
const { handleSaveMemory } = await import('../server/services/workshop/agents/host-tool-bridge/tools/memory')
const { ManagerA2A } = await import('../server/services/workshop/runtime/manager/a2a')

const now = new Date().toISOString()

interface ChanSpec { id: string, owner: string | null, lineId?: string, enabled?: number }

function fixture(chans: ChanSpec[]) {
  const db = openWorkshopDb(':memory:')
  db.exec('PRAGMA foreign_keys = OFF')
  for (const c of chans) {
    db.prepare(`INSERT INTO channels (id, name, description, scenario_prompt, llm_json, workspace, enabled, version, owner_user_id, line_id, created_at, updated_at)
      VALUES (?,?,?,?,?,?,?,1,?,?,?,?)`).run(c.id, c.id, '', '', '', '{}', c.enabled ?? 1, c.owner, c.lineId ?? '', now, now)
  }
  const repo = createMemoryRepo(db)
  return { db, repo }
}

/** 建会话并设定 memoryPolicy（用于写入策略门） */
function session(db: ReturnType<typeof fixture>['db'], id: string, channelId: string, policy: 'session' | 'channel' | 'shared'): void {
  db.prepare(`INSERT INTO channel_sessions (id, channel_id, title, status, memory_policy, created_at)
    VALUES (?,?,?,?,?,?)`).run(id, channelId, 's', 'active', policy, now)
}

function mem(repo: ReturnType<typeof fixture>['repo'], channelId: string, agentId = 'agent-a', sessionId = 'sess-trusted', productId: string | null = 'prod-9'): InstanceType<typeof AgentMemory> {
  const lineId = repo.channelScope(channelId).lineId
  return new AgentMemory(repo, { channelId, agentId, industrialScopeEnabled: true, lineId, productId, sessionId })
}

/** 直接写一条已加固的共享经验（绕过策略门，模拟已被门验证过的存量） */
function seedExp(repo: ReturnType<typeof fixture>['repo'], opts: {
  channelId: string
  scopeKind: 'line' | 'product' | 'global'
  scopeKey?: string
  status?: MemoryStatus
  dedupKey?: string
  agentId?: string
}): void {
  repo.upsertExperience({
    channelId: opts.channelId,
    agentId: opts.agentId ?? 'agent-a',
    kind: 'experience',
    title: '均热段温差整定经验',
    titleFts: '均 热 段 温 差 整 定 经 验',
    content: '温差收窄到 ±3℃ 后 IAE 下降',
    importance: 0.8,
    dedupKey: opts.dedupKey ?? `exp:seed:${opts.channelId}:${opts.scopeKind}:${opts.scopeKey ?? ''}`,
    evidence: { taskIds: ['t-seed'] },
    outcome: 'positive',
    scopeKind: opts.scopeKind,
    scopeKey: opts.scopeKey ?? '',
    status: opts.status ?? 'validated',
  })
}

// ===== 写入策略门（memoryPolicy）=====

test('memoryPolicy=session：line/global 经验写入被拒（不静默降级）', async () => {
  const { db, repo } = fixture([{ id: 'ch-1', owner: 'u-1', lineId: 'line-1' }])
  try {
    session(db, 'sess-1', 'ch-1', 'session')
    const m = mem(repo, 'ch-1')
    await assert.rejects(
      () => m.save({ title: 'T', content: 'C', scope: 'line', sessionId: 'sess-1', taskId: 't-1' }),
      /memory policy "session" 不允许写入 line 作用域经验/,
    )
    await assert.rejects(
      () => m.save({ title: 'T', content: 'C', scope: 'global', sessionId: 'sess-1', taskId: 't-1' }),
      /memory policy "session"/,
    )
    assert.equal(repo.listByAgentChannel('ch-1', 'agent-a', 10).length, 0, '被拒写入不落行')
  }
  finally {
    db.close()
  }
})

test('memoryPolicy=channel 同样拒绝；=shared 放行（candidate + line 锚点）', async () => {
  const { db, repo } = fixture([{ id: 'ch-1', owner: 'u-1', lineId: 'line-1' }])
  try {
    session(db, 'sess-c', 'ch-1', 'channel')
    const m = mem(repo, 'ch-1')
    await assert.rejects(() => m.save({ title: 'T', content: 'C', scope: 'line', sessionId: 'sess-c', taskId: 't-1' }), /memory policy/)

    session(db, 'sess-s', 'ch-1', 'shared')
    const saved = await m.save({ title: '经验 A', content: '温差 ±3℃ 最优', scope: 'line', sessionId: 'sess-s', taskId: 't-1' })
    assert.equal(saved.scope, 'line')
    const row = repo.listByAgentChannel('ch-1', 'agent-a', 10)[0]!
    assert.equal(row.kind, 'experience')
    assert.equal(row.scopeKind, 'line')
    assert.equal(row.scopeKey, 'line-1', 'line 锚点取频道产线绑定')
    assert.equal(row.status, 'candidate', 'ADR-7：共享经验先候选')
    assert.equal(row.outcome, 'unknown')
    assert.deepEqual(JSON.parse(row.evidenceJson!).taskIds, ['t-1'])
  }
  finally {
    db.close()
  }
})

test('证据锚点门：缺 taskId 一律拒绝；line 档缺产线绑定拒绝', async () => {
  const { db, repo } = fixture([{ id: 'ch-1', owner: 'u-1', lineId: '' }])
  try {
    session(db, 'sess-s', 'ch-1', 'shared')
    const m = mem(repo, 'ch-1')
    await assert.rejects(() => m.save({ title: 'T', content: 'C', scope: 'line', sessionId: 'sess-s' }), /taskId 锚点/)
    await assert.rejects(() => m.save({ title: 'T', content: 'C', scope: 'global', sessionId: 'sess-s' }), /taskId 锚点/)
    await assert.rejects(() => m.save({ title: 'T', content: 'C', scope: 'line', sessionId: 'sess-s', taskId: 't-1' }), /频道已绑定产线/)
    // global 不要求产线绑定
    const ok = await m.save({ title: '全局经验', content: 'C', scope: 'global', sessionId: 'sess-s', taskId: 't-1' })
    assert.equal(ok.scope, 'global')
    assert.equal(repo.listByAgentChannel('ch-1', 'agent-a', 10)[0]!.scopeKey, '')
  }
  finally {
    db.close()
  }
})

test('工具面：策略拒绝回 isError 原文，不伪装成功', async () => {
  const { db, repo } = fixture([{ id: 'ch-1', owner: 'u-1', lineId: 'line-1' }])
  try {
    session(db, 'sess-1', 'ch-1', 'session')
    const m = mem(repo, 'ch-1')
    const res = await handleSaveMemory(
      { title: 'T', content: 'C', scope: 'line', task_id: 't-1' },
      { saveMemory: (input: Parameters<typeof m.save>[0]) => m.save(input) } as never,
      'sess-1',
    )
    assert.equal(res.isError, true)
    assert.match(res.text, /记忆写入被拒绝/)
    assert.match(res.text, /memory policy/)
  }
  finally {
    db.close()
  }
})

// ===== 跨 Channel 读（授权 / 隔离 / 生命周期 / 角色）=====

/** 最小 manager 桩：只提供 searchSharedExperience 依赖的 repos + requireMember */
function shim(db: ReturnType<typeof fixture>['db'], repo: ReturnType<typeof fixture>['repo'], members: Record<string, Array<{ id: string, role: string }>> = {}) {
  const channels = {
    findById: (id: string) => {
      const r = db.prepare('SELECT id, name, enabled, owner_user_id AS ownerUserId, line_id AS lineId FROM channels WHERE id = ?').get(id) as
        { id: string, name: string, enabled: number, ownerUserId: string | null, lineId: string } | undefined
      return r
    },
    list: () => db.prepare('SELECT id, name, enabled, owner_user_id AS ownerUserId, line_id AS lineId FROM channels').all() as
      Array<{ id: string, name: string, enabled: number, ownerUserId: string | null, lineId: string }>,
  }
  const inst = Object.create(ManagerA2A.prototype) as unknown as {
    deps: unknown
    requireMember: (channelId: string, agentId: string) => unknown
    channelModeForAgent: (agentId: string) => string
    channelModeOf: (channelId: string) => string
    channelSessionScopeOfAgent: (channelId: string, agentId: string) => { sessionId: string, productId: string, lineId: string, bindingSnapshotHash: string, bindingSnapshotRevision: number } | null
    otherSameOwnerChannels: (channelId: string) => unknown[]
    searchSharedExperience: (channelId: string, agentId: string, input: { query: string, scope: 'line' | 'product' | 'global', scopeKey?: string, limit?: number }) => Array<Record<string, unknown>>
    recallOtherTeamsMemory: (channelId: string, agentId: string, input: { query: string, limit?: number }) => Array<Record<string, unknown>>
  }
  ;(inst as unknown as { deps: unknown }).deps = {
    db,
    repos: {
      channels,
      memories: repo,
      tasks: { findById: () => undefined },
      channelAgents: {
        findByChannelAgent: (channelId: string, agentId: string) => {
          const list = members[channelId] ?? []
          const m = list.find(x => x.id === agentId)
          return m ? { id: m.id, role: m.role, enabled: 1, channelId } : undefined
        },
      },
    },
  }
  ;(inst as unknown as { requireMember: (channelId: string, agentId: string) => unknown }).requireMember = (channelId, agentId) => {
    const list = members[channelId] ?? []
    const member = list.find(x => x.id === agentId)
    if (!member) throw new Error(`not a member: ${agentId}@${channelId}`)
    return { ...member, enabled: 1, channelId }
  }
  ;(inst as unknown as { channelSessionScopeOfAgent: () => { sessionId: string, productId: string, lineId: string, bindingSnapshotHash: string, bindingSnapshotRevision: number } }).channelSessionScopeOfAgent = () => ({ sessionId: 'session-a', productId: 'prod-9', lineId: 'line-1', bindingSnapshotHash: 'hash', bindingSnapshotRevision: 1 })
  Object.assign(inst, { channelModeForAgent: () => 'production_line_integrated', channelModeOf: () => 'production_line_integrated' })
  return inst
}

test('跨频道读：同产线命中（成员可读，非 lead-only）', () => {
  const { db, repo } = fixture([
    { id: 'ch-a', owner: 'u-1', lineId: 'line-1' },
    { id: 'ch-b', owner: 'u-1', lineId: 'line-1' },
  ])
  try {
    seedExp(repo, { channelId: 'ch-a', scopeKind: 'line', scopeKey: 'line-1' })
    const mgr = shim(db, repo, { 'ch-b': [{ id: 'worker-1', role: 'worker' }] })
    const rows = mgr.searchSharedExperience('ch-b', 'worker-1', { query: '均热段 温差 整定', scope: 'line' })
    assert.equal(rows.length, 1, 'worker（非 lead）也能读同产线共享经验')
    assert.equal(rows[0]!['channelId'], 'ch-a')
    assert.equal(rows[0]!['visibility'], 'cross-channel')
    assert.equal(rows[0]!['scopeKey'], 'line-1')
  }
  finally {
    db.close()
  }
})

test('跨频道读：单频道产线的自身 line 经验也必须命中（知识池含自身）', () => {
  const { db, repo } = fixture([
    { id: 'ch-a', owner: 'u-1', lineId: 'line-1' },
  ])
  try {
    seedExp(repo, { channelId: 'ch-a', scopeKind: 'line', scopeKey: 'line-1' })
    const mgr = shim(db, repo, { 'ch-a': [{ id: 'worker-1', role: 'worker' }] })
    const rows = mgr.searchSharedExperience('ch-a', 'worker-1', { query: '均热段 温差 整定', scope: 'line' })
    assert.equal(rows.length, 1, '没有其它同线频道时，自身 validated line 经验仍应命中')
    assert.equal(rows[0]!['channelId'], 'ch-a')
    assert.equal(rows[0]!['scopeKey'], 'line-1')
  }
  finally {
    db.close()
  }
})

test('跨频道读：无会话的 base lead 也能用频道 lineId 查本线经验', () => {
  const { db, repo } = fixture([
    { id: 'ch-a', owner: 'u-1', lineId: 'line-1' },
  ])
  try {
    seedExp(repo, { channelId: 'ch-a', scopeKind: 'line', scopeKey: 'line-1' })
    const mgr = shim(db, repo, { 'ch-a': [{ id: 'lead-1', role: 'lead' }] })
    // base channel agent 没有 session 快照（channel 级任务）——line 档必须回落到频道 lineId
    ;(mgr as unknown as { channelSessionScopeOfAgent: () => null }).channelSessionScopeOfAgent = () => null
    const rows = mgr.searchSharedExperience('ch-a', 'lead-1', { query: '均热段 温差 整定', scope: 'line' })
    assert.equal(rows.length, 1, '无 session 的 base lead 查 line 经验应命中频道自身')
  }
  finally {
    db.close()
  }
})

test('跨频道负样本：不同产线 / 不同 owner / 停用频道 一律零命中', () => {
  const { db, repo } = fixture([
    { id: 'ch-a', owner: 'u-1', lineId: 'line-1' },
    { id: 'ch-b', owner: 'u-1', lineId: 'line-1' },
    { id: 'ch-c', owner: 'u-1', lineId: 'line-2' },
    { id: 'ch-x', owner: 'u-2', lineId: 'line-1' },
    { id: 'ch-off', owner: 'u-1', lineId: 'line-1', enabled: 0 },
  ])
  try {
    seedExp(repo, { channelId: 'ch-c', scopeKind: 'line', scopeKey: 'line-2', dedupKey: 'exp:c' })
    seedExp(repo, { channelId: 'ch-x', scopeKind: 'line', scopeKey: 'line-1', dedupKey: 'exp:x' })
    seedExp(repo, { channelId: 'ch-off', scopeKind: 'line', scopeKey: 'line-1', dedupKey: 'exp:off' })
    const mgr = shim(db, repo, { 'ch-b': [{ id: 'worker-1', role: 'worker' }] })
    const rows = mgr.searchSharedExperience('ch-b', 'worker-1', { query: '均热段 温差 整定', scope: 'line' })
    assert.equal(rows.length, 0, `异产线/异 owner/停用频道均不得命中（实际 ${rows.length}）`)
  }
  finally {
    db.close()
  }
})

test('生命周期过滤：candidate/retired 不外泄，active/validated 可读', () => {
  const { db, repo } = fixture([
    { id: 'ch-a', owner: 'u-1', lineId: 'line-1' },
    { id: 'ch-b', owner: 'u-1', lineId: 'line-1' },
  ])
  try {
    seedExp(repo, { channelId: 'ch-a', scopeKind: 'line', scopeKey: 'line-1', status: 'candidate', dedupKey: 'exp:cand' })
    seedExp(repo, { channelId: 'ch-a', scopeKind: 'line', scopeKey: 'line-1', status: 'retired', dedupKey: 'exp:ret' })
    seedExp(repo, { channelId: 'ch-a', scopeKind: 'line', scopeKey: 'line-1', status: 'validated', dedupKey: 'exp:val' })
    seedExp(repo, { channelId: 'ch-a', scopeKind: 'line', scopeKey: 'line-1', status: 'active', dedupKey: 'exp:act' })
    const mgr = shim(db, repo, { 'ch-b': [{ id: 'worker-1', role: 'worker' }] })
    const rows = mgr.searchSharedExperience('ch-b', 'worker-1', { query: '均热段 温差 整定', scope: 'line' })
    const statuses = rows.map(r => r['status']).sort()
    assert.deepEqual(statuses, ['active', 'validated'], '仅 active/validated 外泄')
  }
  finally {
    db.close()
  }
})

test('作用域锚点：product 固定到可信 Session；global 不需要产品锚点', () => {
  const { db, repo } = fixture([
    { id: 'ch-a', owner: 'u-1', lineId: 'line-1' },
    { id: 'ch-b', owner: 'u-1', lineId: 'line-1' },
  ])
  try {
    seedExp(repo, { channelId: 'ch-a', scopeKind: 'product', scopeKey: 'prod-9', dedupKey: 'exp:p9' })
    seedExp(repo, { channelId: 'ch-a', scopeKind: 'global', dedupKey: 'exp:g' })
    const mgr = shim(db, repo, { 'ch-b': [{ id: 'worker-1', role: 'worker' }] })
    assert.equal(mgr.searchSharedExperience('ch-b', 'worker-1', { query: '均热段 温差', scope: 'product' }).length, 1, '省略 key 时使用可信 Session 产品')
    assert.equal(mgr.searchSharedExperience('ch-b', 'worker-1', { query: '均热段 温差', scope: 'product', scopeKey: 'prod-9' }).length, 1, '显式匹配 Session 产品可命中')
    assert.equal(mgr.searchSharedExperience('ch-b', 'worker-1', { query: '均热段 温差', scope: 'product', scopeKey: 'prod-1' }).length, 0, '不同产品不能由调用参数切换')
    assert.equal(mgr.searchSharedExperience('ch-b', 'worker-1', { query: '均热段 温差', scope: 'global' }).length, 1, 'global 经验保留无锚点跨频道语义')
  }
  finally {
    db.close()
  }
})

// ===== 权限矩阵补充（计划 WP-A4 要求 ≥12 用例）=====

test('memoryPolicy=session：channel 公共域（shared）写入不受影响（策略只管共享作用域经验）', async () => {
  const { db, repo } = fixture([{ id: 'ch-1', owner: 'u-1', lineId: 'line-1' }])
  try {
    session(db, 'sess-1', 'ch-1', 'session')
    const m = mem(repo, 'ch-1')
    const saved = await m.save({ title: '频道经验', content: '仅本频道可见', scope: 'shared', sessionId: 'sess-1', taskId: 't-1' })
    assert.equal(saved.scope, 'shared')
    const row = db.prepare('SELECT kind FROM agent_memories WHERE dedup_key = ?').get(saved.dedupKey) as { kind: string } | undefined
    assert.equal(row?.kind, 'semantic', 'channel 公共域仍走既有语义记忆路径')
  }
  finally {
    db.close()
  }
})

test('跨频道授权：非本频道成员不可读（requireMember 先于检索）', () => {
  const { db, repo } = fixture([
    { id: 'ch-a', owner: 'u-1', lineId: 'line-1' },
    { id: 'ch-b', owner: 'u-1', lineId: 'line-1' },
  ])
  try {
    seedExp(repo, { channelId: 'ch-a', scopeKind: 'line', scopeKey: 'line-1' })
    const mgr = shim(db, repo, { 'ch-b': [{ id: 'worker-1', role: 'worker' }] })
    assert.throws(
      () => mgr.searchSharedExperience('ch-b', 'outsider', { query: '均热段 温差', scope: 'line' }),
      /not a member/,
    )
  }
  finally {
    db.close()
  }
})

test('product 档跨频道：只允许 Session 快照产品，调用参数不得切换 scope_key', () => {
  const { db, repo } = fixture([
    { id: 'ch-a', owner: 'u-1', lineId: 'line-1' },
    { id: 'ch-b', owner: 'u-1', lineId: 'line-2' },
  ])
  try {
    seedExp(repo, { channelId: 'ch-a', scopeKind: 'product', scopeKey: 'prod-1', dedupKey: 'exp:p1' })
    seedExp(repo, { channelId: 'ch-a', scopeKind: 'product', scopeKey: 'prod-9', dedupKey: 'exp:p9' })
    const mgr = shim(db, repo, { 'ch-b': [{ id: 'worker-1', role: 'worker' }] })
    assert.equal(mgr.searchSharedExperience('ch-b', 'worker-1', { query: '均热段 温差', scope: 'product', scopeKey: 'prod-9' }).length, 1, '可信 Session 产品可命中')
    assert.equal(mgr.searchSharedExperience('ch-b', 'worker-1', { query: '均热段 温差', scope: 'product', scopeKey: 'prod-1' }).length, 0, '伪造不同产品 scope_key 必须 fail closed')
    assert.equal(mgr.searchSharedExperience('ch-b', 'worker-1', { query: '均热段 温差', scope: 'product', scopeKey: 'prod-2' }).length, 0)
  }
  finally {
    db.close()
  }
})

test('global 档：仅 global 经验跨频道可见，line 经验不受 global 查询污染', () => {
  const { db, repo } = fixture([
    { id: 'ch-a', owner: 'u-1', lineId: 'line-1' },
    { id: 'ch-b', owner: 'u-1', lineId: 'line-2' },
  ])
  try {
    seedExp(repo, { channelId: 'ch-a', scopeKind: 'line', scopeKey: 'line-1', dedupKey: 'exp:line' })
    seedExp(repo, { channelId: 'ch-a', scopeKind: 'global', dedupKey: 'exp:global' })
    const mgr = shim(db, repo, { 'ch-b': [{ id: 'worker-1', role: 'worker' }] })
    const rows = mgr.searchSharedExperience('ch-b', 'worker-1', { query: '均热段 温差', scope: 'global' })
    assert.equal(rows.length, 1)
    assert.equal(rows[0]!['scopeKind'], 'global')
  }
  finally {
    db.close()
  }
})

// ===== 2026-11-28 实机验收补正 =====

test('跨频道团队检索：FTS 元字符必须被净化（BETA-222 不得抛 no such column）', () => {
  const { db, repo } = fixture([
    { id: 'ch-a', owner: 'u-1' },
    { id: 'ch-b', owner: 'u-1' },
  ])
  try {
    const id = repo.upsert({
      channelId: 'ch-a', agentId: '__team__', kind: 'semantic',
      title: 'B 区域暗号', titleFts: 'B 区 域 暗 号',
      content: 'BETA-222 区域B 专用水温 47 度结论',
      importance: 0.8, dedupKey: 'iso:same-key', sessionId: '',
    }).id
    repo.setScope(id, 'channel', '')
    const mgr = shim(db, repo, { 'ch-b': [{ id: 'lead-1', role: 'lead' }] })
    // 修复前：'BETA-222' → `BETA - 222` 交给 FTS5，'-' 当 NOT → no such column: 222
    const rows = mgr.recallOtherTeamsMemory('ch-b', 'lead-1', { query: 'BETA-222', limit: 5 })
    assert.equal(rows.length, 1, '带连字符的查询必须正常命中')
    assert.equal(rows[0]!['channelId'], 'ch-a')
    assert.equal(rows[0]!['visibility'], 'cross-channel')
    // 其它 FTS 元字符同样不得炸
    for (const q of ['BETA:222', 'BETA*222', '(BETA)', '"BETA"']) {
      assert.doesNotThrow(() => mgr.recallOtherTeamsMemory('ch-b', 'lead-1', { query: q, limit: 5 }), `查询 ${q} 不得抛错`)
    }
  }
  finally {
    db.close()
  }
})

test('共享区显式检索：owner 级 global 人工行跨频道可读（非工业模式亦可），他人 owner 不可见', () => {
  const { db, repo } = fixture([
    { id: 'ch-a', owner: 'u-1' },
    { id: 'ch-b', owner: 'u-1' },
    { id: 'ch-c', owner: 'u-2' },
  ])
  try {
    const mine = repo.upsert({
      channelId: 'ch-a', agentId: '__team__', kind: 'semantic',
      title: '全域共享基线', titleFts: '全 域 共 享 基 线',
      content: 'GLOBALZONE777 全厂共享保压 88MPa 壁厚 2.18mm',
      importance: 0.9, dedupKey: 'ws:mine', sessionId: '', ownerUserId: 'u-1',
    }).id
    db.prepare(`UPDATE agent_memories SET scope_kind='global' WHERE id=?`).run(mine)
    const other = repo.upsert({
      channelId: 'ch-c', agentId: '__team__', kind: 'semantic',
      title: '别人的全域基线', titleFts: '别 人 的 全 域 基 线',
      content: 'GLOBALZONE777 别人家的保压 70MPa',
      importance: 0.9, dedupKey: 'ws:other', sessionId: '', ownerUserId: 'u-2',
    }).id
    db.prepare(`UPDATE agent_memories SET scope_kind='global' WHERE id=?`).run(other)

    const mgr = shim(db, repo, {
      'ch-b': [{ id: 'worker-1', role: 'worker' }],
      'ch-c': [{ id: 'worker-2', role: 'worker' }],
    })
    // 非工业频道也能读共享区（修前：searchSharedExperience 一律 return []，与 L2 自动注入口径不一致）
    Object.assign(mgr as unknown as Record<string, unknown>, { channelModeForAgent: () => 'generic', channelModeOf: () => 'generic' })
    const rows = mgr.searchSharedExperience('ch-b', 'worker-1', { query: 'GLOBALZONE777', scope: 'global' })
    assert.equal(rows.length, 1, `共享区应返回 1 条（实际 ${rows.length}）`)
    assert.equal(rows[0]!['channelId'], 'ch-a')
    assert.equal(rows[0]!['scopeKind'], 'global')
    // 他人 owner：行级 owner 严格匹配 → 不可见
    const foreign = mgr.searchSharedExperience('ch-c', 'worker-2', { query: 'GLOBALZONE777', scope: 'global' })
    assert.equal(foreign.length, 1)
    assert.equal(foreign[0]!['channelId'], 'ch-c', 'u-2 只能读到自己的共享行')
    // line/product 在非工业模式仍 fail-closed
    assert.equal(mgr.searchSharedExperience('ch-b', 'worker-1', { query: 'GLOBALZONE777', scope: 'line' }).length, 0)
  }
  finally {
    db.close()
  }
})

test('显式跨频道检索遵守 memory_access_mode：disabled 一律不读、isolated 不读共享区/经验', () => {
  const { db, repo } = fixture([
    { id: 'ch-a', owner: 'u-1' },
    { id: 'ch-b', owner: 'u-1' },
  ])
  try {
    const mine = repo.upsert({
      channelId: 'ch-a', agentId: '__team__', kind: 'semantic',
      title: '访问模式阀共享基线', titleFts: '访 问 模 式 阀 共 享 基 线',
      content: 'MODEZONE777 共享区基线 保压 88MPa',
      importance: 0.9, dedupKey: 'ws:mode', sessionId: '', ownerUserId: 'u-1',
    }).id
    db.prepare(`UPDATE agent_memories SET scope_kind='global' WHERE id=?`).run(mine)
    const mgr = shim(db, repo, { 'ch-b': [{ id: 'worker-1', role: 'worker' }] })
    Object.assign(mgr as unknown as Record<string, unknown>, { channelModeForAgent: () => 'generic', channelModeOf: () => 'generic' })

    db.prepare(`UPDATE channels SET memory_access_mode = 'inherit' WHERE id = 'ch-b'`).run()
    assert.equal(mgr.searchSharedExperience('ch-b', 'worker-1', { query: 'MODEZONE777', scope: 'global' }).length, 1, 'inherit 可读')
    for (const mode of ['isolated', 'disabled']) {
      db.prepare(`UPDATE channels SET memory_access_mode = ? WHERE id = 'ch-b'`).run(mode)
      assert.equal(
        mgr.searchSharedExperience('ch-b', 'worker-1', { query: 'MODEZONE777', scope: 'global' }).length,
        0,
        `${mode} 下不得显式读取 owner 共享区（评审 P1 回归）`,
      )
    }
    db.prepare(`UPDATE channels SET memory_access_mode = 'readonly' WHERE id = 'ch-b'`).run()
    assert.equal(mgr.searchSharedExperience('ch-b', 'worker-1', { query: 'MODEZONE777', scope: 'global' }).length, 1, 'readonly 只禁写，读应放行')
  }
  finally {
    db.prepare(`UPDATE channels SET memory_access_mode = 'inherit'`).run()
    db.close()
  }
})
