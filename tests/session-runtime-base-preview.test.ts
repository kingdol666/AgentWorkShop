/**
 * R34-06 base agent runtime 内省:
 *  - 会话内尚未物化 clone 的基础成员 → 200 只读基线预览 + pendingClone 标志;
 *  - 真不存在的 agent 仍 404;
 *  - 已物化 clone 的视图不串 base 配置;预览视图不可编辑。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { openWorkshopDb } from '../server/services/workshop/db/database'
import { createChannelRepo } from '../server/services/workshop/db/channel.repo'
import { createChannelAgentRepo } from '../server/services/workshop/db/channel-agent.repo'
import { createChannelSessionRepo } from '../server/services/workshop/db/channel-session.repo'
import { createSessionRuntimeService } from '../server/services/workshop/sessions/runtime-service'
import { initToolRegistryDb } from '../server/services/workshop/db/tool-registry.repo'

process.env.AGENTWORKSHOP_TEST = '1'

function fixture() {
  const db = openWorkshopDb(':memory:')
  const channels = createChannelRepo(db)
  const agents = createChannelAgentRepo(db)
  const sessions = createChannelSessionRepo(db)
  const channel = channels.create({ name: 'runtime-preview', ownerUserId: 'owner' })
  const base = agents.create({
    channelId: channel.id, templateId: null, name: '基础主管', harness: 'omp', role: 'lead',
    config: { provider: 'local', model: 'google/gemma-4-12b-qat', effort: 'low', systemPromptPrefix: 'base prompt' },
  })
  const clone = agents.create({
    channelId: channel.id, cloneOfAgentId: base.id, templateId: null, name: '基础主管·session·1', harness: 'omp', role: 'worker',
    config: { provider: 'local', model: 'google/gemma-4-12b-qat', effort: 'low', systemPromptPrefix: 'base prompt' },
  })
  // 频道内另一个基础成员,尚未在该会话物化 clone
  const pending = agents.create({
    channelId: channel.id, templateId: null, name: '待克隆成员', harness: 'omp', role: 'worker',
    config: { provider: 'local', model: 'qwen3.5-9b', effort: 'medium', systemPromptPrefix: 'pending prompt' },
  })
  const session = sessions.create({ channelId: channel.id, title: '会话 A', memberMap: { [base.id]: clone.id } })
  return { db, channel, agents, sessions, base, clone, pending, session }
}

test('base 成员未物化 clone 时返回只读基线预览 + pendingClone', () => {
  const f = fixture()
  try {
    initToolRegistryDb(f.db)
    const service = createSessionRuntimeService(f.db)
    const preview = service.get(f.channel.id, f.session.id, f.pending.id)
    assert.equal(preview.pendingClone, true)
    assert.equal(preview.agentId, f.pending.id)
    assert.equal(preview.name, '待克隆成员')
    assert.equal(preview.manageable, false)
    assert.deepEqual(preview.editableFields, [])
    assert.equal(preview.effective.model, 'qwen3.5-9b', '预览必须反映 base 行配置,不得串已克隆成员')
  }
  finally {
    f.db.close()
  }
})

test('真不存在的 agent 仍 404;已物化 clone 视图不串 base', () => {
  const f = fixture()
  try {
    initToolRegistryDb(f.db)
    const service = createSessionRuntimeService(f.db)
    assert.throws(() => service.get(f.channel.id, f.session.id, 'agent-missing'), (err: { code?: string, status?: number }) =>
      err.status === 404 && err.code === 'NOT_FOUND')

    const cloneView = service.get(f.channel.id, f.session.id, f.clone.id)
    assert.equal(cloneView.pendingClone, false)
    assert.equal(cloneView.agentId, f.clone.id)
  }
  finally {
    f.db.close()
  }
})
