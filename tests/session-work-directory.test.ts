import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { H3 } from 'h3'
import { strToU8, zipSync } from 'fflate'
import { userRepository } from '../server/repositories/user.repository'
import { sessionCookieName } from '../server/services/auth/browser-session'
import { createChannelMemberRepo } from '../server/services/workshop/db/channel-member.repo'
import { createChannelRepo } from '../server/services/workshop/db/channel.repo'
import { createChannelSessionRepo } from '../server/services/workshop/db/channel-session.repo'
import { openWorkshopDb } from '../server/services/workshop/db/database'
import { createAuditRepo } from '../server/services/workshop/db/ops.repo'
import { createSessionMemberRepo } from '../server/services/workshop/db/session-member.repo'
import { createSessionWorkProjectRepo } from '../server/services/workshop/db/session-work-project.repo'
import { ManagerSessionSharing } from '../server/services/workshop/runtime/manager/session-sharing'
import { canonicalWorkProjectRoot, MAX_WORKSPACE_BINARY_BYTES, MAX_WORKSPACE_FILE_BYTES, listSessionWorkspaceEntries, provisionSessionWorkDirectory, readSessionWorkspaceFile, requireManagedSessionWorkDirectory, requireSessionWorkProjectRoot, resolveSessionWorkDirectory, saveSessionWorkspaceFile } from '../server/services/workshop/sessions/work-directory'

function allowTestProjectParent(t: TestContext, path: string) {
  const previous = process.env.AW_WORK_PROJECT_ALLOWED_ROOTS
  process.env.AW_WORK_PROJECT_ALLOWED_ROOTS = JSON.stringify([path])
  t.after(() => {
    if (previous === undefined) delete process.env.AW_WORK_PROJECT_ALLOWED_ROOTS
    else process.env.AW_WORK_PROJECT_ALLOWED_ROOTS = previous
  })
}

function temporaryDataDirectory(t: TestContext): string {
  const path = realpathSync.native(mkdtempSync(join(tmpdir(), 'aw-work-directory-')))
  t.after(() => rmSync(path, { recursive: true, force: true }))
  return path
}

test('managed mapping is stable, isolated by channel and session, and remains readable after close', (t) => {
  const dataDir = temporaryDataDirectory(t)
  const database = join(dataDir, 'workshop.sqlite')
  const db = openWorkshopDb(database)
  const channel = createChannelRepo(db).create({ name: 'Managed files' })
  const sessions = createChannelSessionRepo(db)
  const legacy = sessions.create({ channelId: channel.id, memberMap: {} })
  const a = sessions.create({ channelId: channel.id, memberMap: {}, workDirectoryMode: 'managed' })
  const b = sessions.create({ channelId: channel.id, memberMap: {}, workDirectoryMode: 'managed' })
  assert.throws(() => requireManagedSessionWorkDirectory(dataDir, legacy), { code: 'SESSION_WORKSPACE_NOT_MANAGED' })
  const aMapping = resolveSessionWorkDirectory(dataDir, channel.id, a.id)
  assert.throws(() => requireManagedSessionWorkDirectory(dataDir, a), { code: 'SESSION_WORKSPACE_UNAVAILABLE' })
  assert.equal(existsSync(aMapping), false)
  const aDir = provisionSessionWorkDirectory(dataDir, channel.id, a.id)
  const bDir = provisionSessionWorkDirectory(dataDir, channel.id, b.id)
  assert.equal(aDir, aMapping)
  assert.notEqual(aDir, bDir)
  assert.notEqual(aDir, resolveSessionWorkDirectory(dataDir, 'other-channel', a.id))
  writeFileSync(join(aDir, 'notes.md'), 'first session')
  writeFileSync(join(bDir, 'notes.md'), 'second session')
  assert.equal(provisionSessionWorkDirectory(dataDir, channel.id, a.id), aDir)
  sessions.close(a.id)
  db.close()
  const reopened = openWorkshopDb(database)
  try {
    const persisted = createChannelSessionRepo(reopened).findById(a.id)!
    assert.equal(persisted.status, 'closed')
    assert.equal(requireManagedSessionWorkDirectory(dataDir, persisted), aDir)
    assert.equal(readSessionWorkspaceFile(aDir, 'notes.md', false).content, 'first session')
    assert.equal(readSessionWorkspaceFile(bDir, 'notes.md', true).content, 'second session')
  }
  finally {
    reopened.close()
  }
})

test('user work projects are owner-scoped, canonicalized, and back session roots', (t) => {
  const dataDir = temporaryDataDirectory(t)
  const projectParent = temporaryDataDirectory(t)
  allowTestProjectParent(t, projectParent)
  const projectRoot = join(projectParent, 'user-project')
  const otherRoot = join(projectParent, 'other-project')
  mkdirSync(projectRoot)
  mkdirSync(otherRoot)
  writeFileSync(join(projectRoot, 'README.md'), '# project\n')
  const db = openWorkshopDb(':memory:')
  t.after(() => db.close())
  const channels = createChannelRepo(db)
  const channelMembers = createChannelMemberRepo(db)
  const sessions = createChannelSessionRepo(db)
  const sessionMembers = createSessionMemberRepo(db)
  const ownerId = randomUUID()
  const outsiderId = randomUUID()
  const channel = channels.create({ name: 'Project files', ownerUserId: ownerId })
  channelMembers.upsert({ channelId: channel.id, userId: ownerId, role: 'owner', status: 'active' })
  channelMembers.upsert({ channelId: channel.id, userId: outsiderId, role: 'member', status: 'active' })

  const repo = createSessionWorkProjectRepo(db)
  const canonical = canonicalWorkProjectRoot(projectRoot)
  const project = repo.create({ ownerId, name: 'Project', rootPath: canonical })
  assert.equal(repo.findByOwnerPath(ownerId, canonical)?.id, project.id)
  assert.equal(repo.findByOwnerPath(outsiderId, canonical), undefined)
  assert.equal(requireSessionWorkProjectRoot(project.rootPath), canonical)
  assert.throws(() => canonicalWorkProjectRoot('relative/path'), { code: 'WORK_PROJECT_PATH_INVALID' })
  assert.throws(() => canonicalWorkProjectRoot(join(dataDir, 'missing')), { code: 'WORK_PROJECT_PATH_INVALID' })
  assert.throws(() => canonicalWorkProjectRoot(join(projectRoot, 'README.md')), { code: 'WORK_PROJECT_PATH_INVALID' })

  const session = sessions.create({
    channelId: channel.id,
    memberMap: {},
    workDirectoryMode: 'legacy',
    workProjectId: project.id,
    createdBy: ownerId,
    visibility: 'channel',
  })
  sessionMembers.upsertInvite(session.id, outsiderId, ownerId)
  sessionMembers.setStatus(session.id, outsiderId, 'active')
  const manager = Object.assign(Object.create(ManagerSessionSharing.prototype), {
    deps: { db, dataDir, repos: { channels, channelMembers } },
    sessionMemberRepo: () => sessionMembers,
  })
  assert.throws(() => manager.sessionWorkspaceAccess(channel.id, session.id, { id: outsiderId, role: 'user' }), { code: 'SESSION_WORKSPACE_FORBIDDEN' })
  const access = manager.sessionWorkspaceAccess(channel.id, session.id, { id: ownerId, role: 'user' })
  assert.equal(access.root, canonical)
  assert.equal(access.canEdit, true)
  assert.equal(listSessionWorkspaceEntries(access.root, '', false).entries[0]?.name, 'README.md')
  assert.equal(repo.references(project.id), 1)
  assert.throws(() => requireSessionWorkProjectRoot(join(dataDir, 'relocated')), { code: 'SESSION_WORKSPACE_UNAVAILABLE' })
  rmSync(projectRoot, { recursive: true, force: true })
  assert.throws(() => requireSessionWorkProjectRoot(canonical), { code: 'SESSION_WORKSPACE_UNAVAILABLE' })
})

test('the file service lists bounded immediate entries and previews bounded UTF-8', (t) => {
  const dataDir = temporaryDataDirectory(t)
  const root = provisionSessionWorkDirectory(dataDir, 'channel', 'session')
  mkdirSync(join(root, 'notes'))
  writeFileSync(join(root, 'notes', 'café.md'), 'Résumé\r\n')
  writeFileSync(join(root, 'file at root.txt'), 'root')
  writeFileSync(join(root, '.env'), 'fixture')
  linkSync(join(root, '.env'), join(root, 'linked.txt'))
  symlinkSync(join(root, 'notes'), join(root, 'shortcut'), process.platform === 'win32' ? 'junction' : 'dir')
  assert.deepEqual(listSessionWorkspaceEntries(root, '', true), {
    path: '', truncated: false, canEdit: true,
    entries: [
      { name: 'notes', path: 'notes', kind: 'directory' },
      { name: 'file at root.txt', path: 'file at root.txt', kind: 'file' },
    ],
  })
  assert.equal(readSessionWorkspaceFile(root, 'notes/café.md', false).content, 'Résumé\r\n')
  assert.throws(() => readSessionWorkspaceFile(root, 'linked.txt', false), { status: 415 })
  assert.throws(() => listSessionWorkspaceEntries(root, 'shortcut', false), { status: 415 })
  assert.throws(() => readSessionWorkspaceFile(root, 'shortcut/café.md', false), { status: 415 })
  assert.throws(() => readSessionWorkspaceFile(root, '', false), { status: 400 })
  assert.throws(() => readSessionWorkspaceFile(root, join(root, 'file at root.txt'), false), { status: 400 })
  writeFileSync(join(root, 'binary.txt'), Buffer.from([0xFF]))
  writeFileSync(join(root, 'large.txt'), Buffer.alloc(MAX_WORKSPACE_FILE_BYTES + 1, 65))
  writeFileSync(join(root, 'sample.png'), Buffer.from([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]))
  for (const name of ['binary.txt', 'large.txt', '.env']) {
    assert.throws(() => readSessionWorkspaceFile(root, name, true), { status: 415 })
  }
  const image = readSessionWorkspaceFile(root, 'sample.png', true)
  assert.equal(image.kind, 'image')
  assert.equal(image.encoding, 'base64')
  assert.equal(image.canEdit, false)
  assert.equal(image.mime, 'image/png')
  assert.equal(Buffer.from(image.content, 'base64')[0], 0x89)
  for (let i = 0; i < 201; i++) writeFileSync(join(root, 'notes', `row-${i}.txt`), '')
  const page = listSessionWorkspaceEntries(root, 'notes', false)
  assert.equal(page.entries.length, 200)
  assert.equal(page.truncated, true)
  assert.ok(page.entries.every(entry => entry.path === `notes/${entry.name}`))
})

test('binary documents: read/save preserves revision CAS, validates base64 and container magic', (t) => {
  const dataDir = temporaryDataDirectory(t)
  const root = provisionSessionWorkDirectory(dataDir, 'docs', 'session')
  const docx = zipSync({
    '[Content_Types].xml': strToU8('<Types/>'),
    'word/document.xml': strToU8('<w:document/>'),
  })
  writeFileSync(join(root, 'report.docx'), docx)
  writeFileSync(join(root, 'slide.pptx'), zipSync({ '[Content_Types].xml': strToU8('<Types/>'), 'ppt/presentation.xml': strToU8('<p/>') }))
  writeFileSync(join(root, 'sheet.xlsx'), zipSync({ '[Content_Types].xml': strToU8('<Types/>'), 'xl/workbook.xml': strToU8('<x/>') }))
  writeFileSync(join(root, 'paper.pdf'), Buffer.from('%PDF-1.7\n%test\n'))

  const report = readSessionWorkspaceFile(root, 'report.docx', true)
  assert.equal(report.kind, 'docx')
  assert.equal(report.encoding, 'base64')
  assert.equal(report.canEdit, true)
  assert.deepEqual(Buffer.from(report.content, 'base64'), Buffer.from(docx))
  assert.equal(readSessionWorkspaceFile(root, 'slide.pptx', false).canEdit, false)
  assert.equal(readSessionWorkspaceFile(root, 'sheet.xlsx', true).kind, 'xlsx')
  assert.equal(readSessionWorkspaceFile(root, 'paper.pdf', true).kind, 'pdf')
  for (const name of ['report.docx', 'slide.pptx', 'sheet.xlsx', 'paper.pdf', 'sample.png']) {
    if (name === 'sample.png') writeFileSync(join(root, name), Buffer.from([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]))
    assert.throws(() => readSessionWorkspaceFile(root, name, true, { textOnly: true }), { status: 415 }, `textOnly 不能回传二进制 ${name}`)
  }

  const updated = zipSync({
    '[Content_Types].xml': strToU8('<Types/>'),
    'word/document.xml': strToU8('<w:document><w:body>Edited</w:body></w:document>'),
  })
  const saved = saveSessionWorkspaceFile(root, {
    path: 'report.docx', contentBase64: Buffer.from(updated).toString('base64'), expectedRevision: report.revision,
  })
  assert.equal(saved.kind, 'docx')
  assert.notEqual(saved.revision, report.revision)
  assert.equal(saved.content, '', '二进制保存只回传元数据,不回显完整 base64')
  assert.deepEqual(readFileSync(join(root, 'report.docx')), Buffer.from(updated))
  assert.throws(() => saveSessionWorkspaceFile(root, {
    path: 'report.docx',
    contentBase64: Buffer.from(zipSync({
      '[Content_Types].xml': strToU8('<Types/>'),
      'word/styles.xml': strToU8('<w:styles/>'),
    })).toString('base64'),
    expectedRevision: saved.revision,
  }), { status: 415 }, '缺少主文档部件 word/document.xml 的 ZIP 必须拒绝')
  assert.throws(() => saveSessionWorkspaceFile(root, {
    path: 'report.docx',
    contentBase64: Buffer.from(zipSync({
      '[Content_Types].xml': strToU8('<Types/>'),
      'word/document.xml': strToU8('<w:document/>'),
      '../escape.xml': strToU8('x'),
    })).toString('base64'),
    expectedRevision: saved.revision,
  }), { status: 415 }, '含越界条目的 OOXML 必须拒绝')
  assert.throws(() => saveSessionWorkspaceFile(root, {
    path: 'report.docx', contentBase64: Buffer.from(updated).toString('base64'), expectedRevision: report.revision,
  }), { status: 409 })
  assert.throws(() => saveSessionWorkspaceFile(root, {
    path: 'report.docx', contentBase64: 'not base64!', expectedRevision: saved.revision,
  }), { status: 400 })
  assert.throws(() => saveSessionWorkspaceFile(root, {
    path: 'report.docx', contentBase64: Buffer.from('plain text').toString('base64'), expectedRevision: saved.revision,
  }), { status: 415 })
  assert.throws(() => saveSessionWorkspaceFile(root, {
    path: 'paper.pdf', contentBase64: Buffer.from('fake pdf').toString('base64'), expectedRevision: readSessionWorkspaceFile(root, 'paper.pdf', true).revision,
  }), { status: 415 })
  assert.throws(() => saveSessionWorkspaceFile(root, {
    path: 'sample.png', contentBase64: Buffer.from([0x89, 0x50, 0x4E, 0x47]).toString('base64'), expectedRevision: 'a'.repeat(64),
  }), { status: 415 }, '图片只读')
  writeFileSync(join(root, 'big.pdf'), Buffer.alloc(MAX_WORKSPACE_BINARY_BYTES + 1, 0x25))
  assert.throws(() => readSessionWorkspaceFile(root, 'big.pdf', true), { status: 415 })
})

test('workspace routes enforce membership, preserve revisions, and audit file changes', async (t) => {
  const dataDir = temporaryDataDirectory(t)
  const db = openWorkshopDb(':memory:')
  t.after(() => db.close())
  const channels = createChannelRepo(db)
  const channelMembers = createChannelMemberRepo(db)
  const sessions = createChannelSessionRepo(db)
  const sessionMembers = createSessionMemberRepo(db)
  const users = Object.fromEntries(['owner', 'member', 'visitor'].map(name => [name, {
    id: randomUUID(), name, email: `${name}@example.test`, role: 'user' as const,
    status: 'active' as const, createdAt: '', mustChangePassword: false, sessionId: name,
  }]))
  const channel = channels.create({ name: 'File routes', ownerUserId: users.owner!.id })
  const otherChannel = channels.create({ name: 'Another channel', ownerUserId: users.owner!.id })
  for (const name of ['member', 'visitor']) {
    channelMembers.upsert({ channelId: channel.id, userId: users[name]!.id, role: 'member', status: 'active' })
  }
  const session = sessions.create({ channelId: channel.id, memberMap: {}, visibility: 'channel', workDirectoryMode: 'managed' })
  const legacy = sessions.create({ channelId: channel.id, memberMap: {} })
  sessionMembers.upsertInvite(session.id, users.member!.id, users.owner!.id)
  sessionMembers.setStatus(session.id, users.member!.id, 'active')
  const root = provisionSessionWorkDirectory(dataDir, channel.id, session.id)
  writeFileSync(join(root, 'notes.md'), 'initial')
  writeFileSync(join(root, 'activity.log'), 'read only file type')
  const manager = Object.assign(Object.create(ManagerSessionSharing.prototype), {
    deps: { db, dataDir, repos: { channels, channelMembers } },
    sessionMemberRepo: () => sessionMembers,
  })
  const globals = globalThis as typeof globalThis & { __workshopManager?: unknown, __opsRepos?: unknown }
  const previousManager = globals.__workshopManager
  const previousOps = globals.__opsRepos
  globals.__workshopManager = manager
  globals.__opsRepos = { audit: createAuditRepo(db) }
  t.after(() => {
    globals.__workshopManager = previousManager
    globals.__opsRepos = previousOps
  })
  t.mock.method(userRepository, 'findByBrowserSession', (credential: string) => users[credential] ?? null)

  const hook = registerHooks({
    resolve(specifier, context, nextResolve) {
      if (specifier === '#imports') {
        return { url: 'data:text/javascript,export const useRuntimeConfig = () => ({ public: {} })', shortCircuit: true }
      }
      return nextResolve(specifier, context)
    },
  })
  t.after(() => hook.deregister())
  const [entries, readFile, saveFile, createEntry] = await Promise.all([
    import('../server/api/workshop/channels/[id]/sessions/[sid]/workspace/entries.get'),
    import('../server/api/workshop/channels/[id]/sessions/[sid]/workspace/file.get'),
    import('../server/api/workshop/channels/[id]/sessions/[sid]/workspace/file.put'),
    import('../server/api/workshop/channels/[id]/sessions/[sid]/workspace/entries.post'),
  ])
  const route = '/api/workshop/channels/:id/sessions/:sid/workspace'
  const app = new H3()
  app.get(`${route}/entries`, entries.default)
  app.get(`${route}/file`, readFile.default)
  app.put(`${route}/file`, saveFile.default)
  app.post(`${route}/entries`, createEntry.default)
  async function request(endpoint: string, user?: string, body?: unknown, sid = session.id, channelId = channel.id, method = body === undefined ? 'GET' : 'PUT') {
    const headers = new Headers()
    if (user) headers.set('cookie', `${sessionCookieName()}=${user}`)
    if (body !== undefined) headers.set('content-type', 'application/json')
    const url = `http://workbench.test/api/workshop/channels/${channelId}/sessions/${sid}/workspace/${endpoint}`
    const response = await app.fetch(new Request(url, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
    }))
    return { status: response.status, payload: await response.json() }
  }
  function create(user: string | undefined, body: unknown, sid = session.id, cid = channel.id) {
    return request('entries', user, body, sid, cid, 'POST')
  }

  assert.equal((await request('entries')).status, 401)
  assert.equal((await request('entries', 'visitor')).status, 403)
  assert.equal((await request('entries', 'owner', undefined, session.id, otherChannel.id)).status, 404)
  const legacyResult = await request('entries', 'owner', undefined, legacy.id)
  // R34-04: legacy 会话解析到频道工作区根只读回显;托管会话目录仍不存在。
  assert.equal(legacyResult.status, 200)
  assert.equal(legacyResult.payload.data.canEdit, false)
  assert.equal(existsSync(resolveSessionWorkDirectory(dataDir, channel.id, legacy.id)), false)
  const listed = await request('entries?path=', 'member')
  assert.deepEqual(listed, { status: 200, payload: { code: 0, message: 'ok', data: {
    path: '', truncated: false, canEdit: false, entries: [
      { name: 'activity.log', path: 'activity.log', kind: 'file' },
      { name: 'notes.md', path: 'notes.md', kind: 'file' },
    ],
  } } })
  const memberFile = await request('file?path=notes.md', 'member')
  assert.equal(memberFile.status, 200)
  assert.equal(memberFile.payload.data.canEdit, false)
  const { data: initial } = (await request('file?path=notes.md', 'owner')).payload
  assert.deepEqual(initial, { path: 'notes.md', content: 'initial', revision: memberFile.payload.data.revision, canEdit: true })
  const update = { path: 'notes.md', expectedRevision: initial.revision, content: 'saved A' }
  assert.equal((await request('file', 'member', update)).status, 403)
  assert.equal((await request('file?path=activity.log', 'owner')).payload.data.canEdit, false)
  assert.equal((await request('file', 'owner', { ...update, path: 'activity.log' })).status, 415)

  const outcomes = await Promise.all([
    request('file', 'owner', update),
    request('file', 'owner', { ...update, content: 'saved B' }),
  ])
  assert.deepEqual(outcomes.map(result => result.status).sort(), [200, 409])
  const saved = outcomes.find(result => result.status === 200)!.payload.data
  assert.equal(saved.canEdit, true)
  assert.notEqual(saved.revision, initial.revision)
  assert.equal(readFileSync(join(root, 'notes.md'), 'utf8'), saved.content)
  assert.deepEqual(readdirSync(root).sort(), ['activity.log', 'notes.md'])
  const audit = db.prepare('SELECT actor, detail_json FROM audit_log WHERE action = ?').all('channel.session.workspace.save')
  assert.equal(audit.length, 1)
  assert.equal(audit[0]!.actor, users.owner!.id)
  assert.deepEqual(JSON.parse(String(audit[0]!.detail_json)), { channelId: channel.id, sessionId: session.id, path: 'notes.md', revision: saved.revision })

  writeFileSync(join(root, 'report.docx'), zipSync({
    '[Content_Types].xml': strToU8('<Types/>'),
    'word/document.xml': strToU8('<w:document/>'),
  }))
  assert.equal((await request('file?path=report.docx&textOnly=1', 'owner')).status, 415)
  const docRead = await request('file?path=report.docx', 'owner')
  assert.equal(docRead.status, 200)
  assert.equal(docRead.payload.data.encoding, 'base64')

  const folder = { kind: 'directory', path: 'drafts' }
  assert.equal((await create(undefined, folder)).status, 401)
  assert.equal((await create('member', folder)).status, 403)
  assert.equal((await create('owner', folder, session.id, otherChannel.id)).status, 404)
  assert.equal((await create('owner', folder, legacy.id)).payload.code, 'SESSION_WORKSPACE_NOT_MANAGED')
  assert.equal((await create('owner', { ...folder, path: 'missing/drafts' })).status, 404)
  assert.equal((await create('owner', { kind: 'file', path: 'photo.png' })).status, 415)
  assert.equal((await create('owner', { kind: 'file', path: 'draft.txt', content: 'unexpected' })).status, 400)
  assert.equal((await create('owner', { kind: 'file', path: 'notes.md' })).payload.code, 'SESSION_WORKSPACE_ENTRY_EXISTS')
  assert.equal(readFileSync(join(root, 'notes.md'), 'utf8'), saved.content)

  const projectFolder = { name: 'drafts', ...folder }
  assert.deepEqual(await create('owner', folder), { status: 201, payload: { code: 0, message: 'ok', data: projectFolder } })
  assert.equal((await create('owner', folder)).payload.code, 'SESSION_WORKSPACE_ENTRY_EXISTS')
  const file = { kind: 'file', path: 'drafts/notes.txt' }
  const creationResults = await Promise.all([create('owner', file), create('owner', file)])
  assert.deepEqual(creationResults.map(result => result.status).sort(), [201, 409])
  const projectFile = { name: 'notes.txt', ...file }
  assert.deepEqual(creationResults.find(result => result.status === 201)!.payload.data, projectFile)
  assert.equal(readFileSync(join(root, 'drafts', 'notes.txt'), 'utf8'), '')
  assert.deepEqual((await request('entries?path=drafts', 'owner')).payload.data.entries, [projectFile])
  const createdFile = (await request('file?path=drafts/notes.txt', 'owner')).payload.data
  assert.equal(createdFile.content, '')
  assert.equal(createdFile.canEdit, true)

  writeFileSync(join(root, 'notes.md'), 'Agent update')
  assert.equal((await request('file', 'owner', { ...update, expectedRevision: saved.revision })).payload.code, 'SESSION_WORKSPACE_STALE')
  assert.equal(readFileSync(join(root, 'notes.md'), 'utf8'), 'Agent update')
  for (const status of ['archived', 'closed']) {
    if (status === 'archived') sessions.setArchived(session.id, new Date().toISOString())
    else {
      sessions.setArchived(session.id, null)
      sessions.close(session.id)
    }
    const readResult = await request('file?path=notes.md', 'owner')
    assert.equal(readResult.payload.data.canEdit, false)
    assert.equal((await request('file', 'owner', { ...update, expectedRevision: readResult.payload.data.revision })).payload.code, 'SESSION_WORKSPACE_READ_ONLY')
    assert.equal((await create('owner', { ...folder, path: `drafts-${status}` })).payload.code, 'SESSION_WORKSPACE_READ_ONLY')
  }
  const routeProjectParent = temporaryDataDirectory(t)
  allowTestProjectParent(t, routeProjectParent)
  const projectRoot = join(routeProjectParent, 'route-project')
  mkdirSync(projectRoot)
  writeFileSync(join(projectRoot, 'route-vue.md'), '# route project\n')
  const project = createSessionWorkProjectRepo(db).create({
    ownerId: users.owner!.id,
    name: 'Route project',
    rootPath: canonicalWorkProjectRoot(projectRoot),
  })
  const projectSession = sessions.create({
    channelId: channel.id,
    memberMap: {},
    workDirectoryMode: 'legacy',
    workProjectId: project.id,
    createdBy: users.owner!.id,
    visibility: 'channel',
  })
  sessionMembers.upsertInvite(projectSession.id, users.member!.id, users.owner!.id)
  sessionMembers.setStatus(projectSession.id, users.member!.id, 'active')
  const projectListing = await request('entries', 'owner', undefined, projectSession.id)
  assert.equal(projectListing.status, 200)
  assert.equal(projectListing.payload.data.entries[0]?.path, 'route-vue.md')
  const projectRead = await request('file?path=route-vue.md', 'owner', undefined, projectSession.id)
  assert.equal(projectRead.payload.data.content, '# route project\n')
  assert.equal(projectRead.payload.data.canEdit, true)
  assert.equal((await request('entries', 'member', undefined, projectSession.id)).status, 403)
  assert.equal((await request('entries', 'visitor', undefined, projectSession.id)).status, 403)
  const creationAudit = db.prepare('SELECT actor, detail_json FROM audit_log WHERE action = ?').all('channel.session.workspace.create')
  assert.deepEqual(creationAudit.map(row => ({ actor: row.actor, ...JSON.parse(String(row.detail_json)) })),
    [folder, file].map(entry => ({ actor: users.owner!.id, channelId: channel.id, sessionId: session.id, ...entry })))
  assert.equal(channelMembers.findOne(channel.id, users.owner!.id), undefined)
})
