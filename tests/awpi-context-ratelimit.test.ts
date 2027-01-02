/**
 * 0.39.18 实机缺陷修复（2027-01-02 OpenPLC SIL 光学工艺寻优轮）：
 *  - 限流（429）分类与文本去标识：USTC 限流原文回显 api_key 标识，被标成通用错误并归入 auth 终态类；
 *  - 上下文窗口耗尽与输出截断分离：输入+工具定义顶满 64k 窗口时供应商以 length 结束、输出仅 1 token；
 *  - pi 压缩/重试参数按模型窗口缩放：默认 keepRecentTokens=20000 让小窗口会话永远找不到切点。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { AWPI_CONTEXT_EXHAUSTED, isRateLimitFailure, redactProviderError, requiresManualRetry } from '../server/services/workshop/types/task'
import { createTurnRunState, finalizeTurn, llmFailureOf } from '../server/services/workshop/agents/aw-pi-agent/event-mapping'
import { classifyHarnessFailure } from '../server/services/workshop/runtime/agent-runtime/harness-failure'
import { scaledCompactionSettings, retrySettingsFromEnv } from '../server/services/workshop/agents/aw-pi-agent/kernel/settings'

const RATE_LIMIT_RAW = '429: {"message":"Rate limit exceeded for api_key: 0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef. Limit type: requests. Current limit: 30, Remaining: 0. Limit resets at: 2027-01-02 17:24:55 UTC","type":"throttling_error","param":null,"code":"429"}'

test('rate-limit helper recognises status and provider wording; redaction removes credential identifiers only', () => {
  assert.equal(isRateLimitFailure(429, ''), true)
  assert.equal(isRateLimitFailure(null, RATE_LIMIT_RAW), true)
  assert.equal(isRateLimitFailure(null, 'too many requests'), true)
  assert.equal(isRateLimitFailure(null, 'invalid api-key'), false)
  assert.equal(isRateLimitFailure(401, 'unauthorized'), false)
  const redacted = redactProviderError(RATE_LIMIT_RAW)
  assert.doesNotMatch(redacted, /0123456789abcdef/)
  assert.match(redacted, /api_key:\[redacted\]/)
  assert.match(redacted, /Limit type: requests\. Current limit: 30/)
  assert.equal(redactProviderError('Bearer abcdefghijklmnop.QRLF'), 'Bearer [redacted]')
  assert.equal(redactProviderError('HTTP 500 upstream connect error'), 'HTTP 500 upstream connect error')
})

test('aw-pi provider failure: plain 429 becomes AWPI_LLM_429 with a redacted message', () => {
  const failure = llmFailureOf({ text: '', stopReason: 'error', errorMessage: RATE_LIMIT_RAW })
  assert.equal(failure?.code, 'AWPI_LLM_429')
  assert.doesNotMatch(failure?.message ?? '', /0123456789abcdef/)
  // 额度耗尽类 429 仍走原码（由运行时 quotaFailure 收口为 HARNESS_INSUFFICIENT_QUOTA）
  const quota = llmFailureOf({ text: '', stopReason: 'error', errorMessage: '429 insufficient_quota' })
  assert.equal(quota?.code, 'AWPI_LLM_429')
  assert.equal(llmFailureOf({ text: '', stopReason: 'error', errorStatus: 429, errorMessage: 'rate limited' })?.message, 'rate limited')
})

test('harness failure classification: provider rate limit is retryable, never the terminal auth class', () => {
  // 修复前：原文含 "api_key" 命中 auth 正则 → 连续 3 次即熔断 5 分钟
  assert.equal(classifyHarnessFailure('AWPI_LLM_ERROR', RATE_LIMIT_RAW), 'ratelimit')
  assert.equal(classifyHarnessFailure('AWPI_LLM_429', 'rate limited'), 'ratelimit')
  assert.equal(classifyHarnessFailure('OMP_LLM_429', 'insufficient_quota code=1113'), 'budget')
  assert.equal(classifyHarnessFailure('OMP_LLM_401', 'invalid api-key'), 'auth')
  assert.equal(classifyHarnessFailure('OMP_LLM_401', 'Rate limit exceeded for api_key: abc'), 'auth')
})

test('length stop near the window is context exhaustion (manual retry), far from it is an output limit', () => {
  assert.equal(requiresManualRetry(AWPI_CONTEXT_EXHAUSTED), true)
  const exhausted = finalizeTurn({
    taskId: 'T-1', state: createTurnRunState(),
    lastAssistant: { text: '', stopReason: 'length' },
    contextUsage: { tokens: 62919, contextWindow: 65536, percent: 0.96 },
  })
  assert.equal(exhausted[0]?.kind, 'error')
  if (exhausted[0]?.kind === 'error') assert.equal(exhausted[0].error.code, AWPI_CONTEXT_EXHAUSTED)
  const truncated = finalizeTurn({
    state: createTurnRunState(),
    lastAssistant: { text: '', stopReason: 'length' },
    contextUsage: { tokens: 20000, contextWindow: 65536, percent: 0.3 },
  })
  if (truncated[0]?.kind === 'error') assert.equal(truncated[0].error.code, 'AWPI_OUTPUT_LIMIT')
  // 没有用量信息时保持旧口径
  const unknown = finalizeTurn({ state: createTurnRunState(), lastAssistant: { text: '', stopReason: 'length' } })
  if (unknown[0]?.kind === 'error') assert.equal(unknown[0].error.code, 'AWPI_OUTPUT_LIMIT')
  const aborted = createTurnRunState()
  aborted.aborted = true
  assert.deepEqual(finalizeTurn({ state: aborted, lastAssistant: { text: '', stopReason: 'length' } }), [{ kind: 'done', final: undefined }])
})

test('pi compaction and retry settings scale to the model window and ride out a per-minute throttle', () => {
  const small = scaledCompactionSettings(65536)
  assert.equal(small.enabled, true)
  assert.ok(small.keepRecentTokens < 20000 && small.keepRecentTokens >= 2000, `keep=${small.keepRecentTokens}`)
  assert.ok(small.reserveTokens >= 8000 && small.reserveTokens <= 16384, `reserve=${small.reserveTokens}`)
  assert.deepEqual(scaledCompactionSettings(200_000), { enabled: true, reserveTokens: 16384, keepRecentTokens: 20000 })
  assert.deepEqual(scaledCompactionSettings(0), { enabled: true })
  assert.deepEqual(scaledCompactionSettings(undefined), { enabled: true })

  const defaults = retrySettingsFromEnv({})
  assert.equal(defaults.maxRetries, 5)
  assert.equal(defaults.baseDelayMs, 15_000)
  // 15s + 30s + 40s + 40s + 40s 覆盖一个 60s 限流窗口
  let span = 0
  let delay = defaults.baseDelayMs
  for (let i = 0; i < defaults.maxRetries; i++) {
    span += delay
    delay = Math.min(delay * 2, 40_000)
  }
  assert.ok(span >= 120_000, `retry span ${span}ms`)
  assert.deepEqual(retrySettingsFromEnv({ AW_AWPI_RETRY_MAX_RETRIES: '99', AW_AWPI_RETRY_BASE_DELAY_MS: '1' }), { maxRetries: 5, baseDelayMs: 1000 })
  assert.deepEqual(retrySettingsFromEnv({ AW_AWPI_RETRY_MAX_RETRIES: '0' }), { maxRetries: 0, baseDelayMs: 15_000 })
  assert.deepEqual(retrySettingsFromEnv({ AW_AWPI_RETRY_MAX_RETRIES: 'abc' }), { maxRetries: 5, baseDelayMs: 15_000 })
})
