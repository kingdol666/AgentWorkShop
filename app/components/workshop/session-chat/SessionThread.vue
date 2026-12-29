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
import { normText, timestampMs } from '@/app/composables/workshop/event-blocks/text-utils'
import { artifactTextFromEvents, artifactsFromEvents, isOutputArtifact } from '@/app/composables/workshop/event-blocks/artifacts'
import { useCopyFeedback } from '@/app/composables/workshop/useCopyFeedback'
import { agentHueColor, type EventBlock as EventBlockModel, type MentionMember } from '@/app/composables/workshop/useEventBlocks'
import type { ChannelMessageDto, ChannelSessionSummaryDto, SessionAgentMemberDto, SessionHumanMemberDto } from '@/app/composables/workshop/useWorkshopApi'
import type { AepHitlItem } from '#shared/workshop-protocol'
import { useThreadActivity, type LiveAgentView, type SessionActivityEntry } from '@/app/composables/workshop/useSessionChat'
import { humanSenderOf, kindOf, metaString, taskIdOf, textOf, type SessionMessageKind } from './session-message'
import SessionCommandChip from './SessionCommandChip.vue'
import MessageFileContext from './MessageFileContext.vue'
import MessageWorkspaceMentions from './MessageWorkspaceMentions.vue'
import MarkdownContent from '@/app/components/workshop/MarkdownContent.vue'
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
const unread = ref(0)
const announcement = ref('')
const runningNames = computed(() => props.liveAgents.map(a => a.name.replace(/·session·\d+$/, '')).join('、'))
let sizeObserver: ResizeObserver | undefined

const agentById = computed(() => new Map(props.agents.map(agent => [agent.agentId, agent])))
const humanById = computed(() => new Map(props.humans.map(human => [human.userId, human])))
const mentionMembers = computed<MentionMember[]>((previous) => {
  const next = props.agents.map(agent => ({ agentId: agent.agentId, name: agent.name }))
  return previous?.length === next.length && next.every((agent, i) =>
    previous[i]?.agentId === agent.agentId && previous[i]?.name === agent.name)
    ? previous
    : next
})

function agentName(agentId: string | null | undefined): string {
  if (!agentId) return t('sessionThread.control.agent')
  const raw = agentById.value.get(agentId)?.name ?? t('sessionThread.control.agent')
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

function messageBody(m: ChannelMessageDto): string {
  return invokedSkill(m)?.args ?? textOf(m)
}

const messageTextsByAgent = computed(() => {
  const map = new Map<string, Set<string>>()
  for (const message of props.messages) {
    if (!message.fromAgentId) continue
    const text = normText(messageBody(message))
    if (!text) continue
    const set = map.get(message.fromAgentId) ?? new Set<string>()
    set.add(text)
    map.set(message.fromAgentId, set)
  }
  return map
})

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

const { history, live: liveGroups } = useThreadActivity(props)

const entries = computed<ThreadEntry[]>(() => {
  const entries = history.value.map(activity => ({ id: activity.id, at: timestampMs(activity.at), seq: activity.seq, activity }))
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
  if (!('activity' in entry)) return true
  const block = entry.activity.block
  // 与同 Agent 最终回复正文一致的 output 工件只渲染回复本身；命名交付物保持可见。
  if (block.kind === 'artifact' && block.agentId) {
    const artifacts = artifactsFromEvents(block.events)
    if (artifacts.length && artifacts.every(isOutputArtifact)) {
      const text = normText(artifactTextFromEvents(block.events))
      if (text && messageTextsByAgent.value.get(block.agentId)?.has(text)) return false
    }
  }
  return true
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
  return (item.agentName || t('sessionThread.control.agent')).replace(/·session·\d+$/, '')
}

function hitlExpiry(item: AepHitlItem): string {
  const ms = item.expiresAt && timestampMs(item.expiresAt)
  return ms ? t('sessionThread.control.expires', { time: new Date(ms).toLocaleString() }) : ''
}

const { copied: copiedId, copyText } = useCopyFeedback<string>(1500)

async function copy(m: ChannelMessageDto): Promise<void> {
  const ok = await copyText(messageBody(m), m.id)
  if (ok) announcement.value = t('common.copied')
  else toast.error(t('sessionThread.copyFailed'))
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
  if (stick.value) unread.value = 0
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

watch(() => props.messages.at(-1)?.id, (latest, previous) => {
  if (!latest || !previous || props.loading) return
  // A single render can receive many mailbox rows. A prepend, a delta or an updated REST copy adds none.
  const boundary = props.messages.findLastIndex(message => message.id === previous)
  if (boundary < 0) return
  const incoming = props.messages.slice(boundary + 1).filter(message => !mine(message))
  const last = incoming.at(-1)
  if (!last) return
  if (!stick.value) unread.value += incoming.length
  announcement.value = incoming.length > 1
    ? t('sessionThread.control.unread', { n: incoming.length })
    : t('sessionThread.newMessage', { name: senderName(last) })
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
          v-if="loading && !entries.length"
          class="st-skeleton"
          :aria-label="$t('sessionThread.loading')"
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
          <span
            class="i-tabler-messages st-empty-icon"
            aria-hidden="true"
          />
          <p class="st-empty-title">
            {{ $t('sessionThread.start') }}
          </p>
          <p class="st-empty-sub">
            {{ $t('sessionThread.startHint') }}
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
          {{ $t(loadingOlder ? 'sessionThread.loading' : 'sessionThread.loadOlder') }}
        </button>

        <template
          v-for="(entry, index) in entries"
          :key="entry.id"
        >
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
                    {{ $t('sessionThread.control.viewTask') }}
                  </button>
                  <span class="st-task-time">{{ timeOf(entry.message) }}</span>
                </div>
                <MessageWorkspaceMentions
                  v-if="entry.message.metadata['x-aw-workspace-mentions']"
                  :metadata="entry.message.metadata"
                />
                <MarkdownContent
                  class="st-task-body"
                  :source="messageBody(entry.message)"
                  :members="mentionMembers"
                  :show-copy="true"
                  compact
                />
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
                <div class="st-turn-main">
                  <div
                    v-if="!mine(entry.message) && !compact(index, entry.message)"
                    class="st-turn-head"
                  >
                    <span
                      class="st-avatar"
                      :style="entry.message.fromAgentId ? { background: agentHueColor(entry.message.fromAgentId) } : undefined"
                      aria-hidden="true"
                    >{{ senderInitial(entry.message) }}</span>
                    <span class="st-name">{{ senderName(entry.message) }}</span>
                    <span
                      v-if="entry.message.fromAgentId"
                      class="st-role"
                    >{{ $t('sessionThread.control.agent') }}</span>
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
                      <MessageWorkspaceMentions
                        v-if="entry.message.metadata['x-aw-workspace-mentions']"
                        :metadata="entry.message.metadata"
                      />
                      <SessionCommandChip
                        v-if="invokedSkill(entry.message)"
                        :item="invokedSkill(entry.message)!.item"
                      />
                      <MarkdownContent
                        v-if="messageBody(entry.message)"
                        class="st-text"
                        :source="messageBody(entry.message)"
                        :members="mentionMembers"
                        :show-copy="false"
                      />
                      <span
                        v-if="metaString(entry.message, 'x-aw-require-reply') === 'true' && entry.message.state === 'pending'"
                        class="st-pending"
                      >待回复</span>
                    </div>
                    <div class="st-actions">
                      <time
                        v-if="mine(entry.message)"
                        class="st-time"
                        :datetime="entry.message.createdAt"
                      >{{ $t('sessionThread.you') }} · {{ timeOf(entry.message) }}</time>
                      <button
                        v-if="messageBody(entry.message)"
                        type="button"
                        class="st-copy"
                        :class="{ 'is-copied': copiedId === entry.message.id }"
                        :aria-label="copiedId === entry.message.id ? $t('common.copied') : $t('common.copy')"
                        :title="copiedId === entry.message.id ? $t('common.copied') : $t('common.copy')"
                        @click="copy(entry.message)"
                      >
                        <span
                          :class="copiedId === entry.message.id ? 'i-tabler-check' : 'i-tabler-copy'"
                          aria-hidden="true"
                        />
                        <span
                          v-if="copiedId === entry.message.id"
                          class="st-copy-text"
                        >{{ $t('common.copied') }}</span>
                      </button>
                    </div>
                  </div>
                </div>
              </article>
            </template>
          </template>
        </template>

        <section
          v-for="{ agent, entries: liveEntries } in liveGroups"
          :key="agent.agentId"
          class="st-live-agent"
          :aria-label="$t('sessionThread.running', { name: agent.name })"
        >
          <div class="st-turn-head st-live-head">
            <span
              class="st-avatar"
              :style="{ background: agentHueColor(agent.agentId) }"
              aria-hidden="true"
            >{{ agent.name.charAt(0).toUpperCase() }}</span>
            <span class="st-name">{{ agent.name }}</span>
            <span class="st-role">{{ $t('sessionThread.control.agent') }}</span>
            <span
              class="st-live-dot"
              aria-hidden="true"
            />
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
            <time
              v-if="item.expiresAt && hitlExpiry(item)"
              class="st-hitl-expiry"
              :datetime="item.expiresAt"
            >{{ hitlExpiry(item) }}</time>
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
              <span
                class="i-tabler-clipboard-check"
                aria-hidden="true"
              />
              {{ $t(isHitlQuestion(item) ? 'sessionThread.control.respond' : 'sessionThread.control.review') }}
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
        {{ unread ? $t('sessionThread.control.unread', { n: unread }) : $t('sessionThread.latest') }}
        <span
          v-if="hitlItems.length"
          class="st-latest-pending"
        >{{ $t('sessionThread.control.pending', { n: hitlItems.length }) }}</span>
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
  container: thread / inline-size;
  position: relative;
  display: flex;
  flex: 1 1 auto;
  flex-direction: column;
  min-width: 0;
  min-height: 0;
}
.st-scroll {
  flex: 1 1 auto;
  min-height: 0;
  overflow-y: auto;
  overscroll-behavior-y: contain;
  scrollbar-width: thin;
  background: var(--chat-surface);
}
.st-scroll:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: -2px; }
.st-thread {
  width: min(var(--chat-column), calc(100% - 2 * var(--ws-gutter, 24px)));
  max-width: var(--chat-column);
  padding: clamp(14px, 2vh, 24px) 0 16px;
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
  min-height: 36px;
  padding-inline: 12px;
  font: 500 13px var(--font-body);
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
.st-latest-pending { padding-inline-start: 8px; font-weight: 600; color: var(--tone-warning-dot); border-inline-start: 1px solid var(--chat-line); }
.st-viewport button:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: 2px; }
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
  padding: clamp(36px, 14dvh, 140px) 12px 36px;
  text-align: center;
}
.st-empty-icon { font-size: 30px; color: var(--chat-accent); }
.st-empty-title {
  margin: 12px 0 8px;
  font-size: clamp(20px, 4cqi, 26px);
  font-weight: 600;
  color: var(--chat-ink);
}
.st-empty-sub {
  max-width: 360px;
  margin: 0 auto;
  font-size: 14px;
  line-height: 1.65;
  color: var(--chat-ink-faint);
}
.st-older {
  display: flex;
  gap: 6px;
  align-items: center;
  min-height: 36px;
  padding: 6px 12px;
  margin: 0 auto 20px;
  font-size: 13px;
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
  min-width: 0;
  padding: 15px 0 8px;
}
.st-turn.compact { padding-top: 0; }
.st-avatar {
  display: grid;
  flex: none;
  place-items: center;
  width: 26px;
  height: 26px;
  font-size: 12px;
  font-weight: 650;
  color: #fff;
  background: var(--chat-accent);
  border-radius: 50%;
  user-select: none;
}
.st-turn-main { min-width: 0; }
.st-turn-head {
  display: flex;
  gap: 8px;
  align-items: center;
  min-height: 28px;
  margin-bottom: 8px;
}
.st-name { min-width: 0; font-size: 14px; font-weight: 650; color: var(--chat-ink); overflow-wrap: anywhere; }
.st-role,
.st-time { font-size: 12px; color: var(--chat-ink-soft); }
.st-role { flex: none; }
.st-time { flex: none; font-variant-numeric: tabular-nums; }
.st-content { display: flex; flex-direction: column; align-items: flex-start; }
.st-turn.is-mine .st-content { align-items: flex-end; }
.st-actions { display: flex; gap: 6px; align-items: center; margin-block-start: 4px; }
.st-actions:empty { display: none; }
.st-copy {
  display: inline-flex;
  gap: 5px;
  align-items: center;
  justify-content: center;
  min-width: 30px;
  min-height: 30px;
  padding: 2px 5px;
  font-family: var(--font-body);
  font-size: 13px;
  font-weight: 500;
  line-height: 1;
  color: var(--chat-ink-soft);
  cursor: pointer;
  background: transparent;
  border: 1px solid transparent;
  border-radius: 7px;
  transition: opacity var(--transition-fast), color var(--transition-fast), background var(--transition-fast), border-color var(--transition-fast);
}
.st-copy > span:first-child { font-size: 16px; }
.st-copy:hover,
.st-copy:focus-visible {
  color: var(--chat-ink);
  background: color-mix(in srgb, var(--chat-ink) 5%, transparent);
  border-color: var(--chat-line);
  opacity: 1;
}
.st-copy:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: 1px; }
.st-copy.is-copied { color: var(--tone-success-dot); opacity: 1; }
.st-bubble {
  min-width: 0;
  max-width: 100%;
  font-size: 16px;
  line-height: 26px;
  color: var(--chat-ink);
}
.st-bubble.is-human {
  width: fit-content;
  max-width: min(78%, 620px);
  padding: 10px 16px;
  background: var(--chat-surface-raised);
  border: 1px solid var(--chat-line);
  border-radius: 18px;
}
.st-turn.is-mine .st-bubble.is-human {
  color: var(--chat-user-ink);
  background: var(--chat-user-bubble);
  border-color: transparent;
}
.st-bubble.is-agent { width: 100%; padding-top: 1px; }
.st-file-context { display: flex; min-width: 0; margin-block: 2px 5px; }
.st-attachments { display: flex; flex-wrap: wrap; gap: 6px; margin-block: 3px; }
.st-attachments > span { max-width: 100%; padding: 3px 7px; overflow: hidden; font-size: 13px; text-overflow: ellipsis; white-space: nowrap; border: 1px solid var(--chat-line); border-radius: var(--radius-control); }
.st-text { display: block; min-width: 0; overflow-wrap: anywhere; }
.st-thread :deep(.aw-md:not(.is-compact) .aw-md-body) { font-size: 16px; line-height: 1.72; }
.st-turn.is-mine .st-text :deep(.aw-md-actions) { justify-content: flex-end; }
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

.st-activity { min-width: 0; overflow-wrap: anywhere; }
.st-activity :deep(.event-block) { padding-block: 0; }
.st-activity :deep(.event-block.compact) { display: block; padding-inline: 0; }
.st-activity :deep(.event-block.compact .agent-avatar),
.st-activity :deep(.event-block.compact .ghost-time) { display: none; }
.st-activity :deep(.event-block[data-kind='stream']) { background: transparent; }
.st-activity :deep(.event-block[data-kind='tool']),
.st-activity :deep(.event-block[data-kind='status']),
.st-activity :deep(.event-block[data-kind='thinking']) { background: transparent; box-shadow: none; }
.st-live-agent {
  min-width: 0;
  margin-block: 15px 8px;
}
.st-live-head {
  flex-wrap: wrap;
  font-size: 13px;
  color: var(--chat-ink-soft);
}
.st-live-dot {
  width: 6px;
  height: 6px;
  background: var(--tone-live-dot);
  border-radius: 50%;
}

/* HITL（需要人处理：中性卡 + 琥珀左轨） */
.st-hitl {
  --request-tone: var(--tone-warning-dot);
  padding: 16px 20px;
  margin: 12px 0 12px 48px;
  overflow-wrap: anywhere;
  background: color-mix(in srgb, var(--request-tone) 4%, var(--chat-surface));
  border: 1px solid color-mix(in srgb, var(--request-tone) 36%, var(--chat-line));
  border-radius: 12px;
}
.st-hitl.is-question { --request-tone: var(--tone-info-dot); }
.st-hitl-head { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; font-size: 15px; font-weight: 600; color: var(--chat-ink); }
.st-hitl-icon { font-size: 18px; color: var(--request-tone); }
.st-hitl-badge {
  padding: 2px 8px;
  font-size: 13px;
  color: var(--request-tone);
  background: color-mix(in srgb, var(--request-tone) 10%, transparent);
  border-radius: 6px;
}
.st-hitl-agent { font-size: 13px; font-weight: 400; color: var(--chat-ink-soft); }
.st-hitl-expiry { margin-inline-start: auto; font-size: 13px; font-variant-numeric: tabular-nums; color: var(--request-tone); }
.st-hitl-detail { margin: 12px 0; font-size: 14px; line-height: 1.65; color: var(--chat-ink); white-space: pre-wrap; }
.st-hitl-actions { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; justify-content: flex-end; margin-top: 12px; }
.st-hitl-wait { margin-right: auto; font-size: 13px; color: var(--chat-ink-soft); }
.st-btn {
  display: inline-flex;
  gap: 8px;
  align-items: center;
  min-height: 38px;
  padding: 0 16px;
  font-size: 14px;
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

@container thread (max-width: 600px) {
  .st-hitl { padding: 12px; margin-inline-start: 0; }
  .st-hitl-expiry { margin-inline-start: 0; }
  .st-latest { max-width: calc(100% - 24px); white-space: normal; }
  .st-thread { width: calc(100% - 24px); padding-top: 16px; }
  .st-turn { padding-block: 10px 5px; }
  .st-turn-head { margin-bottom: 5px; }
  .st-avatar { width: 24px; height: 24px; }
  .st-bubble.is-human { max-width: 90%; padding: 9px 13px; }
  .st-thread :deep(.aw-md:not(.is-compact) .aw-md-body) { font-size: 15px; }
}
@media (pointer: coarse) {
  .st-copy { min-height: 44px; padding: 4px 10px; }
  .st-latest, .st-task-ref, .st-older, .st-btn { min-height: 44px; }
}
@media (prefers-reduced-motion: reduce) {
  .spin { animation: none; }
  .st-copy { transition: none; }
}
</style>
