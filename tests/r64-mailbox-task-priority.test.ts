import { test } from 'node:test'
import assert from 'node:assert/strict'

const { openWorkshopDb } = await import('../server/services/workshop/db/database')
const { createMessageRepo } = await import('../server/services/workshop/db/message.repo')

function setup() {
  const db = openWorkshopDb(':memory:')
  db.exec('PRAGMA foreign_keys = OFF')
  const now = new Date().toISOString()
  db.prepare('INSERT INTO channels (id, name, created_at, updated_at) VALUES (?, ?, ?, ?)').run('ch', 'R64', now, now)
  return { db, repo: createMessageRepo(db) }
}

function enqueue(repo: ReturnType<typeof createMessageRepo>, db: ReturnType<typeof setup>['db'], input: {
  id: string
  createdAt: string
  metadata?: Record<string, unknown>
  taskId?: string | null
  toAgentId?: string
}) {
  const row = repo.create({
    id: input.id,
    channelId: 'ch',
    taskId: input.taskId ?? null,
    toAgentId: input.toAgentId ?? 'worker',
    role: 'ROLE_USER',
    parts: [{ text: input.id }],
    metadata: input.metadata ?? {},
  })
  db.prepare('UPDATE messages SET created_at = ? WHERE id = ?').run(input.createdAt, input.id)
  return row
}

test('R64-2: 积压普通 peer 消息时，任务 assign/cancel/guide 排到队头', () => {
  const { db, repo } = setup()
  enqueue(repo, db, { id: 'peer-old', createdAt: '2026-12-26T13:34:44.000Z', metadata: { 'x-aw-from-agent': 'lead' } })
  enqueue(repo, db, { id: 'assign', createdAt: '2026-12-26T13:53:54.000Z', taskId: 'task-1', metadata: { 'x-aw-task-kind': 'assign' } })
  enqueue(repo, db, { id: 'guide', createdAt: '2026-12-26T13:54:00.000Z', taskId: 'task-1', metadata: { 'x-aw-task-kind': 'guide' } })
  enqueue(repo, db, { id: 'peer-new', createdAt: '2026-12-26T13:55:00.000Z', metadata: { 'x-aw-from-agent': 'quality' } })
  const rows = repo.listPendingByChannelAgent('ch', 'worker')
  assert.deepEqual(rows.map(r => r.id), ['assign', 'guide', 'peer-old', 'peer-new'])
  assert.equal(repo.firstPendingByChannelAgent('ch', 'worker')?.id, 'assign')
  assert.equal(repo.listPendingByChannelAgent('ch', 'worker', 1)[0]?.id, 'assign')
})

test('R64-2: 普通消息之间以及同类任务消息之间保持 createdAt/rowid FIFO', () => {
  const { db, repo } = setup()
  enqueue(repo, db, { id: 'peer-1', createdAt: '2026-12-26T13:00:00.000Z', metadata: {} })
  enqueue(repo, db, { id: 'peer-2', createdAt: '2026-12-26T13:01:00.000Z', metadata: {} })
  enqueue(repo, db, { id: 'assign-1', createdAt: '2026-12-26T13:02:00.000Z', metadata: { 'x-aw-task-kind': 'assign' } })
  enqueue(repo, db, { id: 'assign-2', createdAt: '2026-12-26T13:03:00.000Z', metadata: { 'x-aw-task-kind': 'assign' } })
  assert.deepEqual(repo.listPendingByChannelAgent('ch', 'worker').map(r => r.id), ['assign-1', 'assign-2', 'peer-1', 'peer-2'])
})

test('R64-2: 损坏或非对象 metadata 不破坏队列排序', () => {
  const { db, repo } = setup()
  db.prepare(`INSERT INTO messages (id, channel_id, to_agent_id, role, parts_json, metadata_json, state, created_at)
    VALUES ('bad', 'ch', 'worker', 'ROLE_USER', '[]', 'not-json', 'pending', '2026-12-26T12:00:00.000Z')`).run()
  enqueue(repo, db, { id: 'assign', createdAt: '2026-12-26T13:00:00.000Z', metadata: { 'x-aw-task-kind': 'assign' } })
  assert.deepEqual(repo.listPendingByChannelAgent('ch', 'worker').map(r => r.id), ['assign', 'bad'])
})
