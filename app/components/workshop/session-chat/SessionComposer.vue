<script setup lang="ts">
/**
 * 会话 composer（ChatGPT 式浮动输入卡）：
 *  - 消息：Enter 发送；无 @ 默认发给 Leader 并触发执行，@ 指定 Agent/人类成员；
 *  - 任务：首行=标题，其余=描述；Ctrl/⌘+Enter 下发；
 *  - @ 自动补全：Agent（会话 clone）+ 人类成员；
 *  - 公开未加入：显示加入 CTA；只读：诚实禁用。
 */
import { computed, nextTick, ref } from 'vue'
import type { SessionAgentMemberDto, SessionHumanMemberDto } from '@/app/composables/workshop/useWorkshopApi'

const props = defineProps<{
  canPost: boolean
  canJoin: boolean
  closed: boolean
  sending: boolean
  taskSending: boolean
  agents: SessionAgentMemberDto[]
  humans: SessionHumanMemberDto[]
}>()

const emit = defineEmits<{
  (e: 'send', payload: { kind: 'message' | 'task', text: string, targetAgentId?: string }): void
  (e: 'join'): void
}>()

const { t } = useI18n()
const mentionListId = useId()
const mode = ref<'message' | 'task'>('message')
const text = ref('')
/** 只在正文仍包含选中的提及时使用 ID，避免编辑后投递给旧收件人。 */
const targetAgent = ref<{ id: string, name: string } | null>(null)
const ta = ref<HTMLTextAreaElement | null>(null)
const mentionOpen = ref(false)
const mentionQuery = ref('')
const mentionHi = ref(0)
let mentionStart = -1

type Candidate = { key: string, name: string, kind: 'agent' | 'human' }
const candidates = computed<Candidate[]>(() => [
  ...props.agents.map(a => ({ key: `a:${a.agentId}`, name: a.name, kind: 'agent' as const })),
  ...props.humans.filter(h => h.status === 'active').map(h => ({ key: `u:${h.userId}`, name: h.name, kind: 'human' as const })),
])
const mentionFiltered = computed(() => {
  const q = mentionQuery.value.trim().toLowerCase()
  const list = q ? candidates.value.filter(c => c.name.toLowerCase().includes(q)) : candidates.value
  return list.slice(0, 8)
})

const busy = computed(() => props.sending || props.taskSending)
const canSend = computed(() => props.canPost && !props.closed && !busy.value && text.value.trim().length > 0)
const placeholder = computed(() => {
  if (props.closed) return t('sessionComposer.closed')
  if (props.canJoin) return t('sessionComposer.joinPrompt')
  if (!props.canPost) return t('sessionComposer.memberOnly')
  return t(mode.value === 'task' ? 'sessionComposer.taskPlaceholder' : 'sessionComposer.messagePlaceholder')
})
const hint = computed(() => t(mode.value === 'task' ? 'sessionComposer.taskHint' : 'sessionComposer.messageHint'))
const activeMentionId = computed(() => mentionOpen.value && mentionFiltered.value[mentionHi.value]
  ? `${mentionListId}-${mentionHi.value}`
  : undefined)

function autoGrow(): void {
  const el = ta.value
  if (!el) return
  el.style.height = 'auto'
  el.style.height = `${Math.min(el.scrollHeight, 180)}px`
}

function detectMention(): void {
  const el = ta.value
  if (!el) return
  const pos = el.selectionStart ?? text.value.length
  const before = text.value.slice(0, pos)
  const at = before.lastIndexOf('@')
  if (at < 0) {
    mentionOpen.value = false
    return
  }
  const token = before.slice(at + 1)
  if (/[\s\n]/.test(token)) {
    mentionOpen.value = false
    return
  }
  mentionStart = at
  mentionQuery.value = token
  mentionHi.value = 0
  mentionOpen.value = candidates.value.length > 0
}

function pick(candidate: Candidate): void {
  if (mentionStart < 0) return
  const el = ta.value
  const pos = el?.selectionStart ?? text.value.length
  const before = text.value.slice(0, mentionStart)
  const after = text.value.slice(pos)
  text.value = `${before}@${candidate.name} ${after}`
  targetAgent.value = candidate.kind === 'agent' ? { id: candidate.key.slice(2), name: candidate.name } : null
  mentionOpen.value = false
  nextTick(() => {
    el?.focus()
    const caret = before.length + candidate.name.length + 2
    el?.setSelectionRange(caret, caret)
    autoGrow()
  })
}

function onInput(): void {
  autoGrow()
  detectMention()
}

function onKeydown(ev: KeyboardEvent): void {
  if (ev.isComposing) return
  if (mentionOpen.value && mentionFiltered.value.length) {
    if (ev.key === 'ArrowDown') {
      ev.preventDefault()
      mentionHi.value = (mentionHi.value + 1) % mentionFiltered.value.length
      return
    }
    if (ev.key === 'ArrowUp') {
      ev.preventDefault()
      mentionHi.value = (mentionHi.value - 1 + mentionFiltered.value.length) % mentionFiltered.value.length
      return
    }
    if (ev.key === 'Enter' || ev.key === 'Tab') {
      ev.preventDefault()
      const candidate = mentionFiltered.value[mentionHi.value]
      if (candidate) pick(candidate)
      return
    }
    if (ev.key === 'Escape') {
      mentionOpen.value = false
      return
    }
  }
  if (ev.key === 'Enter' && (ev.ctrlKey || ev.metaKey)) {
    ev.preventDefault()
    submit()
    return
  }
  if (ev.key === 'Enter' && !ev.shiftKey && mode.value === 'message') {
    ev.preventDefault()
    submit()
  }
}

function submit(): void {
  let value = text.value.trim()
  if (!value || !canSend.value) return
  let kind = mode.value
  // `/task` 是显式任务语法：即使在消息模式也切成任务并剥离前缀。
  if (/^\/task(?:\s|$)/i.test(value)) {
    kind = 'task'
    value = value.replace(/^\/task(?:\s+|$)/i, '').trim()
  }
  if (!value) return
  const target = targetAgent.value
  const mention = target ? `@${target.name}` : ''
  const targetAgentId = target && props.agents.some(agent => agent.agentId === target.id)
    && (` ${value} `).replace(/\s/g, ' ').includes(` ${mention} `)
    ? target.id
    : undefined
  emit('send', { kind, text: value, targetAgentId })
}

function setMode(next: 'message' | 'task'): void {
  mode.value = next
  nextTick(() => ta.value?.focus())
}

function clear(): void {
  text.value = ''
  targetAgent.value = null
  mentionOpen.value = false
  nextTick(() => {
    autoGrow()
    ta.value?.focus()
  })
}

function focus(): void {
  ta.value?.focus()
}

defineExpose({ clear, focus })
</script>

<template>
  <div class="sc-wrap">
    <div
      class="sc-card"
      :class="{ 'is-disabled': !canPost || closed }"
    >
      <Transition name="sc-pop">
        <div
          v-if="activeMentionId"
          :id="mentionListId"
          class="sc-mention"
          role="listbox"
          :aria-label="$t('sessionComposer.recipients')"
        >
          <div
            v-for="(candidate, index) in mentionFiltered"
            :id="`${mentionListId}-${index}`"
            :key="candidate.key"
            class="sc-mention-item"
            role="option"
            :aria-selected="index === mentionHi"
            @mousedown.prevent
            @click="pick(candidate)"
            @mouseenter="mentionHi = index"
          >
            <span
              class="sc-mention-avatar"
              :class="candidate.kind"
              aria-hidden="true"
            >{{ candidate.name.charAt(0) }}</span>
            <span class="sc-mention-name">{{ candidate.name }}</span>
            <span class="sc-mention-kind">{{ candidate.kind === 'agent' ? 'Agent' : $t('sessionComposer.member') }}</span>
          </div>
        </div>
      </Transition>

      <textarea
        ref="ta"
        v-model="text"
        class="sc-input"
        rows="1"
        :maxlength="8000"
        :placeholder="placeholder"
        :disabled="!canPost || closed"
        :aria-label="placeholder"
        aria-autocomplete="list"
        :aria-controls="activeMentionId ? mentionListId : undefined"
        :aria-activedescendant="activeMentionId"
        @input="onInput"
        @keydown="onKeydown"
        @blur="mentionOpen = false"
      />

      <div class="sc-bottom">
        <div
          v-if="canPost && !closed"
          class="sc-seg"
          role="group"
          :aria-label="$t('sessionComposer.sendType')"
        >
          <button
            type="button"
            :aria-pressed="mode === 'message'"
            @click="setMode('message')"
          >
            {{ $t('sessionComposer.message') }}
          </button>
          <button
            type="button"
            :aria-pressed="mode === 'task'"
            @click="setMode('task')"
          >
            {{ $t('sessionComposer.task') }}
          </button>
        </div>
        <span
          v-if="canPost && !closed"
          class="sc-hint"
        >{{ hint }}</span>
        <button
          v-if="canJoin"
          type="button"
          class="sc-join"
          @click="emit('join')"
        >
          <span class="i-tabler-user-plus" />
          {{ $t('sessionComposer.join') }}
        </button>
        <button
          v-else-if="canPost && !closed"
          type="button"
          class="sc-send"
          :disabled="!canSend"
          :aria-busy="busy"
          :aria-label="$t(mode === 'task' ? 'sessionComposer.sendTask' : 'sessionComposer.sendMessage')"
          :title="$t(mode === 'task' ? 'sessionComposer.sendTask' : 'sessionComposer.sendMessage')"
          :aria-keyshortcuts="mode === 'task' ? 'Control+Enter Meta+Enter' : 'Enter'"
          @click="submit"
        >
          <span :class="busy ? 'i-tabler-loader-2 spin' : mode === 'task' ? 'i-tabler-arrow-up-right' : 'i-tabler-arrow-up'" />
        </button>
      </div>
    </div>
  </div>
</template>

<style scoped>
.sc-wrap {
  flex: 0 0 auto;
  padding: 6px var(--ws-gutter, 16px) max(14px, env(safe-area-inset-bottom));
  background: var(--chat-canvas);
}
.sc-card {
  position: relative;
  width: min(var(--chat-column), 100%);
  padding: 11px 12px 9px;
  margin: 0 auto;
  background: var(--chat-surface);
  border: 1px solid var(--chat-line-strong);
  border-radius: 17px;
  box-shadow: var(--ui-control-edge), 0 5px 16px color-mix(in srgb, var(--chat-ink) 6%, transparent);
  transition: border-color var(--transition-fast), box-shadow var(--transition-fast);
}
.sc-card:focus-within {
  border-color: var(--chat-accent);
  box-shadow: 0 0 0 3px var(--chat-accent-soft), var(--ui-control-edge);
}
.sc-card.is-disabled { box-shadow: none; }
.sc-card.is-disabled .sc-bottom:empty { display: none; }
.sc-seg {
  display: inline-flex;
  flex: none;
  gap: 2px;
  align-items: center;
  padding: 2px;
  background: var(--chat-surface-raised);
  border: 1px solid var(--chat-line);
  border-radius: 10px;
}
.sc-seg button {
  height: 28px;
  padding: 0 10px;
  font-size: 13px;
  font-weight: 500;
  color: var(--chat-ink-soft);
  cursor: pointer;
  background: transparent;
  border: 0;
  border-radius: 7px;
  transition: color var(--transition-fast), background-color var(--transition-fast), transform var(--transition-fast);
}
.sc-seg button:hover { color: var(--chat-ink); background: var(--hover-tint); }
.sc-seg button[aria-pressed='true'] {
  color: var(--chat-accent);
  background: var(--chat-surface);
  box-shadow: var(--ui-control-edge);
}
.sc-seg button:active { transform: scale(0.96); }
.sc-join {
  display: inline-flex;
  gap: 6px;
  align-items: center;
  min-height: 34px;
  padding: 0 11px;
  margin-inline-start: auto;
  font-size: 13px;
  font-weight: 600;
  color: var(--chat-surface);
  cursor: pointer;
  background: var(--chat-accent);
  border: 1px solid var(--chat-accent);
  border-radius: 8px;
}
.sc-join:hover { background: var(--chat-accent-strong); }
.sc-input {
  display: block;
  width: 100%;
  max-height: 180px;
  min-height: 48px;
  padding: 4px 4px 2px;
  overflow-y: auto;
  font-family: var(--font-body);
  font-size: 15px;
  line-height: 1.7;
  color: var(--chat-ink);
  resize: none;
  background: transparent;
  border: 0;
}
.sc-input:focus { outline: none; }
.sc-input::placeholder { color: var(--chat-ink-faint); }
.sc-input:disabled { cursor: not-allowed; }
.sc-bottom {
  display: flex;
  gap: 8px;
  align-items: center;
  padding: 4px 0 0;
}
.sc-hint {
  min-width: 0;
  overflow: hidden;
  font-size: 12px;
  color: var(--chat-ink-faint);
  text-overflow: ellipsis;
  white-space: nowrap;
}
.sc-send {
  display: grid;
  flex: 0 0 auto;
  place-items: center;
  width: 36px;
  height: 36px;
  margin-inline-start: auto;
  font-size: 18px;
  color: var(--chat-surface);
  cursor: pointer;
  background: var(--chat-accent);
  border: 0;
  border-radius: 11px;
  transition: transform var(--transition-fast), color var(--transition-fast), background-color var(--transition-fast);
}
.sc-send:hover:not(:disabled) { background: var(--chat-accent-strong); }
.sc-send:active:not(:disabled) { transform: scale(0.94); }
.sc-send:disabled { color: var(--chat-ink-faint); cursor: default; background: var(--chat-surface-raised); }
.sc-mention {
  position: absolute;
  inset-block-end: calc(100% + 8px);
  inset-inline-start: 0;
  z-index: 5;
  width: min(340px, 100%);
  max-height: min(330px, 38dvh);
  padding: 5px;
  overflow-y: auto;
  overscroll-behavior: contain;
  background: var(--chat-material);
  border: 1px solid var(--chat-line-strong);
  border-radius: var(--radius-shell);
  box-shadow: var(--chat-shadow);
  backdrop-filter: var(--ui-material-filter);
}
.sc-mention-item {
  display: flex;
  gap: 8px;
  align-items: center;
  width: 100%;
  min-height: 34px;
  padding: 6px 8px;
  font-size: 13px;
  color: var(--chat-ink);
  cursor: pointer;
  border-radius: var(--radius-control);
}
.sc-mention-item[aria-selected='true'] { color: var(--chat-accent); background: var(--chat-accent-soft); }
.sc-mention-avatar {
  display: grid;
  place-items: center;
  width: 20px;
  height: 20px;
  font-size: 9px;
  font-weight: 650;
  color: var(--chat-surface);
  background: var(--chat-ink-faint);
  border-radius: 50%;
}
.sc-mention-avatar.agent { background: var(--chat-ink-soft); }
.sc-mention-name { flex: 1 1 auto; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.sc-mention-kind { font-size: 12px; color: var(--chat-ink-faint); }
.spin { animation: spin 1s linear infinite; }
@keyframes spin { to { transform: rotate(360deg); } }
@media (max-width: 760px) {
  .sc-wrap { padding: 6px var(--ws-gutter, 12px) calc(8px + env(safe-area-inset-bottom)); }
  .sc-input { font-size: 16px; }
}
@media (pointer: coarse) {
  .sc-send { width: 44px; height: 44px; }
  .sc-seg button, .sc-mention-item, .sc-join { min-height: 44px; }
}
@media (prefers-reduced-motion: no-preference) {
  .sc-pop-enter-active,
  .sc-pop-leave-active { transition: opacity var(--transition-fast), transform var(--transition-fast); }
  .sc-pop-enter-from,
  .sc-pop-leave-to { opacity: 0; transform: translateY(6px); }
}
@media (prefers-reduced-motion: reduce) {
  .sc-card, .sc-send, .sc-seg button { transition: none; }
  .sc-send:active:not(:disabled), .sc-seg button:active { transform: none; }
  .spin { animation: none; }
}
</style>
