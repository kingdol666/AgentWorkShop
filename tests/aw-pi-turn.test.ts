/**
 * Task 4：适配器骨架与回合执行（假内核驱动，零网络零文件）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { AwPiAgentImpl } from '../server/services/workshop/agents/aw-pi-agent'
import { OmpRpcAgentImpl } from '../server/services/workshop/agents/omp-agent'
import type { AgentSessionEvent, OmpRpcClient } from '../server/services/workshop/agents/adapters/omp-rpc-client'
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

async function collect(impl: Pick<AwPiAgentImpl, 'run'>, request: AgentRunRequest, ctx: AgentRunContext): Promise<AgentEvent[]> {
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

test('会话交付回合以有效根租约接续，无租约通知不启动内核', async () => {
  const { impl, kernel } = makeImpl()
  const request = assignRequest()
  request.message.metadata!['x-aw-task-kind'] = 'child-completed'
  const ctx = ctxOf()
  ctx.session = { id: 's1', block: '会话' }
  await collect(impl, request, ctx)
  assert.equal(kernel.prompts.length, 0)
  ctx.executionScope = {
    agentId: AGENT, channelId: CH, taskId: 'T-1', assignmentGeneration: 0,
    executionLeaseId: 'lease-1', signal: ctx.signal, assertActive: () => {},
  }
  const events = collect(impl, request, ctx)
  await new Promise(r => setTimeout(r, 30))
  kernel.settle()
  await events
  assert.equal(kernel.prompts.length, 1)
})

test('工具连续同参同错才停止，成功、换参或换错误均打断计数', async () => {
  const { impl, kernel } = makeImpl()
  const events = collect(impl, peerRequest(), ctxOf())
  await new Promise(r => setTimeout(r, 30))
  let id = 0
  function tool(path: string, result: string, isError = true) {
    const call = { toolCallId: String(++id), toolName: 'read' }
    kernel.emit({ type: 'tool_execution_start', ...call, args: { path } } as never)
    kernel.emit({ type: 'tool_execution_end', ...call, result, isError } as never)
  }
  for (let i = 0; i < 3; i++) tool('A', 'missing')
  tool('B', 'missing')
  for (let i = 0; i < 3; i++) tool('B', 'denied')
  tool('B', 'ok', false)
  for (let i = 0; i < 3; i++) tool('B', 'denied')
  assert.equal(kernel.aborts, 0)
  tool('B', 'denied')
  kernel.settle()
  assert.equal((await events).filter(e => e.kind === 'error' && e.error.code === 'AWPI_REPEATED_TOOL_FAILURE').length, 1)
})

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

for (const text of ['', '不完整的回复']) {
  test(`PI 输出受限（${text || '空回复'}）只发明确错误，不生成完成工件`, async () => {
    const { impl, kernel } = makeImpl()
    kernel.prompt = async () => {
      if (text) kernel.emit({ type: 'message_update', assistantMessageEvent: { type: 'text_delta', delta: text } })
      const message = { role: 'assistant', content: text ? [{ type: 'text', text }] : [], stopReason: 'length' }
      kernel.emit({ type: 'message_end', message })
      // 真实内核可能已发出 message_end，但收口时会话快照里没有这条消息。
      kernel.setAssistant(null)
    }
    const events = await collect(impl, peerRequest(), ctxOf())
    const terminal = events.filter(event => event.kind !== 'delta')
    assert.deepEqual(terminal.map(event => event.kind), ['error'])
    const err = terminal[0]
    assert.ok(err?.kind === 'error')
    assert.equal(err.error.code, 'AWPI_OUTPUT_LIMIT')
    assert.match(err.error.message, /输出上限/)
  })
}

test('未收到 message_end 时仍用会话快照判断截断', async () => {
  const { impl, kernel } = makeImpl()
  kernel.setAssistant({ text: '部分结果', stopReason: 'length' })
  kernel.prompt = async () => {}
  const events = await collect(impl, peerRequest(), ctxOf())
  assert.deepEqual(events.map(event => event.kind === 'error' && event.error.code), ['AWPI_OUTPUT_LIMIT'])
})

test('下一条助手消息缺少结束事件时，前一条工具状态不覆盖当前截断快照', async () => {
  const { impl, kernel } = makeImpl()
  kernel.prompt = async () => {
    const previous = { role: 'assistant', content: [], stopReason: 'toolUse' }
    kernel.emit({ type: 'message_end', message: previous })
    kernel.emit({ type: 'message_start', message: { role: 'assistant', content: [] } })
    kernel.setAssistant({ text: '尚未写完', stopReason: 'length' })
  }
  const events = await collect(impl, peerRequest(), ctxOf())
  assert.deepEqual(events.map(event => event.kind === 'error' && event.error.code), ['AWPI_OUTPUT_LIMIT'])
})

test('同一回合后续助手正常结束时清除之前的截断状态', async () => {
  const { impl, kernel } = makeImpl()
  kernel.prompt = async () => {
    const first = { role: 'assistant', content: [], stopReason: 'length' }
    const last = { role: 'assistant', content: [{ type: 'text', text: '完整回复' }], stopReason: 'stop' }
    kernel.emit({ type: 'message_end', message: first })
    kernel.emit({ type: 'message_end', message: last })
    kernel.setAssistant({ text: '完整回复', stopReason: 'stop' })
  }
  const events = await collect(impl, peerRequest(), ctxOf())
  assert.deepEqual(events.map(event => event.kind), ['status', 'artifact', 'done'])
})

test('中止与输出受限同时发生时保留中止语义', async () => {
  const { impl, kernel } = makeImpl()
  kernel.prompt = async () => {
    const message = { role: 'assistant', content: [], stopReason: 'length' }
    kernel.emit({ type: 'message_end', message })
    kernel.emit({ type: 'agent_settled', aborted: true })
  }
  const events = await collect(impl, peerRequest(), ctxOf())
  assert.deepEqual(events.map(event => event.kind), ['done'])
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

class FakeClientOmpAgent extends OmpRpcAgentImpl {
  constructor(drive: (emit: (event: AgentSessionEvent) => void) => void) {
    super({ agentId: AGENT, channelId: CH })
    const listeners = new Set<(event: AgentSessionEvent) => void>()
    this.client = {
      onEvent: (listener: (event: AgentSessionEvent) => void) => {
        listeners.add(listener)
        return () => listeners.delete(listener)
      },
      send: async (command: { type: string }) => {
        if (command.type === 'prompt') {
          drive((event) => {
            for (const listener of listeners) listener(event)
          })
        }
      },
    } as unknown as OmpRpcClient
  }

  protected override async ensureClient(): Promise<void> {}
  protected override async contextGate(): Promise<void> {}
  protected override async contextPrefix(): Promise<string> { return '' }
}

for (const harness of ['aw-pi', 'omp'] as const) {
  test(`${harness} numbers flushed chunks per assistant message and rotates run IDs`, async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] })
    const assistant = (text: string) => ({ role: 'assistant', content: [{ type: 'text', text }], messageId: 'provider-id' })
    const drive = (emit: (event: AgentSessionEvent) => void) => {
      const user = { role: 'user', content: [{ type: 'text', text: 'private' }] }
      emit({ type: 'message_start', message: user })
      emit({ type: 'message_update', message: user, assistantMessageEvent: { type: 'text_delta', delta: 'private' } })
      emit({ type: 'message_end', message: user })
      emit({ type: 'message_start', message: assistant('') })
      for (const delta of ['a', 'b']) emit({ type: 'message_update', assistantMessageEvent: { type: 'text_delta', delta, contentIndex: 0 } })
      t.mock.timers.tick(50)
      emit({ type: 'message_update', assistantMessageEvent: { type: 'text_end', content: 'abc', contentIndex: 0 } })
      emit({ type: 'message_end', message: assistant('abc') })
      // Without a message_start or text_delta, the text_end backfill creates the next identity.
      emit({ type: 'message_update', assistantMessageEvent: { type: 'text_end', content: 'next', contentIndex: 0 } })
      emit({ type: 'message_end', message: assistant('next') })
      emit({ type: 'message_end', message: assistant('final only') })
      emit({ type: 'agent_end', messages: [assistant('abc'), assistant('next'), assistant('final only')] })
    }
    const { impl: pi, kernel } = makeImpl()
    kernel.prompt = async () => {
      drive(kernel.emit)
    }
    const impl = harness === 'aw-pi' ? pi : new FakeClientOmpAgent(drive)
    const request = peerRequest()
    const identities = []
    for (let i = 0; i < 2; i++) {
      const events = await collect(impl, request, ctxOf())
      const output = events.flatMap((event) => {
        if (event.kind === 'delta') return [{ kind: 'delta', ...event.delta }]
        if (event.kind !== 'status' || !event.status.message) return []
        const { message, runId, messageId } = event.status
        assert.equal(message.metadata?.['x-aw-assistant-final'], 'true')
        assert.equal(message.messageId, messageId)
        const part = message.parts[0]
        assert.ok(part && 'text' in part)
        return [{ kind: 'final', text: part.text, runId, messageId }]
      })
      const runId = output[0]?.runId
      const first = output[0]?.messageId
      const second = output[3]?.messageId
      const finalOnly = output[5]?.messageId
      assert.ok(runId && first && second && finalOnly)
      assert.equal(new Set([first, second, finalOnly]).size, 3)
      assert.notEqual(first, 'provider-id')
      assert.deepEqual(output, [
        { kind: 'delta', text: 'ab', runId, messageId: first, chunkIndex: 0 },
        { kind: 'delta', text: 'c', runId, messageId: first, chunkIndex: 1 },
        { kind: 'final', text: 'abc', runId, messageId: first },
        { kind: 'delta', text: 'next', runId, messageId: second, chunkIndex: 0 },
        { kind: 'final', text: 'next', runId, messageId: second },
        { kind: 'final', text: 'final only', runId, messageId: finalOnly },
      ])
      assert.equal(events.at(-2)?.kind, 'artifact')
      assert.deepEqual(events.at(-1), { kind: 'done', final: undefined })
      identities.push(runId)
    }
    assert.notEqual(identities[0], identities[1])
  })
}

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
