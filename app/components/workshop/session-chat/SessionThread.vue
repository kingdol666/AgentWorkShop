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
          发一条消息开始协作；@Agent 才会触发执行，直接发送是人类闲聊。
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
  background:
    radial-gradient(ellipse at 50% 0%, color-mix(in srgb, var(--ws-accent) 5%, transparent), transparent 48%),
    var(--chat-canvas);
}
.st-thread {
  width: min(820px, calc(100% - 2 * var(--ws-gutter)));
  padding: clamp(20px, 3vh, 34px) 0 28px;
  margin: 0 auto;
}
.st-empty {
  padding: 54px 12px 36px;
  text-align: center;
}
.st-empty-icon { font-size: 26px; color: var(--chat-ink-faint); }
.st-empty-title {
  margin: 12px 0 4px;
  font-size: 15px;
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
  margin: 0 auto 18px;
  font-size: 11.5px;
  color: var(--chat-ink-soft);
  cursor: pointer;
  background: var(--chat-surface);
  border: 1px solid var(--chat-line);
  border-radius: 999px;
}
.st-older:hover { border-color: var(--chat-line-strong); }

/* skeleton */
.st-skeleton { display: flex; flex-direction: column; gap: 22px; }
.sk-row { display: flex; gap: 12px; }
.sk-row.is-agent { margin-left: 0; }
.sk-avatar { flex: 0 0 auto; width: 30px; height: 30px; border-radius: 50%; background: color-mix(in srgb, var(--chat-ink) 8%, transparent); }
.sk-lines { flex: 1 1 auto; display: flex; flex-direction: column; gap: 8px; max-width: 520px; }
.sk-lines i { height: 11px; border-radius: 6px; background: color-mix(in srgb, var(--chat-ink) 7%, transparent); }
.sk-lines i.short { width: 55%; }

/* turn */
.st-turn {
  display: grid;
  grid-template-columns: 30px minmax(0, 1fr);
  column-gap: 12px;
  padding: 7px 0;
}
.st-turn.compact { padding-top: 1px; }
.st-avatar {
  display: grid;
  place-items: center;
  width: 30px;
  height: 30px;
  margin-top: 2px;
  font-size: 11.5px;
  font-weight: 700;
  color: var(--chat-surface);
  background: color-mix(in srgb, var(--chat-ink) 45%, var(--chat-surface));
  border-radius: 50%;
  user-select: none;
}
.st-avatar.is-agent { color: #fff; }
.st-turn.compact .st-avatar { visibility: hidden; }
.st-turn-main { min-width: 0; }
.st-turn-head {
  display: flex;
  gap: 7px;
  align-items: center;
  min-height: 18px;
  margin-bottom: 3px;
}
.st-name { font-size: 12.5px; font-weight: 650; color: var(--chat-ink); }
.st-role {
  padding: 0 5px;
  font-family: var(--font-mono);
  font-size: 9px;
  color: var(--chat-ink-faint);
  text-transform: uppercase;
  border: 1px solid var(--chat-line);
  border-radius: 4px;
}
.st-role.is-me { color: var(--ws-accent); border-color: color-mix(in srgb, var(--ws-accent) 35%, var(--chat-line)); }
.st-time { font-family: var(--font-mono); font-size: 9.5px; color: var(--chat-ink-faint); }
.st-head-spacer { flex: 1 1 auto; }
.st-copy {
  display: grid;
  place-items: center;
  width: 22px;
  height: 22px;
  color: var(--chat-ink-faint);
  cursor: pointer;
  visibility: hidden;
  background: transparent;
  border: 0;
  border-radius: 5px;
}
.st-turn:hover .st-copy { visibility: visible; }
.st-copy:hover { color: var(--chat-ink); background: var(--hover-tint); }
.st-bubble {
  max-width: 100%;
  font-size: 13.8px;
  line-height: 1.68;
  color: var(--chat-ink);
}
.st-bubble.is-human {
  display: inline-block;
  max-width: min(640px, 100%);
  padding: 9px 12px;
  background: var(--chat-surface);
  border: 1px solid var(--chat-line);
  border-radius: 12px;
  border-top-left-radius: 4px;
}
.st-turn.is-mine .st-bubble.is-human {
  color: var(--chat-ink);
  background: color-mix(in srgb, var(--ws-accent) 9%, var(--chat-surface));
  border-color: color-mix(in srgb, var(--ws-accent) 25%, var(--chat-line));
  border-top-left-radius: 12px;
  border-top-right-radius: 4px;
}
.st-turn.is-mine { direction: rtl; }
.st-turn.is-mine > * { direction: ltr; }
.st-bubble.is-agent { padding-top: 1px; }
.st-text { overflow-wrap: anywhere; }
.st-text :deep(p) { margin: 0 0 0.6em; }
.st-text :deep(p:last-child) { margin-bottom: 0; }
.st-text :deep(code) {
  padding: 1px 4px;
  font-family: var(--font-mono);
  font-size: 12px;
  background: color-mix(in srgb, var(--chat-ink) 6%, transparent);
  border-radius: 4px;
}
.st-text :deep(pre) {
  padding: 10px 12px;
  margin: 8px 0;
  overflow-x: auto;
  font-family: var(--font-mono);
  font-size: 12px;
  background: color-mix(in srgb, var(--chat-ink) 4%, transparent);
  border: 1px solid var(--chat-line);
  border-radius: 8px;
}
.st-text :deep(.mention-pill) { color: var(--ws-accent); font-weight: 600; }
.st-pending {
  display: inline-block;
  padding: 0 5px;
  margin-left: 6px;
  font-family: var(--font-mono);
  font-size: 9px;
  color: var(--tone-warning-dot);
  border: 1px solid color-mix(in srgb, var(--tone-warning-dot) 35%, var(--chat-line));
  border-radius: 4px;
}

/* system */
.st-system {
  display: flex;
  gap: 10px;
  align-items: center;
  padding: 10px 0;
}
.st-system-line { flex: 1 1 auto; height: 1px; background: var(--chat-line); opacity: 0.6; }
.st-system-text {
  flex: 0 0 auto;
  font-size: 10.5px;
  color: var(--chat-ink-faint);
  text-align: center;
}

/* task cards */
.st-task-card {
  padding: 11px 13px;
  margin: 10px 0;
  background: var(--chat-surface);
  border: 1px solid var(--chat-line);
  border-radius: 12px;
}
.st-task-card.is-result {
  background: color-mix(in srgb, var(--tone-success-dot) 4%, var(--chat-surface));
  border-color: color-mix(in srgb, var(--tone-success-dot) 22%, var(--chat-line));
}
.st-task-card.is-assign {
  background: color-mix(in srgb, var(--ws-accent) 4%, var(--chat-surface));
  border-color: color-mix(in srgb, var(--ws-accent) 18%, var(--chat-line));
}
.st-task-card-head {
  display: flex;
  gap: 7px;
  align-items: center;
  font-size: 11px;
  color: var(--chat-ink-soft);
}
.st-task-icon { color: var(--ws-accent); }
.st-task-card.is-result .st-task-icon { color: var(--tone-success-dot); }
.st-task-ref {
  padding: 1px 6px;
  font-family: var(--font-mono);
  font-size: 9.5px;
  color: var(--chat-ink-soft);
  cursor: pointer;
  background: var(--chat-canvas);
  border: 1px solid var(--chat-line);
  border-radius: 5px;
}
.st-task-ref:hover { color: var(--ws-accent); border-color: var(--ws-focus); }
.st-task-time { margin-left: auto; font-family: var(--font-mono); font-size: 9.5px; color: var(--chat-ink-faint); }
.st-task-body {
  margin-top: 7px;
  font-size: 13px;
  line-height: 1.65;
  color: var(--chat-ink);
  overflow-wrap: anywhere;
}

/* live */
.st-live {
  padding: 10px 12px;
  margin: 10px 0 4px;
  background: color-mix(in srgb, var(--chat-surface) 72%, transparent);
  border: 1px solid var(--chat-line);
  border-radius: 12px;
}
.st-live-head {
  display: flex;
  gap: 7px;
  align-items: center;
  margin-bottom: 4px;
  font-size: 11px;
  color: var(--chat-ink-soft);
}
.st-live-dot {
  width: 6px;
  height: 6px;
  background: var(--ws-accent);
  border-radius: 50%;
  box-shadow: 0 0 0 3px color-mix(in srgb, var(--ws-accent) 14%, transparent);
  animation: st-pulse 1.6s ease-in-out infinite;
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
@keyframes st-pulse {
  0%, 100% { opacity: 1; }
  50% { opacity: 0.35; }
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
  0%, 60%, 100% { transform: translateY(0); opacity: 0.45; }
  30% { transform: translateY(-3px); opacity: 1; }
}

/* HITL */
.st-hitl {
  padding: 12px 13px;
  margin: 10px 0;
  background: color-mix(in srgb, var(--tone-warning-dot) 5%, var(--chat-surface));
  border: 1px solid color-mix(in srgb, var(--tone-warning-dot) 26%, var(--chat-line));
  border-radius: 12px;
}
.st-hitl-head { display: flex; gap: 7px; align-items: center; font-size: 12px; font-weight: 650; color: var(--chat-ink); }
.st-hitl-icon { color: var(--tone-warning-dot); }
.st-hitl-badge {
  padding: 0 5px;
  font-family: var(--font-mono);
  font-size: 9px;
  font-weight: 500;
  color: var(--tone-warning-dot);
  border: 1px solid color-mix(in srgb, var(--tone-warning-dot) 35%, var(--chat-line));
  border-radius: 999px;
}
.st-hitl.is-question .st-hitl-badge { color: var(--tone-info-dot, #3b82f6); border-color: color-mix(in srgb, var(--tone-info-dot, #3b82f6) 35%, var(--chat-line)); }
.st-hitl-agent { margin-left: auto; font-family: var(--font-mono); font-size: 9.5px; font-weight: 400; color: var(--chat-ink-faint); }
.st-hitl-detail { margin: 6px 0 9px; font-size: 12px; line-height: 1.6; color: var(--chat-ink-soft); white-space: pre-wrap; }
.st-hitl-actions { display: flex; gap: 8px; align-items: center; justify-content: flex-end; }
.st-hitl-wait { margin-right: auto; font-size: 10.5px; color: var(--chat-ink-faint); }
.st-btn {
  padding: 4px 11px;
  font-size: 11.5px;
  color: var(--chat-ink-soft);
  cursor: pointer;
  background: var(--chat-surface);
  border: 1px solid var(--chat-line);
  border-radius: 7px;
}
.st-btn:hover { border-color: var(--chat-line-strong); }
.st-btn.is-primary {
  color: var(--chat-canvas);
  background: var(--ws-accent);
  border-color: var(--ws-accent);
}
.st-btn.is-danger { color: var(--tone-danger-dot); border-color: color-mix(in srgb, var(--tone-danger-dot) 30%, var(--chat-line)); }
.st-btn:disabled { opacity: 0.55; cursor: default; }
.st-bottom-anchor { height: 6px; }
.spin { animation: spin 1s linear infinite; }
@keyframes spin { to { transform: rotate(360deg); } }

@media (max-width: 760px) {
  .st-thread { width: calc(100% - 24px); padding-top: 16px; }
  .st-turn { grid-template-columns: 26px minmax(0, 1fr); column-gap: 9px; }
  .st-avatar { width: 26px; height: 26px; font-size: 10.5px; }
  .st-turn.is-mine { direction: ltr; }
  .st-bubble { font-size: 14px; }
}
@media (prefers-reduced-motion: reduce) {
  .st-live-dot, .st-typing span { animation: none; }
  .st-scroll { scroll-behavior: auto; }
}
</style>
