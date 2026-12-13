/**
 * 资料空间检索/作用域/工具回归（R34）：
 *  - 默认全开 + exclude 覆盖 + 后建空间自动生效；
 *  - 跨工作区私有可用、别的工作区 workspace-visible 不可用；
 *  - 共享会话私有空间自动停用（恢复单人回归）；
 *  - 检索只含生效集、引用格式、denied/no_hits/not_ready/space_unavailable；
 *  - kb_space_search 预算与失败契约；知识开关分类。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { openWorkshopDb } from '../server/services/workshop/db/database/open'
import { createUserRepo } from '../server/services/workshop/db/user.repo'
import { createSpacesRepo, type SpacesRepo } from '../server/services/workshop/spaces/repo'
import { overridesForDesiredSet, resolveSpaceScope } from '../server/services/workshop/spaces/scope'
import { searchSpaces } from '../server/services/workshop/spaces/search'
import { spaceManifestForScope } from '../server/services/workshop/spaces/manifest'
import { handleKbSpaceSearch, resetSpaceSearchBudget } from '../server/services/workshop/agents/host-tool-bridge/tools/spaces'
import { isKnowledgeTool } from '../shared/agent-personalization'

function setup(options: { shared?: boolean, unbound?: boolean } = {}) {
  const db = openWorkshopDb(':memory:')
  const users = createUserRepo(db)
  const ws1 = users.createWorkspace('u1', '工作区一')
  const ws2 = users.createWorkspace('u1', '工作区二')
  const repo = createSpacesRepo(db)
  db.prepare(`INSERT INTO channel_sessions(id, channel_id, workspace_id, title, created_at) VALUES ('s1', 'ch1', ?, '会话', '2026-01-01T00:00:00Z')`)
    .run(options.unbound ? null : ws1.id)
  db.prepare(`INSERT INTO channel_sessions(id, channel_id, workspace_id, title, created_at) VALUES ('s2', 'ch1', ?, '共享会话', '2026-01-01T00:00:00Z')`)
    .run(ws1.id)
  db.prepare(`INSERT INTO session_members(session_id, user_id, role, status, created_at) VALUES ('s2', 'u1', 'owner', 'active', '2026-01-01T00:00:00Z')`).run()
  if (options.shared) {
    db.prepare(`INSERT INTO session_members(session_id, user_id, role, status, created_at) VALUES ('s2', 'u2', 'member', 'active', '2026-01-01T00:00:00Z')`).run()
  }
  return { db, repo, ws1, ws2 }
}

function addReadyDocument(repo: SpacesRepo, spaceId: string, owner: string, workspaceId: string, docId: string, content: string): void {
  const doc = repo.insertDocument({
    spaceId, ownerUserId: owner, workspaceId, name: `${docId}.md`, mime: 'text/markdown', ext: 'md',
    sizeBytes: content.length, contentSha256: `sha-${docId}`, blobPath: `/tmp/${docId}.md`, status: 'parsing',
  })
  const version = repo.insertVersion({ documentId: doc.id, version: 1, contentSha256: doc.contentSha256, parser: 'markdown', parserVersion: '1', charCount: content.length, pageCount: 1 })
  repo.insertChunks([{
    id: `${doc.id}-c0`, versionId: version.id, documentId: doc.id, spaceId, ownerUserId: owner, workspaceId,
    chunkIndex: 0, headingPath: '合同 > 违约', pageFrom: 3, pageTo: 3, charStart: 0, charEnd: content.length,
    tokenCount: content.length, title: '违约', content, contentSha256: `${doc.contentSha256}:0`,
  }])
  repo.updateDocument(doc.id, owner, { status: 'ready', chunkCount: 1, charCount: content.length, pageCount: 1 })
}

test('scope defaults to all eligible spaces and stores only exclusions', () => {
  const { db, repo, ws1, ws2 } = setup()
  const contract = repo.createSpace({ ownerUserId: 'u1', workspaceId: ws1.id, name: '合同' })
  const crossPrivate = repo.createSpace({ ownerUserId: 'u1', workspaceId: ws2.id, name: '跨区私有' })
  const crossVisible = repo.createSpace({ ownerUserId: 'u1', workspaceId: ws2.id, name: '跨区可见', visibility: 'workspace' })
  const scope = resolveSpaceScope(db, repo, 'ch1', 's1')
  assert.equal(scope.kind, 'ok')
  if (scope.kind !== 'ok') return
  assert.deepEqual(scope.scope.effective.map(s => s.id).sort(), [contract.id, crossPrivate.id].sort())
  assert.ok(!scope.scope.effective.some(s => s.id === crossVisible.id))
  // 排除 contract 后仍保留跨区私有
  repo.replaceOverrides('s1', [{ spaceId: contract.id, state: 'exclude' }], 'u1')
  const second = resolveSpaceScope(db, repo, 'ch1', 's1')
  assert.equal(second.kind, 'ok')
  if (second.kind !== 'ok') return
  assert.deepEqual(second.scope.effective.map(s => s.id), [crossPrivate.id])
  // 后建空间自动生效
  const later = repo.createSpace({ ownerUserId: 'u1', workspaceId: ws1.id, name: '后建' })
  const third = resolveSpaceScope(db, repo, 'ch1', 's1')
  assert.equal(third.kind, 'ok')
  if (third.kind !== 'ok') return
  assert.ok(third.scope.effective.some(s => s.id === later.id))
})

test('shared session drops private spaces and restores them when alone', () => {
  const { db, repo, ws1 } = setup({ shared: true })
  const priv = repo.createSpace({ ownerUserId: 'u1', workspaceId: ws1.id, name: '私有' })
  const visible = repo.createSpace({ ownerUserId: 'u1', workspaceId: ws1.id, name: '共享', visibility: 'workspace' })
  const shared = resolveSpaceScope(db, repo, 'ch1', 's2')
  assert.equal(shared.kind, 'ok')
  if (shared.kind !== 'ok') return
  assert.equal(shared.scope.shared, true)
  assert.deepEqual(shared.scope.effective.map(s => s.id), [visible.id])
  assert.equal(shared.scope.droppedPrivate, 1)
  db.prepare(`UPDATE session_members SET status = 'left' WHERE session_id = 's2' AND user_id = 'u2'`).run()
  const solo = resolveSpaceScope(db, repo, 'ch1', 's2')
  assert.equal(solo.kind, 'ok')
  if (solo.kind !== 'ok') return
  assert.deepEqual(solo.scope.effective.map(s => s.id).sort(), [priv.id, visible.id].sort())
})

test('unbound session and channel mismatch are honest', () => {
  const { db, repo } = setup({ unbound: true })
  assert.equal(resolveSpaceScope(db, repo, 'ch1', 's1').kind, 'unbound')
  assert.equal(resolveSpaceScope(db, repo, 'other', 's1').kind, 'none')
  assert.equal(resolveSpaceScope(db, repo, 'ch1', 'missing').kind, 'none')
})

test('overridesForDesiredSet rejects foreign spaces and encodes exclusions', () => {
  const { db, repo, ws1 } = setup()
  const a = repo.createSpace({ ownerUserId: 'u1', workspaceId: ws1.id, name: 'A' })
  const b = repo.createSpace({ ownerUserId: 'u1', workspaceId: ws1.id, name: 'B' })
  const scope = resolveSpaceScope(db, repo, 'ch1', 's1')
  assert.equal(scope.kind, 'ok')
  if (scope.kind !== 'ok') return
  const entries = overridesForDesiredSet(scope.scope, [a.id])
  assert.deepEqual(entries, [{ spaceId: b.id, state: 'exclude' }])
  assert.throws(() => overridesForDesiredSet(scope.scope, ['foreign']), /不属于本工作区会话/)
})

test('search returns cited hits only from effective spaces', async () => {
  const { db, repo, ws1, ws2 } = setup()
  const space = repo.createSpace({ ownerUserId: 'u1', workspaceId: ws1.id, name: '合同资料' })
  repo.setDefault(space.id, 'u1')
  addReadyDocument(repo, space.id, 'u1', ws1.id, 'doc1', '合同违约金比例为百分之五，逾期按日计息。')
  const scope = resolveSpaceScope(db, repo, 'ch1', 's1')
  assert.equal(scope.kind, 'ok')
  if (scope.kind !== 'ok') return
  const result = await searchSpaces({ repo, scope: scope.scope, query: '违约金比例', topK: 5, embedder: null })
  assert.equal(result.status, 'ok')
  assert.ok(result.hits.length >= 1)
  const hit = result.hits[0]!
  assert.match(hit.ref, new RegExp(`^space:${space.id}/doc:${hit.documentId}#c0$`))
  assert.match(hit.excerpt, /违约金比例/)
  // 越界 space_ids → denied，零命中（不回退）
  const denied = await searchSpaces({ repo, scope: scope.scope, query: '违约金', spaceIds: ['other-space'], embedder: null })
  assert.equal(denied.status, 'denied')
  assert.deepEqual(denied.deniedSpaceIds, ['other-space'])
  assert.equal(denied.hits.length, 0)
  // 无关查询 → no_hits
  const empty = await searchSpaces({ repo, scope: scope.scope, query: '量子纠缠', embedder: null })
  assert.equal(empty.status, 'no_hits')
  // 另一工作区的 workspace-visible 空间不可见：删除本空间后 → space_unavailable
  repo.softDeleteSpace(space.id, 'u1')
  const gone = resolveSpaceScope(db, repo, 'ch1', 's1')
  assert.equal(gone.kind, 'ok')
  if (gone.kind !== 'ok') return
  const missing = await searchSpaces({ repo, scope: gone.scope, query: '违约金', embedder: null })
  assert.equal(missing.status, 'space_unavailable')
  void ws2
})

test('search is not_ready while documents are parsing and excludes failed spaces', async () => {
  const { db, repo, ws1 } = setup()
  const space = repo.createSpace({ ownerUserId: 'u1', workspaceId: ws1.id, name: 'S' })
  repo.insertDocument({
    spaceId: space.id, ownerUserId: 'u1', workspaceId: ws1.id, name: 'a.pdf', mime: 'application/pdf', ext: 'pdf',
    sizeBytes: 10, contentSha256: 'h', blobPath: '/tmp/a.pdf', status: 'parsing',
  })
  const scope = resolveSpaceScope(db, repo, 'ch1', 's1')
  assert.equal(scope.kind, 'ok')
  if (scope.kind !== 'ok') return
  const result = await searchSpaces({ repo, scope: scope.scope, query: '合同', embedder: null })
  assert.equal(result.status, 'not_ready')
  assert.deepEqual(result.spaces.map(s => [s.ready, s.total]), [[0, 1]])
})

test('manifest is bounded and never contains document bodies', () => {
  const { db, repo, ws1 } = setup()
  const space = repo.createSpace({ ownerUserId: 'u1', workspaceId: ws1.id, name: '合同资料' })
  addReadyDocument(repo, space.id, 'u1', ws1.id, 'doc1', '机密条款绝密正文不得出现在清单')
  const scope = resolveSpaceScope(db, repo, 'ch1', 's1')
  assert.equal(scope.kind, 'ok')
  if (scope.kind !== 'ok') return
  const manifest = spaceManifestForScope(repo, scope.scope)
  assert.match(manifest, /合同资料/)
  assert.match(manifest, /就绪 1\/1/)
  assert.match(manifest, /doc1\.md/)
  assert.doesNotMatch(manifest, /绝密正文/)
  assert.match(manifest, /kb_space_search/)
})

test('kb_space_search enforces budget and failure contract', async () => {
  resetSpaceSearchBudget()
  const { db, repo, ws1 } = setup()
  const space = repo.createSpace({ ownerUserId: 'u1', workspaceId: ws1.id, name: '合同资料' })
  addReadyDocument(repo, space.id, 'u1', ws1.id, 'doc1', '合同违约金比例为百分之五。')
  const ok = await handleKbSpaceSearch({ query: '违约金比例' }, 'ch1', 's1', { db, embedder: null })
  assert.ok(!ok.isError)
  assert.match(ok.text, /status=ok/)
  assert.match(ok.text, /\[space:/)
  assert.match(ok.text, /引用只允许使用下列 ref/)
  const second = await handleKbSpaceSearch({ query: '逾期' }, 'ch1', 's1', { db, embedder: null })
  assert.ok(!second.isError)
  const third = await handleKbSpaceSearch({ query: '利息' }, 'ch1', 's1', { db, embedder: null })
  assert.equal(third.isError, true)
  assert.match(third.text, /上限/)
  // 无会话上下文 / 未绑定 → 明确不可用
  const noSession = await handleKbSpaceSearch({ query: 'x' }, 'ch1', null, { db, embedder: null })
  assert.equal(noSession.isError, true)
  const unboundDb = setup({ unbound: true })
  const unbound = await handleKbSpaceSearch({ query: 'x' }, 'ch1', 's1', { db: unboundDb.db, embedder: null })
  assert.match(unbound.text, /未绑定工作区/)
  // 越界 space_ids → denied
  resetSpaceSearchBudget()
  const denied = await handleKbSpaceSearch({ query: '违约金', space_ids: ['foreign'] }, 'ch1', 's1', { db, embedder: null })
  assert.equal(denied.isError, true)
  assert.match(denied.text, /status=denied/)
  // 知识开关分类
  assert.equal(isKnowledgeTool('kb_space_search'), true)
})

test('private spaces stay off when someone other than the owner can read the session', () => {
  const { db, repo, ws1 } = setup()
  // 频道 owner 与工作区 owner 不同：频道 owner/admin 始终可读会话
  db.prepare(`INSERT INTO channels(id, name, description, scenario_prompt, llm_json, workspace, enabled, version, line_id, owner_user_id, created_at, updated_at)
    VALUES ('ch1','c','','','','{}',1,1,'','u2','2026-01-01T00:00:00Z','2026-01-01T00:00:00Z')`).run()
  const priv = repo.createSpace({ ownerUserId: 'u1', workspaceId: ws1.id, name: '私有' })
  const visible = repo.createSpace({ ownerUserId: 'u1', workspaceId: ws1.id, name: '共享', visibility: 'workspace' })
  const scope = resolveSpaceScope(db, repo, 'ch1', 's1')
  assert.equal(scope.kind, 'ok')
  if (scope.kind !== 'ok') return
  assert.equal(scope.scope.shared, true)
  assert.deepEqual(scope.scope.effective.map(space => space.id), [visible.id])
  assert.deepEqual(scope.scope.selectable.map(space => space.id), [visible.id])
  // 公开会话同样视为共享（频道成员可读）
  db.prepare(`UPDATE channel_sessions SET visibility = 'channel' WHERE id = 's2'`).run()
  const publicScope = resolveSpaceScope(db, repo, 'ch1', 's2')
  assert.equal(publicScope.kind, 'ok')
  if (publicScope.kind !== 'ok') return
  assert.equal(publicScope.scope.shared, true)
  assert.ok(!publicScope.scope.effective.some(space => space.visibility === 'private'))
  void priv
})

test('saving a shared session does not persist exclusions for auto-disabled private spaces', () => {
  const { db, repo, ws1 } = setup({ shared: true })
  const priv = repo.createSpace({ ownerUserId: 'u1', workspaceId: ws1.id, name: '私有' })
  const visible = repo.createSpace({ ownerUserId: 'u1', workspaceId: ws1.id, name: '共享', visibility: 'workspace' })
  const scope = resolveSpaceScope(db, repo, 'ch1', 's2')
  assert.equal(scope.kind, 'ok')
  if (scope.kind !== 'ok') return
  const entries = overridesForDesiredSet(scope.scope, [visible.id])
  assert.deepEqual(entries, [])
  assert.equal(repo.listOverrides('s2').length, 0)
  void priv
})
