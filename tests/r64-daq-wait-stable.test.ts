import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

process.env.AGENTWORKSHOP_TEST = '1'
process.env.AW_MODE = 'home'
process.env.AW_HOME = mkdtempSync(join(tmpdir(), 'aw-r64-wait-stable-'))
delete process.env.AW_BENCH_MODE
delete process.env.DAQ_TSDB_URL

const { computeNodeWindowStat, waitForStability, toolDaqWaitStable } = await import('../server/services/workshop/agents/industrial/stability-tools')
const { DaqNode } = await import('../server/services/workshop/daq/daq-node')
const { getDaqNodeRepo } = await import('../server/services/workshop/daq/daq-node.repo')
const { getAgentNodeBindingRepo } = await import('../server/services/workshop/agents/node-bindings.repo')

const TARGET = { id: 'dn-x', name: '指标' }

function series(fromMs: number, toMs: number, valueAt: (at: number) => number) {
  const out: Array<{ at: number, value: number }> = []
  for (let at = fromMs; at <= toMs; at += 1000) out.push({ at, value: valueAt(at) })
  return out
}

test('R64-3: 两窗均值相对差在阈值内判稳定，超阈值判不稳定', () => {
  const now = 200_000
  const stable = computeNodeWindowStat(TARGET, series(0, now, () => 100), now, 60_000, 8, 0.2, 30)
  assert.equal(stable.stable, true, stable.reason)
  assert.equal(stable.preSamples, 60)
  assert.equal(stable.postSamples, 61)
  const unstable = computeNodeWindowStat(TARGET, series(0, now, at => at < 140_000 ? 100 : 102), now, 60_000, 8, 0.2, 30)
  assert.equal(unstable.stable, false)
  assert.match(unstable.reason ?? '', /两窗均值差/)
  assert.ok((unstable.diffPct ?? 0) > 0.2)
})

test('R64-3: 样本不足与数据陈旧都不算稳定', () => {
  const now = 200_000
  const sparse = computeNodeWindowStat(TARGET, series(190_000, now, () => 100), now, 60_000, 8, 0.2, 30)
  assert.equal(sparse.stable, false)
  assert.match(sparse.reason ?? '', /样本不足/)
  const stale = computeNodeWindowStat(TARGET, series(0, now - 20_000, () => 100), now, 60_000, 8, 0.2, 15)
  assert.equal(stale.stable, false)
  assert.match(stale.reason ?? '', /数据陈旧/)
})

test('R64-3: 等待器在真实稳定后立即返回（不盲等满 timeout）', async () => {
  let clock = 0
  const sleep = async (ms: number) => {
    clock += ms
  }
  const result = await waitForStability({
    targets: [TARGET],
    options: { windowSeconds: 60, confirmWindows: 1, tolerancePct: 0.2, timeoutSeconds: 300, pollIntervalSeconds: 10, minSamples: 8 },
    sample: async (id, opts) => {
      assert.equal(id, 'dn-x')
      return series(opts.fromMs, opts.toMs, () => 83.9).filter(p => p.at >= 0)
    },
    now: () => clock,
    sleep,
  })
  assert.equal(result.stable, true, result.reason)
  assert.equal(result.checks, 2)
  assert.equal(result.elapsedMs, 120_000)
})

test('R64-3: 持续变化时超时返回未稳定节点，不编造结论', async () => {
  let clock = 0
  const sleep = async (ms: number) => {
    clock += ms
  }
  const result = await waitForStability({
    targets: [TARGET],
    options: { windowSeconds: 10, confirmWindows: 1, tolerancePct: 0.2, timeoutSeconds: 30, pollIntervalSeconds: 5, minSamples: 4 },
    sample: async (_id, opts) => series(opts.fromMs, opts.toMs, at => at / 1000),
    now: () => clock,
    sleep,
  })
  assert.equal(result.stable, false)
  assert.equal(result.aborted, false)
  assert.match(result.reason, /等待超时/)
  assert.ok(result.checks >= 2)
})

test('R64-3: 部分节点稳定不等同全部稳定', async () => {
  let clock = 0
  const sleep = async (ms: number) => {
    clock += ms
  }
  const result = await waitForStability({
    targets: [{ id: 'good', name: '稳' }, { id: 'bad', name: '漂' }],
    options: { windowSeconds: 10, confirmWindows: 1, tolerancePct: 0.1, timeoutSeconds: 30, pollIntervalSeconds: 5, minSamples: 4 },
    sample: async (id, opts) => series(opts.fromMs, opts.toMs, at => id === 'good' ? 10 : at / 1000),
    now: () => clock,
    sleep,
  })
  assert.equal(result.stable, false)
  assert.equal(result.nodes.find(n => n.nodeId === 'good')?.stable, true)
  assert.equal(result.nodes.find(n => n.nodeId === 'bad')?.stable, false)
})

test('R64-3: 任务中止时立即退出等待', async () => {
  let checks = 0
  const result = await waitForStability({
    targets: [TARGET],
    options: { windowSeconds: 10, confirmWindows: 1, tolerancePct: 0.2, timeoutSeconds: 60, pollIntervalSeconds: 5, minSamples: 4 },
    sample: async () => [],
    now: () => 0,
    sleep: async () => {},
    isAborted: () => (++checks > 0 ? 'task aborted' : null),
  })
  assert.equal(result.stable, false)
  assert.equal(result.aborted, true)
  assert.match(result.reason, /task aborted/)
})

test('R64-3B: since 后强制凑满两个窗口才采样判定，避免写入前窗口误判立即稳定', async () => {
  let clock = 1_000_000
  let firstSampleAt: number | null = null
  const result = await waitForStability({
    targets: [TARGET],
    options: { windowSeconds: 60, confirmWindows: 1, tolerancePct: 0.2, timeoutSeconds: 300, pollIntervalSeconds: 10, minSamples: 8, sinceMs: 1_000_000 - 90_000 },
    sample: async (_id, opts) => {
      if (firstSampleAt == null) firstSampleAt = clock
      return series(opts.fromMs, opts.toMs, () => 83.9)
    },
    now: () => clock,
    sleep: async (ms: number) => { clock += ms },
  })
  assert.equal(result.stable, true, result.reason)
  assert.ok(firstSampleAt != null && firstSampleAt >= 1_030_000, `首个采样时刻应 ≥ since+2×window，实际 +${((firstSampleAt ?? 0) - 1_000_000) / 1000}s`)
  assert.equal(result.checks, 1)
  assert.equal(result.elapsedMs, 30_000)
})

test('R64-3B: min_wait_seconds 生效，检查前至少等待指定秒数', async () => {
  let clock = 0
  let firstSampleAt: number | null = null
  const result = await waitForStability({
    targets: [TARGET],
    options: { windowSeconds: 10, confirmWindows: 1, tolerancePct: 0.2, timeoutSeconds: 120, pollIntervalSeconds: 10, minSamples: 8, minWaitSeconds: 45 },
    sample: async (_id, opts) => {
      if (firstSampleAt == null) firstSampleAt = clock
      return series(opts.fromMs, opts.toMs, () => 100)
    },
    now: () => clock,
    sleep: async (ms: number) => { clock += ms },
  })
  assert.equal(result.stable, true, result.reason)
  assert.ok(firstSampleAt != null && firstSampleAt >= 45_000)
  assert.equal(result.checks, 1)
  assert.equal(result.elapsedMs, 45_000)
})

test('R64-3: 参数校验（timeout < 2×window / 非法窗口）', async () => {
  const tooShort = await toolDaqWaitStable('ag-x', { node_id: 'dn-x', window_seconds: 60, timeout_seconds: 100 })
  assert.equal(tooShort.isError, true)
  assert.match(tooShort.text, /timeout_seconds/)
  const bad = await toolDaqWaitStable('ag-x', { node_id: 'dn-x', window_seconds: 1 })
  assert.equal(bad.isError, true)
  assert.match(bad.text, /window_seconds/)
})

test('R64-3B: 工具校验必须提供 since 或 min_wait_seconds，并拒绝非法/未来/不覆盖窗口的 since', async () => {
  const missing = await toolDaqWaitStable('ag-x', { node_id: 'dn-x' })
  assert.equal(missing.isError, true)
  assert.match(missing.text, /since|min_wait_seconds/)
  const invalid = await toolDaqWaitStable('ag-x', { node_id: 'dn-x', since: 'not-a-date' })
  assert.equal(invalid.isError, true)
  assert.match(invalid.text, /since/)
  const future = await toolDaqWaitStable('ag-x', { node_id: 'dn-x', since: Date.now() + 60_000 })
  assert.equal(future.isError, true)
  assert.match(future.text, /晚于当前时间/)
  const tooShortForSince = await toolDaqWaitStable('ag-x', { node_id: 'dn-x', since: new Date(Date.now() + 4000).toISOString(), window_seconds: 60, timeout_seconds: 120 })
  assert.equal(tooShortForSince.isError, true)
  assert.match(tooShortForSince.text, /since 之后两个完整对比窗/)
})

test('R64-3: 越权节点拒绝（与 daq_query 同源授权）', async () => {
  const repo = getDaqNodeRepo()
  repo.insert(new DaqNode({ id: 'dn-bound', templateRef: 'daq-temp-tc', name: '绑定温度', lineId: 'ln-1', driver: 'mock' }))
  getAgentNodeBindingRepo().bind('ag-bound', 'dn-bound', 'daq', 'auto')
  const denied = await toolDaqWaitStable('ag-bound', { node_id: 'dn-unbound', min_wait_seconds: 10 })
  assert.equal(denied.isError, true)
  assert.match(denied.text, /无权查询节点|无权访问|未绑定/)
})
