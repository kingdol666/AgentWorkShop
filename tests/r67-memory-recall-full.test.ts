import { test } from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'

process.env.AGENTWORKSHOP_TEST = '1'
process.env.AW_MODE = 'home'

const { initWorkshopDb } = await import('../server/services/workshop/db/database')
const { createMemoryRepo } = await import('../server/services/workshop/db/memory.repo')
const { AgentMemory } = await import('../server/services/workshop/runtime/memory')

const db = new DatabaseSync(':memory:')
initWorkshopDb(db)
const repo = createMemoryRepo(db)
const CH = 'ch-r67-memory'

test('R67: search_memory 召回返回完整正文（不再在 500 字符处截断长记忆）', async () => {
  const mem = new AgentMemory(repo, { agentId: 'ag-r67-mem', channelId: CH })
  const head = 'R67历史数据集固定参数与硬约束：'
  const tailMarker = 'DATASET-TAIL-MARKER-R67-END'
  const long = `${head}${'数据点;'.repeat(200)}${tailMarker}`
  assert.ok(long.length > 700)
  await mem.save({ title: 'R67 长记忆召回验证', content: long, scope: 'shared' })
  const rows = await mem.recallRows('R67 长记忆召回验证 数据集', { scope: 'shared', limit: 5 })
  const hit = rows.find(r => r.title.includes('R67 长记忆召回验证'))
  assert.ok(hit, '应命中刚保存的长记忆')
  assert.ok(hit!.content.length > 500, `正文应超过 500 字符（实际 ${hit!.content.length}）`)
  assert.ok(hit!.content.includes(tailMarker), '正文尾部标记必须完整返回')
  assert.equal(hit!.content, long)
})
