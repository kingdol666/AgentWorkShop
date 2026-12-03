<script setup lang="ts">
/**
 * 会话 composer（ChatGPT 式浮动输入卡）：
 *  - 消息：Enter 发送；无 @ 是人类闲聊，@Agent 才触发执行；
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

const mode = ref<'message' | 'task'>('message')
const text = ref('')
/** 用户在 @ 补全里选中的 Agent id（不是只把名字插进正文，避免同名/改名歧义）。 */
const targetAgentId = ref('')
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
  if (props.closed) return '会话已关闭'
  if (props.canJoin) return '加入会话后即可发言'
  if (!props.canPost) return '你没有该会话的发言权限'
  return mode.value === 'task'
    ? '首行 = 任务标题，其余 = 任务描述；@Agent 指定执行者，缺省 Leader（Ctrl/⌘+Enter 下发）'
    : '默认发给 Leader；@Agent 只发即时消息；/task 开头则下发任务（Enter 发送）'
})
const hint = computed(() => {
  if (props.closed) return '只读历史：会话已关闭，新建会话后继续'
  if (props.canJoin) return '公开会话：加入后可查看完整上下文并发言'
  if (!props.canPost) return '仅会话成员可发言'
  return mode.value === 'task'
    ? '任务落在当前会话；任务模式/@task 才会创建任务，普通消息不进任务引擎'
    : '无 @ = 发给 Leader；@人类 = 人类群聊；普通消息不会创建任务'
})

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
  targetAgentId.value = candidate.kind === 'agent' ? candidate.key.slice(2) : ''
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
  emit('send', {
    kind,
    text: value,
    ...(targetAgentId.value ? { targetAgentId: targetAgentId.value } : {}),
  })
}

function setMode(next: 'message' | 'task'): void {
  mode.value = next
  nextTick(() => ta.value?.focus())
}

function clear(): void {
  text.value = ''
  targetAgentId.value = ''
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
      <div class="sc-top">
        <div
          class="sc-seg"
          role="group"
          aria-label="发送类型"
        >
          <button
            type="button"
            :class="{ on: mode === 'message' }"
            :aria-pressed="mode === 'message'"
            @click="setMode('message')"
          >
            消息
          </button>
          <button
            type="button"
            :class="{ on: mode === 'task' }"
            :aria-pressed="mode === 'task'"
            @click="setMode('task')"
          >
            任务
          </button>
        </div>
        <span class="sc-mode-hint">{{ mode === 'task' ? '首行 = 标题 · 缺省 Leader' : '无 @ = Leader · /task = 任务' }}</span>
        <span class="sc-spacer" />
        <button
          v-if="canJoin"
          type="button"
          class="sc-join"
          @click="emit('join')"
        >
          <span class="i-tabler-user-plus" />
          加入会话
        </button>
      </div>

      <div
        v-if="mentionOpen && mentionFiltered.length"
        class="sc-mention"
        role="listbox"
      >
        <button
          v-for="(candidate, index) in mentionFiltered"
          :key="candidate.key"
          type="button"
          class="sc-mention-item"
          :class="{ on: index === mentionHi }"
          @mousedown.prevent="pick(candidate)"
          @mouseenter="mentionHi = index"
        >
          <span
            class="sc-mention-avatar"
            :class="candidate.kind"
          >{{ candidate.name.charAt(0) }}</span>
          <span class="sc-mention-name">{{ candidate.name }}</span>
          <span class="sc-mention-kind">{{ candidate.kind === 'agent' ? 'Agent' : '成员' }}</span>
        </button>
      </div>

      <textarea
        ref="ta"
        v-model="text"
        class="sc-input"
        rows="1"
        :placeholder="placeholder"
        :disabled="!canPost || closed"
        :aria-label="placeholder"
        @input="onInput"
        @keydown="onKeydown"
        @blur="mentionOpen = false"
      />

      <div class="sc-bottom">
        <span class="sc-hint">{{ hint }}</span>
        <span class="sc-spacer" />
        <span class="sc-kbd"><kbd>Enter</kbd> 发送 · <kbd>Shift</kbd>+<kbd>Enter</kbd> 换行</span>
        <button
          type="button"
          class="sc-send"
          :disabled="!canSend"
          :aria-label="mode === 'task' ? '下发任务' : '发送消息'"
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
  padding: 8px var(--ws-gutter) 12px;
  background: linear-gradient(180deg, transparent, var(--chat-canvas) 34%);
}
.sc-card {
  position: relative;
  width: min(820px, 100%);
  padding: 9px 11px 8px;
  margin: 0 auto;
  background: var(--chat-surface);
  border: 1px solid var(--chat-line);
  border-radius: 16px;
  box-shadow: 0 10px 30px color-mix(in srgb, var(--chat-ink) 7%, transparent);
  transition: border-color 0.15s ease, box-shadow 0.15s ease;
}
.sc-card:focus-within {
  border-color: color-mix(in srgb, var(--ws-accent) 45%, var(--chat-line));
  box-shadow: 0 0 0 3px color-mix(in srgb, var(--ws-accent) 10%, transparent), 0 10px 30px color-mix(in srgb, var(--chat-ink) 8%, transparent);
}
.sc-card.is-disabled { box-shadow: none; opacity: 0.92; }
.sc-top {
  display: flex;
  gap: 8px;
  align-items: center;
  padding: 1px 2px 6px;
}
.sc-seg {
  display: inline-flex;
  padding: 2px;
  background: color-mix(in srgb, var(--chat-ink) 4%, transparent);
  border-radius: 8px;
}
.sc-seg button {
  padding: 3px 10px;
  font-size: 11.5px;
  color: var(--chat-ink-soft);
  cursor: pointer;
  background: transparent;
  border: 0;
  border-radius: 6px;
}
.sc-seg button.on {
  color: var(--chat-ink);
  background: var(--chat-surface);
  box-shadow: 0 1px 2px color-mix(in srgb, var(--chat-ink) 10%, transparent);
}
.sc-mode-hint {
  font-size: 10.5px;
  color: var(--chat-ink-faint);
}
.sc-spacer { flex: 1 1 auto; }
.sc-join {
  display: inline-flex;
  gap: 5px;
  align-items: center;
  padding: 4px 9px;
  font-size: 11px;
  color: var(--ws-accent);
  cursor: pointer;
  background: color-mix(in srgb, var(--ws-accent) 8%, transparent);
  border: 1px solid color-mix(in srgb, var(--ws-accent) 25%, var(--chat-line));
  border-radius: 7px;
}
.sc-input {
  display: block;
  width: 100%;
  max-height: 180px;
  min-height: 42px;
  padding: 5px 4px 4px;
  overflow-y: auto;
  font-family: var(--font-body);
  font-size: 14px;
  line-height: 1.65;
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
  padding: 4px 2px 0;
}
.sc-hint {
  overflow: hidden;
  font-size: 10.5px;
  color: var(--chat-ink-faint);
  text-overflow: ellipsis;
  white-space: nowrap;
}
.sc-kbd {
  flex: 0 0 auto;
  font-size: 9.5px;
  color: var(--chat-ink-faint);
}
.sc-kbd kbd {
  padding: 0 4px;
  font-family: var(--font-mono);
  font-size: 8.5px;
  background: var(--chat-canvas);
  border: 1px solid var(--chat-line);
  border-radius: 4px;
}
.sc-send {
  display: grid;
  place-items: center;
  width: 32px;
  height: 32px;
  color: var(--chat-canvas);
  cursor: pointer;
  background: var(--ws-accent);
  border: 0;
  border-radius: 9px;
  transition: transform 0.12s ease, opacity 0.12s ease;
}
.sc-send:hover:not(:disabled) { transform: translateY(-1px); }
.sc-send:active:not(:disabled) { transform: translateY(0); }
.sc-send:disabled { cursor: default; opacity: 0.35; }
.sc-mention {
  position: absolute;
  bottom: calc(100% + 6px);
  left: 12px;
  z-index: 5;
  width: min(320px, 100%);
  padding: 5px;
  background: var(--chat-surface);
  border: 1px solid var(--chat-line);
  border-radius: 10px;
  box-shadow: 0 10px 30px color-mix(in srgb, var(--chat-ink) 12%, transparent);
}
.sc-mention-item {
  display: flex;
  gap: 8px;
  align-items: center;
  width: 100%;
  padding: 5px 7px;
  font-size: 12px;
  color: var(--chat-ink);
  text-align: left;
  cursor: pointer;
  background: transparent;
  border: 0;
  border-radius: 6px;
}
.sc-mention-item.on { background: color-mix(in srgb, var(--ws-accent) 9%, transparent); }
.sc-mention-avatar {
  display: grid;
  place-items: center;
  width: 20px;
  height: 20px;
  font-size: 9px;
  font-weight: 700;
  color: var(--chat-surface);
  background: var(--chat-ink-faint);
  border-radius: 50%;
}
.sc-mention-avatar.agent { background: var(--ws-accent); }
.sc-mention-name { flex: 1 1 auto; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.sc-mention-kind { font-family: var(--font-mono); font-size: 9px; color: var(--chat-ink-faint); }
.spin { animation: spin 1s linear infinite; }
@keyframes spin { to { transform: rotate(360deg); } }
@media (max-width: 760px) {
  .sc-wrap { padding: 6px 10px calc(8px + env(safe-area-inset-bottom)); }
  .sc-kbd { display: none; }
  .sc-input { font-size: 16px; }
}
@media (prefers-reduced-motion: reduce) {
  .sc-send { transition: none; }
}
</style>
