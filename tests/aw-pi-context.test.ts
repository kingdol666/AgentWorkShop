/**
 * Task 7：上下文治理（用量面、阈值门控、摘要落库、失败放行）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { AwPiAgentImpl } from '../server/services/workshop/agents/aw-pi-agent'
import type { AgentContextStats } from '../server/services/workshop/types/task'
import { createFakePiKernel, fakeKernelFactory } from './helpers/fake-pi-kernel'

const AGENT = 'a-1'
const CH = 'ch-1'

class TestAgent extends AwPiAgentImpl {
  recorded: Array<{ summary: string, tokensBefore?: number, tokensAfter?: number, reason?: string }> = []
  protected override hostToolDefs() { return [] }
  runGate() { return this.contextGate('test') }
  stats(): AgentContextStats | null { return this.getContextStats() }
}

function make(opts: { usage?: { tokens: number, contextWindow: number, percent: number | null } | null, compactResult?: { summary?: string, tokensBefore?: number, tokensAfter?: number } | null, contextCompact?: unknown } = {}) {
  const kernel = createFakePiKernel({ usage: opts.usage ?? null, compactResult: opts.compactResult ?? null })
  const impl = new TestAgent(
    { agentId: AGENT, name: 'aw', role: 'worker', channelId: CH, cwd: process.cwd(), ...(opts.contextCompact ? { contextCompact: opts.contextCompact } : {}) },
    { kernelFactory: fakeKernelFactory(kernel) },
  )
  impl.attachWorkspace({
    listAgents: async () => [],
    recordSessionMemory: async (input: { summary: string, tokensBefore?: number, tokensAfter?: number, reason?: string }) => {
      impl.recorded.push(input)
    },
  } as never)
  return { impl, kernel }
}

async function boot(kernel: ReturnType<typeof createFakePiKernel>) {
  // 建内核（ensureSession 需要一次 ctx）
  const ctx = { agentId: AGENT, channelId: CH, role: 'worker' as const, workspace: new Proxy({}, { get: () => async () => [] }) as never, signal: new AbortController().signal }
  const anyImpl = kernel as unknown
  void anyImpl
  return ctx
}

test('getContextStats 换算用量；无用量返回 null', async () => {
  const { impl, kernel } = make({ usage: { tokens: 5000, contextWindow: 200_000, percent: 0.025 } })
  // 先建内核
  const ctx = await boot(kernel)
  await (impl as unknown as { ensureSession(c: unknown): Promise<void> }).ensureSession(ctx)
  const stats = impl.stats()
  assert.deepEqual(stats, { usedTokens: 5000, contextWindow: 200_000, percent: 0.025, compacting: false })

  const empty = make()
  await (empty.impl as unknown as { ensureSession(c: unknown): Promise<void> }).ensureSession(await boot(empty.kernel))
  assert.equal(empty.impl.stats(), null)
})

test('低于阈值不压缩', async () => {
  const { impl, kernel } = make({ usage: { tokens: 100, contextWindow: 1000, percent: 0.1 }, compactResult: { summary: 'S' }, contextCompact: { enabled: true, threshold: 0.5, minIntervalMs: 0 } })
  await (impl as unknown as { ensureSession(c: unknown): Promise<void> }).ensureSession(await boot(kernel))
  await impl.runGate()
  assert.equal(impl.recorded.length, 0)
})

test('高于阈值：调用 compact 并把摘要落库', async () => {
  const { impl, kernel } = make({ usage: { tokens: 800, contextWindow: 1000, percent: 0.8 }, compactResult: { summary: '压缩摘要', tokensBefore: 800, tokensAfter: 120 }, contextCompact: { enabled: true, threshold: 0.5, minIntervalMs: 0 } })
  await (impl as unknown as { ensureSession(c: unknown): Promise<void> }).ensureSession(await boot(kernel))
  await impl.runGate()
  assert.equal(impl.recorded.length, 1)
  assert.equal(impl.recorded[0]!.summary, '压缩摘要')
  assert.equal(impl.recorded[0]!.tokensBefore, 800)
  assert.equal(impl.recorded[0]!.tokensAfter, 120)
})

test('compact 抛错时放行且不抛出', async () => {
  const { impl, kernel } = make({ usage: { tokens: 900, contextWindow: 1000, percent: 0.9 }, contextCompact: { enabled: true, threshold: 0.5, minIntervalMs: 0 } })
  kernel.compact = (() => Promise.reject(new Error('boom'))) as never
  await (impl as unknown as { ensureSession(c: unknown): Promise<void> }).ensureSession(await boot(kernel))
  await impl.runGate()
  assert.equal(impl.recorded.length, 0)
})

test('onTurnSettled 永不抛出', async () => {
  const { impl } = make()
  await impl.onTurnSettled()
})

test('manual compaction bypasses automatic thresholds and requires a confirmed result', async () => {
  const { impl, kernel } = make({
    usage: { tokens: 100, contextWindow: 1000, percent: 0.1 },
    compactResult: { summary: 'manual summary' },
    contextCompact: { enabled: true, threshold: 0.9, minIntervalMs: 300_000 },
  })
  await assert.rejects(impl.compactContext(), { code: 'CONTEXT_UNAVAILABLE' })
  await (impl as unknown as { ensureSession(c: unknown): Promise<void> }).ensureSession(await boot(kernel))
  await impl.compactContext()
  assert.equal(impl.recorded[0]?.reason, 'manual')
  kernel.compact = async () => null
  await assert.rejects(impl.compactContext(), { code: 'CONTEXT_COMPACT_NOOP' })
  assert.equal(impl.stats()?.compacting, false)
})
