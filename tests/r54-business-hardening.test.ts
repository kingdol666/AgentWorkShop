/**
 * R54 全业务模块加固回归:
 *  - 动态:最后管理员不变量、设备孪生 workspace 归属;
 *  - 静态契约:各业务路由/服务/前端/桌面壳的授权与隔离收口点不可回退。
 */
import { after, test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

process.env.AGENTWORKSHOP_TEST = '1'
process.env.AW_MODE = 'home'
process.env.AW_HOME = mkdtempSync(join(tmpdir(), 'aw-r54-'))
delete process.env.AW_BENCH_MODE

const { assertTwinWorkspaceAccess, visibleTwinWorkspaceIds } = await import('../server/utils/asset-auth')

const REPO = join(import.meta.dirname, '..')
const read = (p: string) => readFileSync(join(REPO, p), 'utf8')
const codeOf = (fn: () => unknown): string => {
  try {
    fn()
  }
  catch (err) {
    return String((err as { code?: string }).code ?? '')
  }
  return ''
}

const managerGlobal = globalThis as { __workshopManager?: unknown }
const previousManager = managerGlobal.__workshopManager
after(() => {
  managerGlobal.__workshopManager = previousManager
})

test('最后活跃管理员不变量覆盖降权/禁用/删除', () => {
  const src = read('server/services/user.service.ts')
  assert.match(src, /input\.role !== undefined && input\.role !== 'admin'/)
  assert.match(src, /input\.status !== undefined && input\.status !== 'active'/)
  assert.ok(src.includes('activeAdmins.length <= 1'))
  assert.match(src, /throw new AppError\(409, 'LAST_ADMIN'/)
})

test('设备孪生 workspace 访问按属主隔离(全局共享保留,admin 不受限)', () => {
  const spaces: Record<string, { id: string, ownerUserId: string }> = {
    wsA: { id: 'wsA', ownerUserId: 'u-a' },
    wsB: { id: 'wsB', ownerUserId: 'u-b' },
  }
  managerGlobal.__workshopManager = {
    deps: {
      repos: {
        users: {
          getWorkspace: (id: string) => spaces[id] ?? null,
          listWorkspaces: (uid: string) => Object.values(spaces).filter(w => w.ownerUserId === uid),
        },
      },
    },
  }
  const a = { id: 'u-a', role: 'editor' }
  const b = { id: 'u-b', role: 'editor' }
  const admin = { id: 'u-admin', role: 'admin' }
  assert.equal(visibleTwinWorkspaceIds(a, undefined)?.has('wsA'), true)
  assert.equal(visibleTwinWorkspaceIds(a, undefined)?.has('wsB'), false)
  assert.equal(visibleTwinWorkspaceIds(a, undefined)?.has(''), true, '全局场景仍可见')
  assert.equal(visibleTwinWorkspaceIds(admin, undefined), null)
  assert.equal(codeOf(() => assertTwinWorkspaceAccess(b, 'wsA')), 'SCOPE_VIOLATION')
  assert.equal(codeOf(() => assertTwinWorkspaceAccess(a, 'ws-missing')), 'WORKSPACE_NOT_FOUND')
  assert.doesNotThrow(() => assertTwinWorkspaceAccess(a, ''))
  assert.doesNotThrow(() => assertTwinWorkspaceAccess(admin, 'wsA'))
})

test('产线工业面授权/校验收口点', () => {
  assert.match(read('server/api/workshop/aml/jobs/index.post.ts'), /requireLineMode\(user, ds\.lineId, 'operate'\)/)
  assert.ok(read('server/api/workshop/aml/jobs/index.post.ts').includes('内联训练代码提交需 admin/editor 权限'))
  assert.match(read('server/api/workshop/aml/jobs/[id].delete.ts'), /requireLineMode\(user, ds\.lineId, 'operate'\)/)
  assert.ok(read('server/api/workshop/aml/training-plans/index.get.ts').includes('filterByLine(user, listTrainingPlans(), p => p.lineId)'))
  assert.match(read('server/api/workshop/aml/training-plans/index.post.ts'), /requireLineMode\(user, body\.lineId, 'operate'\)/)
  assert.ok(read('server/services/workshop/aml/twin/training-plans.ts').includes('getDcwRecipeRepo().byId(input.recipeId)'))
  assert.match(read('server/api/workshop/daq/storage/retention.put.ts'), /requireLineMode\(user, lineId, 'operate'\)/)
  assert.match(read('server/services/workshop/eda/spc.ts'), /requireLineMode\(user, input\.lineId, 'operate'\)/)
  assert.ok(read('server/services/workshop/eda/spc.ts').includes('recomputeSpcChartForUser'))
  assert.ok(read('server/api/workshop/optimization/solve.post.ts').includes('actor: user'))
  assert.match(read('server/services/workshop/optimization/manager.ts'), /if \(req\.actor\) requireLineMode\(req\.actor, spec\.lineId, 'readonly'\)/)
  for (const f of [
    'server/api/workshop/device-twins/index.get.ts',
    'server/api/workshop/device-twins/index.post.ts',
    'server/api/workshop/device-twins/[id].patch.ts',
    'server/api/workshop/device-twins/[id].delete.ts',
    'server/api/workshop/device-twins/[id]/control.post.ts',
    'server/api/workshop/device-twins/[id]/telemetry.post.ts',
  ]) {
    const src = read(f)
    assert.ok(src.includes('visibleTwinWorkspaceIds') || src.includes('assertTwinWorkspaceAccess'), `${f} 缺少 workspace 归属守卫`)
  }
})

test('核心协作/会话/HITL 权限收口点', () => {
  const access = read('server/services/workshop/runtime/manager/access.ts')
  assert.match(access, /if \(channel\.lineId\) requireLineMode\(user, channel\.lineId, 'operate'\)/)
  assert.match(access, /if \(channel\.lineId\) requireLineMode\(user, channel\.lineId, 'readonly'\)/)
  assert.match(access, /const lm = channel\.lineId \? lineMode\(user, channel\.lineId\) : 'operate'/)
  assert.ok(access.includes('return rows.filter(c => !c.lineId || visible === null || visible.has(c.lineId))'))
  assert.match(read('server/services/workshop/runtime/manager/session-sharing.ts'), /const lineOperable = channel\.lineId \? lineMode\(actor, channel\.lineId\) === 'operate' : true/)
  assert.ok(read('server/services/workshop/runtime/manager/admin-agents.ts').includes('requireSessionManageable(channelId, sessionId, user)'))
  assert.ok(read('server/services/workshop/projects/service.ts').includes('const results = this.filterResultsByGrant(id, this.results.listByProject(id), actor)'))
  assert.ok(read('server/services/workshop/projects/service.ts').includes('project_work_item_id IN (SELECT id FROM project_work_items'))
  assert.ok(read('server/services/workshop/scene-events.ts').includes('peerSeesWorkspace'))
})

test('记忆图谱/本体/A2A/MCP 隔离与可观测收口点', () => {
  const graph = read('server/utils/memory-graph-api.ts')
  assert.match(graph, /if \(write\) manager\.requireChannelOwner\(channelId, user, 'channel'\)/)
  assert.ok(graph.includes('else manager.requireChannelMember(channelId, user)'))
  assert.ok(graph.includes('manager.requireSessionRead(channelId, sid, user)'))
  assert.ok(read('server/api/workshop/channels/[id]/memory-graph/entities/index.get.ts').includes('filterGraphBySessionAccess'))
  for (const f of [
    'server/api/workshop/ontology/index.ts',
    'server/api/workshop/ontology/versions/[ontologyId].ts',
    'server/api/workshop/ontology/traces/[ontologyId].ts',
    'server/api/workshop/ontology/export/[ontologyId].ts',
    'server/api/workshop/ontology/scene.ts',
  ]) {
    const src = read(f)
    assert.ok(src.includes('requireLineMode(') || src.includes('lineMode('), `${f} 缺少产线授权`)
  }
  assert.ok(read('server/api/workshop/a2a/[agentId]/rpc/index.post.ts').includes('任务流超时(30s)'))
  const mcp = read('server/api/mcp/workshop.ts')
  assert.ok(mcp.includes('MCP 新会话必须先调用 initialize'))
  assert.match(mcp, /isInitialize = parsed\?\.method === 'initialize'/)
})

test('系统面/前端/桌面壳/插件隔离收口点', () => {
  assert.ok(read('server/api/workshop/ops-logs/index.get.ts').includes('lineIds: lineIdFilter ? [lineIdFilter] : allowedLines'))
  assert.ok(read('server/services/workshop/db/ops.repo.ts').includes('lineIds?: string[]'))
  assert.match(read('server/api/system/settings/events.get.ts'), /requireRole\(event, \['admin', 'editor'\]\)/)
  assert.ok(read('server/api/metrics.ts').includes('Math.floor(backupAtMs / 1000)'))
  assert.ok(read('server/services/user.service.ts').includes('LAST_ADMIN'))
  assert.ok(read('server/plugins/backup.ts').includes('failedDbs.length > 0'))
  assert.ok(read('server/plugins/backup.ts').includes('throw new Error(`备份不完整'))
  assert.ok(read('app/pages/logs/index.vue').includes('CSV 公式注入防护'))
  assert.match(read('app/plugins/runtime-config.client.ts'), /role === 'admin'/)
  assert.ok(read('app/plugins/runtime-config.client.ts').includes('userStore.sessionReady'))
  assert.ok(read('app/stores/runtime-config.ts').includes('readApiToken()'))
  const main = read('desktop/main.mjs')
  assert.ok(main.includes('function isChromeLocalUrl('))
  assert.ok(main.includes('const isTitlebarSender = event => isDesktopPageSender'))
  assert.ok(main.includes('const isSplashSender = event => isDesktopPageSender'))
  const rag = read('server/plugins-builtin/rag-bridge/index.mjs')
  assert.ok(rag.includes('function kbAllowedInScope(kb, scope)'))
  assert.ok(rag.includes('isWorkspaceKbName(requestedKb) || knownWorkspaceKbIds().has(requestedKb)'))
})
