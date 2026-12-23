/**
 * R34-04 任务产物 workspace 端点回显:
 *  - legacy(非 project)会话解析到频道工作区根,不再 409;
 *  - 已注册交付物清单兜底:文件系统缺失时仍回显并标 missing;
 *  - 绝对路径/越界段不展开;managed 会话行为不变。
 */
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, readdirSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'

process.env.AGENTWORKSHOP_TEST = '1'
process.env.AW_MODE = 'home'

const { openWorkshopDb } = await import('../server/services/workshop/db/database')
const { createChannelRepo } = await import('../server/services/workshop/db/channel.repo')
const { createChannelSessionRepo } = await import('../server/services/workshop/db/channel-session.repo')
const { createSessionMemberRepo } = await import('../server/services/workshop/db/session-member.repo')
const { createTaskRepo } = await import('../server/services/workshop/db/task.repo')
const { ManagerSessionSharing } = await import('../server/services/workshop/runtime/manager/session-sharing')
const { listSessionWorkspaceEntries, resolveLegacyChannelWorkspaceRoot } = await import('../server/services/workshop/sessions/work-directory')

function fixture(t: TestContext) {
  const dataDir = realpathSync.native(mkdtempSync(join(tmpdir(), 'aw-ws-artifacts-')))
  const db = openWorkshopDb(join(dataDir, 'workshop.sqlite'))
  t.after(() => {
    db.close()
    rmSync(dataDir, { recursive: true, force: true })
  })
  const channels = createChannelRepo(db)
  const sessions = createChannelSessionRepo(db)
  const sessionMembers = createSessionMemberRepo(db)
  const tasks = createTaskRepo(db)
  const channel = channels.create({ name: 'Artifacts', ownerUserId: 'owner-1' })
  const legacy = sessions.create({ channelId: channel.id, memberMap: {}, workDirectoryMode: 'legacy' })
  const manager = Object.assign(Object.create(ManagerSessionSharing.prototype), {
    deps: { db, dataDir, repos: { channels, channelMembers: createChannelRepo(db), tasks, messages: { hasUnconsumedByChannelAgent: () => false } } },
    sessionMemberRepo: () => sessionMembers,
  })
  return { dataDir, db, channels, sessions, sessionMembers, tasks, channel, legacy, manager }
}

test('legacy 会话解析到频道工作区根,不再 409', (t) => {
  const f = fixture(t)
  const access = f.manager.sessionWorkspaceAccess(f.channel.id, f.legacy.id, { id: 'owner-1', role: 'user' })
  assert.equal(access.root, join(f.dataDir, 'workspaces', f.channel.id))
  assert.equal(access.canEdit, false)
  const provisioned = resolveLegacyChannelWorkspaceRoot(f.dataDir, f.channel.id, true)
  assert.equal(provisioned, access.root)
})

test('已注册交付物清单兜底:磁盘缺失仍回显并标 missing;越界路径不展开', (t) => {
  const f = fixture(t)
  const artifact = {
    artifactId: 'art-1',
    name: 'report.md',
    parts: [
      { url: 'report.md', filename: 'report.md' },
      { text: 'chart', metadata: { path: 'drafts/chart.png' } },
      { url: '/etc/passwd' },
      { url: '../escape.txt' },
    ],
  }
  f.tasks.create({ channelId: f.channel.id, assigneeId: 'worker-1', title: 't', state: 'COMPLETED', sessionId: f.legacy.id, artifacts: [artifact] })
  const registered = f.manager.sessionWorkspaceRegisteredArtifacts(f.channel.id, f.legacy.id)
  const paths = registered.map(r => r.path).sort()
  assert.deepEqual(paths, ['drafts/chart.png', 'report.md'])

  const root = resolveLegacyChannelWorkspaceRoot(f.dataDir, f.channel.id, true)
  const listing = listSessionWorkspaceEntries(root, '', false, registered)
  const missing = listing.entries.filter(e => e.missing)
  assert.deepEqual(missing.map(e => e.path).sort(), ['drafts/chart.png', 'report.md'])
  assert.equal(listing.truncated, false)
  assert.ok(!readdirSync(root).includes('escape.txt'))
})

test('磁盘已存在的注册交付物不重复标注 missing', (t) => {
  const f = fixture(t)
  f.tasks.create({ channelId: f.channel.id, assigneeId: 'worker-1', title: 't', state: 'COMPLETED', sessionId: f.legacy.id, artifacts: [{ artifactId: 'art-2', name: 'notes.md', parts: [{ text: 'x', filename: 'notes.md' }] }] })
  const root = resolveLegacyChannelWorkspaceRoot(f.dataDir, f.channel.id, true)
  mkdirSync(join(root, 'notes.md'), { recursive: true })
  const registered = f.manager.sessionWorkspaceRegisteredArtifacts(f.channel.id, f.legacy.id)
  const listing = listSessionWorkspaceEntries(root, '', false, registered)
  const entry = listing.entries.find(e => e.path === 'notes.md')
  assert.ok(entry)
  assert.equal(entry.missing, undefined)
})
