<script setup lang="ts">
/**
 * 会话消息搜索结果(Stream E2,独立组件;集成方挂进命令面板/顶部入口)。
 *
 * 输入 query ≥ 2 字符才检索(300ms 防抖);GET /api/workshop/search/messages,
 * 紧凑行:命中高亮的摘要 + 频道 · 会话标题 · 时间;空态/错误态如实呈现。
 * 点击行 emit open({ channelId, sessionId }),由宿主经受守卫的工作台路径路由;
 * nextCursor 存在时提供「加载更多」(追加,不重置)。
 */
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { apiErrorMessage } from '@/app/utils/api-error'
import { searchMessages, type MessageSearchHit } from '@/app/composables/workshop/message-search-api'
import { formatLocalClock } from '@/app/composables/workshop/useLocalTime'

const props = defineProps<{
  query: string
  workspaceId?: string | null
}>()

const emit = defineEmits<{
  (e: 'open', payload: { channelId: string, sessionId: string }): void
}>()

const { t } = useI18n()

const MIN_QUERY_CHARS = 2
const PAGE_LIMIT = 20
const DEBOUNCE_MS = 300

const trimmed = computed(() => props.query.trim())
const enoughInput = computed(() => trimmed.value.length >= MIN_QUERY_CHARS)

const hits = ref<MessageSearchHit[]>([])
const nextCursor = ref<string | null>(null)
const loading = ref(false)
const error = ref('')
const searchedFor = ref('')

let timer: ReturnType<typeof setTimeout> | null = null
let generation = 0

function reset(): void {
  generation++
  hits.value = []
  nextCursor.value = null
  loading.value = false
  error.value = ''
  searchedFor.value = ''
}

async function run(cursor: string | null): Promise<void> {
  const q = trimmed.value
  if (q.length < MIN_QUERY_CHARS) return
  const current = ++generation
  loading.value = true
  error.value = ''
  try {
    const page = await searchMessages({ q, workspaceId: props.workspaceId ?? null, limit: PAGE_LIMIT, cursor })
    if (current !== generation) return
    hits.value = cursor ? [...hits.value, ...page.items] : page.items
    nextCursor.value = page.nextCursor
    searchedFor.value = q
  }
  catch (err) {
    if (current !== generation) return
    if (!cursor) hits.value = []
    nextCursor.value = null
    error.value = apiErrorMessage(err)
  }
  finally {
    if (current === generation) loading.value = false
  }
}

watch(trimmed, (q) => {
  if (timer) clearTimeout(timer)
  if (q.length < MIN_QUERY_CHARS) {
    reset()
    return
  }
  timer = setTimeout(() => void run(null), DEBOUNCE_MS)
})

// 挂载时若已有足够字符,同样走防抖:结果区在输入到第 2 个字符时挂载,绕过防抖会先用
// 2 字前缀多发一次请求、闪一下宽泛结果,随后才被完整查询的结果替换。
if (enoughInput.value) timer = setTimeout(() => void run(null), DEBOUNCE_MS)

onBeforeUnmount(() => {
  if (timer) clearTimeout(timer)
  generation++
})

/** 摘要高亮:大小写不敏感定位首个命中,拆为 前缀/命中/后缀 三段(纯文本节点拼装,杜绝注入)。 */
const highlight = computed(() => hits.value.map((hit) => {
  const q = searchedFor.value
  const snippet = hit.snippet ?? ''
  const at = q ? snippet.toLowerCase().indexOf(q.toLowerCase()) : -1
  if (at < 0) return { hit, before: snippet, match: '', after: '' }
  return {
    hit,
    before: snippet.slice(0, at),
    match: snippet.slice(at, at + q.length),
    after: snippet.slice(at + q.length),
  }
}))

function openHit(hit: MessageSearchHit): void {
  emit('open', { channelId: hit.channel?.id ?? '', sessionId: hit.sessionId })
}

/** 发言者显示名:服务端给的名字为空时按人类 / Agent 回退,不留空的「·」。 */
function authorLabel(hit: MessageSearchHit): string {
  const name = hit.author?.name ?? ''
  if (name) return name
  return hit.author?.kind === 'agent' ? t('messageSearch.agentAuthor') : t('messageSearch.humanAuthor')
}

function rowLabel(item: { hit: MessageSearchHit }): string {
  const h = item.hit
  return `${h.channel?.name ?? ''} · ${h.sessionTitle || t('messageSearch.untitledSession')} · ${authorLabel(h)}`
}
</script>

<template>
  <div class="ms-results">
    <p
      v-if="!enoughInput"
      class="ms-state"
      role="status"
    >
      {{ t('messageSearch.minChars', { p0: MIN_QUERY_CHARS }) }}
    </p>
    <p
      v-else-if="loading && !hits.length"
      class="ms-state"
      role="status"
    >
      {{ t('common.stateLoading') }}
    </p>
    <template v-else-if="error && !hits.length">
      <p
        class="ms-state ms-error"
        role="alert"
      >
        {{ error }}
      </p>
      <button
        type="button"
        class="ms-retry"
        @click="run(null)"
      >
        {{ t('common.stateRetry') }}
      </button>
    </template>
    <p
      v-else-if="!hits.length"
      class="ms-state"
      role="status"
    >
      {{ t('messageSearch.empty', { p0: searchedFor }) }}
    </p>
    <template v-else>
      <ul
        class="ms-list"
        :aria-label="t('messageSearch.resultList', { p0: hits.length })"
      >
        <li
          v-for="item in highlight"
          :key="item.hit.messageId"
        >
          <button
            type="button"
            class="ms-row"
            :aria-label="rowLabel(item)"
            @click="openHit(item.hit)"
          >
            <span class="ms-meta">
              <span class="ms-channel">{{ item.hit.channel?.name }}</span>
              <span
                class="ms-title"
                :title="item.hit.sessionTitle"
              >{{ item.hit.sessionTitle || t('messageSearch.untitledSession') }}</span>
              <span class="ms-time">{{ formatLocalClock(item.hit.createdAt, false) }}</span>
              <span class="ms-author">{{ authorLabel(item.hit) }}</span>
            </span>
            <span class="ms-snippet">
              <template v-if="item.match">
                {{ item.before }}<mark>{{ item.match }}</mark>{{ item.after }}
              </template>
              <template v-else>
                {{ item.hit.snippet }}
              </template>
            </span>
          </button>
        </li>
      </ul>
      <p
        v-if="loading"
        class="ms-state"
        role="status"
      >
        {{ t('common.stateLoading') }}
      </p>
      <button
        v-else-if="nextCursor"
        type="button"
        class="ms-more"
        @click="run(nextCursor)"
      >
        {{ t('messageSearch.loadMore') }}
      </button>
    </template>
  </div>
</template>

<style scoped>
.ms-results { display: grid; gap: 8px; min-inline-size: 0; }
.ms-state { margin: 0; padding: 10px 8px; font-size: 13px; line-height: 1.6; color: var(--ink-soft, var(--chat-ink-soft)); }
.ms-error { color: var(--tone-danger-dot); }
.ms-retry {
  justify-self: start;
  min-block-size: 30px;
  padding-inline: 12px;
  font-size: 13px;
  color: var(--ink);
  cursor: pointer;
  background: var(--surface-card, var(--paper));
  border: 1px solid var(--line-strong, var(--line));
  border-radius: var(--radius-control, 8px);
}
.ms-retry:hover { background: var(--hover-tint); }
.ms-retry:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: 2px; }

.ms-list { display: grid; gap: 4px; margin: 0; padding: 0; list-style: none; }
.ms-row {
  display: grid;
  gap: 3px;
  inline-size: 100%;
  min-inline-size: 0;
  padding: 7px 9px;
  text-align: start;
  cursor: pointer;
  background: transparent;
  border: 1px solid transparent;
  border-radius: var(--radius-control, 8px);
}
.ms-row:hover { background: var(--hover-tint, var(--paper-deep)); border-color: var(--line); }
.ms-row:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: 1px; }
.ms-meta {
  display: flex;
  flex-wrap: wrap;
  gap: 2px 8px;
  align-items: baseline;
  min-inline-size: 0;
  font-size: 11.5px;
  color: var(--ink-faint, var(--chat-ink-faint));
}
.ms-channel { font-weight: 600; color: var(--ink-soft, var(--chat-ink-soft)); }
.ms-title {
  max-inline-size: 100%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--ink-soft, var(--chat-ink-soft));
}
.ms-time { font-family: var(--font-mono); font-size: var(--fs-micro, 11px); }
.ms-author::before { content: '·'; margin-inline-end: 8px; }
.ms-snippet { font-size: 12.5px; line-height: 1.55; color: var(--ink, var(--chat-ink)); overflow-wrap: anywhere; }
.ms-snippet mark { padding: 0 1px; background: color-mix(in srgb, var(--accent) 22%, transparent); color: inherit; border-radius: 3px; }
.ms-more {
  justify-self: start;
  min-block-size: 30px;
  padding-inline: 12px;
  font-size: 13px;
  color: var(--ink);
  cursor: pointer;
  background: var(--surface-card, var(--paper));
  border: 1px solid var(--line-strong, var(--line));
  border-radius: var(--radius-control, 8px);
}
.ms-more:hover { background: var(--hover-tint); }
.ms-more:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: 2px; }
</style>
