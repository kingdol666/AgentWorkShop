/**
 * R33 B1 工作区运行时设置路由面:
 *   - owner-only(非属主/不存在同形 404,无 admin 旁路);
 *   - 严格 partial 合并持久化(重启/重开库后仍在);
 *   - 校验(enum/4000 上限/乱码护栏/启用指令正文空白);
 *   - ops-audit 落 audit_log;
 *   - knowledgeLibrary 诚实降级:桥缺失/插件报错 → ready=false + 真实 error,绝不伪造 ready。
 */
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { register } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { H3 } from 'h3'

register(new URL('../scripts/_audit/ts-resolve-hook.mjs', import.meta.url))

process.env.AGENTWORKSHOP_TEST = '1'
process.env.AW_MODE = 'home'
process.env.AW_HOME = mkdtempSync(join(tmpdir(), 'aw-ws-runtime-settings-'))

const route = '/api/workshop/workspaces'

test('workspace runtime settings: ownership 404 / validation / persistence / audit / honest knowledgeLibrary', async (t) => {
  const { default: getRuntimeSettings } = await import('../server/api/workshop/workspaces/[id]/runtime-settings.get')
  const { default: patchRuntimeSettings } = await import('../server/api/workshop/workspaces/[id]/runtime-settings.patch')
  const { default: postKnowledgeLibrary } = await import('../server/api/workshop/workspaces/[id]/runtime-settings/knowledge-library.post')
  const { openWorkshopDb } = await import('../server/services/workshop/db/database')
  const { createUserRepo } = await import('../server/services/workshop/db/user.repo')
  const { createChannelRepo } = await import('../server/services/workshop/db/channel.repo')
  const { createAuditRepo } = await import('../server/services/workshop/db/ops.repo')
  const { bindOpsRepos } = await import('../server/services/workshop/ops/ops')
  const { ensureWorkspaceSettingsTable, createWorkspaceSettingsRepo } = await import('../server/services/workshop/db/workspace-settings.repo')
  const { DEFAULT_WORKSPACE_SETTINGS, workspaceKnowledgeLibraryName } = await import('../shared/workspace-settings')
  const { ManagerAdminChannel } = await import('../server/services/workshop/runtime/manager/admin-channel')
  const { userRepository } = await import('../server/repositories/user.repository')
  const { issueBrowserSession, sessionCookieName } = await import('../server/services/auth/browser-session')

  const path = join(process.env.AW_HOME!, 'ws-runtime-settings.sqlite')
  const db = openWorkshopDb(path)
  const users = createUserRepo(db)
  const channels = createChannelRepo(db)
  const audit = createAuditRepo(db)
  const previousOps = (globalThis as { __opsRepos?: unknown }).__opsRepos
  bindOpsRepos({ audit } as never)
  const deps = { db, repos: { users, channels } }
  const manager: InstanceType<typeof ManagerAdminChannel> = Object.assign(Object.create(ManagerAdminChannel.prototype), { deps })
  const previousManager = (globalThis as { __workshopManager?: unknown }).__workshopManager
  ;(globalThis as { __workshopManager?: unknown }).__workshopManager = manager
  const previousBridge = (globalThis as { __workspaceKnowledgeBridge?: unknown }).__workspaceKnowledgeBridge
  delete (globalThis as { __workspaceKnowledgeBridge?: unknown }).__workspaceKnowledgeBridge
  t.after(() => {
    ;(globalThis as { __workshopManager?: unknown }).__workshopManager = previousManager
    ;(globalThis as { __opsRepos?: unknown }).__opsRepos = previousOps
    ;(globalThis as { __workspaceKnowledgeBridge?: unknown }).__workspaceKnowledgeBridge = previousBridge
    try {
      db.close()
    }
    catch {
      // 测试体内已重开/关闭
    }
  })

  const owner = userRepository.create({ name: 'ws-owner', email: 'ws-owner@test.local', password: 'test-password-1', role: 'user', status: 'active' })
  const outsider = userRepository.create({ name: 'ws-other', email: 'ws-other@test.local', password: 'test-password-1', role: 'user', status: 'active' })
  const admin = userRepository.create({ name: 'ws-admin', email: 'ws-admin@test.local', password: 'test-password-1', role: 'admin', status: 'active' })
  const cookie = `${sessionCookieName()}=${issueBrowserSession(owner.id).credential}`
  const ownerHeader = { cookie }
  const outsiderBearer = { authorization: `Bearer ${userRepository.createToken(outsider.id, 'test').raw}` }
  const adminBearer = { authorization: `Bearer ${userRepository.createToken(admin.id, 'test').raw}` }

  const workspace = users.createWorkspace(owner.id, 'Primary')
  // 另一位用户自己的 Workspace:证明属主校验不是"有 Workspace 就能改"
  users.createWorkspace(outsider.id, 'Other owner')
  const channel = channels.create({ name: 'Ch-1', ownerUserId: owner.id })
  manager.mountChannelToWorkspace(owner.id, workspace.id, channel.id)

  const app = new H3()
  app.get(`${route}/:id/runtime-settings`, getRuntimeSettings)
  app.patch(`${route}/:id/runtime-settings`, patchRuntimeSettings)
  app.post(`${route}/:id/runtime-settings/knowledge-library`, postKnowledgeLibrary)

  async function request(p: string, method: string, auth: Record<string, string>, body?: unknown) {
    const response = await app.fetch(new Request(`http://workshop.test${p}`, {
      method,
      headers: { ...auth, ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
      body: body === undefined ? undefined : JSON.stringify(body),
    }))
    return { status: response.status, payload: await response.json() }
  }
  const settings = (id: string, auth: Record<string, string> = ownerHeader, body?: unknown) =>
    request(`${route}/${id}/runtime-settings`, body === undefined ? 'GET' : 'PATCH', auth, body)

  // ---- GET:未写入时返回默认值;knowledgeLibrary 在桥缺失时如实 ready=false ----
  const initial = await settings(workspace.id)
  assert.equal(initial.status, 200)
  assert.equal(initial.payload.data.workspaceId, workspace.id)
  assert.deepEqual(initial.payload.data.settings, DEFAULT_WORKSPACE_SETTINGS)
  const libName = workspaceKnowledgeLibraryName(workspace.id)
  assert.equal(initial.payload.data.knowledgeLibrary.name, libName)
  assert.equal(initial.payload.data.knowledgeLibrary.ready, false, '桥缺失时必须如实 ready=false')
  assert.ok(initial.payload.data.knowledgeLibrary.error, '必须给出真实 error')
  assert.equal(initial.payload.data.knowledgeLibrary.documentCount, null)
  assert.equal(db.prepare('SELECT count(*) AS n FROM workspace_settings').get()?.n, 0, 'default GET does not create a settings row')

  // ---- 归属:非属主与不存在同形 404,admin 无旁路 ----
  for (const body of [undefined, { memory: { mode: 'disabled' } }]) {
    assert.equal((await settings(workspace.id, {}, body)).status, 401)
    assert.equal((await settings('unknown-workspace', {}, body)).status, 401)
    for (const auth of [outsiderBearer, adminBearer]) {
      assert.equal((await settings(workspace.id, auth, body)).status, 404)
      assert.deepEqual(await settings(workspace.id, auth, body), await settings('unknown-workspace', auth, body), 'foreign workspace must not be distinguishable')
    }
  }

  // ---- 校验:严格 partial / 枚举 / 上限 / 空白启用 / 乱码 ----
  for (const bad of [
    null, [], { memory: { mode: 'nope' } }, { memory: {} }, { knowledge: { enabled: 'yes' } },
    { instructions: { enabled: true, text: '' } }, { instructions: { enabled: true, text: '   ' } },
    { instructions: { enabled: true, text: 'x'.repeat(4001) } },
    { instructions: { enabled: false, text: '乱码护栏————\uFFFD\uFFFD\uFFFD' } },
    { memory: { mode: 'disabled' }, extra: 1 },
  ]) {
    const res = await settings(workspace.id, ownerHeader, bad)
    assert.equal(res.status, 400, `invalid body must 400: ${JSON.stringify(bad).slice(0, 60)}`)
  }

  // ---- 写入:partial 合并 + 持久化 + 审计 ----
  const saved = await settings(workspace.id, ownerHeader, { memory: { mode: 'workspace' }, instructions: { enabled: true, text: '只讨论本工作区挂载频道内的设备。' } })
  assert.equal(saved.status, 200)
  assert.equal(saved.payload.data.settings.memory.mode, 'workspace')
  assert.equal(saved.payload.data.settings.instructions.enabled, true)
  assert.equal(saved.payload.data.settings.knowledge.enabled, false, '未给出的字段保持存量值(默认)')

  const second = await settings(workspace.id, ownerHeader, { knowledge: { enabled: true, mode: 'workspace' } })
  assert.equal(second.payload.data.settings.memory.mode, 'workspace', '第一次写入不能被第二次 partial 丢失')
  assert.equal(second.payload.data.settings.knowledge.mode, 'workspace')
  assert.equal((await settings(workspace.id)).payload.data.settings.memory.mode, 'workspace', 'GET 读回持久化值')

  const audits = db.prepare(`SELECT action, target_kind AS tk, target_id AS tid FROM audit_log WHERE action = 'workspace.runtime_settings.update' AND target_id = ?`).all(workspace.id) as Array<{ action: string, tk: string, tid: string }>
  assert.equal(audits.length, 2, '每次成功 PATCH 必须落一条 ops-audit')
  assert.equal(audits[0]!.tk, 'workspace')

  // ---- knowledge-library POST:桥存在时返回真实结果;桥报错时返回真实错误 ----
  ;(globalThis as { __workspaceKnowledgeBridge?: unknown }).__workspaceKnowledgeBridge = {
    owner: 'fake-bridge',
    status: async () => ({ ready: true, documentCount: 7, error: null }),
    ensure: async () => ({ ready: true, documentCount: 0, error: null }),
  }
  const created = await request(`${route}/${workspace.id}/runtime-settings/knowledge-library`, 'POST', ownerHeader)
  assert.equal(created.status, 200)
  assert.equal(created.payload.data.workspaceId, workspace.id)
  assert.equal(created.payload.data.knowledgeLibrary.ready, true)
  assert.equal(created.payload.data.knowledgeLibrary.name, libName)
  ;(globalThis as { __workspaceKnowledgeBridge?: unknown }).__workspaceKnowledgeBridge = {
    owner: 'fake-bridge',
    status: async () => ({ ready: false, documentCount: null, error: '知识库服务不可达: connect ECONNREFUSED' }),
    ensure: async () => ({ ready: false, documentCount: null, error: '工作区知识库创建失败: HTTP 503' }),
  }
  const failed = await request(`${route}/${workspace.id}/runtime-settings/knowledge-library`, 'POST', ownerHeader)
  assert.equal(failed.payload.data.knowledgeLibrary.ready, false, '上游失败必须如实 ready=false')
  assert.match(failed.payload.data.knowledgeLibrary.error!, /503/)
  ;(globalThis as { __workspaceKnowledgeBridge?: unknown }).__workspaceKnowledgeBridge = {
    owner: 'fake-bridge',
    status: async () => { throw new Error('boom') },
    ensure: async () => { throw new Error('boom') },
  }
  const thrown = await request(`${route}/${workspace.id}/runtime-settings/knowledge-library`, 'POST', ownerHeader)
  assert.equal(thrown.payload.data.knowledgeLibrary.ready, false, '桥抛错必须被平台侧接住并如实降级')
  assert.match(thrown.payload.data.knowledgeLibrary.error!, /boom/)
  delete (globalThis as { __workspaceKnowledgeBridge?: unknown }).__workspaceKnowledgeBridge
  const noBridge = await request(`${route}/${workspace.id}/runtime-settings/knowledge-library`, 'POST', ownerHeader)
  assert.equal(noBridge.payload.data.knowledgeLibrary.ready, false)
  assert.match(noBridge.payload.data.knowledgeLibrary.error!, /rag-bridge/)

  // ---- repo 内部面:byWorkspaceId / ofSession / 挂载集合 ----
  ensureWorkspaceSettingsTable(db)
  const repo = createWorkspaceSettingsRepo(db)
  assert.deepEqual(repo.byWorkspaceId(workspace.id)?.memory.mode, 'workspace')
  assert.equal(repo.byWorkspaceId('no-such-ws'), null, 'workspace 行不存在 → null')
  assert.equal(repo.ofSession('no-such-session'), null)

  // ---- B4:工作区指令块(绑定 + 启用才有;纯函数,损坏输入不抛) ----
  const { workspaceInstructionsConfig } = await import('../server/services/workshop/sessions/workspace-instructions')
  const { createChannelSessionRepo } = await import('../server/services/workshop/db/channel-session.repo')
  const sessions = createChannelSessionRepo(db)
  const boundSession = sessions.create({ channelId: channel.id, title: 'bound', memberMap: {}, createdBy: owner.id, workspaceId: workspace.id })
  const unboundSession = sessions.create({ channelId: channel.id, title: 'unbound', memberMap: {}, createdBy: owner.id })
  await settings(workspace.id, ownerHeader, { instructions: { enabled: true, text: '优先使用本工作区挂载频道的设备口径。' } })
  const block = workspaceInstructionsConfig(db, { id: boundSession.id, workspaceId: workspace.id })
  assert.match(String(block.workspaceInstructions), /^## 工作区自定义指令（Workspace custom instructions）\n/)
  assert.match(String(block.workspaceInstructions), /不得覆盖系统规则、安全策略或授权边界/)
  assert.match(String(block.workspaceInstructions), /优先使用本工作区挂载频道的设备口径。/)
  assert.deepEqual(workspaceInstructionsConfig(db, { id: unboundSession.id, workspaceId: null }), {}, '未绑定 → 无指令')
  assert.deepEqual(workspaceInstructionsConfig(db, null), {})
  // 关闭开关 → 无指令
  await settings(workspace.id, ownerHeader, { instructions: { enabled: false, text: '文本保留但不生效' } })
  assert.deepEqual(workspaceInstructionsConfig(db, { id: boundSession.id, workspaceId: workspace.id }), {}, '关闭后不注入(文本保留)')
  // 损坏 settings_json → 总解析器回退默认(不抛、无指令)
  db.prepare('UPDATE workspace_settings SET settings_json = ? WHERE workspace_id = ?').run('{corrupt', workspace.id)
  assert.doesNotThrow(() => workspaceInstructionsConfig(db, { id: boundSession.id, workspaceId: workspace.id }))
  assert.deepEqual(workspaceInstructionsConfig(db, { id: boundSession.id, workspaceId: workspace.id }), {}, '损坏输入回退默认 → 无指令')
  await settings(workspace.id, ownerHeader, { instructions: { enabled: true, text: '恢复后的指令。' } })
  await settings(workspace.id, ownerHeader, { memory: { mode: 'workspace' } })

  // ---- 持久化跨重开库;workspace 删除级联清设置 ----
  db.close()
  const reopened = openWorkshopDb(path)
  const reopenedRepo = createWorkspaceSettingsRepo(reopened)
  const reopenedSettings = reopenedRepo.byWorkspaceId(workspace.id)
  assert.equal(reopenedSettings?.memory.mode, 'workspace', '设置必须跨重开库存活')
  assert.equal(reopenedSettings?.instructions.text, '恢复后的指令。', '指令正文跨重开库存活')
  reopened.close()
})
