<script setup lang="ts">
/**
 * 会话时间线（ChatGPT/Claude 式阅读节奏）：
 *  - 人类消息：自己右对齐品牌色浅泡；其他成员左对齐中性泡；
 *  - Agent：左对齐、身份色头像、正文按聊天阅读宽度（不套气泡）；
 *  - 任务派发/结果：独立卡片 + 任务引用 chip；
 *  - 系统行：居中细线提示；
 *  - 实时执行：agent.delta/tool blocks 聚合为「执行中」区（BlockClusterer），
 *    最终消息/任务结果到达后由数据层清掉，避免重复；
 *  - HITL：摘要卡（提问/审批）+ 统一弹窗入口；所有裁决收敛到弹窗，避免原生枚举被截断。
 */
import { computed, nextTick, onMounted, ref, watch } from 'vue'
import { message as toast } from 'ant-design-vue'
import EventBlock from '@/app/components/workshop/EventBlock.vue'
import { agentHueColor, mdLiteMentions, type EventBlock as EventBlockModel, type MentionMember } from '@/app/composables/workshop/useEventBlocks'
import type { ChannelMessageDto, ChannelSessionSummaryDto, SessionAgentMemberDto, SessionHumanMemberDto } from '@/app/composables/workshop/useWorkshopApi'
import type { AepHitlItem } from '#shared/workshop-protocol'
import type { LiveAgentView } from '@/app/composables/workshop/useSessionChat'
import { humanSenderOf, kindOf, metaString, taskIdOf, textOf, type SessionMessageKind } from './session-message'

const props = defineProps<{
  messages: ChannelMessageDto[]
  live: EventBlockModel[]
  liveAgents: LiveAgentView[]
  hitlItems: AepHitlItem[]
  agents: SessionAgentMemberDto[]
  humans: SessionHumanMemberDto[]
  session: ChannelSessionSummaryDto | null
  currentUserId: string
  loading: boolean
  loadingOlder: boolean
  hasMore: boolean
}>()

const emit = defineEmits<{
  (e: 'loadOlder'): void
  (e: 'openTask', taskId: string): void
  (e: 'openHitl', item: AepHitlItem): void
}>()

const scroller = ref<HTMLElement | null>(null)
const stick = ref(true)

const agentById = computed(() => new Map(props.agents.map(agent => [agent.agentId, agent])))
const humanById = computed(() => new Map(props.humans.map(human => [human.userId, human])))
const mentionMembers = computed<MentionMember[]>(() => props.agents.map(agent => ({ agentId: agent.agentId, name: agent.name })))

function agentName(agentId: string | null | undefined): string {
  if (!agentId) return 'Agent'
  const raw = agentById.value.get(agentId)?.name ?? agentId.slice(0, 8)
  // 展示层去掉内部会话克隆后缀（·session·N），寻址/提及仍用完整 clone 名
  return raw.replace(/·session·\d+$/, '')
}

function senderName(m: ChannelMessageDto): string {
  if (m.fromAgentId) return agentName(m.fromAgentId)
  const uid = metaString(m, 'x-aw-from-user-id')
  if (uid && humanById.value.get(uid)?.name) return humanById.value.get(uid)!.name
  return humanSenderOf(m)
}

function senderInitial(m: ChannelMessageDto): string {
  if (m.fromAgentId) return agentName(m.fromAgentId).charAt(0).toUpperCase()
  return senderName(m).charAt(0).toUpperCase() || '人'
}

function mine(m: ChannelMessageDto): boolean {
  return !!props.currentUserId && metaString(m, 'x-aw-from-user-id') === props.currentUserId
}

function kind(m: ChannelMessageDto): SessionMessageKind {
  return kindOf(m)
}

function html(m: ChannelMessageDto): string {
  return mdLiteMentions(textOf(m), mentionMembers.value)
}

function timeOf(m: ChannelMessageDto): string {
  const d = new Date(m.createdAt)
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })
}

function compact(index: number): boolean {
  if (index <= 0) return false
  const prev = props.messages[index - 1]
  const cur = props.messages[index]
  if (!prev || !cur) return false
  if (cur.fromAgentId !== prev.fromAgentId) return false
  if (kind(cur) !== kind(prev)) return false
  if (kind(cur) === 'task-assign' || kind(cur) === 'task-result' || kind(cur) === 'task-system' || kind(cur) === 'system') return false
  const delta = new Date(cur.createdAt).getTime() - new Date(prev.createdAt).getTime()
  return Number.isFinite(delta) && delta >= 0 && delta < 5 * 60 * 1000
}

function isHitlQuestion(item: AepHitlItem): boolean {
  if (item.requestType === 'question') return true
  if (item.questions && item.questions.length > 0) return true
  return item.method === 'input' || item.method === 'select' || item.method === 'editor'
}

function hitlAgentName(item: AepHitlItem): string {
  return (item.agentName || 'Agent').replace(/·session·\d+$/, '')
}

async function copy(m: ChannelMessageDto): Promise<void> {
  try {
    await navigator.clipboard.writeText(textOf(m))
    toast.success('已复制')
  }
  catch {
    toast.error('复制失败')
  }
}

function nearBottom(): boolean {
  const el = scroller.value
  if (!el) return true
  return el.scrollHeight - el.scrollTop - el.clientHeight < 160
}

function toBottom(smooth = false): void {
  const el = scroller.value
  if (!el) return
  el.scrollTo({ top: el.scrollHeight, behavior: smooth ? 'smooth' : 'auto' })
}

function onScroll(): void {
  stick.value = nearBottom()
}

watch(() => [props.messages.length, props.live.length, props.hitlItems.length, props.live.map(b => b.lastAt).join('|')], async () => {
  if (!stick.value) return
  await nextTick()
  toBottom()
})

onMounted(async () => {
  await nextTick()
  toBottom()
})

defineExpose({ toBottom })
</script>

<template>
  <div
    ref="scroller"
    class="st-scroll"
    role="log"
    aria-live="polite"
    @scroll.passive="onScroll"
  >
    <div class="st-thread">
      <div
        v-if="loading"
        class="st-skeleton"
        aria-label="加载会话"
      >
        <div class="sk-row">
          <span class="sk-avatar" /><span class="sk-lines"><i /><i class="short" /></span>
        </div>
        <div class="sk-row is-agent">
          <span class="sk-avatar" /><span class="sk-lines"><i /><i /><i class="short" /></span>
        </div>
      </div>

      <div
        v-else-if="messages.length === 0 && live.length === 0"
        class="st-empty"
      >
        <span class="i-tabler-message-chatbot st-empty-icon" />
        <p class="st-empty-title">
          会话已就绪
        </p>
        <p class="st-empty-sub">
          发一条消息开始协作；无 @ 默认发给 Leader 并触发执行；@人类成员 进入人类群聊。
        </p>
      </div>

      <button
        v-if="hasMore && !loading"
        type="button"
        class="st-older"
        :disabled="loadingOlder"
        @click="emit('loadOlder')"
      >
        <span :class="loadingOlder ? 'i-tabler-loader-2 spin' : 'i-tabler-chevrons-up'" />
        {{ loadingOlder ? '加载中…' : '加载更早的消息' }}
      </button>

      <template
        v-for="(m, index) in messages"
        :key="m.id"
      >
        <div
          v-if="kind(m) === 'system' || kind(m) === 'task-system'"
          class="st-system"
        >
          <span class="st-system-line" />
          <span class="st-system-text">{{ textOf(m) }}</span>
          <span class="st-system-line" />
        </div>

        <article
          v-else-if="kind(m) === 'task-result'"
          class="st-task-card is-result"
        >
          <div class="st-task-card-head">
            <span class="i-tabler-circle-check st-task-icon" />
            <span>任务结果</span>
            <button
              v-if="taskIdOf(m)"
              type="button"
              class="st-task-ref"
              @click="emit('openTask', taskIdOf(m))"
            >
              任务 {{ taskIdOf(m).slice(0, 8) }}
            </button>
            <span class="st-task-time">{{ timeOf(m) }}</span>
          </div>
          <!-- eslint-disable vue/no-v-html -- mdLiteMentions escapes first -->
          <div
            class="st-task-body"
            v-html="html(m)"
          />
          <!-- eslint-enable vue/no-v-html -->
        </article>

        <article
          v-else-if="kind(m) === 'task-assign'"
          class="st-task-card is-assign"
        >
          <div class="st-task-card-head">
            <span class="i-tabler-route st-task-icon" />
            <span>任务派发 · {{ senderName(m) }}</span>
            <button
              v-if="taskIdOf(m)"
              type="button"
              class="st-task-ref"
              @click="emit('openTask', taskIdOf(m))"
            >
              任务 {{ taskIdOf(m).slice(0, 8) }}
            </button>
            <span class="st-task-time">{{ timeOf(m) }}</span>
          </div>
          <!-- eslint-disable vue/no-v-html -- mdLiteMentions escapes first -->
          <div
            class="st-task-body"
            v-html="html(m)"
          />
          <!-- eslint-enable vue/no-v-html -->
        </article>

        <article
          v-else
          class="st-turn"
          :class="{
            'is-mine': mine(m),
            'is-agent': !!m.fromAgentId,
            'compact': compact(index),
          }"
        >
          <div
            class="st-avatar"
            :class="{ 'is-agent': !!m.fromAgentId }"
            :style="m.fromAgentId ? { background: agentHueColor(m.fromAgentId) } : undefined"
            :aria-hidden="compact(index)"
          >
            <span v-if="!compact(index)">{{ senderInitial(m) }}</span>
          </div>
          <div class="st-turn-main">
            <div
              v-if="!compact(index)"
              class="st-turn-head"
            >
              <span class="st-name">{{ senderName(m) }}</span>
              <span
                v-if="m.fromAgentId"
                class="st-role"
              >Agent</span>
              <span
                v-else-if="mine(m)"
                class="st-role is-me"
              >你</span>
              <span class="st-time">{{ timeOf(m) }}</span>
              <span class="st-head-spacer" />
              <button
                type="button"
                class="st-copy"
                title="复制"
                @click="copy(m)"
              >
                <span class="i-tabler-copy" />
              </button>
            </div>
            <div
              class="st-bubble"
              :class="{
                'is-human': !m.fromAgentId,
                'is-agent': !!m.fromAgentId,
                'is-mine': mine(m),
                'is-reply': kind(m) === 'agent-reply',
              }"
            >
              <!-- eslint-disable vue/no-v-html -- mdLiteMentions escapes first -->
              <div
                class="st-text"
                v-html="html(m)"
              />
              <!-- eslint-enable vue/no-v-html -->
              <span
                v-if="metaString(m, 'x-aw-require-reply') === 'true' && m.state === 'pending'"
                class="st-pending"
              >待回复</span>
            </div>
          </div>
        </article>
      </template>

      <!-- 实时执行过程（流式文本/工具块/状态） -->
      <section
        v-if="live.length || liveAgents.length"
        class="st-live"
      >
        <div class="st-live-head">
          <span class="st-live-dot" />
          <span class="st-live-agent">{{ liveAgents.map(a => a.name).join('、') || 'Agent' }}</span>
          <span class="st-live-label">正在执行</span>
        </div>
        <EventBlock
          v-for="block in live"
          :key="block.id"
          :block="block"
        />
        <div
          v-if="live.length === 0"
          class="st-typing"
          aria-label="Agent 正在输入"
        >
          <span /><span /><span />
        </div>
      </section>

      <!-- HITL：摘要卡；统一弹窗处理（原生枚举/多问题不在此截断） -->
      <section
        v-for="item in hitlItems"
        :key="`${item.kind}:${item.id}`"
        class="st-hitl"
        :class="{ 'is-question': isHitlQuestion(item) }"
      >
        <div class="st-hitl-head">
          <span class="i-tabler-shield-exclamation st-hitl-icon" />
          <span class="st-hitl-title">{{ item.title || (isHitlQuestion(item) ? '等待回答' : '等待审批') }}</span>
          <span class="st-hitl-badge">{{ isHitlQuestion(item) ? '提问' : '审批' }}</span>
          <span class="st-hitl-agent">{{ hitlAgentName(item) }}</span>
        </div>
        <p
          v-if="item.detail || item.message"
          class="st-hitl-detail"
        >
          {{ item.detail || item.message }}
        </p>
        <div class="st-hitl-actions">
          <span class="st-hitl-wait">需要你处理</span>
          <button
            type="button"
            class="st-btn is-primary"
            @click="emit('openHitl', item)"
          >
            处理
          </button>
        </div>
      </section>

      <div class="st-bottom-anchor" />
    </div>
  </div>
</template>

<style scoped>
.st-scroll {
  flex: 1 1 auto;
  min-height: 0;
  overflow-y: auto;
  scroll-behavior: smooth;
  background: var(--chat-canvas);
}
.st-thread {
  width: min(784px, calc(100% - 2 * var(--ws-gutter)));
  padding: 26px 0 26px;
  margin: 0 auto;
}
.st-empty {
  padding: 54px 12px 36px;
  text-align: center;
}
.st-empty-icon { font-size: 24px; color: var(--chat-ink-faint); }
.st-empty-title {
  margin: 12px 0 4px;
  font-size: 14px;
  font-weight: 600;
  color: var(--chat-ink);
}
.st-empty-sub {
  max-width: 360px;
  margin: 0 auto;
  font-size: 12.5px;
  line-height: 1.65;
  color: var(--chat-ink-faint);
}
.st-older {
  display: flex;
  gap: 6px;
  align-items: center;
  padding: 5px 12px;
  margin: 0 auto 20px;
  font-size: 11.5px;
  color: var(--chat-ink-soft);
  cursor: pointer;
  background: var(--chat-surface);
  border: 1px solid var(--chat-line);
  border-radius: 999px;
}
.st-older:hover { border-color: var(--chat-line-strong); color: var(--chat-ink); }

/* skeleton */
.st-skeleton { display: flex; flex-direction: column; gap: 24px; }
.sk-row { display: flex; gap: 12px; }
.sk-avatar { flex: 0 0 auto; width: 28px; height: 28px; border-radius: 50%; background: color-mix(in srgb, var(--chat-ink) 8%, transparent); }
.sk-lines { flex: 1 1 auto; display: flex; flex-direction: column; gap: 9px; max-width: 520px; }
.sk-lines i { height: 11px; border-radius: 6px; background: color-mix(in srgb, var(--chat-ink) 7%, transparent); }
.sk-lines i.short { width: 55%; }

/* turn */
.st-turn {
  display: grid;
  grid-template-columns: 28px minmax(0, 1fr);
  column-gap: 14px;
  padding: 10px 0;
}
.st-turn.compact { padding-top: 2px; }
.st-avatar {
  display: grid;
  place-items: center;
  width: 28px;
  height: 28px;
  margin-top: 1px;
  font-size: 11px;
  font-weight: 650;
  color: var(--chat-surface);
  background: color-mix(in srgb, var(--chat-ink) 52%, var(--chat-surface));
  border-radius: 50%;
  user-select: none;
}
.st-avatar.is-agent { color: #fff; }
.st-turn.compact .st-avatar { visibility: hidden; }
.st-turn-main { min-width: 0; }
.st-turn-head {
  display: flex;
  gap: 8px;
  align-items: baseline;
  min-height: 20px;
  margin-bottom: 2px;
}
.st-name { font-size: 13px; font-weight: 600; color: var(--chat-ink); }
.st-role {
  font-size: 11px;
  font-weight: 400;
  color: var(--chat-ink-faint);
}
.st-role.is-me { color: var(--chat-ink-faint); }
.st-time {
  font-size: 11px;
  font-variant-numeric: tabular-nums;
  color: var(--chat-ink-faint);
  opacity: 0;
  transition: opacity 0.12s ease;
}
.st-turn:hover .st-time { opacity: 1; }
.st-head-spacer { flex: 1 1 auto; }
.st-copy {
  display: grid;
  place-items: center;
  width: 24px;
  height: 24px;
  font-size: 13px;
  color: var(--chat-ink-faint);
  cursor: pointer;
  visibility: hidden;
  background: transparent;
  border: 0;
  border-radius: 6px;
}
.st-turn:hover .st-copy { visibility: visible; }
.st-copy:hover { color: var(--chat-ink); background: var(--hover-tint); }
.st-bubble {
  max-width: 100%;
  font-size: 14.2px;
  line-height: 1.72;
  color: var(--chat-ink);
}
.st-bubble.is-human {
  display: inline-block;
  max-width: min(78%, 620px);
  padding: 10px 14px;
  background: var(--chat-user-bubble);
  border-radius: 16px;
}
.st-turn.is-mine .st-bubble.is-human {
  color: var(--chat-ink);
  border-top-right-radius: 6px;
}
.st-turn.is-mine { direction: rtl; }
.st-turn.is-mine > * { direction: ltr; }
.st-turn.is-mine .st-turn-main { text-align: right; }
.st-turn.is-mine .st-turn-head { justify-content: flex-end; }
.st-turn.is-mine .st-bubble.is-human { text-align: left; }
.st-bubble.is-agent { padding-top: 1px; }
.st-text { overflow-wrap: anywhere; }

/* prose（Agent 正文按阅读宽度排版；与 mdLite 输出标签一一对应） */
.st-text :deep(p) { margin: 0 0 0.7em; }
.st-text :deep(p:last-child) { margin-bottom: 0; }
.st-text :deep(h4),
.st-text :deep(h5) {
  margin: 1.1em 0 0.45em;
  font-size: 14px;
  font-weight: 650;
  line-height: 1.45;
  color: var(--chat-ink);
}
.st-text :deep(h4:first-child),
.st-text :deep(h5:first-child) { margin-top: 0; }
.st-text :deep(ul),
.st-text :deep(ol) { padding-left: 1.35em; margin: 0 0 0.7em; }
.st-text :deep(li) { margin: 0.18em 0; }
.st-text :deep(li::marker) { color: var(--chat-ink-faint); }
.st-text :deep(blockquote) {
  padding: 0.1em 0 0.1em 12px;
  margin: 0.6em 0;
  color: var(--chat-ink-soft);
  border-left: 2px solid var(--chat-line-strong);
}
.st-text :deep(a) {
  color: var(--chat-ink);
  text-decoration: underline;
  text-decoration-color: var(--chat-line-strong);
  text-underline-offset: 2px;
}
.st-text :deep(a:hover) { text-decoration-color: var(--chat-ink-soft); }
.st-text :deep(code) {
  padding: 1px 5px;
  font-family: var(--font-mono);
  font-size: 12.2px;
  background: color-mix(in srgb, var(--chat-ink) 6%, transparent);
  border-radius: 5px;
}
.st-text :deep(.code-block) {
  margin: 0.7em 0;
  overflow: hidden;
  background: var(--chat-surface);
  border: 1px solid var(--chat-line);
  border-radius: 10px;
}
.st-text :deep(.code-head) {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 6px 12px;
  font-size: 11px;
  color: var(--chat-ink-faint);
  border-bottom: 1px solid var(--chat-line);
}
.st-text :deep(.code-head .code-copy) {
  padding: 2px 8px;
  font-size: 11px;
  color: var(--chat-ink-soft);
  cursor: pointer;
  background: transparent;
  border: 1px solid var(--chat-line);
  border-radius: 6px;
}
.st-text :deep(.code-head .code-copy:hover) { color: var(--chat-ink); border-color: var(--chat-line-strong); }
.st-text :deep(pre) {
  padding: 12px 14px;
  margin: 0;
  overflow-x: auto;
  font-family: var(--font-mono);
  font-size: 12.2px;
  line-height: 1.62;
  background: transparent;
  border: 0;
}
.st-text :deep(pre code) { padding: 0; font-size: inherit; background: none; }
.st-text :deep(.mention-pill) {
  padding: 0 4px;
  font-weight: 600;
  color: var(--chat-ink);
  background: var(--chat-surface-raised);
  border-radius: 5px;
}
.st-text :deep(.task-list) { padding-left: 0; list-style: none; }
.st-text :deep(.task-item) { display: flex; gap: 8px; align-items: flex-start; margin: 0.25em 0; }
.st-text :deep(.task-check) {
  display: grid;
  flex: 0 0 auto;
  place-items: center;
  width: 15px;
  height: 15px;
  margin-top: 3px;
  font-size: 10px;
  color: var(--chat-surface);
  border: 1px solid var(--chat-line-strong);
  border-radius: 4px;
}
.st-text :deep(.task-check.on) { background: var(--chat-ink-soft); border-color: var(--chat-ink-soft); }
.st-text :deep(.task-item.done .task-text) { color: var(--chat-ink-faint); text-decoration: line-through; }
.st-text :deep(.gh-alert) {
  padding: 9px 12px;
  margin: 0.6em 0;
  background: var(--chat-surface);
  border: 1px solid var(--chat-line);
  border-left-width: 3px;
  border-radius: 8px;
}
.st-text :deep(.gh-alert .gh-title) { display: flex; gap: 6px; align-items: center; font-size: 12px; font-weight: 650; }
.st-text :deep(.gh-alert p) { margin: 4px 0 0; font-size: 13px; color: var(--chat-ink-soft); }
.st-pending {
  display: inline-block;
  padding: 1px 6px;
  margin-left: 6px;
  font-size: 10px;
  color: var(--tone-warning-dot);
  border: 1px solid color-mix(in srgb, var(--tone-warning-dot) 30%, var(--chat-line));
  border-radius: 999px;
}

/* system */
.st-system {
  display: flex;
  gap: 12px;
  align-items: center;
  padding: 14px 0;
}
.st-system-line { flex: 1 1 auto; height: 1px; background: var(--chat-line); opacity: 0.5; }
.st-system-text {
  flex: 0 0 auto;
  font-size: 11px;
  color: var(--chat-ink-faint);
  text-align: center;
}

/* task cards */
.st-task-card {
  padding: 12px 14px;
  margin: 12px 0;
  background: var(--chat-surface);
  border: 1px solid var(--chat-line);
  border-radius: 12px;
}
.st-task-card.is-result { border-left: 3px solid color-mix(in srgb, var(--tone-success-dot) 55%, var(--chat-line)); }
.st-task-card.is-assign { border-left: 3px solid var(--chat-line-strong); }
.st-task-card-head {
  display: flex;
  gap: 8px;
  align-items: center;
  font-size: 12px;
  font-weight: 500;
  color: var(--chat-ink-soft);
}
.st-task-icon { font-size: 14px; color: var(--chat-ink-faint); }
.st-task-card.is-result .st-task-icon { color: var(--tone-success-dot); }
.st-task-ref {
  padding: 1px 7px;
  font-family: var(--font-mono);
  font-size: 10.5px;
  color: var(--chat-ink-soft);
  cursor: pointer;
  background: var(--chat-canvas);
  border: 1px solid var(--chat-line);
  border-radius: 999px;
}
.st-task-ref:hover { color: var(--chat-ink); border-color: var(--chat-line-strong); }
.st-task-time { margin-left: auto; font-size: 11px; color: var(--chat-ink-faint); }
.st-task-body {
  margin-top: 8px;
  font-size: 13.5px;
  line-height: 1.68;
  color: var(--chat-ink);
  overflow-wrap: anywhere;
}

/* live（执行中：左侧细轨，不套卡片，保持与正文同节奏） */
.st-live {
  padding: 2px 0 2px 14px;
  margin: 14px 0 6px;
  border-left: 2px solid var(--chat-line-strong);
}
.st-live-head {
  display: flex;
  gap: 8px;
  align-items: center;
  margin-bottom: 6px;
  font-size: 12px;
  color: var(--chat-ink-faint);
}
.st-live-dot {
  width: 6px;
  height: 6px;
  background: var(--tone-live-dot);
  border-radius: 50%;
  box-shadow: 0 0 0 3px color-mix(in srgb, var(--tone-live-dot) 16%, transparent);
  animation: st-pulse 1.8s ease-in-out infinite;
}
.st-live-agent { font-weight: 600; color: var(--chat-ink); }
.st-live-label { color: var(--chat-ink-faint); }
.st-live :deep(.event-block) {
  grid-template-columns: minmax(0, 1fr);
  padding-left: 0;
  padding-right: 0;
}
.st-live :deep(.event-block > .agent-avatar),
.st-live :deep(.event-block .block-head) { display: none; }
/* 流式正文与落定正文同排版：去掉内层气泡，避免"卡中卡" */
.st-live :deep(.stream-text) {
  padding: 0;
  margin: 0 0 6px;
  font-size: 14px;
  line-height: 1.72;
  background: transparent;
  border: 0;
  border-radius: 0;
  box-shadow: none;
}
.st-live :deep(.stream-text:hover) { border: 0; }
.st-live :deep(.prose :is(h3, h4, h5)) { margin: 10px 0 4px; font-size: 14px; }
.st-live :deep(.cursor) { color: var(--chat-ink-soft); }
@keyframes st-pulse {
  0%, 100% { opacity: 1; }
  50% { opacity: 0.4; }
}
.st-typing { display: flex; gap: 4px; padding: 4px 2px 6px; }
.st-typing span {
  width: 5px;
  height: 5px;
  background: var(--chat-ink-faint);
  border-radius: 50%;
  animation: st-bounce 1.2s infinite;
}
.st-typing span:nth-child(2) { animation-delay: 0.15s; }
.st-typing span:nth-child(3) { animation-delay: 0.3s; }
@keyframes st-bounce {
  0%, 60%, 100% { transform: translateY(0); opacity: 0.4; }
  30% { transform: translateY(-3px); opacity: 1; }
}

/* HITL（需要人处理：中性卡 + 琥珀左轨） */
.st-hitl {
  padding: 12px 14px;
  margin: 12px 0;
  background: var(--chat-surface);
  border: 1px solid var(--chat-line);
  border-left: 3px solid color-mix(in srgb, var(--tone-warning-dot) 60%, var(--chat-line));
  border-radius: 12px;
}
.st-hitl.is-question { border-left-color: color-mix(in srgb, var(--tone-info-dot) 60%, var(--chat-line)); }
.st-hitl-head { display: flex; gap: 8px; align-items: center; font-size: 12.5px; font-weight: 600; color: var(--chat-ink); }
.st-hitl-icon { font-size: 14px; color: var(--tone-warning-dot); }
.st-hitl.is-question .st-hitl-icon { color: var(--tone-info-dot); }
.st-hitl-badge {
  padding: 0 6px;
  font-size: 10px;
  font-weight: 500;
  color: var(--chat-ink-faint);
  border: 1px solid var(--chat-line);
  border-radius: 999px;
}
.st-hitl-agent { margin-left: auto; font-size: 11px; font-weight: 400; color: var(--chat-ink-faint); }
.st-hitl-detail { margin: 6px 0 10px; font-size: 12.5px; line-height: 1.65; color: var(--chat-ink-soft); white-space: pre-wrap; }
.st-hitl-actions { display: flex; gap: 8px; align-items: center; justify-content: flex-end; }
.st-hitl-wait { margin-right: auto; font-size: 11px; color: var(--chat-ink-faint); }
.st-btn {
  height: 28px;
  padding: 0 12px;
  font-size: 12px;
  font-weight: 500;
  color: var(--chat-ink-soft);
  cursor: pointer;
  background: var(--chat-surface);
  border: 1px solid var(--chat-line);
  border-radius: 8px;
}
.st-btn:hover { color: var(--chat-ink); border-color: var(--chat-line-strong); }
.st-btn.is-primary {
  color: var(--chat-surface);
  background: var(--chat-accent);
  border-color: var(--chat-accent);
}
.st-btn.is-primary:hover { background: var(--chat-accent-strong); border-color: var(--chat-accent-strong); }
.st-btn.is-danger { color: var(--tone-danger-dot); border-color: color-mix(in srgb, var(--tone-danger-dot) 30%, var(--chat-line)); }
.st-btn:disabled { opacity: 0.5; cursor: default; }
.st-bottom-anchor { height: 8px; }
.spin { animation: spin 1s linear infinite; }
@keyframes spin { to { transform: rotate(360deg); } }

@media (max-width: 760px) {
  .st-thread { width: calc(100% - 24px); padding-top: 16px; }
  .st-turn { grid-template-columns: 26px minmax(0, 1fr); column-gap: 10px; }
  .st-avatar { width: 26px; height: 26px; font-size: 10.5px; }
  .st-turn.is-mine { direction: ltr; text-align: right; }
  .st-turn.is-mine .st-avatar { display: none; }
  .st-turn.is-mine { grid-template-columns: minmax(0, 1fr); }
  .st-bubble.is-human { max-width: 88%; }
  .st-bubble { font-size: 14px; }
}
@media (prefers-reduced-motion: reduce) {
  .st-live-dot, .st-typing span { animation: none; }
  .st-scroll { scroll-behavior: auto; }
  .st-time, .st-copy { transition: none; }
}
</style>
