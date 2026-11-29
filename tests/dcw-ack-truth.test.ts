/**
 * PR2: 写证实分级 —— echo-ack ≠ 独立回读；jsonPath 支持；读数口径。
 *
 * 复现（2026-11-29）：
 * - HTTP POST 回显 187 → ack=readback-verified，driver 无 read，独立回读从未发生。
 * - jsonPath=data.value 被忽略，readback=null。
 * - line_context 在 readValue=null 时仍显示「PLC 当前 191」。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { httpDcwDriver } from '../server/services/workshop/dcw/drivers/http'
import { summarizeAck, verifyRecipeWrite } from '../server/services/workshop/dcw/dcw-controller/write-verify'
import { describeDcwReading } from '../server/services/workshop/agents/industrial/readout'

const realFetch = globalThis.fetch
function stubFetch(handler: (url: string) => unknown) {
  globalThis.fetch = (async (input: string | URL | Request) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
    const out = handler(url)
    if (out instanceof Response) return out
    return new Response(JSON.stringify(out), { status: 200, headers: { 'content-type': 'application/json' } })
  }) as typeof fetch
}
function restoreFetch() {
  globalThis.fetch = realFetch
}

const baseInput = {
  eng: 187,
  tolerance: 0.5,
  domain: { min: 150, max: 260 },
  driverConfig: { url: 'http://127.0.0.1:4032/s1', allowPrivateHost: true } as Record<string, unknown>,
}

test('HTTP POST 回显一致 → echo-ack（不是 readback-verified）', async () => {
  stubFetch(() => ({ value: 187 }))
  try {
    const r = await httpDcwDriver.write(baseInput)
    assert.equal(r.ok, true)
    assert.equal(r.ack, 'echo-ack')
    assert.equal(r.readback, 187)
    assert.match(r.message, /写响应回显/)
    assert.equal(typeof httpDcwDriver.read, 'function')
  }
  finally { restoreFetch() }
})

test('HTTP jsonPath 解析嵌套回显（此前被忽略）', async () => {
  stubFetch(() => ({ data: { value: 187 } }))
  try {
    const r = await httpDcwDriver.write({ ...baseInput, driverConfig: { ...baseInput.driverConfig, jsonPath: 'data.value' } })
    assert.equal(r.ok, true)
    assert.equal(r.ack, 'echo-ack')
    assert.equal(r.readback, 187)
  }
  finally { restoreFetch() }
})

test('HTTP 回显与设定偏差超容差 → ok=false / unverified', async () => {
  stubFetch(() => ({ value: 190 }))
  try {
    const r = await httpDcwDriver.write(baseInput)
    assert.equal(r.ok, false)
    assert.equal(r.ack, 'unverified')
    assert.equal(r.readback, 190)
  }
  finally { restoreFetch() }
})

test('HTTP 无回传数值 → transport-ack', async () => {
  stubFetch(() => ({}))
  try {
    const r = await httpDcwDriver.write(baseInput)
    assert.equal(r.ok, true)
    assert.equal(r.ack, 'transport-ack')
    assert.equal(r.readback, null)
  }
  finally { restoreFetch() }
})

test('HTTP readUrl 独立回读 → eng 数值，canRead 随配置', async () => {
  stubFetch(() => ({ data: { value: 187 } }))
  try {
    const cfg = { ...baseInput.driverConfig, readUrl: 'http://127.0.0.1:4032/s1/read', readJsonPath: 'data.value' }
    const r = await httpDcwDriver.read!({ domain: baseInput.domain, driverConfig: cfg })
    assert.equal(r.ok, true)
    assert.equal(r.eng, 187)
    assert.equal(httpDcwDriver.canRead!(cfg), true)
    assert.equal(httpDcwDriver.canRead!(baseInput.driverConfig), false)
  }
  finally { restoreFetch() }
})

test('verify: echo-ack 必须补验；补验成功才 verified', async () => {
  let calls = 0
  const reader = {
    async readNow() {
      calls++
      return { ok: true, value: 187, message: '独立回读 187' }
    },
  }
  const out = await verifyRecipeWrite(
    reader,
    { id: 'dw-s1', name: 'S1', driver: 'http', decimals: 1 },
    187,
    { ok: true, ack: 'echo-ack', readback: 187, message: 'POST 回显 187' },
    { tolerance: 0.5 },
  )
  assert.equal(out.verdict, 'verified')
  assert.equal(out.ack, 'readback-verified')
  assert.equal(calls, 1)
})

test('verify: echo-ack + 无独立回读通道 → unverified（不空转）', async () => {
  let calls = 0
  const reader = {
    async readNow() {
      calls++
      return { ok: false, value: null, message: 'HTTP 节点未配置 readUrl:无独立回读通道' }
    },
  }
  const out = await verifyRecipeWrite(
    reader,
    { id: 'dw-s1', name: 'S1', driver: 'http', decimals: 1 },
    187,
    { ok: true, ack: 'echo-ack', readback: 187, message: 'POST 回显 187' },
    { tolerance: 0.5 },
  )
  assert.equal(out.verdict, 'unverified')
  assert.equal(out.ack, 'echo-ack')
  assert.equal(calls, 1)
  assert.match(out.message, /未证实|readUrl|独立回读通道/)
})

test('verify: readback-verified 直接放行（独立驱动内回读）', async () => {
  let calls = 0
  const reader = {
    async readNow() {
      calls++
      return { ok: true, value: 187, message: '' }
    },
  }
  const out = await verifyRecipeWrite(
    reader,
    { id: 'dw-s1', name: 'S1', driver: 'modbus-tcp', decimals: 1 },
    187,
    { ok: true, ack: 'readback-verified', readback: 187, message: '' },
    { tolerance: 0.5 },
  )
  assert.equal(out.verdict, 'verified')
  assert.equal(calls, 0)
})

test('summarizeAck: echo 补验失败不计入 verified', () => {
  const s = summarizeAck([
    { ok: true, verify: { verdict: 'verified' } },
    { ok: true, verify: { verdict: 'unverified' } },
    { ok: false, verify: { verdict: 'failed' } },
  ])
  assert.deepEqual(s, { verified: 1, unverified: 1, failed: 1, total: 3 })
})

test('describeDcwReading: 设定值不再冒充 PLC 回读；新鲜 readValue 优先', () => {
  const now = Date.parse('2026-11-29T20:23:00+08:00')
  const s1 = describeDcwReading({ value: 191, readValue: null, lastReadAt: null, unit: '℃', decimals: 1 }, now)
  assert.match(s1, /下发值 191℃（无独立回读）/)
  assert.doesNotMatch(s1, /PLC 当前/)

  const s2 = describeDcwReading({ value: null, readValue: 2.6, lastReadAt: new Date(now - 3000).toISOString(), unit: 'bar', decimals: 2 }, now)
  assert.match(s2, /PLC 回读 2\.6bar（3s 前）/)

  const stale = describeDcwReading({ value: 191, readValue: 2.6, lastReadAt: new Date(now - 120_000).toISOString(), unit: '℃', decimals: 1 }, now)
  assert.match(stale, /下发值 191℃（无独立回读；独立回读已过期）/)

  const none = describeDcwReading({}, now)
  assert.match(none, /PLC 回读不可用/)
})
