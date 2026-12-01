/**
 * Task 2：内核端口替身自身的契约（后续任务都靠它驱动适配器）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createFakePiKernel, fakeKernelFactory } from './helpers/fake-pi-kernel'
import type { PiKernelCreateInput } from '../server/services/workshop/agents/aw-pi-agent/types'

const baseInput = (): PiKernelCreateInput => ({
  agentDir: 'x',
  cwd: 'y',
  systemPrompt: 'sys',
  hostTools: [],
  nativeToolNames: [],
  skills: [],
  model: null,
  thinkingLevel: null,
  persist: false,
  host: {
    callTool: async () => ({ text: 'ok' }),
    authorizeToolCall: async () => undefined,
    workspaceRoots: () => [],
  },
})

test('prompt 在 settle 前保持挂起，settle 后 resolve', async () => {
  const kernel = createFakePiKernel()
  let done = false
  const p = kernel.prompt('hello').then(() => {
    done = true
  })
  await new Promise(r => setTimeout(r, 10))
  assert.equal(done, false)
  assert.deepEqual(kernel.prompts, ['hello'])
  assert.equal(kernel.isStreaming, true)
  kernel.settle()
  await p
  assert.equal(done, true)
  assert.equal(kernel.isStreaming, false)
})

test('fail 以原错误拒绝当前 prompt', async () => {
  const kernel = createFakePiKernel()
  const p = kernel.prompt('x')
  kernel.fail(new Error('boom'))
  await assert.rejects(p, /boom/)
})

test('emit 送达全部订阅者，退订后不再收到', () => {
  const kernel = createFakePiKernel()
  const seen: string[] = []
  const off = kernel.subscribe(e => seen.push(e.type))
  kernel.emit({ type: 'agent_settled' } as never)
  off()
  kernel.emit({ type: 'agent_end' } as never)
  assert.deepEqual(seen, ['agent_settled'])
})

test('fakeKernelFactory 记录适配器提交的内核输入并返回同一实例', async () => {
  const kernel = createFakePiKernel()
  let captured: PiKernelCreateInput | null = null
  const factory = fakeKernelFactory(kernel, (input) => {
    captured = input
  })
  const input = baseInput()
  const out = await factory(input)
  assert.equal(out, kernel)
  assert.equal(captured, input)
  assert.equal(kernel.submittedInputs, input)
})

test('setActiveTools 可读回，steer/abort 计数', async () => {
  const kernel = createFakePiKernel()
  kernel.setActiveTools(['read', 'list_agents'])
  assert.deepEqual(kernel.getActiveToolNames(), ['read', 'list_agents'])
  await kernel.steer('stop')
  await kernel.abort()
  assert.deepEqual(kernel.steers, ['stop'])
  assert.equal(kernel.aborts, 1)
})
