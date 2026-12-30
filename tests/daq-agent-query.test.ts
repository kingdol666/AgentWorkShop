/**
 * Agent 数采取数测试(真实 SQLite 时序库 + 真实节点/绑定仓储):
 *  - 多字段(node_ids)+ ISO 起止时间(from/to);
 *  - 越权节点拒绝、跨产线过滤冲突拒绝、非法时间格式拒绝;
 *  - 旧参数(node_id + last_minutes)完全兼容;
 *  - 返回文本包含物理语义(节点名/单位)与数值,证明上层调用方式未变。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

process.env.AGENTWORKSHOP_TEST = '1'
process.env.AW_MODE = 'home'
process.env.AW_HOME = mkdtempSync(join(tmpdir(), 'aw-daq-agent-query-'))
delete process.env.AW_BENCH_MODE
delete process.env.DAQ_TSDB_URL

const { DaqNode } = await import('../server/services/workshop/daq/daq-node')
const { getDaqNodeRepo } = await import('../server/services/workshop/daq/daq-node.repo')
const { getAgentNodeBindingRepo } = await import('../server/services/workshop/agents/node-bindings.repo')
const { getTsdb } = await import('../server/services/workshop/daq/storage')
const { toolDaqQuery } = await import('../server/services/workshop/agents/industrial/daq-tools')

const AGENT = 'ag-daq-test'
const NOW = Date.now()
const repo = getDaqNodeRepo()
repo.insert(new DaqNode({ id: 'dn-a', templateRef: 'daq-temp-tc', name: '一号温度', lineId: 'ln-1', driver: 'mock' }))
repo.insert(new DaqNode({ id: 'dn-b', templateRef: 'daq-pressure-tx', name: '二号压力', lineId: 'ln-2', driver: 'mock' }))
// 节点级语义覆盖模板(场景复用温度模板承载克重信号):Agent 文本必须按节点声明判读
repo.insert(new DaqNode({ id: 'dn-c', templateRef: 'daq-temp-tc', name: '克重', unit: 'g', min: 25, max: 40, semantics: '制品克重(采集):闭环寻优的被控量,规格 32.5±0.35 g', lineId: 'ln-1', driver: 'mock' }))
getAgentNodeBindingRepo().bind(AGENT, 'dn-a', 'daq', 'auto')
getAgentNodeBindingRepo().bind(AGENT, 'dn-b', 'daq', 'auto')
getAgentNodeBindingRepo().bind(AGENT, 'dn-c', 'daq', 'auto')

const tsdb = getTsdb()
await tsdb.query('warmup', { fromMs: 0, toMs: NOW, limit: 1 })
await tsdb.writeSamples([
  { nodeId: 'dn-a', lineId: 'ln-1', tsMs: NOW - 300_000, value: 168, state: 'ok' },
  { nodeId: 'dn-a', lineId: 'ln-1', tsMs: NOW - 120_000, value: 169, state: 'ok' },
  { nodeId: 'dn-b', lineId: 'ln-2', tsMs: NOW - 300_000, value: 0.82, state: 'ok' },
  { nodeId: 'dn-c', lineId: 'ln-1', tsMs: NOW - 120_000, value: 31.26, state: 'ok' },
])

const FROM = new Date(NOW - 600_000).toISOString()
const TO = new Date(NOW).toISOString()

test('node_ids + ISO 起止时间:两节点都返回物理语义与数值', async () => {
  const r = await toolDaqQuery(AGENT, {
    node_ids: ['dn-a', 'dn-b'],
    from: FROM,
    to: TO,
    bucket_ms: 60_000,
    scope: 'all',
    limit: 100,
  })
  assert.equal(r.isError, undefined, r.text)
  assert.match(r.text, /一号温度/)
  assert.match(r.text, /二号压力/)
  assert.match(r.text, /169/)
  assert.match(r.text, /0\.82/)
  assert.match(r.text, /时间窗/)
})

test('节点级 semantics 覆盖模板:克重节点不得被当成温度信号', async () => {
  const r = await toolDaqQuery(AGENT, { node_id: 'dn-c', last_minutes: 30, scope: 'all' })
  assert.equal(r.isError, undefined, r.text)
  assert.match(r.text, /制品克重/)
  assert.match(r.text, /31\.26/)
  assert.doesNotMatch(r.text, /熔体\/箱体温度/, '模板 ch 不得覆盖节点声明的物理意义')
})

test('旧参数 node_id + last_minutes 完全兼容', async () => {
  const r = await toolDaqQuery(AGENT, { node_id: 'dn-a', last_minutes: 30, scope: 'all' })
  assert.equal(r.isError, undefined, r.text)
  assert.match(r.text, /一号温度/)
  assert.match(r.text, /169/)
})

test('越权节点拒绝,并列出可读节点', async () => {
  const r = await toolDaqQuery(AGENT, { node_id: 'dn-x', scope: 'all' })
  assert.equal(r.isError, true)
  assert.match(r.text, /无权查询节点 dn-x/)
  assert.match(r.text, /dn-a/)
})

test('node_ids 与 line_id 冲突拒绝(不能跨线拼查询)', async () => {
  const r = await toolDaqQuery(AGENT, { node_ids: ['dn-a', 'dn-b'], line_id: 'ln-1', scope: 'all' })
  assert.equal(r.isError, true)
  assert.match(r.text, /不属于产线 ln-1/)
})

test('非法时间格式拒绝(必须 ISO 8601 或 epoch 毫秒)', async () => {
  const r = await toolDaqQuery(AGENT, { node_ids: ['dn-a'], from: 'not-a-time', to: TO, scope: 'all' })
  assert.equal(r.isError, true)
  assert.match(r.text, /ISO 8601/)
})

test('起止时间倒置拒绝', async () => {
  const r = await toolDaqQuery(AGENT, { node_ids: ['dn-a'], from: TO, to: FROM, scope: 'all' })
  assert.equal(r.isError, true)
  assert.match(r.text, /时间窗非法/)
})

test('换卷尖峰:均值桶保留实测极值,按样本数加权且跨产品不串值', async () => {
  const start = Math.floor((NOW - 60_000) / 5000) * 5000
  const nodeId = 'dn-tension'
  const lineId = 'ln-1'
  repo.insert(new DaqNode({ id: nodeId, templateRef: 'daq-pressure-tx', name: '收卷张力', unit: 'N', lineId, driver: 'mock' }))
  getAgentNodeBindingRepo().bind(AGENT, nodeId, 'daq', 'auto')
  await tsdb.writeSamples([12.7, 224.6, 121.2, 81.5, 500].map((value, i) => ({
    nodeId, lineId, productId: i === 4 ? 'other' : 'film', value, state: 'ok',
    tsMs: start + [100, 350, 600, 5500, 5750][i]!,
  })))
  const args = { node_id: nodeId, product_id: 'film', from: start, to: start + 9999, bucket_ms: 5000 }
  for (const agg of ['avg', 'min', 'max']) {
    const r = await toolDaqQuery(AGENT, { ...args, agg })
    assert.equal(r.isError, undefined, r.text)
    assert.match(r.text, /样本 4 点.*2 桶/)
    assert.match(r.text, /均值 110 .*最小 12\.7 .*最大 224\.6/)
    assert.match(r.text, /n=3,min=12\.7,max=224\.6/)
    assert.doesNotMatch(r.text, /窗口末样本|最大 500/)
    assert.match(r.text, /采样间隔内的峰值/)
  }
  const limited = await toolDaqQuery(AGENT, { ...args, limit: 1 })
  assert.match(limited.text, /仅统计最新 1 桶/)
  assert.match(limited.text, /最小 81\.5 .*最大 81\.5/)
  assert.match(limited.text, /采样分辨率不足/)
  await tsdb.writeSamples([{ nodeId, lineId, productId: 'film', value: 191, state: 'ok', tsMs: start + 10_010 }])
  const history = await toolDaqQuery(AGENT, { ...args, from: 1, to: start + 15_000, limit: 1 })
  assert.match(history.text, /仅统计最新 1 桶/)
  assert.match(history.text, /最小 191 .*最大 191/)
})

test('时间窗与行数边界非法时返回参数错误', async () => {
  for (const args of [{ from: -1 }, { to: 1e19 }, { last_minutes: 1e300 }, { limit: 0.5 }]) {
    const r = await toolDaqQuery(AGENT, { node_id: 'dn-a', scope: 'all', ...args })
    assert.equal(r.isError, true, r.text)
    assert.doesNotMatch(r.text, /查询失败|Invalid time value/)
  }
})
