/**
 * 会话内统一 HITL 弹窗契约（2026-12-03）。
 *
 * 锁定用户可感知的结构：
 *  - 会话时间线只给摘要卡 + 弹窗入口，不再内联“批准/拒绝”截断原生枚举/多问题；
 *  - 弹窗必须同时消费 approval / question / native options / 多问题 / 自由文本 /
 *    取消 / 超时 / 队列，并且按服务端能力视图判断 canAnswer；
 *  - 所有 harness 的 kind 都走同一入口（omp/dcw/codex/opencode/dsh/claude/qwen/hermes）。
 *
 * 逻辑行为由 scripts/test-hitl-registry.ts、scripts/test-hitl-decision.ts 与真实
 * harness 实机验收覆盖；这里防的是“又退回内联单按钮/丢失问题字段”。
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { test, type TestContext } from 'node:test'
import { createPinia, defineStore } from 'pinia'
import { createSSRApp, ref } from 'vue'
import type { AepEnvelope, AepHitlItem } from '../shared/workshop-protocol'
import { useWsConnectionStore } from '../app/stores/workshop/connection'
import { useHitlStore } from '../app/stores/workshop/hitl'
import type { ChatPermissions } from '../app/stores/workshop/chat'

const scheduleCard: AepHitlItem = {
  id: 'ap-schedule', kind: 'dcw-approval', channelId: 'ch-1', agentId: 'ag-1', agentName: 'Agent',
  title: 'Schedule approval', policy: 'schedule_owner_only', createdAt: '2026-12-12T00:00:00Z',
}
const fullScheduleCard: AepHitlItem = {
  ...scheduleCard, detail: 'Run the daily report at 08:00 UTC', nodeId: 'schedule-create:daily-report',
}
const scheduleAudit: AepEnvelope<AepHitlItem> = {
  v: 1, channelId: scheduleCard.channelId, at: scheduleCard.createdAt, seq: 1, type: 'hitl.request', payload: scheduleCard,
}
const ownerRequest = { ...scheduleAudit, seq: 0, payload: fullScheduleCard }

async function setupAnswer(t: TestContext) {
  const pinia = createPinia()
  const app = createSSRApp({ render: () => null }).use(pinia)
  const globals = { ref, useI18n: () => ({ t: (key: string) => key }), defineStore }
  for (const [key, value] of Object.entries(globals)) {
    const saved = Object.getOwnPropertyDescriptor(globalThis, key)
    Object.defineProperty(globalThis, key, { value, configurable: true, writable: true })
    t.after(() => {
      if (saved) Object.defineProperty(globalThis, key, saved)
      else Reflect.deleteProperty(globalThis, key)
    })
  }
  const { useChatStore } = await import('../app/stores/workshop/chat')
  const { useHitlAnswer } = await import('../app/composables/workshop/useHitlAnswer')
  return app.runWithContext(() => ({ chat: useChatStore(), answer: useHitlAnswer() }))
}

const memberPermissions: ChatPermissions = {
  isOwner: false, isMember: true, isAdmin: false, status: 'active', role: 'member',
  canJoin: false, canPost: true, canInvokeAgent: true, canApprove: true, canManage: false,
}

test('schedule cards only expose decisions to the channel owner', async (t) => {
  const { chat, answer } = await setupAnswer(t)
  const ordinary = { ...scheduleCard, title: 'Ordinary approval', policy: 'any_member' }
  const legacy = { ...scheduleCard, title: '定时任务修改审批', policy: 'any_member' }
  const suppliedOwner = { ...scheduleCard, ownerUserId: 'member', requesterUserId: 'member' }
  assert.equal(answer.canAnswer(scheduleCard), false, 'unknown permissions do not enable decisions')
  for (const permissions of [memberPermissions, { ...memberPermissions, isAdmin: true }]) {
    chat.permissions['ch-1'] = permissions
    assert.equal(answer.canAnswer(suppliedOwner), false, 'generic approval rights and card fields cannot grant access')
    assert.equal(answer.canAnswer(legacy), false, 'legacy replay cards retain owner-only presentation')
    assert.equal(answer.canAnswer(ordinary), true, 'ordinary approvals keep existing behavior')
  }
  chat.permissions['ch-1'] = { ...memberPermissions, isOwner: true }
  assert.equal(answer.canAnswer(scheduleCard), true)
  chat.permissions['ch-1'] = memberPermissions
  assert.equal(answer.canAnswer(scheduleCard), false, 'ownership comes from the latest channel permissions')
})

test('redacted schedule replay after the owner request preserves the full pending item', () => {
  const hitl = useHitlStore(createPinia())
  hitl.applyEnvelope(ownerRequest)
  hitl.applyEnvelope(scheduleAudit)
  assert.deepEqual(hitl.items, [fullScheduleCard])
})

test('the owner request after redacted schedule replay is the only pending item', () => {
  const hitl = useHitlStore(createPinia())
  hitl.applyEnvelope(scheduleAudit)
  hitl.applyEnvelope(ownerRequest)
  assert.deepEqual(hitl.items, [fullScheduleCard])
})

test('redacted schedule replay preserves the full pending snapshot baseline', () => {
  const hitl = useHitlStore(createPinia())
  // Start from the store state produced by an authorized REST pending snapshot.
  hitl.$patch({ items: [fullScheduleCard], snapshotLoaded: true })
  hitl.applyEnvelope(scheduleAudit)
  assert.deepEqual(hitl.items, [fullScheduleCard])
})

test('schedule channel audit alone does not add global pending items', () => {
  const hitl = useHitlStore(createPinia())
  hitl.applyEnvelope(scheduleAudit)
  assert.equal(hitl.count, 0)
  hitl.applyEnvelope({
    ...scheduleAudit,
    seq: 2,
    payload: { ...scheduleCard, title: '定时任务修改审批', policy: 'any_member' },
  })
  assert.equal(hitl.count, 0, 'older replay without the schedule policy marker is also audit only')
})

test('ordinary sequenced HITL requests still add a global pending item', () => {
  const hitl = useHitlStore(createPinia())
  const ordinary = { ...fullScheduleCard, title: 'Ordinary approval', policy: 'any_member', nodeId: 'test-node' }
  hitl.applyEnvelope({ ...scheduleAudit, payload: ordinary })
  assert.deepEqual(hitl.items, [ordinary])
})

test('a channel hitl.resolved frame clears an owner-targeted schedule item', () => {
  const hitl = useHitlStore(createPinia())
  hitl.applyEnvelope(ownerRequest)
  assert.deepEqual(hitl.items, [fullScheduleCard])
  hitl.applyEnvelope({
    ...scheduleAudit,
    seq: 2,
    type: 'hitl.resolved',
    payload: {
      id: scheduleCard.id, kind: scheduleCard.kind, channelId: scheduleCard.channelId, agentId: scheduleCard.agentId, outcome: 'answered',
    },
  })
  assert.equal(hitl.count, 0)
  hitl.applyEnvelope(ownerRequest)
  assert.equal(hitl.count, 0, 'a replay of a resolved request must not re-open the dialog')
  const next = { ...fullScheduleCard, createdAt: '2026-12-13T00:00:00Z' }
  hitl.applyEnvelope({ ...ownerRequest, payload: next })
  assert.deepEqual(hitl.items, [next], 'a new request reusing the id remains actionable')
})

test('header and dialog answers stay blocked until the connection, request and session agree', async () => {
  const pinia = createPinia()
  const hitl = useHitlStore(pinia)
  const ws = useWsConnectionStore(pinia)
  const item = { ...fullScheduleCard, platformSessionId: 'cs-current' }
  hitl.applyEnvelope({ ...ownerRequest, payload: item })
  ws.state = 'open'
  assert.equal(hitl.synchronized(item), false)
  hitl.snapshotLoaded = true
  assert.equal(hitl.synchronized(item), true)
  ws.sessionSync = { channelId: item.channelId, sessionId: 'cs-current', status: 'failed' }
  assert.equal(hitl.synchronized(item), false)
  ws.sessionSync.sessionId = 'cs-other'
  assert.equal(hitl.synchronized(item), true)
  ws.state = 'closed'
  assert.equal((await hitl.answer(item, { confirmed: true })).ok, false)
  assert.equal(hitl.answering, null)
  hitl.invalidate()
  ws.state = 'open'
  assert.equal(hitl.synchronized(item), false)
  assert.equal(hitl.count, 1)
})

const root = dirname(dirname(fileURLToPath(import.meta.url)))
const read = (path: string): string => readFileSync(join(root, path), 'utf8')

test('all harness HITL kinds share one modal entry', () => {
  const dialog = read('app/components/workshop/session-chat/SessionHitlDialog.vue')
  for (const kind of [
    'omp-dialog',
    'dcw-approval',
    'codex-approval',
    'opencode-permission',
    'dsh-permission',
    'claude-permission',
    'qwen-permission',
    'hermes-permission',
  ]) {
    assert.match(
      read('app/composables/workshop/useHitlAnswer.ts'),
      new RegExp(`'${kind}'`),
      `HITL kind ${kind} must stay in the shared answer whitelist`,
    )
  }
  assert.match(dialog, /hitlKindLabel\(current\.kind\)/)
  assert.match(dialog, /HITL_KINDS\.includes\(item\.kind\)/)
})

test('session timeline HITL cards open the modal instead of answering inline', () => {
  const thread = read('app/components/workshop/session-chat/SessionThread.vue')
  assert.match(thread, /emit\('openHitl', item\)/)
  assert.doesNotMatch(thread, /answerHitl/)
  assert.doesNotMatch(thread, /submitApproval/)
  assert.match(thread, /isHitlQuestion/)
  assert.match(thread, /item\.questions/)

  const view = read('app/components/workshop/session-chat/SessionChatView.vue')
  assert.match(view, /SessionHitlDialog/)
  assert.match(view, /hitlDialogRef\.value\?\.open/)
  assert.match(view, /:items="sc\.sessionHitl\.value"/)
  assert.match(view, /onOpenHitlRuntime/)
  assert.match(view, /loadPermissions/)
})

test('the session timeline offers its action only on actionable cards', () => {
  const thread = read('app/components/workshop/session-chat/SessionThread.vue')
  assert.match(thread, /v-if="canOpenHitl\(item\)"[^>]*class="st-hitl-actions"/)
  assert.match(thread, /v-else[^>]*class="st-hitl-wait"[^>]*>\s*\{\{ t\('chat\.approvalOwnerOnly'\) \}\}/)
})

test('modal covers approval, native enum, questions, free text and cancellation', () => {
  const dialog = read('app/components/workshop/session-chat/SessionHitlDialog.vue')
  assert.match(dialog, /isQuestionCurrent/)
  assert.match(dialog, /isNativeOptionApproval/)
  assert.match(dialog, /questionsOf/)
  assert.match(dialog, /chooseOption/)
  assert.match(dialog, /qFree\[slotFor\(question\)\]/)
  assert.match(dialog, /submitQuestion/)
  assert.match(dialog, /submitNativeOption/)
  assert.match(dialog, /submitApproval/)
  assert.match(dialog, /submitCancel/)
  assert.match(dialog, /canAnswer/)
  assert.match(dialog, /permsKnown/)
  assert.match(dialog, /expiresAt/)
  assert.match(dialog, /expired/)
  assert.match(dialog, /dismissed/)
  assert.match(dialog, /pendingMore/)
  assert.match(dialog, /openRuntime/)
  assert.match(dialog, /nativeLabel/)
})

test('HITL answer composable surfaces submit success so the queue can advance', () => {
  const answer = read('app/composables/workshop/useHitlAnswer.ts')
  assert.match(answer, /Promise<boolean>/)
  assert.match(answer, /return true/)
  assert.match(answer, /return false/)
  assert.match(answer, /submitQuestion = async[\s\S]*return await answer/)
  assert.match(answer, /submitNativeOption = async[\s\S]*return await answer/)
  assert.match(answer, /submitCancel = async[\s\S]*return await answer/)
})

test('HITL snapshot works with cookie session (no bearer token)', () => {
  const store = read('app/stores/workshop/hitl.ts')
  assert.doesNotMatch(store, /const token = useUserStore\(\)\.token\s*\n\s*if \(!token\) return/)
  assert.match(store, /headers: token \? \{ authorization: `Bearer \$\{token\}` \} : \{\}/)
})

test('structured recipe approvals require and send a package choice', () => {
  const dialog = read('app/components/workshop/session-chat/SessionHitlDialog.vue')
  assert.match(dialog, /structuredApproval/)
  assert.match(dialog, /recipe-propose\|optimizer-recipe/)
  assert.match(dialog, /approvalChoices/)
  assert.match(dialog, /selectedChoice/)
  assert.match(dialog, /agent-tools\/approvals/)
  assert.match(dialog, /submitApproval\(item, confirmed, choice, comment\)/)
  assert.match(dialog, /selectedChoice\.value !== undefined/)
  assert.match(dialog, /v-model="comments\[keyOf\(current\)\]"/)
  assert.match(dialog, /choiceReady/)

  const answer = read('app/composables/workshop/useHitlAnswer.ts')
  assert.match(answer, /submitApproval = async[^\n]*choice\?: number, comment\?: string/)
  assert.match(answer, /answer\(item, \{ confirmed, choice, comment \}\)/)

  const store = read('app/stores/workshop/hitl.ts')
  assert.match(store, /choice\?: number/)
})
