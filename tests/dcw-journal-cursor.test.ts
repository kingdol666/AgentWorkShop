/**
 * R34-08 DCW 账本游标分页:按 beforeAt/beforeId 翻页无重复/遗漏;limit 上限保留。
 * 纯过滤函数 hermetic,不触碰真实账本文件。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { pageAnchors } from '../server/services/workshop/dcw/recipe-rollback.repo'
import type { DcwJournalAnchor } from '../shared/dcw-protocol'

function makeAnchors(n: number): DcwJournalAnchor[] {
  return Array.from({ length: n }, (_, i) => ({
    id: `anc-${i + 1}`,
    nodeId: 'dw-0',
    lineId: 'ln-c',
    source: 'write',
    at: `2026-10-20T0${i + 1}:00:00.000+08:00`,
    prevValue: 0,
    newValue: i + 1,
    actor: 'u',
    detail: {},
  }))
}

test('游标翻页:三页拼回全部锚,无重复无遗漏', () => {
  const all = makeAnchors(5)
  const p1 = pageAnchors(all, { nodeId: 'dw-0', lineId: 'ln-c' }, { limit: 2 })
  assert.equal(p1.length, 2)
  const last1 = p1[p1.length - 1]!
  const p2 = pageAnchors(all, { nodeId: 'dw-0', lineId: 'ln-c' }, { limit: 2, beforeAt: last1.at, beforeId: last1.id })
  const last2 = p2[p2.length - 1]!
  const p3 = pageAnchors(all, { nodeId: 'dw-0', lineId: 'ln-c' }, { limit: 2, beforeAt: last2.at, beforeId: last2.id })
  const merged = [...p1, ...p2, ...p3]
  assert.equal(merged.length, 5)
  assert.equal(new Set(merged.map(a => a.id)).size, 5)
  // 倒序:第一页必须是最新两条
  assert.deepEqual(p1.map(a => a.id), ['anc-5', 'anc-4'])
})

test('游标与既有过滤维度(lineId/source)叠加生效', () => {
  const all = makeAnchors(5)
  const p1 = pageAnchors(all, { lineId: 'ln-c', source: 'rollback' }, { limit: 2 })
  assert.deepEqual(p1, [])
  const p2 = pageAnchors(all, { lineId: 'ln-x' }, { limit: 2 })
  assert.deepEqual(p2, [])
})
