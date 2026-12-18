/**
 * R66-F1 回归：平台通告（异步回执）必须唤醒"未装配/空闲卸载"的运行实例。
 * 否则回执滞留 pending，直到下一封人类消息触发装配，并被当作回合触发器消费，
 * 进而让紧随其后的会话追问被 poll_messages 抢走且缺少 platformReply。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

process.env.AGENTWORKSHOP_TEST = '1'
process.env.AW_MODE = 'home'

const dbModule = await import('../server/services/workshop/db/database')
const managerModule = await import('../server/services/workshop/runtime/manager')
const factoryModule = await import('../server/services/workshop/agents/factory')
const chRepo = await import('../server/services/workshop/db/channel.repo')
const agRepo = await import('../server/services/workshop/db/channel-agent.repo')
const msgRepo = await import('../server/services/workshop/db/message.repo')
const memRepo = await import('../server/services/workshop/db/memory.repo')
const evRepo = await import('../server/services/workshop/db/channel-event.repo')
const taskRepo = await import('../server/services/workshop/db/task.repo')
const subRepo = await import('../server/services/workshop/db/subscription.repo')

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))

function fixture() {
  const db = dbModule.openWorkshopDb(':memory:')
  const repos = {
    channels: chRepo.createChannelRepo(db),
    channelAgents: agRepo.createChannelAgentRepo(db),
    messages: msgRepo.createMessageRepo(db),
    memories: memRepo.createMemoryRepo(db),
    channelEvents: evRepo.createChannelEventRepo(db),
    tasks: taskRepo.createTaskRepo(db),
    subscriptions: subRepo.createSubscriptionRepo(db),
  }
  const manager = managerModule.createAgentChannelManager({ db, repos, implFactory: factoryModule.createAgentImpl } as never)
  return { db, repos, manager }
}

test('平台通告唤醒未装配实例：hitl-note 不再滞留 pending', async (t) => {
  const f = fixture()
  t.after(async () => {
    await f.manager.shutdown()
    f.db.close()
  })
  const ch = f.repos.channels.create({ name: 'notice-wake', ownerUserId: 'user-1' })
  const lead = f.repos.channelAgents.create({ channelId: ch.id, templateId: null, name: '调度主管', harness: 'mock', role: 'lead' })
  f.repos.channels.update(ch.id, { leadAgentId: lead.id })
  const delivered = f.manager.deliverPlatformNotice({
    kind: 'hitl-note', agentId: lead.id, channelId: ch.id, title: '唤醒测试', summary: '平台通告唤醒空闲实例',
  })
  assert.equal(delivered, true)
  let row: { state?: string, partsJson?: string } | undefined
  for (let i = 0; i < 80; i += 1) {
    await sleep(100)
    row = f.repos.messages.listRecentByChannel(ch.id, 20).find(r => String(r.partsJson ?? '').includes('唤醒测试')) as typeof row
    if (row?.state === 'consumed') break
  }
  assert.ok(row, 'notice row persisted')
  assert.equal(row.state, 'consumed', '未装配实例必须被懒装配唤醒并消费通告')
})

test('会话回执落 session_id + pn-<jobId> 并懒装配唤醒 session clone', async (t) => {
  const f = fixture()
  t.after(async () => {
    await f.manager.shutdown()
    f.db.close()
  })
  const ch = f.repos.channels.create({ name: 'notice-session', ownerUserId: 'user-1' })
  const lead = f.repos.channelAgents.create({ channelId: ch.id, templateId: null, name: '调度主管', harness: 'mock', role: 'lead' })
  f.repos.channels.update(ch.id, { leadAgentId: lead.id })
  const session = await f.manager.createChannelSession({ channelId: ch.id, actor: { id: 'user-1', role: 'user' }, title: 's1' })
  const cloneId = session.members.find((m: { baseAgentId: string }) => m.baseAgentId === lead.id)?.cloneId
  assert.ok(cloneId)
  const { buildNotice } = await import('../server/plugins-builtin/diag-bridge/host/receipt.mjs')
  const notice = buildNotice({ line: 'ln-1', intent: 'quick-screen', agentId: cloneId, channelId: ch.id, sessionId: session.sessionId, status: 'completed', summary: 'ok' }, 'run-abc')
  assert.equal(notice.sessionId, session.sessionId)
  assert.equal(f.manager.deliverPlatformNotice(notice), true)
  let row: { id?: string, sessionId?: string | null, state?: string } | undefined
  for (let i = 0; i < 80; i += 1) {
    await sleep(100)
    row = f.repos.messages.listBySession(ch.id, session.sessionId, [cloneId], 20).find(r => r.id === 'pn-run-abc') as typeof row
    if (row?.state === 'consumed') break
  }
  assert.ok(row)
  assert.equal(row.id, 'pn-run-abc')
  assert.equal(row.sessionId, session.sessionId)
  assert.equal(row.state, 'consumed')
})
