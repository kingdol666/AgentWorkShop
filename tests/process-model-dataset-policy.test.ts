/**
 * R57 实机复现回归：ProcessModelSpec.datasetPolicy 的 runIds/时间窗必须限定谱系核验范围。
 * 旧实现忽略策略遍历配方全部历史批次，导致任何配方版本演化后 lineage_verified 恒为 0，
 * 模型无法发布为 Optimizer Profile（LEGACY_MODEL_REQUIRES_RETRAIN）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { selectRunsForPolicy } from '../server/services/workshop/process-model/dataset'

const runs = [
  { id: 'rr-old', startedAt: '2026-12-16T01:00:00.000Z', endedAt: '2026-12-16T02:00:00.000Z' },
  { id: 'rr-mid', startedAt: '2026-12-16T03:00:00.000Z', endedAt: '2026-12-16T05:00:00.000Z' },
  { id: 'rr-new', startedAt: '2026-12-16T06:00:00.000Z', endedAt: '2026-12-16T07:00:00.000Z' },
]

test('runIds 只保留规格显式选定的批次（排除其它历史版本批次）', () => {
  const picked = selectRunsForPolicy(runs, { runIds: ['rr-mid'] })
  assert.deepEqual(picked.map(r => r.id), ['rr-mid'])
})

test('未配置 runIds/时间窗时返回全部批次（保持旧行为）', () => {
  assert.deepEqual(selectRunsForPolicy(runs, {}).map(r => r.id), ['rr-old', 'rr-mid', 'rr-new'])
})

test('fromMs/toMs 按批次时间重叠筛选，不把窗口外历史批次带入谱系核验', () => {
  const fromMs = Date.parse('2026-12-16T02:30:00.000Z')
  const toMs = Date.parse('2026-12-16T05:30:00.000Z')
  assert.deepEqual(selectRunsForPolicy(runs, { fromMs, toMs }).map(r => r.id), ['rr-mid'])
  assert.deepEqual(selectRunsForPolicy(runs, { runIds: ['rr-old', 'rr-new'], fromMs }).map(r => r.id), ['rr-new'])
})

test('空 runIds 数组视为未限定（不返回空集）', () => {
  assert.deepEqual(selectRunsForPolicy(runs, { runIds: [] }).map(r => r.id), ['rr-old', 'rr-mid', 'rr-new'])
})
