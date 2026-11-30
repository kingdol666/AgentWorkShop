/**
 * Task 4：适配器骨架与回合执行（假内核驱动，零网络零文件）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { AwPiAgentImpl } from '../server/services/workshop/agents/aw-pi-agent'
import type { AgentEvent, AgentRunContext, AgentRunRequest } from '../server/services/workshop/agents/agent-interface'
import { createFakePiKernel, fakeKernelFactory } from './helpers/fake-pi-kernel'

const CH = 'ch-1'
const AGENT = 'a-1'

function workspaceStub() {
  return new Proxy({}, { get: () => async () => [] }) as never
}

function ctxOf(signal = new AbortController().signal, role: 'lead' | 'worker' = 'worker'): AgentRunContext {
  return { agentId: AGENT, channelId: CH, role, workspace: workspaceStub(), signal }
}

function peerRequest(text = '你好'): AgentRunRequest {
  return {
    message: { messageId: 'm-1', contextId: CH, role: 'ROLE_USER', parts: [{ text }] },
    contextId: CH,
    fromAgentId: 'human-1',
    toAgentId: AGENT,
  }
}

function assignRequest(taskId = 'T-1'): AgentRunRequest {
  return {
    message: {
      messageId: 'm-2',
      contextId: CH,
      role: 'ROLE_AGENT',
      parts: [{ text: '执行任务' }],
      metadata: { 'x-aw-task-kind': 'assign', 'x-aw-task-id': taskId },
    },
    taskId,
    contextId: CH,
    fromAgentId: null,
    toAgentId: AGENT,
  }
}

async function collect(impl: AwPiAgentImpl, request: AgentRunRequest, ctx: AgentRunContext): Promise<AgentEvent[]> {
  const out: AgentEvent[] = []
  for await (const e of impl.run(request, ctx)) out.push(e)
  return out
}

function makeImpl() {
  const kernel = createFakePiKernel()
  let factoryCalls = 0
  const impl = new AwPiAgentImpl(
    { agentId: AGENT, name: 'aw', role: 'worker', channelId: CH },
    {
      kernelFactory: async (input) => {
        factoryCalls += 1
        return fakeKernelFactory(kernel)(input)
      },
    },
  )
  return { impl, kernel, calls: () => factoryCalls }
}

test('构造期不创建内核（零副作用）', () => {
  const { calls } = makeImpl()
  assert.equal(calls(), 0)
})

test('peer 回合：delta → status → output 工件 → done', async () => {
  const { impl, kernel } = makeImpl()
  kernel.prompt = ((text: string) => {
    kernel.prompts.push(text)
    kernel.emit({ type: 'message_update', assistantMessageEvent: { type: 'text_delta', delta: '你好', contentIndex: 0 } } as never)
    kernel.setAssistant({ text: '你好', stopReason: 'stop' })
    return Promise.resolve()
  }) as never
  const events = await collect(impl, peerRequest(), ctxOf())
  const kinds = events.map(e => e.kind)
  assert.ok(kinds.includes('delta'))
  assert.ok(kinds.includes('artifact'))
  assert.equal(kinds.at(-1), 'done')
  const artifact = events.find(e => e.kind === 'artifact')
  if (artifact?.kind === 'artifact') assert.equal(artifact.artifact.name, 'output')
})

test('依赖缺失：工厂抛 PI_NOT_INSTALLED → error HARNESS_NOT_CONFIGURED，不抛出', async () => {
  const impl = new AwPiAgentImpl(
    { agentId: AGENT, name: 'aw', role: 'worker', channelId: CH },
    {
      kernelFactory: async () => {
        const e = new Error('missing')
        ;(e as Error & { code?: string }).code = 'PI_NOT_INSTALLED'
        throw e
      },
    },
  )
  const events = await collect(impl, peerRequest(), ctxOf())
  assert.equal(events.length, 1)
  assert.equal(events[0]!.kind, 'error')
  if (events[0]!.kind === 'error') assert.equal(events[0]!.error.code, 'HARNESS_NOT_CONFIGURED')
})

test('prompt 拒绝 → error AWPI_PROMPT_FAILED', async () => {
  const { impl, kernel } = makeImpl()
  kernel.prompt = (() => Promise.reject(new Error('socket closed'))) as never
  const events = await collect(impl, peerRequest(), ctxOf())
  const err = events.find(e => e.kind === 'error')
  assert.ok(err && err.kind === 'error')
  if (err && err.kind === 'error') {
    assert.equal(err.error.code, 'AWPI_PROMPT_FAILED')
    assert.match(err.error.message, /socket closed/)
  }
})

test('供应商失败 → error AWPI_LLM_429 且保留原文', async () => {
  const { impl, kernel } = makeImpl()
  kernel.setAssistant({ text: '', stopReason: 'error', errorStatus: 429, errorMessage: 'rate limited' })
  const p = collect(impl, peerRequest(), ctxOf())
  await new Promise(r => setTimeout(r, 20))
  kernel.settle()
  const events = await p
  const err = events.find(e => e.kind === 'error')
  assert.ok(err && err.kind === 'error')
  if (err && err.kind === 'error') {
    assert.equal(err.error.code, 'AWPI_LLM_429')
    assert.equal(err.error.message, 'rate limited')
  }
})

test('任务回合：assign 需匹配执行租约，产出 output 工件', async () => {
  const { impl, kernel } = makeImpl()
  kernel.setAssistant({ text: '任务完成', stopReason: 'stop' })
  const ctrl = new AbortController()
  const ctx: AgentRunContext = {
    ...ctxOf(ctrl.signal),
    executionScope: {
      agentId: AGENT,
      channelId: CH,
      taskId: 'T-1',
      assignmentGeneration: 0,
      executionLeaseId: 'lease-1',
      signal: ctrl.signal,
      assertActive: () => {},
    },
  }
  const eventsPromise = collect(impl, assignRequest(), ctx)
  await new Promise(r => setTimeout(r, 20))
  kernel.settle()
  const events = await eventsPromise
  assert.ok(events.some(e => e.kind === 'artifact'))
  assert.equal(events.at(-1)?.kind, 'done')
})

test('assign 回合缺少匹配租约时抛错（基类守卫不回退）', async () => {
  const { impl } = makeImpl()
  await assert.rejects(collect(impl, assignRequest(), ctxOf()), /execution lease/)
})

test('中止：调用 kernel.abort() 并以 done 收口', async () => {
  const { impl, kernel } = makeImpl()
  const ctrl = new AbortController()
  let release: (() => void) | null = null
  kernel.prompt = (() => new Promise<void>((resolve) => {
    release = resolve
  })) as never
  const run = collect(impl, peerRequest(), ctxOf(ctrl.signal))
  await new Promise(r => setTimeout(r, 20))
  ctrl.abort()
  await new Promise(r => setTimeout(r, 20))
  release?.()
  const events = await run
  assert.equal(kernel.aborts >= 1, true)
  assert.equal(events.at(-1)?.kind, 'done')
})

test('steer：流式中返回 steer，空闲时 deferred', async () => {
  const { impl, kernel } = makeImpl()
  // 空闲（尚未起回合）
  assert.equal(await impl.steer('hi'), 'deferred')
  // 进入流式：假内核的缺省 prompt 会把 isStreaming 置真并保持挂起
  const ctrl = new AbortController()
  const running = collect(impl, peerRequest(), ctxOf(ctrl.signal))
  await new Promise(r => setTimeout(r, 20))
  assert.equal(kernel.isStreaming, true)
  assert.equal(await impl.steer('hi'), 'steer')
  assert.deepEqual(kernel.steers, ['hi'])
  ctrl.abort()
  kernel.settle()
  await running
})

test('delta 在回合内合并，不丢文本', async () => {
  const { impl, kernel } = makeImpl()
  kernel.prompt = ((text: string) => {
    kernel.prompts.push(text)
    kernel.emit({ type: 'message_update', assistantMessageEvent: { type: 'text_delta', delta: 'a', contentIndex: 0 } } as never)
    kernel.emit({ type: 'message_update', assistantMessageEvent: { type: 'text_delta', delta: 'b', contentIndex: 0 } } as never)
    kernel.setAssistant({ text: 'ab', stopReason: 'stop' })
    return Promise.resolve()
  }) as never
  const events = await collect(impl, peerRequest(), ctxOf())
  const text = events.filter(e => e.kind === 'delta').map(e => (e.kind === 'delta' ? e.delta.text : '')).join('')
  assert.equal(text, 'ab')
})

test('工具事件：🔧 status 且审计默认关闭时无副作用', async () => {
  const { impl, kernel } = makeImpl()
  kernel.prompt = ((text: string) => {
    kernel.prompts.push(text)
    kernel.emit({ type: 'tool_execution_start', toolName: 'report_task', args: { taskId: 'T-1' }, toolCallId: 'c1' } as never)
    kernel.emit({ type: 'tool_execution_end', toolName: 'report_task', result: 'ok', isError: false, toolCallId: 'c1' } as never)
    kernel.setAssistant({ text: 'done', stopReason: 'stop' })
    return Promise.resolve()
  }) as never
  const events = await collect(impl, peerRequest(), ctxOf())
  const toolStatus = events.filter(e => e.kind === 'status').map(e => e.kind === 'status' ? e.status : null)
  assert.ok(toolStatus.some(s => s?.message?.parts?.[0] && 'text' in s.message.parts[0] && String(s.message.parts[0].text).startsWith('🔧 report_task')))
})
