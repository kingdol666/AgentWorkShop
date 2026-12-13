/**
 * 会话侧栏 workspace(工作目录)分组纯函数契约(2026-12-13 返修)。
 *
 * 锁定的行为:
 *  - 登记项目(workProjectId)各自成组,相同工作目录的会话聚合;
 *  - managed/legacy 会话不再按频道拆组(旧根因:managed:${channelId}),
 *    统一进单个「频道工作目录」组;
 *  - 置顶组排在最前;组内保持传入(最近活跃)顺序;
 *  - 折叠/置顶持久化在无 window 环境(SSR)安全降级。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { groupSessionsByWorkspace, loadWorkspaceGroupUiState, saveWorkspaceGroupUiState, type SessionListRow } from '../app/components/workshop/console/session-directory-groups'
import type { ChannelSessionSummaryDto } from '../app/composables/workshop/useWorkshopApi'

const labels = {
  workProjectFallback: id => `项目 ${id}`,
  projectGroup: id => `项目 ${id}`,
  channelDirectory: name => `会话工作目录 · ${name}`,
} as const

function row(overrides: Partial<ChannelSessionSummaryDto> & { id: string }, channelLabel = '产线乙'): SessionListRow {
  return {
    s: {
      title: overrides.id,
      status: 'active',
      memberMap: {},
      createdAt: '2026-12-13T00:00:00Z',
      closedAt: null,
      ...overrides,
    } as ChannelSessionSummaryDto,
    channelId: 'ch-b',
    channelLabel,
    meta: '',
  }
}

test('workProjectId 相同的会话聚合进同一登记项目组(跨目录模式)', () => {
  const groups = groupSessionsByWorkspace([
    row({ id: 'a1', workProjectId: 'wp-1', workProjectName: 'alpha-项目' }),
    row({ id: 'a2', workProjectId: 'wp-1', workProjectName: 'alpha-项目' }),
    row({ id: 'b1', workProjectId: 'wp-2', workProjectName: 'beta-项目' }),
  ], labels, { workProjectPathById: new Map([['wp-1', 'D:/projs/alpha']]) })

  assert.equal(groups.length, 2)
  const alpha = groups.find(g => g.id === 'work-project:wp-1')!
  assert.equal(alpha.kind, 'work-project')
  assert.equal(alpha.label, 'alpha-项目')
  assert.deepEqual(alpha.rows.map(r => r.s.id), ['a1', 'a2'])
  assert.equal(alpha.workProjectId, 'wp-1')
  assert.equal(alpha.copyPath, 'D:/projs/alpha')
})

test('managed 与 legacy 会话合并进单个频道目录组,不再按频道拆分', () => {
  const groups = groupSessionsByWorkspace([
    row({ id: 'm1', workDirectoryMode: 'managed' }),
    row({ id: 'l1', workDirectoryMode: 'legacy' }),
    row({ id: 'm2', workDirectoryMode: 'managed' }),
  ], labels, { channelDirectoryPath: 'D:/data/workspaces/ch-b' })

  const dirGroups = groups.filter(g => g.kind === 'channel-directory')
  assert.equal(dirGroups.length, 1)
  assert.equal(dirGroups[0].id, 'channel-directory')
  assert.equal(dirGroups[0].label, '会话工作目录 · 产线乙')
  assert.deepEqual(dirGroups[0].rows.map(r => r.s.id), ['m1', 'l1', 'm2'])
  assert.equal(dirGroups[0].copyPath, 'D:/data/workspaces/ch-b')
  assert.equal(dirGroups[0].workProjectId, null)
})

test('组序:置顶最前,随后 work-project → 频道目录 → project', () => {
  const groups = groupSessionsByWorkspace([
    row({ id: 'm1', workDirectoryMode: 'managed' }),
    row({ id: 'p1', projectId: 'pj-1' }),
    row({ id: 'w1', workProjectId: 'wp-1', workProjectName: 'b-项目' }),
    row({ id: 'w2', workProjectId: 'wp-2', workProjectName: 'a-项目' }),
  ], labels, {}, ['channel-directory'])

  assert.deepEqual(groups.map(g => g.id), [
    'channel-directory', // 置顶
    'work-project:wp-2', // 同 kind 内标签排序 a < b
    'work-project:wp-1',
    'project:pj-1',
  ])
})

test('workProjectName 缺失回退标签函数;无任何目录信息的会话并入频道目录组', () => {
  const groups = groupSessionsByWorkspace([
    row({ id: 'w1', workProjectId: 'wp-x' }),
    row({ id: 'o1', isMember: false }),
  ], labels)

  const wp = groups.find(g => g.id === 'work-project:wp-x')!
  assert.equal(wp.label, '项目 wp-x')
  assert.equal(wp.copyPath, undefined)
  // 非成员行(workDirectoryMode 不下发)与受管会话共享频道目录,不拆组
  const dir = groups.find(g => g.kind === 'channel-directory')!
  assert.deepEqual(dir.rows.map(r => r.s.id), ['o1'])
})

test('登记表名单优先:重命名后标签即时生效,回退会话行缓存名', () => {
  const groups = groupSessionsByWorkspace([
    row({ id: 'a1', workProjectId: 'wp-1', workProjectName: '旧名' }),
  ], labels, { workProjectNameById: new Map([['wp-1', '改名后的项目']]) })

  assert.equal(groups.find(g => g.id === 'work-project:wp-1')!.label, '改名后的项目')
  const noOverride = groupSessionsByWorkspace([
    row({ id: 'a1', workProjectId: 'wp-1', workProjectName: '旧名' }),
  ], labels)
  assert.equal(noOverride.find(g => g.id === 'work-project:wp-1')!.label, '旧名')
})

test('折叠/置顶持久化:SSR 无 window 安全降级,浏览器端可往返', () => {
  // node 无 window:读写必须安全降级为空态,不得抛错
  assert.deepEqual(loadWorkspaceGroupUiState('ws-1:ch-b'), { collapsed: [], pinned: [] })
  saveWorkspaceGroupUiState('ws-1:ch-b', { collapsed: ['x'], pinned: ['y'] })

  // mock 浏览器存储后可往返,损坏数据不抛错
  const store = new Map<string, string>()
  ;(globalThis as { window?: unknown }).window = {
    localStorage: {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => void store.set(key, value),
    },
  }
  try {
    const scope = 'ws-1:ch-b'
    saveWorkspaceGroupUiState(scope, { collapsed: ['channel-directory'], pinned: ['work-project:wp-1'] })
    assert.deepEqual(loadWorkspaceGroupUiState(scope), {
      collapsed: ['channel-directory'],
      pinned: ['work-project:wp-1'],
    })

    store.set(`aw:ws-session-groups:${scope}`, '{oops')
    assert.deepEqual(loadWorkspaceGroupUiState(scope), { collapsed: [], pinned: [] })
  }
  finally {
    delete (globalThis as { window?: unknown }).window
  }
})
