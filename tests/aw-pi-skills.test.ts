/**
 * R70：aw-pi 技能解析（内置 + 受管 prefab + 全局门控）与适配器接线。
 */
import { test } from 'node:test'
import assert from 'node:assert'
import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { resolveAwPiSkills } from '../server/services/workshop/agents/aw-pi-agent/skills'
import { AwPiAgentImpl } from '../server/services/workshop/agents/aw-pi-agent'
import type { AgentRunContext, AgentRunRequest } from '../server/services/workshop/agents/agent-interface'
import { createFakePiKernel, fakeKernelFactory } from './helpers/fake-pi-kernel'

function writeSkill(dir: string, name: string, description: string, body = 'body'): { filePath: string, contentHash: string } {
  mkdirSync(dir, { recursive: true })
  const content = `---\nname: ${name}\ndescription: ${description}\n---\n${body}\n`
  const filePath = join(dir, 'SKILL.md')
  writeFileSync(filePath, content, 'utf8')
  return { filePath, contentHash: createHash('sha256').update(content, 'utf8').digest('hex') }
}

function installManaged(configRoot: string, name: string, description: string, enabled: boolean): { id: string, dir: string } {
  const stagingSource = join(configRoot, '.test-managed-src', name)
  const { contentHash } = writeSkill(stagingSource, name, description)
  const dir = join(configRoot, 'skills', name, contentHash)
  mkdirSync(dir, { recursive: true })
  const content = readFileSync(join(stagingSource, 'SKILL.md'), 'utf8')
  writeFileSync(join(dir, 'SKILL.md'), content)
  writeFileSync(join(dir, 'manifest.json'), JSON.stringify({
    name,
    contentHash,
    source: 'global',
    sourcePath: join(stagingSource, 'SKILL.md'),
    importedAt: '2026-12-20T00:00:00.000Z',
    importedBy: 'test',
    fileCount: 1,
    totalBytes: Buffer.byteLength(content),
    diagnostics: [],
  }))
  const id = `${name}@${contentHash.slice(0, 12)}`
  const stateFile = join(configRoot, 'skills', 'skills-state.json')
  const state = (() => {
    try {
      return JSON.parse(readFileSync(stateFile, 'utf8')) as Record<string, unknown>
    }
    catch {
      return {}
    }
  })()
  state[id] = { enabled, updatedAt: '2026-12-20T00:00:00.000Z', updatedBy: 'test' }
  writeFileSync(stateFile, JSON.stringify(state))
  return { id, dir }
}

test('resolveAwPiSkills：内置 + 受管(prefab 绑定)装配，受管优先并按 id/启用门控', async () => {
  const root = mkdtempSync(join(tmpdir(), 'aw-pi-skills-'))
  try {
    const packageRoot = join(root, 'pkg')
    const configRoot = join(root, 'home', '.AgentWorkShop')
    const homeDir = join(root, 'user-home')
    const builtin = writeSkill(join(packageRoot, 'skills', 'demo-builtin'), 'demo-builtin', 'Builtin demo skill')
    const managed = installManaged(configRoot, 'managed-demo', 'Managed demo skill', true)
    const disabled = installManaged(configRoot, 'managed-off', 'Disabled managed skill', false)

    const bound = await resolveAwPiSkills({
      configRoot,
      homeDir,
      packageRoot,
      env: { AW_ENABLE_GLOBAL_SKILLS: '0' } as NodeJS.ProcessEnv,
      managedSkillIds: [managed.id, disabled.id],
    })
    assert.deepEqual(bound.skills.map(s => s.name), ['managed-demo', 'demo-builtin'])
    assert.equal(bound.skills[0]!.source, 'managed')
    assert.equal(bound.skills[0]!.filePath, join(managed.dir, 'SKILL.md'))
    assert.equal(bound.skills[0]!.baseDir, managed.dir)
    assert.equal(bound.skills[1]!.filePath, builtin.filePath)
    assert.deepEqual(new Set(bound.roots), new Set([managed.dir, dirname(builtin.filePath)]))

    const unbound = await resolveAwPiSkills({
      configRoot,
      homeDir,
      packageRoot,
      env: { AW_ENABLE_GLOBAL_SKILLS: '0' } as NodeJS.ProcessEnv,
      managedSkillIds: [],
    })
    assert.deepEqual(unbound.skills.map(s => s.name), ['demo-builtin'])

    const offOnly = await resolveAwPiSkills({
      configRoot,
      homeDir,
      packageRoot,
      env: { AW_ENABLE_GLOBAL_SKILLS: '0' } as NodeJS.ProcessEnv,
      managedSkillIds: [disabled.id],
    })
    assert.deepEqual(offOnly.skills.map(s => s.name), ['demo-builtin'])
  }
  finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('resolveAwPiSkills：全局原生技能目录受 AW_ENABLE_GLOBAL_SKILLS / 本地桌面门控', async () => {
  const root = mkdtempSync(join(tmpdir(), 'aw-pi-global-skills-'))
  try {
    const packageRoot = join(root, 'pkg')
    const configRoot = join(root, 'home', '.AgentWorkShop')
    const homeDir = join(root, 'user-home')
    mkdirSync(join(packageRoot, 'skills'), { recursive: true })
    writeSkill(join(homeDir, '.agents', 'skills', 'global-demo'), 'global-demo', 'Global demo skill')

    const gatedOff = await resolveAwPiSkills({
      configRoot,
      homeDir,
      packageRoot,
      env: {} as NodeJS.ProcessEnv,
    })
    assert.ok(!gatedOff.skills.some(s => s.name === 'global-demo'))

    const gatedOn = await resolveAwPiSkills({
      configRoot,
      homeDir,
      packageRoot,
      env: { AW_ENABLE_GLOBAL_SKILLS: '1' } as NodeJS.ProcessEnv,
    })
    assert.ok(gatedOn.skills.some(s => s.name === 'global-demo' && s.source === 'global'))

    const desktop = await resolveAwPiSkills({
      configRoot,
      homeDir,
      packageRoot,
      env: {
        AW_MODE: 'home',
        AW_DESKTOP_INSTANCE: 'a'.repeat(64),
        NITRO_HOST: '127.0.0.1',
      } as NodeJS.ProcessEnv,
    })
    assert.ok(desktop.skills.some(s => s.name === 'global-demo'))
  }
  finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('技能解析失败不阻断回合（降级为空技能面）', async () => {
  const kernel = createFakePiKernel()
  const impl = new AwPiAgentImpl(
    { agentId: 'skill-fail-agent', name: 'aw', role: 'worker', channelId: 'ch-1', cwd: process.cwd() },
    {
      kernelFactory: fakeKernelFactory(kernel),
      skillResolver: async () => { throw new Error('skill scan exploded') },
    },
  )
  const ctrl = new AbortController()
  const ctx: AgentRunContext = {
    agentId: 'skill-fail-agent',
    channelId: 'ch-1',
    role: 'worker',
    workspace: new Proxy({}, { get: () => async () => [] }) as never,
    signal: ctrl.signal,
  }
  const request: AgentRunRequest = {
    message: { messageId: 'm', contextId: 'ch-1', role: 'ROLE_USER', parts: [{ text: 'hi' }] },
    contextId: 'ch-1',
    fromAgentId: 'human-1',
    toAgentId: 'skill-fail-agent',
  }
  const drain = (async () => {
    for await (const _e of impl.run(request, ctx)) { /* drain */ }
  })()
  await new Promise(r => setTimeout(r, 20))
  assert.deepEqual(kernel.submittedInputs?.skills, [])
  kernel.setAssistant({ text: 'ok', stopReason: 'stop' })
  kernel.settle()
  await drain
})
