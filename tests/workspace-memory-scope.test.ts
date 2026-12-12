/**
 * R33 B3 工作区记忆作用域:
 *   - disabled:绑定工作区(memory.mode=disabled)的会话不读不写,且**行绝不删除**;
 *   - workspace:L2 共享区/跨频道读取只看工作区挂载频道集合(集合外不可见);
 *   - 两个工作区互不影响;未绑定会话(inherit)与工作区默认(inherit)行为字节级不变。
 * 面向 repo.memoryAccessMode / repo.searchWorkspaceShared / AgentMemory.recall(L2)/ 写入门。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

process.env.AGENTWORKSHOP_TEST = '1'
process.env.AW_MODE = 'home'
process.env.AW_HOME = mkdtempSync(join(tmpdir(), 'aw-ws-memory-scope-'))
delete process.env.AW_BENCH_MODE
delete process.env.AW_MEMORY_GRAPH_RETRIEVAL

const { openWorkshopDb } = await import('../server/services/workshop/db/database')
const { createMemoryRepo } = await import('../server/services/workshop/db/memory.repo')
const { createChannelSessionRepo } = await import('../server/services/workshop/db/channel-session.repo')
const { createWorkspaceSettingsRepo, workspaceKnowledgeScopeFor, workspaceMemoryScopeOf } = await import('../server/services/workshop/db/workspace-settings.repo')
const { AgentMemory, segmentCJK } = await import('../server/services/workshop/runtime/memory')
const { buildMatchQuery } = await import('../server/services/workshop/runtime/memory/helpers')

const db = openWorkshopDb(':memory:')
const NOW = new Date().toISOString()
const OWNER = 'u1'

// 频道 c1/c2/c3 同 owner;c1+c2 挂到 ws1(memory=workspace),c1 挂到 ws2(memory=disabled)。
for (const id of ['c1', 'c2', 'c3']) {
  db.prepare(`INSERT INTO channels (id, name, description, scenario_prompt, llm_json, workspace, enabled, version, line_id, owner_user_id, memory_access_mode, created_at, updated_at)
    VALUES (?, ?, '', '', '', '{}', 1, 1, '', ?, 'inherit', ?, ?)`).run(id, id, OWNER, NOW, NOW)
}
const usersRepo = (await import('../server/services/workshop/db/user.repo')).createUserRepo(db)
const ws1 = usersRepo.createWorkspace(OWNER, 'WS-scope')
usersRepo.mountChannel(ws1.id, 'c1')
usersRepo.mountChannel(ws1.id, 'c2')
const ws2 = usersRepo.createWorkspace(OWNER, 'WS-disabled')
usersRepo.mountChannel(ws2.id, 'c1')
const wsSettings = createWorkspaceSettingsRepo(db)
wsSettings.updateOwned(ws2.id, OWNER, { ...(wsSettings.byWorkspaceId(ws2.id)!), memory: { mode: 'disabled' } })
// ws1 保持默认(inherit)用于默认值对照;再建一个 workspace 模式的设置面:
const ws3 = usersRepo.createWorkspace(OWNER, 'WS-workspace-mode')
usersRepo.mountChannel(ws3.id, 'c1')
usersRepo.mountChannel(ws3.id, 'c2')
wsSettings.updateOwned(ws3.id, OWNER, { ...(wsSettings.byWorkspaceId(ws3.id)!), memory: { mode: 'workspace' } })

const memRepo = createMemoryRepo(db)

const sessions = createChannelSessionRepo(db)
function makeSession(channelId: string, workspaceId: string | null): string {
  const row = sessions.create({ channelId, title: `s-${channelId}-${workspaceId ?? 'none'}`, memberMap: { base: 'clone' }, createdBy: OWNER, workspaceId })
  return row.id
}
// c1 上三个会话:未绑定(legacy)/绑定 ws2(disabled)/绑定 ws3(workspace);c2 一个未绑定会话。
const sLegacy = makeSession('c1', null)
const sDisabled = makeSession('c1', ws2.id)
const sWorkspace = makeSession('c1', ws3.id)
const sC2 = makeSession('c2', null)

/** owner 级共享区行(scope_kind='global',跨频道可被 searchWorkspaceShared 命中)。 */
function insertGlobal(id: string, channelId: string, title: string, ownerUserId = OWNER): void {
  db.prepare(`INSERT INTO agent_memories(id, channel_id, agent_id, kind, title, title_fts, content, importance,
      session_id, dedup_key, scope_kind, scope_key, status, author_kind, pinned, created_at, updated_at, last_accessed_at, owner_user_id)
    VALUES (?, ?, '__team__', 'semantic', ?, ?, ?, 0.9, '', ?, 'global', '', 'active', 'human', 0, ?, ?, ?, ?)`)
    .run(id, channelId, title, segmentCJK(title), segmentCJK(`${title} 正文`), `g:${id}`, NOW, NOW, NOW, ownerUserId)
}
insertGlobal('g-c1', 'c1', '共享区 c1 泵振动基线')
insertGlobal('g-c2', 'c2', '共享区 c2 干燥风门经验')
insertGlobal('g-c3', 'c3', '共享区 c3 未挂载频道秘密')

function titleIds(rows: Array<{ id: string }>): Set<string> {
  return new Set(rows.map(r => r.id))
}

test('workspaceMemoryScopeOf:绑定推导 + 失败/未绑定 → null(legacy 口径)', () => {
  const wsScope = workspaceMemoryScopeOf(db, sWorkspace)
  assert.equal(wsScope?.workspaceId, ws3.id)
  assert.equal(wsScope?.mode, 'workspace')
  assert.deepEqual([...wsScope!.channelIds].sort(), ['c1', 'c2'], '挂载集合来自 workspace_channels')
  assert.equal(workspaceMemoryScopeOf(db, sLegacy), null, '未绑定 → null')
  assert.equal(workspaceMemoryScopeOf(db, null), null)
  assert.equal(workspaceMemoryScopeOf(db, 'cs-missing'), null, '会话不存在 → null(legacy)')
})

test('memoryAccessMode:disabled 工作区覆盖为 disabled;workspace/inherit 不改 legacy 结果;查找失败回退', () => {
  assert.equal(memRepo.memoryAccessMode('c1', sDisabled), 'disabled', '工作区 disabled → 不读不写')
  assert.equal(memRepo.memoryAccessMode('c1', sWorkspace), 'inherit', 'workspace 模式不改访问档位(跨频道面单独收口)')
  assert.equal(memRepo.memoryAccessMode('c1', sLegacy), 'inherit', '未绑定 → legacy')
  assert.equal(memRepo.memoryAccessMode('c1', 'cs-missing'), 'inherit', '会话不存在 → legacy')
  // disabled 工作区覆盖 channel/session 的非 disabled 档位(更严格者胜)
  db.prepare(`UPDATE channels SET memory_access_mode = 'readonly' WHERE id = 'c1'`).run()
  assert.equal(memRepo.memoryAccessMode('c1', sDisabled), 'disabled', '工作区 disabled 覆盖 channel readonly')
  db.prepare(`UPDATE channels SET memory_access_mode = 'inherit' WHERE id = 'c1'`).run()
  // 两个工作区互不影响:同一频道不同会话,按各自绑定生效
  assert.equal(memRepo.memoryAccessMode('c1', sLegacy), 'inherit')
  assert.equal(memRepo.memoryAccessMode('c1', sDisabled), 'disabled')
})

test('searchWorkspaceShared:workspace 模式按挂载集合过滤(集合内可见,集合外不可见);legacy 全量', () => {
  const matchQuery = buildMatchQuery('共享区')!
  const all = titleIds(memRepo.searchWorkspaceShared(matchQuery, OWNER, 20))
  assert.deepEqual([...all].sort(), ['g-c1', 'g-c2', 'g-c3'], 'legacy 口径 owner 级共享区三行全可命中')

  const scoped = titleIds(memRepo.searchWorkspaceShared(matchQuery, OWNER, 20, null, ['c1', 'c2']))
  assert.deepEqual([...scoped].sort(), ['g-c1', 'g-c2'], 'workspace 模式只看挂载频道集合')

  const empty = memRepo.searchWorkspaceShared(matchQuery, OWNER, 20, null, [])
  assert.equal(empty.length, 0, '挂载集合为空 → 空集(绝不 owner-wide)')

  const ws2Scope = workspaceMemoryScopeOf(db, sDisabled)!
  const disabledSet = memRepo.searchWorkspaceShared(matchQuery, OWNER, 20, null, ws2Scope.channelIds)
  assert.deepEqual(titleIds(disabledSet), new Set(['g-c1']), 'ws2 只挂载 c1')
})

test('L2 自动注入:workspace 模式不注入挂载集合外的共享区行;disabled 整块不注入;legacy 不变', async () => {
  const memLegacy = new AgentMemory(createMemoryRepo(db), { channelId: 'c1', agentId: 'a1', sessionId: sLegacy, ownerUserId: OWNER })
  const legacyText = await memLegacy.recall('共享区')
  assert.ok(legacyText?.includes('c2 干燥风门') && legacyText?.includes('c3 未挂载频道秘密'), 'legacy:三行共享区都可注入')

  const memWs = new AgentMemory(createMemoryRepo(db), { channelId: 'c1', agentId: 'a1', sessionId: sWorkspace, ownerUserId: OWNER })
  const wsText = await memWs.recall('共享区')
  assert.ok(wsText?.includes('c2 干燥风门'), 'workspace:挂载集合内的 c2 行可见')
  assert.ok(!wsText?.includes('c3 未挂载频道秘密'), 'workspace:挂载集合外的 c3 行绝不出现')

  const memDisabled = new AgentMemory(createMemoryRepo(db), { channelId: 'c1', agentId: 'a1', sessionId: sDisabled, ownerUserId: OWNER })
  assert.equal(await memDisabled.recall('共享区'), null, 'disabled:整块不读')
})

test('disabled 工作区:不读不写,行保留(绝不删除)', async () => {
  const before = Number(db.prepare('SELECT count(*) AS n FROM agent_memories').get()?.n ?? 0)
  const mem = new AgentMemory(createMemoryRepo(db), { channelId: 'c1', agentId: 'a-ws-disabled', sessionId: sDisabled, ownerUserId: OWNER })
  await assert.rejects(
    () => mem.save({ title: '禁写沉淀', content: '不应写入', scope: 'private' }),
    /disabled/,
    'disabled 工作区会话写入必须被拒',
  )
  assert.equal(await mem.recall('共享区'), null, 'disabled 不读')
  await mem.recordTaskOutcome({
    id: 't-1', channelId: 'c1', title: '任务', description: '', state: 'COMPLETED',
    artifacts: [], history: [],
  } as never)
  await mem.recordDialog({ messageId: 'm-1', parts: [{ text: '问' }] } as never, '答', sDisabled)
  const after = Number(db.prepare('SELECT count(*) AS n FROM agent_memories').get()?.n ?? 0)
  assert.equal(after, before, '不写:行数不变')
  assert.equal(db.prepare(`SELECT count(*) AS n FROM agent_memories WHERE title LIKE '%共享区%'`).get()?.n >= 3, true, '绝不删除:既有行全部保留')
})

test('workspace 知识作用域推导:绑定+启用才有 scope;memory 模式不影响;未绑定/关闭 → null', () => {
  wsSettings.updateOwned(ws3.id, OWNER, { ...(wsSettings.byWorkspaceId(ws3.id)!), knowledge: { enabled: true, mode: 'workspace' } })
  const scope = workspaceKnowledgeScopeFor(db, 'c1', sWorkspace)
  assert.equal(scope?.workspaceId, ws3.id)
  assert.equal(scope?.mode, 'workspace')
  assert.match(scope?.libraryName ?? '', /^aw-ws-/, '库名确定性派生自 workspaceId')
  // knowledge 关闭(默认)→ null
  assert.equal(workspaceKnowledgeScopeFor(db, 'c1', sLegacy), null, '未绑定 → null')
  assert.equal(workspaceKnowledgeScopeFor(db, 'c2', sC2), null, '绑定但 knowledge 未启用 → null')
  assert.equal(workspaceKnowledgeScopeFor(db, 'c3', sWorkspace), null, 'channel 与会话不符 → null')
  assert.equal(workspaceKnowledgeScopeFor(db, 'c1', null), null)
})
