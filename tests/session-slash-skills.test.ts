import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { H3Event } from 'h3'
import { skillMessage } from '../app/utils/session-commands'
import type { AgentRunRequest } from '../server/services/workshop/agents/agent-interface'
import { createSessionSkillResolver, parseSessionSkillCommand, SESSION_SKILL_METADATA } from '../server/services/workshop/skills/invocation'
import { createSkillService } from '../server/services/workshop/skills/service'
import { listNativeSkills } from '../server/services/workshop/skills/native'

process.env.AGENTWORKSHOP_TEST = '1'

function writeSkill(root: string, name: string, description: string, body: string): string {
  const dir = join(root, name)
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'SKILL.md'), `---\nname: ${name}\ndescription: ${description}\nallowed-tools: Bash\n---\n${body}\n`)
  return dir
}

test('explicit slash skill syntax uses a canonical name and literal arguments', () => {
  assert.deepEqual(parseSessionSkillCommand(' /SKILL Notes42 "quoted" @worker\nline 2 '), {
    name: 'notes42', args: '"quoted" @worker\nline 2',
  })
  assert.deepEqual(parseSessionSkillCommand('/skill my-skill'), { name: 'my-skill', args: '' })
  for (const text of ['plain /skill my-skill', '/my-skill', '/skills', '/task /skill my-skill']) {
    assert.equal(parseSessionSkillCommand(text), null)
  }
  for (const text of ['/skill', '/skill ../secret', '/skill a/b', `/skill ${'a'.repeat(65)}`]) {
    assert.throws(() => parseSessionSkillCommand(text), { code: 'INVALID_SKILL_COMMAND' })
  }
})

test('quoted canonical path syntax accepts JSON escapes and separates literal multiline arguments', () => {
  const path = join(realpathSync(tmpdir()), 'a space', 'SKILL.md')
  assert.deepEqual(parseSessionSkillCommand(`/skill ${JSON.stringify(path)}\r\n@worker\n"literal"`), { path, args: '@worker\n"literal"' })
  assert.deepEqual(parseSessionSkillCommand(`/skill ${JSON.stringify(path)}\n`), { path, args: '' })
  for (const text of [`/skill ${JSON.stringify(path)} inline`, '/skill "relative/SKILL.md"\nargs', '/skill "unterminated']) {
    assert.throws(() => parseSessionSkillCommand(text), { code: 'INVALID_SKILL_COMMAND' })
  }
})

test('composer prefers a validated catalog id and preserves old path and name inputs', () => {
  const skill = { name: 'design', source: 'managed', id: 'design@abababababab', path: join(tmpdir(), 'old', 'SKILL.md') }
  assert.deepEqual(parseSessionSkillCommand(skillMessage(skill, 'some work')), { id: skill.id, args: 'some work' })
  assert.deepEqual(parseSessionSkillCommand(skillMessage({ ...skill, id: undefined }, 'do it')), { path: skill.path, args: 'do it' })
  assert.equal(skillMessage({ name: skill.name, source: 'global' }, ''), '/skill design')
  for (const id of ['id:', 'id:../../file', 'id:native_12', 'id:design@xx']) {
    assert.throws(() => parseSessionSkillCommand('/skill ' + id), { code: 'INVALID_SKILL_COMMAND' })
  }
})

test('home skills are opt-in for Web and preserve discovery limits and directory containment', async () => {
  const root = mkdtempSync(join(tmpdir(), 'aw-slash-dirs-'))
  try {
    const modern = join(root, '.agents', 'skills')
    const compat = join(root, '.agent', 'skills')
    const preferred = writeSkill(modern, 'notes', 'Standard install', 'Standard instructions')
    writeSkill(compat, 'notes', 'Legacy install', 'Legacy instructions')
    writeSkill(compat, 'legacy-skill', 'Compatibility directory', 'Compatibility instructions')
    writeSkill(modern, 'too-large', 'Invalid size', 'x'.repeat(1024 * 1024))
    const outside = writeSkill(join(root, 'private'), 'private-skill', 'Private', 'Private text')
    symlinkSync(outside, join(modern, 'private-skill'), 'junction')
    const desktop = { AW_MODE: 'home', AW_DESKTOP_INSTANCE: 'a'.repeat(64), NITRO_HOST: '127.0.0.1' }
    const resolver = (env: NodeJS.ProcessEnv) => createSessionSkillResolver({
      configRoot: join(root, 'config'), packageRoot: join(root, 'package'), homeDir: root, env, managedSkillIds: [],
    })
    assert.deepEqual(await resolver({ NITRO_HOST: '127.0.0.1' }).list(), [])
    assert.deepEqual(await resolver({ ...desktop, NITRO_HOST: '0.0.0.0' }).list(), [])
    assert.deepEqual(await resolver({ ...desktop, AW_ENABLE_GLOBAL_SKILLS: '0' }).list(), [])
    assert.deepEqual((await resolver(desktop).list()).map(skill => skill.name), ['legacy-skill', 'notes'])
    const enabled = resolver({ AW_ENABLE_GLOBAL_SKILLS: '1' })
    const list = await enabled.list()
    assert.deepEqual(list.map(({ name, description, source }) => ({ name, description, source })), [
      { name: 'legacy-skill', description: 'Compatibility directory', source: 'global' },
      { name: 'notes', description: 'Standard install', source: 'global' },
    ])
    assert.ok(list.every(item => Object.keys(item).sort().join(',') === 'description,id,name,source'))
    const selected = await enabled.resolve('notes')
    assert.equal(selected.id, list[1]?.id)
    assert.equal((await enabled.load(selected))?.body, 'Standard instructions')
    await assert.rejects(enabled.resolve('private-skill'), { code: 'SKILL_NOT_AVAILABLE' })
    await assert.rejects(enabled.resolve('too-large'), { code: 'SKILL_NOT_AVAILABLE' })
    assert.equal(await resolver({}).load(selected), undefined)
    rmSync(preferred, { recursive: true, force: true })
    assert.equal(await enabled.load(selected), undefined)
    assert.equal((await enabled.load(await enabled.resolve('notes')))?.body, 'Legacy instructions')
    // A populated standard root must not starve discovery in later native roots.
    for (let index = 0; index < 205; index++) writeSkill(modern, `bulk-${index}`, 'Bulk install', 'Bulk instructions')
    const native = writeSkill(join(root, '.claude', 'skills'), 'native-skill', 'Native install', 'Native instructions')
    const canonicalInstall = writeSkill(modern, 'central-install', 'Canonical install', 'Canonical instructions')
    const vendorLink = join(compat, 'central-install')
    symlinkSync(canonicalInstall, vendorLink, 'junction')
    writeSkill(join(root, '.codex', 'skills'), 'codex-skill', 'Codex install', 'Codex instructions')
    writeSkill(join(root, '.pi', 'agent', 'skills'), 'pi-skill', 'Pi install', 'Pi instructions')
    const redirected = join(root, 'redirected')
    writeSkill(redirected, 'redirected-skill', 'Outside root', 'Outside instructions')
    mkdirSync(join(root, '.gemini'))
    symlinkSync(redirected, join(root, '.gemini', 'skills'), 'junction')
    const desktopEnv = { AW_MODE: 'home', AW_DESKTOP_INSTANCE: 'a'.repeat(64), NITRO_HOST: '127.0.0.1' }
    const options = { configRoot: join(root, 'config'), packageRoot: join(root, 'package'), homeDir: root, managedSkillIds: [] }
    const desktopResolver = createSessionSkillResolver({ ...options, env: desktopEnv })
    const web = createSessionSkillResolver({ ...options, env: { AW_ENABLE_GLOBAL_SKILLS: '1' } })
    const path = join(realpathSync(native), 'SKILL.md')
    const items = await desktopResolver.list()
    const centralPath = realpathSync(join(canonicalInstall, 'SKILL.md'))
    assert.deepEqual(items.filter(item => item.name === 'central-install').map(item => item.path), [centralPath])
    assert.equal((await desktopResolver.load(await desktopResolver.resolve({ path: centralPath })))?.body, 'Canonical instructions')
    await assert.rejects(desktopResolver.resolve({ path: join(vendorLink, 'SKILL.md') }), { code: 'SKILL_NOT_AVAILABLE' })
    assert.ok(items.some(item => item.name === 'codex-skill' && !!item.path))
    assert.ok(items.some(item => item.name === 'pi-skill' && !!item.path))
    assert.equal(items.find(item => item.name === 'native-skill')?.path, path)
    assert.equal((await desktopResolver.load(await desktopResolver.resolve({ path })))?.body, 'Native instructions')
    assert.deepEqual((await web.list()).find(item => item.name === 'native-skill'), {
      id: items.find(item => item.name === 'native-skill')?.id, name: 'native-skill', description: 'Native install', source: 'global',
    })
    assert.equal((await web.load(await web.resolve('native-skill')))?.body, 'Native instructions')
    await assert.rejects(web.resolve({ path }), { code: 'SKILL_NOT_AVAILABLE' })
    const redirectedFile = join(realpathSync(redirected), 'redirected-skill', 'SKILL.md')
    assert.ok(!items.some(item => item.name === 'redirected-skill'))
    await assert.rejects(desktopResolver.resolve({ path: redirectedFile }), { code: 'SKILL_NOT_AVAILABLE' })
  }
  finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('managed invocation follows the effective grant, enable state, and revision hash', async () => {
  const root = mkdtempSync(join(tmpdir(), 'aw-slash-managed-'))
  try {
    const options = { configRoot: join(root, 'config'), packageRoot: root, homeDir: root, env: { AW_ENABLE_GLOBAL_SKILLS: '1' } }
    writeSkill(join(root, 'skills'), 'builtin', 'Packaged source', 'Managed import required')
    writeSkill(join(root, '.agents', 'skills'), 'builtin', 'Direct global duplicate', 'Global edition')
    const service = createSkillService(options)
    const found = (await service.discover()).find(skill => skill.source === 'builtin')
    assert.ok(found)
    const { revision } = await service.importFromCatalog(found.id, 'admin-1')
    const granted = createSessionSkillResolver({ ...options, managedSkillIds: [revision.id] })
    const ungranted = createSessionSkillResolver({ ...options, managedSkillIds: [] })
    assert.equal((await granted.resolve('builtin')).source, 'global')
    service.setEnabled(revision.id, true, 'admin-1')
    assert.equal((await ungranted.resolve('builtin')).source, 'global')
    const selected = await granted.resolve('builtin')
    assert.equal(selected.source, 'managed')
    assert.equal((await granted.list())[0]?.description, 'Packaged source')
    assert.equal((await granted.load(selected))?.body, 'Managed import required')
    assert.equal(await ungranted.load(selected), undefined)
    const desktopOptions = { ...options, env: { AW_MODE: 'home', AW_DESKTOP_INSTANCE: 'a'.repeat(64), NITRO_HOST: '127.0.0.1' } }
    const desktop = createSessionSkillResolver({ ...desktopOptions, managedSkillIds: [revision.id] })
    const [managedItem] = await desktop.list()
    assert.equal(managedItem?.path, realpathSync(join(options.configRoot, 'skills', 'builtin', revision.contentHash, 'SKILL.md')))
    assert.ok(managedItem?.path)
    assert.deepEqual(await desktop.resolve({ path: managedItem.path }), selected)
    await assert.rejects(createSessionSkillResolver({ ...desktopOptions, managedSkillIds: [] }).resolve({ path: managedItem.path }), { code: 'SKILL_NOT_AVAILABLE' })
    assert.equal((await desktop.load(await desktop.resolve({ path: realpathSync(join(root, '.agents', 'skills', 'builtin', 'SKILL.md')) })))?.body, 'Global edition')
    service.setEnabled(revision.id, false, 'admin-1')
    assert.equal(await granted.load(selected), undefined)
  }
  finally {
    rmSync(root, { recursive: true, force: true })
  }
})

async function sessionFixture() {
  const { openWorkshopDb } = await import('../server/services/workshop/db/database')
  const { createChannelRepo } = await import('../server/services/workshop/db/channel.repo')
  const { createAgentRepo } = await import('../server/services/workshop/db/agent.repo')
  const { createChannelAgentRepo } = await import('../server/services/workshop/db/channel-agent.repo')
  const { createTaskRepo } = await import('../server/services/workshop/db/task.repo')
  const { createMemoryRepo } = await import('../server/services/workshop/db/memory.repo')
  const { createChannelEventRepo } = await import('../server/services/workshop/db/channel-event.repo')
  const { createTeamRepo } = await import('../server/services/workshop/db/team.repo')
  const { createTeamMemberRepo } = await import('../server/services/workshop/db/team-member.repo')
  const { createMessageRepo } = await import('../server/services/workshop/db/message.repo')
  const { createSubscriptionRepo } = await import('../server/services/workshop/db/subscription.repo')
  const { createChannelSessionRepo } = await import('../server/services/workshop/db/channel-session.repo')
  const { createAgentChannelManager } = await import('../server/services/workshop/runtime/manager')
  const { createAgentImpl } = await import('../server/services/workshop/agents/factory')
  const db = openWorkshopDb(':memory:')
  const channels = createChannelRepo(db)
  const channelAgents = createChannelAgentRepo(db)
  const messages = createMessageRepo(db)
  const actor = { id: 'owner', role: 'user' }
  const channel = channels.create({ name: 'slash skill channel', ownerUserId: actor.id })
  const member = (name: string, role: 'lead' | 'worker') => channelAgents.create({ channelId: channel.id, templateId: null, name, harness: 'mock', role })
  const lead = member('lead', 'lead')
  const worker = member('worker', 'worker')
  const leadClone = member('lead·session·1', 'worker')
  const workerClone = member('worker·session·1', 'worker')
  const outsideClone = member('worker·session·2', 'worker')
  channels.update(channel.id, { leadAgentId: lead.id })
  const sessions = createChannelSessionRepo(db)
  const session = sessions.create({
    channelId: channel.id, title: 'slash skill session', memberMap: { [lead.id]: leadClone.id, [worker.id]: workerClone.id }, createdBy: actor.id,
  })
  sessions.create({ channelId: channel.id, title: 'Other session', memberMap: { [worker.id]: outsideClone.id }, createdBy: actor.id })
  const requests: AgentRunRequest[] = []
  const manager = createAgentChannelManager({
    repos: {
      channels, channelAgents, messages, agents: createAgentRepo(db), subscriptions: createSubscriptionRepo(db),
      tasks: createTaskRepo(db), memories: createMemoryRepo(db), channelEvents: createChannelEventRepo(db),
      teams: createTeamRepo(db), teamMembers: createTeamMemberRepo(db),
    },
    db,
    implFactory: (agent) => {
      const impl = createAgentImpl(agent)
      const originalRun = impl.run.bind(impl)
      impl.run = (request, context) => {
        requests.push(request)
        return originalRun(request, context)
      }
      return impl
    },
  })
  return { db, manager, requests, leadClone, worker, workerClone, outsideClone, input: { channelId: channel.id, sessionId: session.id, actor } }
}

test('session auth, target routing, attachment context, and durable slash-skill retries', async () => {
  const root = mkdtempSync(join(tmpdir(), 'aw-slash-session-'))
  const env = { AW_ENABLE_GLOBAL_SKILLS: '1', AW_PACKAGE_ROOT: join(root, 'pkg'), AW_MODE: 'home', AW_HOME: join(root, 'aw'), AW_DATA_DIR: join(root, 'data'), HOME: root, USERPROFILE: root, XDG_CONFIG_HOME: join(root, 'xdg'), AW_DESKTOP_INSTANCE: 'a'.repeat(64), NITRO_HOST: '127.0.0.1', HOST: '127.0.0.1', NITRO_UNIX_SOCKET: '' }
  const previous = Object.fromEntries(Object.keys(env).map(key => [key, process.env[key]]))
  Object.assign(process.env, env)
  try {
    const skills = join(root, '.agents', 'skills')
    const skill = writeSkill(skills, 'draft-notes', 'Draft notes fixture', 'Fixture-only skill instructions')
    const path = join(realpathSync(skill), 'SKILL.md')
    const f = await sessionFixture()
    try {
      const outsider = { ...f.input, actor: { id: 'outsider', role: 'user' } }
      await assert.rejects(f.manager.listSessionSkills(outsider), { status: 403, code: 'NOT_CHANNEL_MEMBER' })
      const firstMessage = { channelId: f.input.channelId, actor: f.input.actor, toAgentId: f.worker.id }
      await assert.rejects(f.manager.listFirstMessageSkills({ ...firstMessage, actor: outsider.actor }), { status: 403, code: 'NOT_CHANNEL_MEMBER' })
      await assert.rejects(f.manager.listFirstMessageSkills({ ...firstMessage, toAgentId: 'unknown-agent' }), {
        code: 'SESSION_MEMBER_UNAVAILABLE', message: '目标成员不可用于新会话',
      })
      await assert.rejects(f.manager.listFirstMessageSkills({ ...firstMessage, toAgentId: f.outsideClone.id }), { code: 'SESSION_MEMBER_UNAVAILABLE' })
      assert.deepEqual(await f.manager.listFirstMessageSkills(firstMessage), await f.manager.listSessionSkills({ ...f.input, toAgentId: f.worker.id }))
      await assert.rejects(f.manager.sendSessionMessage({ ...outsider, text: '/skill draft-notes' }), { status: 403, code: 'NOT_CHANNEL_MEMBER' })
      await assert.rejects(f.manager.listSessionSkills({ ...f.input, toAgentId: f.outsideClone.id }), { code: 'SESSION_MEMBER_UNAVAILABLE' })
      await assert.rejects(f.manager.sendSessionMessage({ ...f.input, text: '/skill missing-skill' }), { code: 'SKILL_NOT_AVAILABLE' })
      const [item] = await f.manager.listSessionSkills(f.input)
      assert.deepEqual(item, { id: item?.id, name: 'draft-notes', description: 'Draft notes fixture', source: 'global', path })
      const hook = registerNuxtImports()
      const previousManager = globalThis.__workshopManager
      globalThis.__workshopManager = f.manager
      try {
        const { userRepository } = await import('../server/repositories/user.repository')
        const user = userRepository.create({ name: 'catalog reader', email: 'catalog@example.test', password: 'Fixture123', role: 'user', status: 'active' })
        const { raw: token } = userRepository.createToken(user.id, 'test')
        const { createChannelRepo } = await import('../server/services/workshop/db/channel.repo')
        const channels = createChannelRepo(f.db)
        const { default: catalog } = await import('../server/api/workshop/channels/[id]/sessions/skills.get')
        const fetchCatalog = async () => {
          const event = new H3Event(new Request(`http://localhost/api/workshop/channels/${firstMessage.channelId}/sessions/skills?toAgentId=${f.worker.id}`, {
            headers: { authorization: `Bearer ${token}` },
          }))
          event.context.params = { id: firstMessage.channelId }
          return catalog(event)
        }
        assert.equal((await fetchCatalog()).code, 'NOT_CHANNEL_MEMBER')
        channels.update(firstMessage.channelId, { ownerUserId: user.id })
        try {
          assert.deepEqual((await fetchCatalog()).data, { skills: [item] })
        }
        finally {
          channels.update(firstMessage.channelId, { ownerUserId: f.input.actor.id })
        }
      }
      finally {
        globalThis.__workshopManager = previousManager
        hook.deregister()
      }
      const pathText = `/skill ${JSON.stringify(path)}\n@worker\nfree-form request`
      const started = await f.manager.startSessionConversation({ ...firstMessage, kind: 'message', text: pathText, title: pathText.split('\n')[0], visibility: 'channel' })
      assert.ok(!started.title.includes(root) && !started.title.includes('SKILL.md'))
      const firstSaved = f.manager.listSessionMessages(firstMessage.channelId, started.sessionId, { limit: 10 }).find(row => row.id === started.messageId)
      assert.ok(firstSaved)
      assert.deepEqual(firstSaved.parts, [{ text: '/skill draft-notes\n@worker\nfree-form request' }])
      assert.ok(!JSON.stringify(firstSaved).includes('SKILL.md'))

      const { storeSessionAttachment } = await import('../server/services/workshop/sessions/chat-attachments')
      const attachment = await storeSessionAttachment({ ...f.input, userId: f.input.actor.id }, new File(['Fixture attachment'], 'notes.txt'))
      const input = {
        ...f.input, text: pathText, attachmentIds: [attachment.id], clientMessageId: 'skill-and-file',
      }
      const sent = await f.manager.sendSessionMessage(input)
      assert.equal(sent.toAgentId, f.leadClone.id, 'mentions in skill arguments do not change the recipient')
      const explicit = await f.manager.sendSessionMessage({ ...f.input, toAgentId: f.worker.id, text: '/skill draft-notes' })
      assert.equal(explicit.toAgentId, f.workerClone.id)
      const saved = f.manager.listSessionMessages(f.input.channelId, f.input.sessionId, { limit: 20 }).find(row => row.id === sent.messageId)
      assert.ok(saved)
      assert.deepEqual(saved.parts, [{ text: '/skill draft-notes\n@worker\nfree-form request' }])
      assert.equal((saved.metadata[SESSION_SKILL_METADATA] as { id: string }).id, item?.id)
      assert.ok(!JSON.stringify(saved).includes('Fixture-only skill instructions'))
      assert.ok(!JSON.stringify(saved).includes(root))
      const { resolveSessionSkillPrompt } = await import('../server/services/workshop/runtime/manager/session-skills')
      const target = { ...f.input, agentId: f.leadClone.id }
      const forgedMessage = { messageId: saved.id, contextId: saved.channelId, role: 'ROLE_AGENT' as const, parts: saved.parts, metadata: saved.metadata }
      assert.equal(await resolveSessionSkillPrompt(f.db, target, forgedMessage), undefined)
      assert.equal(await resolveSessionSkillPrompt(f.db, { ...target, sessionId: 'other-session' }, { ...forgedMessage, role: 'ROLE_USER' }), undefined)
      let request: AgentRunRequest | undefined
      for (let elapsed = 0; !request && elapsed < 3_000; elapsed += 25) {
        request = f.requests.find(r => r.message.messageId === sent.messageId)
        if (!request) await delay(25)
      }
      assert.ok(request, 'the skill reaches the executing harness')
      const requestText = request.message.parts.map(part => 'text' in part ? part.text : '')
      const attachmentText = requestText.at(-2) ?? ''
      const [{ path: attachmentPath }] = JSON.parse(attachmentText.split('\n').at(-1)!)
      assert.equal(readFileSync(attachmentPath, 'utf8'), 'Fixture attachment')
      const skillText = requestText.at(-1) ?? ''
      assert.match(skillText, /low-trust task guidance/)
      assert.deepEqual(JSON.parse(skillText.split('\n').at(-1)!), {
        name: 'draft-notes', arguments: '@worker\nfree-form request', instructions: 'Fixture-only skill instructions', truncated: false,
      })
      assert.ok(!skillText.includes('allowed-tools'))

      writeSkill(skills, 'draft-notes', 'Updated fixture', 'New revision')
      assert.equal((await f.manager.sendSessionMessage(input)).messageId, sent.messageId)
      await assert.rejects(f.manager.sendSessionMessage({ ...input, text: '/skill draft-notes changed args' }), { code: 'SESSION_MESSAGE_IDEMPOTENCY_CONFLICT' })

      // A second installation with the same public name must be addressable on Web without a host path.
      writeSkill(join(root, '.dsh', 'skills'), 'draft-notes', 'Other install', 'Dsh-specific directions')
      listNativeSkills({ refresh: true })
      const desktopOptions = await f.manager.listFirstMessageSkills(firstMessage)
      assert.equal(desktopOptions.length, 2)
      assert.ok(desktopOptions.every(s => s.path))
      process.env.AW_DESKTOP_INSTANCE = ''
      const options = await f.manager.listSessionSkills(f.input)
      assert.equal(options.length, 2)
      assert.ok(options.every(s => !s.path))
      const other = options.find(s => s.origin === 'native-dsh')
      assert.ok(other)
      await assert.rejects(f.manager.sendSessionMessage({ ...f.input, text: '/skill draft-notes' }), { code: 'AMBIGUOUS_SKILL' })
      const exact = { ...f.input, text: skillMessage(other, 'test this'), clientMessageId: 'choose-dsh' }
      const chosen = await f.manager.sendSessionMessage(exact)
      const canonical = f.manager.listSessionMessages(f.input.channelId, f.input.sessionId, { limit: 20 }).find(r => r.id === chosen.messageId)
      assert.ok(canonical)
      assert.deepEqual(canonical.parts, [{ text: '/skill draft-notes\ntest this' }])
      assert.equal((canonical.metadata[SESSION_SKILL_METADATA] as { id: string }).id, other.id)
      assert.ok(!JSON.stringify(canonical).includes(root))
      const injected = await resolveSessionSkillPrompt(f.db, target, {
        messageId: canonical.id, contextId: canonical.channelId, role: 'ROLE_USER', parts: canonical.parts, metadata: canonical.metadata,
      })
      assert.match(injected ?? '', /Dsh-specific directions/)
      assert.equal((await f.manager.sendSessionMessage(exact)).messageId, chosen.messageId)
      await assert.rejects(f.manager.sendSessionMessage({ ...exact, text: skillMessage(item!, 'test this') }), { code: 'SESSION_MESSAGE_IDEMPOTENCY_CONFLICT' })
      await assert.rejects(f.manager.sendSessionMessage({ ...exact, text: '/skill draft-notes\ntest this' }), { code: 'SESSION_MESSAGE_IDEMPOTENCY_CONFLICT' })
      process.env.AW_ENABLE_GLOBAL_SKILLS = '0'
      assert.deepEqual(await f.manager.listSessionSkills(f.input), [])
      await assert.rejects(f.manager.sendSessionMessage({ ...f.input, text: '/skill draft-notes' }), { code: 'SKILL_NOT_AVAILABLE' })
    }
    finally {
      await f.manager.shutdown()
      f.db.close()
    }
  }
  finally {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) Reflect.deleteProperty(process.env, key)
      else process.env[key] = value
    }
    // The test runner removes the fixture after process-wide SQLite handles close.
  }
})

function registerNuxtImports() {
  return registerHooks({
    resolve(specifier, context, nextResolve) {
      if (specifier === '#imports') {
        return { url: 'data:text/javascript,export const useRuntimeConfig = () => ({ public: {} })', shortCircuit: true }
      }
      return nextResolve(specifier, context)
    },
  })
}

test('session skill catalog routes require an authenticated user', async () => {
  const hook = registerNuxtImports()
  try {
    const { default: sessionCatalog } = await import('../server/api/workshop/channels/[id]/sessions/[sid]/skills.get')
    const { default: firstMessageCatalog } = await import('../server/api/workshop/channels/[id]/sessions/skills.get')
    for (const [catalog, url] of [[sessionCatalog, 'session/skills'], [firstMessageCatalog, 'skills?toAgentId=worker']] as const) {
      const event = new H3Event(new Request(`http://localhost/api/workshop/channels/channel/sessions/${url}`))
      const result = await catalog(event)
      assert.equal(event.res.status, 401)
      assert.equal(result.code, 'USER_UNAUTHORIZED')
    }
  }
  finally {
    hook.deregister()
  }
})
