/**
 * Task 6 / R70：原生工具权限门（工作区内读写执行、路径限定、技能只读根、无工作区 fail-closed）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync, rmSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { AwPiAgentImpl } from '../server/services/workshop/agents/aw-pi-agent'
import { isPathInsideReal } from '../server/services/workshop/agents/aw-pi-agent/tools'
import type { AgentEvent, AgentRunContext, AgentRunRequest } from '../server/services/workshop/agents/agent-interface'
import type { PiKernelToolCall } from '../server/services/workshop/agents/aw-pi-agent/types'
import { createFakePiKernel, fakeKernelFactory } from './helpers/fake-pi-kernel'

const CH = 'ch-1'
const AGENT = 'a-1'
const ROOT = join(process.cwd(), 'workspace')

class TestAgent extends AwPiAgentImpl {
  defs = [{ name: 'list_agents', description: 'list', parameters: { type: 'object', properties: {} } }]
  protected override hostToolDefs() { return this.defs }
  authorize(call: PiKernelToolCall) { return this.authorizeToolCall(call) }
}

function agent(cwd: string | undefined, deps: { skillResolver?: () => Promise<{ skills: Array<{ name: string, description: string, filePath: string, baseDir: string, source?: 'builtin' }>, roots: string[] }> } = {}) {
  const kernel = createFakePiKernel()
  const impl = new TestAgent(
    { agentId: AGENT, name: 'aw', role: 'worker', channelId: CH, ...(cwd ? { cwd } : {}) },
    { kernelFactory: fakeKernelFactory(kernel), ...deps },
  )
  return { impl, kernel }
}

test('AW host tool 不在权限门重复判定', async () => {
  const { impl } = agent(ROOT)
  assert.equal(await impl.authorize({ toolName: 'list_agents', input: {} }), undefined)
})

test('写/执行类原生工具：工作区内放行，路径越界与未知工具阻断', async () => {
  const { impl } = agent(ROOT)
  assert.equal(await impl.authorize({ toolName: 'bash', input: { command: 'ls' } }), undefined)
  assert.equal(await impl.authorize({ toolName: 'powershell', input: { command: 'Get-ChildItem' } }), undefined)
  assert.equal(await impl.authorize({ toolName: 'write', input: { path: join(ROOT, 'out', 'a.txt') } }), undefined)
  assert.equal(await impl.authorize({ toolName: 'edit', input: { path: join(ROOT, 'a.txt') } }), undefined)
  const outsideWrite = await impl.authorize({ toolName: 'write', input: { path: join(ROOT, '..', 'secret.txt') } })
  assert.equal(outsideWrite?.block, true)
  assert.match(String(outsideWrite?.reason), /工作区之外/)
  const outsideEdit = await impl.authorize({ toolName: 'edit', input: { path: join(ROOT, '..', 'outside.txt') } })
  assert.equal(outsideEdit?.block, true)
  const noPath = await impl.authorize({ toolName: 'write', input: {} })
  assert.equal(noPath?.block, true)
  const unknown = await impl.authorize({ toolName: 'mystery_tool', input: {} })
  assert.equal(unknown?.block, true)
  assert.match(String(unknown?.reason), /未知原生工具/)
})

test('只读工具：工作区内放行，越界与回溯阻断', async () => {
  const { impl } = agent(ROOT)
  assert.equal(await impl.authorize({ toolName: 'read', input: { path: join(ROOT, 'a.txt') } }), undefined)
  const outside = await impl.authorize({ toolName: 'read', input: { path: join(ROOT, '..', 'secret.txt') } })
  assert.equal(outside?.block, true)
  assert.match(String(outside?.reason), /允许范围之外/)
})

test('无工作区时拒绝任何原生工具', async () => {
  const { impl } = agent(undefined)
  for (const call of [
    { toolName: 'read', input: { path: 'C:/anything' } },
    { toolName: 'bash', input: { command: 'ls' } },
    { toolName: 'write', input: { path: 'a.txt' } },
  ]) {
    const verdict = await impl.authorize(call)
    assert.equal(verdict?.block, true, call.toolName)
    assert.match(String(verdict?.reason), /未配置工作区/)
  }
})

test('技能只读根：读工具放行技能目录，写工具拒绝写入技能目录', async () => {
  const skillRoot = mkdtempSync(join(tmpdir(), 'aw-pi-skill-root-'))
  const workspace = mkdtempSync(join(tmpdir(), 'aw-pi-ws-'))
  try {
    const skillFile = join(skillRoot, 'SKILL.md')
    writeFileSync(skillFile, '---\nname: demo\ndescription: demo\n---\nbody')
    const { impl, kernel } = agent(workspace, {
      skillResolver: async () => ({
        skills: [{ name: 'demo', description: 'demo', filePath: skillFile, baseDir: skillRoot, source: 'builtin' }],
        roots: [skillRoot],
      }),
    })
    const ctrl = new AbortController()
    const ctx: AgentRunContext = {
      agentId: AGENT,
      channelId: CH,
      role: 'worker',
      workspace: new Proxy({}, { get: () => async () => [] }) as never,
      signal: ctrl.signal,
    }
    const request: AgentRunRequest = {
      message: { messageId: 'm', contextId: CH, role: 'ROLE_USER', parts: [{ text: 'hi' }] },
      contextId: CH,
      fromAgentId: 'human-1',
      toAgentId: AGENT,
    }
    const drain = (async () => {
      for await (const _e of impl.run(request, ctx)) { /* drain */ }
    })()
    await new Promise(r => setTimeout(r, 20))
    assert.equal(kernel.submittedInputs?.skills[0]?.name, 'demo')
    assert.ok(kernel.submittedInputs?.host.readableRoots?.().includes(skillRoot))
    assert.equal(await impl.authorize({ toolName: 'read', input: { path: skillFile } }), undefined)
    const writeSkill = await impl.authorize({ toolName: 'write', input: { path: join(skillRoot, 'evil.txt') } })
    assert.equal(writeSkill?.block, true)
    ctrl.abort()
    kernel.settle()
    await drain
  }
  finally {
    rmSync(skillRoot, { recursive: true, force: true })
    rmSync(workspace, { recursive: true, force: true })
  }
})

test('isPathInsideReal：真实路径阻止经符号链接逃逸', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'aw-pi-real-'))
  const outside = mkdtempSync(join(tmpdir(), 'aw-pi-out-'))
  try {
    writeFileSync(join(outside, 'secret.txt'), 'secret')
    writeFileSync(join(root, 'inside.txt'), 'ok')
    assert.equal(isPathInsideReal([root], join(root, 'inside.txt')), true)
    try {
      symlinkSync(outside, join(root, 'link'), process.platform === 'win32' ? 'junction' : 'dir')
    }
    catch {
      t.skip('当前环境无法创建符号链接/junction')
      return
    }
    assert.equal(isPathInsideReal([root], join(root, 'link', 'secret.txt')), false)
  }
  finally {
    rmSync(root, { recursive: true, force: true })
    rmSync(outside, { recursive: true, force: true })
  }
})

test('respondHitl 如实报“无原生审批通道”', async () => {
  const { impl } = agent(ROOT)
  await assert.rejects(impl.respondHitl('awpi-permission', 'x', {}), /无原生审批通道/)
})

test('权限门接入回合：内核工具面包含完整原生工具集', async () => {
  const { impl, kernel } = agent(ROOT)
  const ctrl = new AbortController()
  const ctx: AgentRunContext = {
    agentId: AGENT,
    channelId: CH,
    role: 'worker',
    workspace: new Proxy({}, { get: () => async () => [] }) as never,
    signal: ctrl.signal,
  }
  const request: AgentRunRequest = {
    message: { messageId: 'm', contextId: CH, role: 'ROLE_USER', parts: [{ text: 'hi' }] },
    contextId: CH,
    fromAgentId: 'human-1',
    toAgentId: AGENT,
  }
  const drain = async (): Promise<AgentEvent[]> => {
    const out: AgentEvent[] = []
    for await (const e of impl.run(request, ctx)) out.push(e)
    return out
  }
  const p = drain()
  await new Promise(r => setTimeout(r, 20))
  const tools = kernel.getActiveToolNames()
  for (const t of ['read', 'grep', 'find', 'ls', 'bash', 'write', 'edit']) {
    assert.ok(tools.includes(t), `missing ${t}`)
  }
  if (process.platform === 'win32') assert.ok(tools.includes('powershell'))
  ctrl.abort()
  kernel.settle()
  await p
})
