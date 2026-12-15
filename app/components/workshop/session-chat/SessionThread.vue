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
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue'
import { message as toast } from 'ant-design-vue'
import EventBlock from '@/app/components/workshop/EventBlock.vue'
import { useCodeCopy } from '@/app/composables/useCodeCopy'
import { timestampMs } from '@/app/composables/workshop/event-blocks/text-utils'
import { agentHueColor, blockHasVisibleContent, mdLiteMentions, type EventBlock as EventBlockModel, type MentionMember } from '@/app/composables/workshop/useEventBlocks'
import type { ChannelMessageDto, ChannelSessionSummaryDto, SessionAgentMemberDto, SessionHumanMemberDto } from '@/app/composables/workshop/useWorkshopApi'
import type { AepHitlItem } from '#shared/workshop-protocol'
import { splitLiveAgentActivity, type LiveAgentView, type SessionActivityEntry } from '@/app/composables/workshop/useSessionChat'
import { humanSenderOf, kindOf, metaString, taskIdOf, textOf, type SessionMessageKind } from './session-message'
import SessionCommandChip from './SessionCommandChip.vue'
import MessageFileContext from './MessageFileContext.vue'
import type { CommandItem } from '@/app/utils/session-commands'
import { scheduleHitlAnswerable } from '@/app/composables/workshop/useHitlAnswer'
import { useChatStore } from '@/app/stores/workshop/chat'

const props = defineProps<{
  messages: ChannelMessageDto[]
  activity: SessionActivityEntry[]
  messageEventTimes: ReadonlyMap<string, { at: string, seq: number }>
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

const { t } = useI18n()
const chat = useChatStore()
const canOpenHitl = (item: AepHitlItem): boolean => scheduleHitlAnswerable(item, chat.permissions[item.channelId]) ?? true
useCodeCopy()

const scroller = ref<HTMLElement | null>(null)
const thread = ref<HTMLElement | null>(null)
const stick = ref(true)
const announcement = ref('')
const runningNames = computed(() => props.liveAgents.map(a => a.name.replace(/·session·\d+$/, '')).join('、'))
let sizeObserver: ResizeObserver | undefined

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

function invokedSkill(m: ChannelMessageDto): { item: CommandItem, args: string } | undefined {
  if (m.fromAgentId) return
  const reference = m.metadata['x-aw-session-skill']
  if (!reference || typeof reference !== 'object' || !('name' in reference) || typeof reference.name !== 'string') return
  const match = /^\/skill\s+([a-z0-9-]+)(?:\s+([\s\S]+))?$/i.exec(textOf(m).trim())
  if (match?.[1]?.toLowerCase() !== reference.name) return
  return {
    item: { id: 'invoked-skill', label: `/skill ${reference.name}`, description: '', group: 'skills', skill: { name: reference.name, source: '' } },
    args: match[2] ?? '',
  }
}

function html(m: ChannelMessageDto): string {
  return mdLiteMentions(invokedSkill(m)?.args ?? textOf(m), mentionMembers.value)
}

function messageFiles(m: ChannelMessageDto): Array<{ id: string, name: string }> {
  const files = m.metadata['x-aw-chat-attachments']
  return Array.isArray(files)
    ? files.filter((file): file is { id: string, name: string } => (
        file && typeof file.id === 'string' && typeof file.name === 'string'
      ))
    : []
}

function timeOf(m: ChannelMessageDto): string {
  const ms = timestampMs(m.createdAt)
  return ms ? new Date(ms).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' }) : ''
}

type ThreadEntry = { id: string, at: number, seq: number } & ({ activity: SessionActivityEntry } | { message: ChannelMessageDto })

const processEntries = computed(() => {
  const recovered = new Set(props.activity.filter(entry => entry.block.kind === 'stream').map(entry => entry.seq))
  const drafts = props.live.filter(block => !block.events.some(event => recovered.has(event.seq)))
    .map(block => ({ id: block.id, at: block.firstAt, seq: block.events[0]!.seq, block }))
  const visible = [...props.activity, ...drafts].filter(entry => blockHasVisibleContent(entry.block))
    .sort((a, b) => a.seq - b.seq)
  return splitLiveAgentActivity(visible, props.liveAgents)
})

const entries = computed<ThreadEntry[]>(() => {
  const entries = processEntries.value.history.map(activity => ({ id: activity.id, at: timestampMs(activity.at), seq: activity.seq, activity }))
  return [
    ...props.messages.map((message) => {
      const event = props.messageEventTimes.get(message.id)
      return { id: message.id, at: timestampMs(event?.at ?? message.createdAt), seq: event?.seq ?? Number.MAX_SAFE_INTEGER, message }
    }),
    ...entries,
  ].sort((a, b) => a.at - b.at || a.seq - b.seq)
})

/** 无正文的过程块(纯 thinking phase/纯标点)不渲染,避免空行占位。 */
function entryVisible(entry: ThreadEntry): boolean {
  return !('activity' in entry) || blockHasVisibleContent(entry.activity.block)
}

function activityContinues(index: number, activity: SessionActivityEntry): boolean {
  const prev = entries.value[index - 1]
  if (!prev || !activity.block.agentId) return false
  const agentId = 'activity' in prev ? prev.activity.block.agentId : prev.message.fromAgentId
  return activity.block.agentId === agentId
}

function compact(index: number, cur: ChannelMessageDto): boolean {
  const previous = entries.value[index - 1]
  const prev = previous && 'message' in previous ? previous.message : undefined
  if (!prev) return false
  if (cur.fromAgentId !== prev.fromAgentId) return false
  if (!cur.fromAgentId) {
    const userId = metaString(cur, 'x-aw-from-user-id')
    if (!userId || userId !== metaString(prev, 'x-aw-from-user-id')) return false
  }
  if (kind(cur) !== kind(prev)) return false
  if (kind(cur) === 'task-assign' || kind(cur) === 'task-result' || kind(cur) === 'task-system' || kind(cur) === 'system') return false
  const delta = timestampMs(cur.createdAt) - timestampMs(prev.createdAt)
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
    toast.success(t('common.copied'))
  }
  catch {
    toast.error(t('sessionThread.copyFailed'))
  }
}

function toBottom(smooth = false): void {
  const el = scroller.value
  if (!el) return
  const animate = smooth && window.matchMedia('(prefers-reduced-motion: no-preference)').matches
  el.scrollTo({ top: el.scrollHeight, behavior: animate ? 'smooth' : 'instant' })
}

function onScroll(): void {
  const el = scroller.value
  if (el) stick.value = el.scrollHeight - el.scrollTop - el.clientHeight < 56
}

function jumpToLatest(): void {
  scroller.value?.focus({ preventScroll: true })
  toBottom(true)
}

// Preserve the reader's current row when the server prepends a page of history.
watch(() => entries.value[0]?.id, async (first, oldFirst) => {
  const el = scroller.value
  if (!el || stick.value || !first || !oldFirst || !entries.value.some(entry => entry.id === oldFirst)) return
  const viewportTop = el.getBoundingClientRect().top
  const anchor = Array.from(el.querySelectorAll<HTMLElement>('[data-entry-id]'))
    .find(row => row.getBoundingClientRect().bottom > viewportTop)
  if (!anchor) return
  const before = anchor.getBoundingClientRect().top
  await nextTick()
  if (anchor.isConnected) el.scrollTop += anchor.getBoundingClientRect().top - before
})

watch(() => props.messages.at(-1), (latest, previous) => {
  if (!latest || !previous || latest.id === previous.id || mine(latest)) return
  if (!props.messages.some(m => m.id === previous.id)) return
  announcement.value = t('sessionThread.newMessage', { name: senderName(latest) })
})
watch(runningNames, (name) => {
  if (name) announcement.value = t('sessionThread.running', { name })
})
watch(() => props.hitlItems.length, (count, previous) => {
  if (count > previous) announcement.value = t('sessionThread.approvalPending')
})

onMounted(() => {
  toBottom()
  // Deltas can grow an existing block without changing the number of entries.
  sizeObserver = new ResizeObserver(() => {
    if (stick.value) toBottom()
  })
  if (thread.value) sizeObserver.observe(thread.value)
  if (scroller.value) sizeObserver.observe(scroller.value)
})
onUnmounted(() => sizeObserver?.disconnect())

defineExpose({ toBottom })
</script>

<template>
  <div class="st-viewport">
    <div
      ref="scroller"
      class="st-scroll"
      role="region"
      :aria-label="$t('sessionThread.label')"
      :aria-busy="loading"
      tabindex="0"
      @scroll.passive="onScroll"
    >
      <div
        ref="thread"
        class="st-thread"
      >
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
          v-else-if="entries.length === 0 && live.length === 0 && liveAgents.length === 0"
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
          v-for="(entry, index) in entries"
          :key="entry.id"
        >
          <!-- 空过程块(纯 phase/纯标点)不占行;数据层保留,这里只是不渲染 -->
          <template v-if="entryVisible(entry)">
            <div
              v-if="'activity' in entry"
              class="st-activity"
              :data-entry-id="entry.id"
            >
              <EventBlock
                :block="entry.activity.block"
                :compact="activityContinues(index, entry.activity)"
              />
            </div>
            <template v-else>
              <div
                v-if="kind(entry.message) === 'system' || kind(entry.message) === 'task-system'"
                class="st-system"
                :data-entry-id="entry.message.id"
              >
                <span class="st-system-line" />
                <span class="st-system-text">{{ textOf(entry.message) }}</span>
                <span class="st-system-line" />
              </div>

              <article
                v-else-if="kind(entry.message) === 'task-result' || kind(entry.message) === 'task-assign'"
                class="st-task-card"
                :class="{ 'is-result': kind(entry.message) === 'task-result' }"
                :data-entry-id="entry.message.id"
              >
                <div class="st-task-card-head">
                  <span
                    class="st-task-icon"
                    :class="kind(entry.message) === 'task-result' ? 'i-tabler-circle-check' : 'i-tabler-route'"
                    aria-hidden="true"
                  />
                  <span>{{ kind(entry.message) === 'task-result' ? '任务结果' : '任务派发' }} · {{ senderName(entry.message) }}</span>
                  <button
                    v-if="taskIdOf(entry.message)"
                    type="button"
                    class="st-task-ref"
                    @click="emit('openTask', taskIdOf(entry.message))"
                  >
                    任务 {{ taskIdOf(entry.message).slice(0, 8) }}
                  </button>
                  <span class="st-task-time">{{ timeOf(entry.message) }}</span>
                </div>
                <!-- eslint-disable vue/no-v-html -- mdLiteMentions escapes first -->
                <div
                  class="st-task-body st-text"
                  v-html="html(entry.message)"
                />
                <!-- eslint-enable vue/no-v-html -->
              </article>

              <article
                v-else
                class="st-turn"
                :data-entry-id="entry.message.id"
                :class="{
                  'is-mine': mine(entry.message),
                  'is-agent': !!entry.message.fromAgentId,
                  'compact': compact(index, entry.message),
                }"
              >
                <div
                  class="st-avatar"
                  :class="{ 'is-agent': !!entry.message.fromAgentId }"
                  :style="entry.message.fromAgentId ? { background: agentHueColor(entry.message.fromAgentId) } : undefined"
                  aria-hidden="true"
                >
                  <span v-if="!compact(index, entry.message)">{{ senderInitial(entry.message) }}</span>
                </div>
                <div class="st-turn-main">
                  <div
                    v-if="!compact(index, entry.message)"
                    class="st-turn-head"
                  >
                    <span class="st-name">{{ senderName(entry.message) }}</span>
                    <span
                      v-if="entry.message.fromAgentId"
                      class="st-role"
                    >Agent</span>
                    <span
                      v-else-if="mine(entry.message)"
                      class="st-role is-me"
                    >你</span>
                    <time
                      class="st-time"
                      :datetime="entry.message.createdAt"
                    >{{ timeOf(entry.message) }}</time>
                  </div>
                  <div class="st-content">
                    <div
                      class="st-bubble"
                      :class="{
                        'is-human': !entry.message.fromAgentId,
                        'is-agent': !!entry.message.fromAgentId,
                        'is-mine': mine(entry.message),
                        'is-reply': kind(entry.message) === 'agent-reply',
                      }"
                    >
                      <div
                        v-if="messageFiles(entry.message).length"
                        class="st-attachments"
                      >
                        <span
                          v-for="file in messageFiles(entry.message)"
                          :key="file.id"
                          :title="file.name"
                        >
                          <span
                            class="i-tabler-paperclip"
                            aria-hidden="true"
                          /> {{ file.name }}
                        </span>
                      </div>
                      <MessageFileContext
                        v-if="entry.message.metadata['x-aw-workspace-context']"
                        class="st-file-context"
                        :metadata="entry.message.metadata"
                      />
                      <SessionCommandChip
                        v-if="invokedSkill(entry.message)"
                        :item="invokedSkill(entry.message)!.item"
                      />
                      <!-- eslint-disable vue/no-v-html -- mdLiteMentions escapes first -->
                      <div
                        v-if="!invokedSkill(entry.message) || invokedSkill(entry.message)?.args"
                        class="st-text"
                        v-html="html(entry.message)"
                      />
                      <!-- eslint-enable vue/no-v-html -->
                      <span
                        v-if="metaString(entry.message, 'x-aw-require-reply') === 'true' && entry.message.state === 'pending'"
                        class="st-pending"
                      >待回复</span>
                    </div>
                    <button
                      type="button"
                      class="st-copy"
                      :aria-label="$t('common.copy')"
                      :title="$t('common.copy')"
                      @click="copy(entry.message)"
                    >
                      <span
                        class="i-tabler-copy"
                        aria-hidden="true"
                      />
                    </button>
                  </div>
                </div>
              </article>
            </template>
          </template>
        </template>

        <section
          v-for="{ agent, entries: liveEntries } in processEntries.live"
          :key="agent.agentId"
          class="st-live-agent"
          :aria-label="$t('sessionThread.running', { name: agent.name })"
        >
          <div class="st-live-head">
            <span
              class="st-live-dot"
              aria-hidden="true"
            />
            <span class="st-name">{{ agent.name }}</span>
            <span class="st-role">Agent</span>
            <span v-if="!liveEntries.length">{{ $t('sessionThread.waiting') }}</span>
          </div>
          <div
            v-for="entry in liveEntries"
            :key="entry.id"
            class="st-activity"
            :data-entry-id="entry.id"
          >
            <EventBlock
              :block="entry.block"
              compact
            />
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
          <div
            v-if="canOpenHitl(item)"
            class="st-hitl-actions"
          >
            <span class="st-hitl-wait">需要你处理</span>
            <button
              type="button"
              class="st-btn is-primary"
              @click="emit('openHitl', item)"
            >
              处理
            </button>
          </div>
          <span
            v-else
            class="st-hitl-wait"
          >{{ t('chat.approvalOwnerOnly') }}</span>
        </section>
      </div>
    </div>
    <Transition name="st-jump">
      <button
        v-if="!stick && !loading"
        type="button"
        class="st-latest"
        @click="jumpToLatest"
      >
        <span
          class="i-tabler-arrow-down"
          aria-hidden="true"
        />
        {{ $t('sessionThread.latest') }}
      </button>
    </Transition>
    <span
      class="st-announcement"
      role="status"
    >{{ announcement }}</span>
  </div>
</template>

<style scoped>
.st-viewport {
  position: relative;
  display: flex;
  flex: 1 1 auto;
  flex-direction: column;
  min-height: 0;
}
.st-scroll {
  flex: 1 1 auto;
  min-height: 0;
  overflow-y: auto;
  overscroll-behavior-y: contain;
  scrollbar-width: thin;
  background: var(--chat-canvas);
}
.st-scroll:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: -2px; }
.st-thread {
  width: min(var(--chat-column), calc(100% - 2 * var(--ws-gutter, 16px)));
  padding: clamp(18px, 4vh, 36px) 0 22px;
  margin: 0 auto;
}
.st-latest {
  position: absolute;
  inset-block-end: 10px;
  inset-inline-start: 50%;
  z-index: 1;
  display: inline-flex;
  gap: 6px;
  align-items: center;
  min-height: 34px;
  padding-inline: 12px;
  font: 500 12px var(--font-body);
  color: var(--chat-ink);
  white-space: nowrap;
  cursor: pointer;
  background: var(--chat-material);
  border: 1px solid var(--chat-line-strong);
  border-radius: var(--radius-pill);
  box-shadow: var(--chat-shadow);
  backdrop-filter: var(--ui-material-filter);
  translate: -50% 0;
}
.st-latest:hover { color: var(--chat-accent); }
.st-announcement {
  position: absolute;
  width: 1px;
  height: 1px;
  overflow: hidden;
  clip-path: inset(50%);
}
@media (prefers-reduced-motion: no-preference) {
  .st-jump-enter-active,
  .st-jump-leave-active { transition: opacity var(--transition-fast), transform var(--transition-fast); }
  .st-jump-enter-from,
  .st-jump-leave-to { opacity: 0; transform: translateY(5px); }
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
  padding: calc(var(--aw-reading-gap, 16px) / 2 + 2px) 0;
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
.st-name { font-size: 14px; font-weight: 650; color: var(--chat-ink); overflow-wrap: anywhere; }
.st-role,
.st-time { font-size: 12px; color: var(--chat-ink-faint); }
.st-time { flex: none; font-variant-numeric: tabular-nums; }
.st-content { display: flex; flex-direction: column; align-items: flex-start; }
.st-turn.is-mine .st-content { align-items: flex-end; }
.st-copy {
  display: grid;
  flex: none;
  place-items: center;
  width: 30px;
  height: 30px;
  font-size: 14px;
  color: var(--chat-ink-faint);
  cursor: pointer;
  background: transparent;
  border: 0;
  border-radius: var(--radius-control);
}
@media (hover: hover) and (pointer: fine) {
  .st-copy { opacity: 0; transition: opacity var(--transition-fast); }
  .st-turn:hover .st-copy, .st-copy:focus-visible { opacity: 1; }
}
.st-copy:hover, .st-copy:focus-visible { color: var(--chat-accent); background: var(--chat-accent-soft); }
.st-bubble {
  min-width: 0;
  max-width: 100%;
  font-size: 15px;
  line-height: 1.72;
  color: var(--chat-ink);
}
.st-bubble.is-human {
  width: fit-content;
  max-width: min(82%, 614px);
  padding: 9px 14px;
  background: var(--chat-surface-raised);
  border: 1px solid var(--chat-line);
  border-radius: 16px;
}
.st-turn.is-mine { grid-template-columns: minmax(0, 1fr); }
.st-turn.is-mine .st-avatar { display: none; }
.st-turn.is-mine .st-turn-head { justify-content: flex-end; }
.st-turn.is-mine .st-bubble.is-human {
  color: var(--chat-user-ink);
  background: var(--chat-user-bubble);
  border-end-end-radius: 6px;
}
.st-bubble.is-agent { width: 100%; padding-top: 1px; font-size: 15.5px; line-height: 1.78; }
.st-turn .st-copy { margin-block-start: 4px; }
.st-file-context { display: flex; min-width: 0; margin-block: 2px 5px; }
.st-attachments { display: flex; flex-wrap: wrap; gap: 6px; margin-block: 3px; }
.st-attachments > span { max-width: 100%; padding: 3px 7px; overflow: hidden; font-size: 13px; text-overflow: ellipsis; white-space: nowrap; border: 1px solid var(--chat-line); border-radius: var(--radius-control); }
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
  flex: 0 1 auto;
  min-width: 0;
  font-size: 12px;
  color: var(--chat-ink-faint);
  text-align: center;
  overflow-wrap: anywhere;
}

/* task cards */
.st-task-card {
  margin: 16px 0;
  overflow: hidden;
  background: var(--chat-surface);
  border: 1px solid var(--chat-line);
  border-radius: var(--radius-shell);
}
.st-task-card-head {
  display: flex;
  flex-wrap: wrap;
  gap: 6px 9px;
  align-items: center;
  padding: 7px 12px;
  font-size: 13px;
  font-weight: 600;
  color: var(--chat-ink);
  overflow-wrap: anywhere;
  background: var(--chat-surface-raised);
  border-bottom: 1px solid var(--chat-line);
}
.st-task-icon {
  flex: none;
  font-size: 16px;
  color: var(--chat-ink-faint);
}
.st-task-card.is-result .st-task-icon { color: var(--tone-success-dot); }
.st-task-ref {
  min-height: 28px;
  padding: 2px 8px;
  font: 500 12px var(--font-body);
  color: var(--chat-accent);
  cursor: pointer;
  background: transparent;
  border: 1px solid var(--chat-line);
  border-radius: var(--radius-control);
}
.st-task-ref:hover { background: var(--chat-accent-soft); border-color: var(--chat-line-strong); }
.st-task-time { margin-inline-start: auto; font-size: 12px; font-weight: 400; color: var(--chat-ink-faint); }
.st-task-body {
  padding: 12px 14px;
  font-size: 14px;
  line-height: 1.7;
  color: var(--chat-ink);
  overflow-wrap: anywhere;
}

.st-activity { min-width: 0; }
.st-activity :deep(.event-block) { padding-block: 0; }
.st-activity :deep(.event-block[data-kind='tool']),
.st-activity :deep(.event-block[data-kind='status']),
.st-activity :deep(.event-block[data-kind='thinking']) { background: transparent; box-shadow: none; }
.st-live-agent {
  min-width: 0;
  margin-block: 12px;
  padding-inline-start: 10px;
  border-inline-start: 2px solid var(--chat-line);
}
.st-live-head {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  align-items: center;
  margin-block-end: 4px;
  font-size: 12px;
  color: var(--chat-ink-faint);
}
.st-live-dot {
  width: 6px;
  height: 6px;
  background: var(--tone-live-dot);
  border-radius: 50%;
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
.spin { animation: spin 1s linear infinite; }
@keyframes spin { to { transform: rotate(360deg); } }

@media (max-width: 760px) {
  .st-thread { width: calc(100% - 24px); padding-top: 16px; }
  .st-turn { grid-template-columns: 26px minmax(0, 1fr); column-gap: 10px; }
  .st-avatar { width: 26px; height: 26px; font-size: 10.5px; }
  .st-turn.is-mine { grid-template-columns: minmax(0, 1fr); }
  .st-bubble.is-human { max-width: 82%; }
}
@media (pointer: coarse) {
  .st-copy { width: 44px; height: 44px; }
  .st-latest, .st-task-ref, .st-older, .st-btn { min-height: 44px; }
}
@media (prefers-reduced-motion: reduce) {
  .spin { animation: none; }
  .st-copy { transition: none; }
}
</style>
