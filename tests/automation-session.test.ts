/**
 * 自动化入口会话复用锚（R21 会话上限 429 修复）：scope upsert + 关闭后惰性失效。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

process.env.AGENTWORKSHOP_TEST = '1'
process.env.AW_MODE = 'home'

const { openWorkshopDb } = await import('../server/services/workshop/db/database')
const { createAutomationSessionRepo } = await import('../server/services/workshop/db/automation-session.repo')

test('automation session anchors are upserted, read and removable', () => {
  const db = openWorkshopDb(':memory:')
  try {
    const repo = createAutomationSessionRepo(db)
    assert.equal(repo.get('schedule:s1'), undefined)
    repo.set('schedule:s1', 'ch-1', 'cs-1')
    assert.deepEqual(
      repo.get('schedule:s1') && { channelId: repo.get('schedule:s1')!.channelId, sessionId: repo.get('schedule:s1')!.sessionId },
      { channelId: 'ch-1', sessionId: 'cs-1' },
    )
    // 同一 scope 覆盖为新的会话（旧会话关闭后的惰性重建）
    repo.set('schedule:s1', 'ch-1', 'cs-2')
    assert.equal(repo.get('schedule:s1')?.sessionId, 'cs-2')
    repo.remove('schedule:s1')
    assert.equal(repo.get('schedule:s1'), undefined)
  }
  finally {
    db.close()
  }
})
