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
import { test } from 'node:test'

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
  assert.match(dialog, /recipe-propose:/)
  assert.match(dialog, /approvalChoices/)
  assert.match(dialog, /selectedChoice/)
  assert.match(dialog, /agent-tools\/approvals/)
  assert.match(dialog, /submitApproval\(item, confirmed, choice\)/)
  assert.match(dialog, /choiceReady/)

  const answer = read('app/composables/workshop/useHitlAnswer.ts')
  assert.match(answer, /submitApproval = async[\s\S]*choice\?: number/)
  assert.match(answer, /\.\.\.\(Number\.isInteger\(choice\) \? \{ choice \} : \{\}\)/)

  const store = read('app/stores/workshop/hitl.ts')
  assert.match(store, /choice\?: number/)
})

test('session live block yields to task terminal even without a final a2a message', () => {
  const chat = read('app/composables/workshop/useSessionChat.ts')
  assert.match(chat, /settledAgents/)
  assert.match(chat, /markSettled\(agentId\)/)
  assert.match(chat, /isSettled\(env\.agentId\)/)
  assert.match(chat, /env\.type === 'task\.status'[\s\S]*clearLive\(agentId\)/)
})
