import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { resolveAwPiSkills, resolveAwPiSkillsForAgent, revalidateAwPiSkillForAgent } from '../server/services/workshop/agents/aw-pi-agent/skills'
import { createChannelAgentRepo } from '../server/services/workshop/db/channel-agent.repo'
import { createChannelRepo } from '../server/services/workshop/db/channel.repo'
import { openWorkshopDb } from '../server/services/workshop/db/database/open'
import { getToolRegistryRepo, initToolRegistryDb } from '../server/services/workshop/db/tool-registry.repo'
import { sessionSkillResolver } from '../server/services/workshop/runtime/manager/session-skills'
import { parseSkillMarkdown } from '../server/services/workshop/skills/frontmatter'
import { createSessionSkillResolver } from '../server/services/workshop/skills/invocation'
import { listNativeSkills, readNativeSkill } from '../server/services/workshop/skills/native'
import { createSkillService } from '../server/services/workshop/skills/service'
import { handleActivateSkill } from '../server/services/workshop/agents/host-tool-bridge/tools/skills'

function fixture(t: TestContext) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'aw-skills-native-')))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  return { homeDir: root, packageRoot: join(root, 'pkg'), configRoot: join(root, 'aw'), env: {
    AW_MODE: 'home', AW_DESKTOP_INSTANCE: '1'.repeat(64), NITRO_HOST: '127.0.0.1',
    AW_SKILL_ROOTS: join(root, 'import-only'), XDG_CONFIG_HOME: join(root, 'xdg'),
  } }
}

function install(dir: string, name: string, body = name) {
  mkdirSync(dir, { recursive: true })
  const path = join(dir, 'SKILL.md')
  writeFileSync(path, `---\nname: ${name}\ndescription: Learn ${name}\n---\n${body}\n`)
  return path
}

test('native skill metadata spans registered roots beyond 200, without leaking imports or scripts', async (t) => {
  const opts = fixture(t)
  install(join(opts.packageRoot, 'skills', 'packaged'), 'packaged')
  install(join(opts.env.AW_SKILL_ROOTS, 'secret'), 'secret')
  for (let i = 0; i < 205; i++) install(join(opts.homeDir, '.agents', 'skills', `entry-${i}`), `entry-${i}`)
  for (const harness of ['dsh', 'claude', 'codex', 'copilot', 'cursor', 'gemini', 'hermes', 'qwen']) {
    install(join(opts.homeDir, '.' + harness, 'skills', harness), harness)
  }
  for (const harness of ['pi', 'omp']) install(join(opts.homeDir, '.' + harness, 'agent', 'skills', harness), harness)
  for (const harness of ['opencode', 'goose', 'crush']) install(join(opts.env.XDG_CONFIG_HOME, harness, 'skills', harness), harness)
  install(join(opts.homeDir, '.codex', 'skills', '.system', 'standard'), 'standard')
  install(join(opts.homeDir, '.codex', 'skills', 'collection', 'skills', 'nested'), 'nested')
  const records = listNativeSkills(opts)
  assert.equal(records.length, 1 + 205 + 13 + 2)
  assert.equal(new Set(records.map(r => r.id)).size, records.length)
  assert.ok(!records.some(r => r.name === 'secret' || 'body' in r))
  const seen = new Map(records.map(r => [r.id, r.contentHash]))
  const pi = await resolveAwPiSkills({ ...opts, nativeSkillVersions: seen })
  assert.equal(pi.skills.length, records.length)
  assert.equal(pi.roots.length, pi.skills.length)
  assert.deepEqual(listNativeSkills({ ...opts, env: { ...opts.env, AW_ENABLE_GLOBAL_SKILLS: '0' } }).map(r => r.name), ['packaged'])
  assert.deepEqual(listNativeSkills({ ...opts, env: { ...opts.env, NITRO_HOST: '0.0.0.0' } }).map(r => r.name), ['packaged'])
})

test('native ids survive edits but pinned reads, redirected paths, and stale grants fail closed', async (t) => {
  const opts = fixture(t)
  const dir = join(opts.homeDir, '.agents', 'skills', 'design')
  const path = install(dir, 'design', 'Original')
  const [initial] = listNativeSkills(opts)
  assert.ok(initial)
  const resolver = createSessionSkillResolver({ ...opts, managedSkillIds: [], nativeSkillVersions: new Map([[initial.id, initial.contentHash]]) })
  const selected = await resolver.resolve('design')
  assert.equal((await resolver.load(selected))?.body, 'Original')
  assert.equal(readNativeSkill(path, initial.contentHash, opts), undefined)
  const denied = { ...opts, env: { ...opts.env, AW_ENABLE_GLOBAL_SKILLS: '0' } }
  assert.equal(readNativeSkill(initial.id, initial.contentHash, denied), undefined)
  install(dir, 'design', 'Changed')
  assert.equal(await resolver.load(selected), undefined)
  const [edited] = listNativeSkills({ ...opts, refresh: true })
  assert.equal(edited?.id, initial.id)
  assert.notEqual(edited.contentHash, initial.contentHash)
  assert.equal(readNativeSkill(initial.id, initial.contentHash, opts), undefined)
  assert.deepEqual(await resolver.list(), [])
  const moved = join(opts.homeDir, 'moved')
  renameSync(dir, moved)
  symlinkSync(moved, dir, 'junction')
  assert.equal(readNativeSkill(edited.id, edited.contentHash, opts), undefined)
  assert.deepEqual(listNativeSkills({ ...opts, refresh: true }), [])
})

test('long native descriptions are clipped for display without changing the text or import rules', (t) => {
  const opts = fixture(t)
  const dir = join(opts.homeDir, '.omp', 'agent', 'skills', 'guide')
  const path = install(dir, 'guide')
  const markdown = `---\nname: guide\ndescription: ${'a'.repeat(1_200)}\n---\nUse this guide.\n`
  writeFileSync(path, markdown)
  assert.throws(() => parseSkillMarkdown(markdown, 'guide'), /description/)
  const [skill] = listNativeSkills(opts)
  assert.ok(skill)
  assert.equal(skill.description.length, 1024)
  assert.equal(readNativeSkill(skill.id, skill.contentHash, opts)?.skill.body, 'Use this guide.')
})

test('user-only skills stay out of Pi and retain their flag on new and pre-flag managed manifests', async (t) => {
  const opts = fixture(t)
  const name = 'manual-guide'
  const dir = join(opts.homeDir, '.agents', 'skills', name)
  const path = install(dir, name)
  const markdown = `---\nname: ${name}\ndescription: Only on request\ndisable-model-invocation: true\n---\nDo it once.\n`
  writeFileSync(path, markdown)
  assert.equal(parseSkillMarkdown(markdown.replace(': true', ': "true"'), name).disableModelInvocation, true)
  assert.equal(parseSkillMarkdown(markdown.replace(': true', ': false'), name).disableModelInvocation, false)
  assert.equal(listNativeSkills(opts)[0]?.disableModelInvocation, true)
  const service = createSkillService(opts)
  const source = (await service.discover()).find(skill => skill.name === name)!
  const { revision } = await service.importFromCatalog(source.id, 'admin')
  service.setEnabled(revision.id, true, 'admin')
  assert.equal(revision.disableModelInvocation, true)
  assert.equal((await service.importFromCatalog(source.id, 'admin')).revision.disableModelInvocation, true)
  const manifest = join(opts.configRoot, 'skills', name, revision.contentHash, 'manifest.json')
  const old = JSON.parse(readFileSync(manifest, 'utf8'))
  assert.equal(old.disableModelInvocation, true)
  delete old.disableModelInvocation
  writeFileSync(manifest, JSON.stringify(old))
  for (const [index, bad] of [{ name: [] }, { contentHash: 13 }, { name: '../bad' }].entries()) {
    const invalidDir = join(opts.configRoot, 'skills', 'bad', String(index).repeat(64))
    mkdirSync(invalidDir, { recursive: true })
    writeFileSync(join(invalidDir, 'manifest.json'), JSON.stringify({ ...old, ...bad }))
  }
  assert.deepEqual(service.listManaged().map(item => item.disableModelInvocation), [true])
  const resolver = createSessionSkillResolver({ ...opts, managedSkillIds: [revision.id] })
  assert.equal((await resolver.load(await resolver.resolve({ id: revision.id })))?.body, 'Do it once.')
  const pi = await resolveAwPiSkills({ ...opts, managedSkillIds: [revision.id] })
  assert.deepEqual(pi.skills, [])
  assert.deepEqual(pi.roots, [])
})

test('slash and Pi use the same allowed installation and hash, including builtin and ambiguous names', async (t) => {
  const opts = fixture(t)
  install(join(opts.packageRoot, 'skills', 'packaged'), 'packaged')
  install(join(opts.homeDir, '.agents', 'skills', 'design'), 'design', 'Standard copy')
  const path = install(join(opts.homeDir, '.dsh', 'skills', 'design'), 'design', 'Dsh copy')
  const records = listNativeSkills(opts)
  const versions = new Map(records.map(r => [r.id, r.contentHash]))
  const resolver = createSessionSkillResolver({ ...opts, managedSkillIds: [], nativeSkillVersions: versions })
  assert.equal((await resolver.resolve('packaged')).source, 'builtin')
  await assert.rejects(resolver.resolve('design'), { code: 'AMBIGUOUS_SKILL' })
  const byPath = await resolver.resolve({ path })
  assert.equal((await resolver.load(byPath))?.body, 'Dsh copy')
  const all = { ...opts, managedSkillIds: [], nativeSkillVersions: versions, preferredSkillIds: new Set([byPath.id]) }
  const inherited = createSessionSkillResolver(all)
  assert.deepEqual(await inherited.resolve('design'), byPath)
  assert.equal((await inherited.list()).find(item => item.name === 'design')?.id, byPath.id)
  assert.equal((await resolveAwPiSkills(all)).skills[0]?.filePath, path)
  const selected = new Map([[byPath.id, byPath.contentHash]])
  const pinned = createSessionSkillResolver({ ...opts, managedSkillIds: [], nativeSkillVersions: selected })
  assert.deepEqual(await pinned.resolve('design'), byPath)
  await assert.rejects(pinned.resolve('packaged'), { code: 'SKILL_NOT_AVAILABLE' })
  const pi = await resolveAwPiSkills({ ...opts, nativeSkillVersions: selected })
  assert.deepEqual(pi.roots, [dirname(path)])
  assert.equal(pi.skills[0]?.filePath, path)
  const shared = createSessionSkillResolver({ ...opts, env: { AW_ENABLE_GLOBAL_SKILLS: '1' }, managedSkillIds: [], nativeSkillVersions: selected })
  assert.ok((await shared.list()).every(skill => !skill.path))
  await assert.rejects(shared.resolve({ path }), { code: 'SKILL_NOT_AVAILABLE' })
})

test('unbound runtime, turn-time revocation and replacement of a cached Pi skill', async (t) => {
  const opts = fixture(t)
  const dir = join(opts.homeDir, '.agents', 'skills', 'design')
  install(dir, 'design')
  const env = {
    ...opts.env, HOME: opts.homeDir, USERPROFILE: opts.homeDir, HOST: '127.0.0.1', NITRO_UNIX_SOCKET: '',
    AW_ENABLE_GLOBAL_SKILLS: '1', AW_HOME: opts.configRoot, AW_PACKAGE_ROOT: opts.packageRoot,
  }
  const globals = globalThis as { __workshopManager?: unknown }
  const previous = globals.__workshopManager
  const original = Object.fromEntries(Object.keys(env).map(key => [key, process.env[key]]))
  Object.assign(process.env, env)
  const db = openWorkshopDb(':memory:')
  t.after(() => {
    db.close()
    globals.__workshopManager = previous
    for (const [key, value] of Object.entries(original)) {
      if (value === undefined) Reflect.deleteProperty(process.env, key)
      else process.env[key] = value
    }
  })
  globals.__workshopManager = { deps: { db } }
  initToolRegistryDb(db)
  const channel = createChannelRepo(db).create({ name: 'Skills', ownerUserId: 'owner' })
  const member = createChannelAgentRepo(db).create({
    channelId: channel.id, templateId: null, name: 'worker', harness: 'aw-pi', role: 'worker',
  })
  const resolve = () => sessionSkillResolver(db, member.id)
  const ref = await resolve().resolve('design')
  const [skill] = (await resolveAwPiSkillsForAgent(member.id)).skills
  assert.ok(skill)
  assert.equal(await revalidateAwPiSkillForAgent(member.id, skill), true)
  for (const name of [`skill:${ref.id}`, 'activate_skill']) {
    getToolRegistryRepo().savePolicy(channel.id, 'all', [{ name, enabled: false }], 'owner')
    assert.equal(await resolve().load(ref), undefined)
    assert.deepEqual((await resolveAwPiSkillsForAgent(member.id)).roots, [])
    assert.equal(await revalidateAwPiSkillForAgent(member.id, skill), false)
    getToolRegistryRepo().resetPolicy(channel.id)
    assert.equal(await revalidateAwPiSkillForAgent(member.id, skill), true)
  }
  install(dir, 'design', 'New revision')
  assert.equal(await revalidateAwPiSkillForAgent(member.id, skill), false)
  assert.equal(await resolve().load(ref), undefined)
  assert.deepEqual((await resolveAwPiSkillsForAgent('unknown')).roots, [])
  writeFileSync(join(dir, 'SKILL.md'), '---\nname: design\ndescription: User requested\ndisable-model-invocation: true\n---\nExplicit only')
  listNativeSkills({ refresh: true })
  assert.deepEqual((await resolveAwPiSkillsForAgent(member.id)).skills, [])
  assert.equal((await handleActivateSkill({ agentId: member.id }, { skillId: ref.id })).isError, true)
  assert.equal((await resolve().load(await resolve().resolve('design')))?.body, 'Explicit only')
})
