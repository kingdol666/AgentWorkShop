import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { test, type TestContext } from 'node:test'
import { sweepOnce } from '../server/plugins/spaces-gc'
import { openWorkshopDb } from '../server/services/workshop/db/database/open'
import { createUserRepo } from '../server/services/workshop/db/user.repo'
import { createSpacesRepo } from '../server/services/workshop/spaces/repo'
import { storeSpaceBlob } from '../server/services/workshop/spaces/storage'

function fixture(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'aw-spaces-gc-'))
  const db = openWorkshopDb(join(dir, 'workshop.sqlite'))
  t.after(() => {
    db.close()
    rmSync(dir, { recursive: true, force: true })
  })
  const repo = createSpacesRepo(db)
  const ownerUserId = 'u1'
  const workspaceId = createUserRepo(db).createWorkspace(ownerUserId, '测试').id
  const spaceId = repo.createSpace({ ownerUserId, workspaceId, name: '资料' }).id
  const blob = storeSpaceBlob({ workspaceId, spaceId, documentId: 'd1', version: 1, ext: 'txt', bytes: Buffer.from('ok'), dataDir: dir })
  const doc = repo.insertDocument({
    ownerUserId, workspaceId, spaceId, name: 'a.txt', mime: 'text/plain', ext: 'txt',
    sizeBytes: blob.sizeBytes, contentSha256: blob.sha256, blobPath: blob.path, status: 'pending',
  })
  const enqueue = () => repo.enqueueJob({ documentId: doc.id, ownerUserId, workspaceId, spaceId })
  const wake = t.mock.fn(async () => {})
  const extension = t.mock.method(DatabaseSync.prototype, 'loadExtension')
  return { db, repo, doc, enqueue, wake, extension, sweep: () => sweepOnce(dir, wake) }
}

test('空闲维护不启动解析器或加载向量扩展', async (t) => {
  const { db, sweep, wake, extension } = fixture(t)
  db.exec('BEGIN IMMEDIATE')
  try {
    await sweep()
  }
  finally {
    db.exec('ROLLBACK')
  }
  assert.deepEqual([wake.mock.callCount(), extension.mock.callCount()], [0, 0])
})

test('重启前已排队和超时重新入队的任务会被唤醒，最终失败的任务不会', async (t) => {
  const { db, repo, enqueue, sweep, wake, extension } = fixture(t)
  const job = enqueue()
  await sweep()
  assert.equal(wake.mock.callCount(), 1)
  assert.equal(repo.claimNextJob()?.id, job.id)
  db.exec(`UPDATE parse_jobs SET claimed_at = '2000-01-01T00:00:00Z'`)
  await sweep()
  assert.equal(wake.mock.callCount(), 2)
  assert.equal(repo.claimNextJob()?.id, job.id)
  db.exec(`UPDATE parse_jobs SET attempts = 3, claimed_at = '2000-01-01T00:00:00Z'`)
  await sweep()
  assert.equal(repo.getJob(job.id)?.status, 'failed')
  assert.equal(wake.mock.callCount(), 2)
  assert.equal(extension.mock.callCount(), 0)
})

test('到期文档、文件和解析任务一并删除，清理后不再唤醒空队列', async (t) => {
  const { db, repo, doc, enqueue, sweep, wake, extension } = fixture(t)
  repo.softDeleteDocument(doc.id, doc.ownerUserId)
  await sweep()
  assert.equal(existsSync(doc.blobPath), true)
  assert.equal(extension.mock.callCount(), 0)
  const job = enqueue()
  db.exec(`UPDATE space_documents SET purge_after = '2000-01-01T00:00:00Z'`)
  await sweep()
  assert.equal(existsSync(doc.blobPath), false)
  assert.equal(repo.getJob(job.id), null)
  assert.equal(wake.mock.callCount(), 0)
})
