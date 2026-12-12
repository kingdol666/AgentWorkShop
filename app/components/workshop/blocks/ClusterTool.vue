<script setup lang="ts">
import { computed, ref } from 'vue'
import { isAgentToolBlock } from '#shared/agent-blocks'
import ActivityDisclosure from './ActivityDisclosure.vue'
import { TOOL_META, type EventBlock } from '@/app/composables/workshop/useEventBlocks'
import { projectToolCalls } from '@/app/composables/workshop/event-blocks/tool-calls'
import { timestampMs } from '@/app/composables/workshop/event-blocks/text-utils'
import { useVisibleInterval } from '@/app/composables/workshop/useVisibleInterval'

const props = defineProps<{ block: EventBlock }>()
const { t } = useI18n()
// Replayed payloads reach this component verbatim: validate before projection.
const events = computed(() => props.block.events.filter((event) => {
  if (event.type !== 'agent.block') return true
  return isAgentToolBlock((event.payload as { block?: unknown }).block)
}))
const calls = computed(() => projectToolCalls(events.value).map((call) => {
  const summary = call.resultSummary
  const result = summary ? t(`workshopActivity.resultSummary.${summary.kind}`, { n: 'count' in summary ? summary.count : 0 }) : call.result
  return {
    ...call,
    result,
    hasDetails: Boolean(call.args || result),
    state: call.state === 'running' && props.block.settled ? 'unknown' as const : call.state,
  }
}))
const latestPlan = computed(() => calls.value.findLast(call => call.todos && call.state !== 'error'))
const counts = computed(() => {
  const status = { running: 0, ok: 0, error: 0, unknown: 0 }
  for (const call of calls.value) status[call.state] += 1
  return status
})
const states = ['running', 'ok', 'error', 'unknown'] as const
const visibleStates = computed(() => states.filter(state => counts.value[state] > 0))

// 运行中耗时:同步工具迟迟不返回时,界面持续显示"执行中 · N 秒",
// 证明回合没有卡死(而不是一个静止的"执行中"永远挂着)。
const now = ref(Date.now())
useVisibleInterval(() => {
  if (calls.value.some(call => call.state === 'running')) now.value = Date.now()
}, 1000, { bgMs: 30_000 })
const startedAt = computed(() => new Map(events.value.map(event => [event.seq, timestampMs(event.at)])))
function elapsedOf(call: { seq: number, state: string, endSeq?: number }): string {
  const started = startedAt.value.get(call.seq)
  if (!started) return ''
  if (call.state === 'running') {
    const seconds = Math.max(0, Math.floor((now.value - started) / 1000))
    return seconds >= 1 ? t('workshopActivity.elapsed', { n: seconds }) : ''
  }
  // 完成态耗时:结束帧时间 − 开始帧时间;结果行保留真实执行时长。
  if (!call.endSeq) return ''
  const ended = startedAt.value.get(call.endSeq)
  if (!ended) return ''
  const seconds = Math.max(0, Math.round((ended - started) / 1000))
  return seconds >= 1 ? t('workshopActivity.elapsed', { n: seconds }) : ''
}
const stateIcon = {
  running: 'i-tabler-circle-dashed',
  ok: 'i-tabler-check',
  error: 'i-tabler-alert-circle',
  unknown: 'i-tabler-minus',
}
const todoIcon = {
  pending: 'i-tabler-circle',
  in_progress: 'i-tabler-circle-dot',
  completed: 'i-tabler-circle-check',
}
</script>

<template>
  <ActivityDisclosure
    v-if="calls.length"
    class="tool-cluster"
    icon="i-tabler-tool"
    :label="$t('workshopActivity.tools')"
  >
    <template #detail>
      <span class="tool-counts">
        <span
          v-for="state in visibleStates"
          :key="state"
          class="tool-count"
          :data-state="state"
        >
          <span
            :class="stateIcon[state]"
            aria-hidden="true"
          />
          {{ $t(`workshopActivity.toolCounts.${state}`, { n: counts[state] }) }}
        </span>
      </span>
    </template>
    <component
      :is="call.hasDetails ? 'details' : 'div'"
      v-for="call in calls"
      :key="call.seq"
      class="tool-call"
      :data-state="call.state"
    >
      <component
        :is="call.hasDetails ? 'summary' : 'div'"
        class="tool-row"
      >
        <span
          class="tool-icon"
          :class="TOOL_META[call.tool]?.icon ?? 'i-tabler-tool'"
          aria-hidden="true"
        />
        <span class="tool-label">
          <span class="tool-name">{{ call.tool }}</span>
          <span
            v-if="call.args && !call.result"
            class="tool-preview"
            aria-hidden="true"
          >{{ call.args }}</span>
          <span
            v-if="call.result"
            class="tool-preview is-result"
          >{{ call.result }}</span>
        </span>
        <span
          class="tool-state"
          :data-state="call.state"
          :title="call.state === 'running' ? $t('workshopActivity.waitingResult') : undefined"
        >
          <span
            :class="stateIcon[call.state]"
            aria-hidden="true"
          />
          {{ $t(`workshopActivity.toolState.${call.state}`) }}<template v-if="elapsedOf(call)">
            · {{ elapsedOf(call) }}
          </template>
        </span>
        <span
          class="i-tabler-chevron-right tool-chevron"
          :class="{ 'is-hidden': !call.hasDetails }"
          aria-hidden="true"
        />
      </component>
      <div
        v-if="call.hasDetails"
        class="tool-detail"
      >
        <pre
          v-if="call.args"
          class="tool-args"
        >{{ call.args }}</pre>
        <div
          v-if="call.result"
          class="tool-result"
        >
          <span class="tool-result-label">{{ $t('workshopActivity.result') }}</span>
          <pre>{{ call.result }}</pre>
        </div>
      </div>
    </component>
    <div
      v-if="latestPlan?.todos?.length"
      class="tool-plan"
    >
      <div class="tool-plan-heading">
        <span
          class="i-tabler-checklist"
          aria-hidden="true"
        />
        {{ $t('workshopActivity.todo') }}
      </div>
      <ul class="tool-checklist">
        <li
          v-for="(item, index) in latestPlan.todos"
          :key="index"
          :data-status="item.status"
        >
          <span
            :class="todoIcon[item.status]"
            aria-hidden="true"
          />
          <span>{{ item.text }}</span>
          <span class="todo-state">{{ $t(`workshopActivity.todoState.${item.status}`) }}</span>
        </li>
      </ul>
    </div>
  </ActivityDisclosure>
</template>

<style scoped>
.tool-counts { display: inline-flex; flex-wrap: wrap; gap: 0 8px; }
.tool-count, .tool-state {
  display: inline-flex;
  gap: 4px;
  align-items: center;
  white-space: nowrap;
}
.tool-count > span, .tool-state > span { color: var(--call-tone, var(--ink-faint)); }
[data-state='ok'] { --call-tone: var(--tone-success-dot); }
[data-state='error'] { --call-tone: var(--tone-danger-dot); }
[data-state='running'] { --call-tone: var(--tone-info-dot); }
.tool-call { min-width: 0; }
.tool-row {
  display: grid;
  grid-template-columns: 14px minmax(0, 1fr) auto 12px;
  gap: 6px;
  align-items: center;
  min-height: 28px;
  padding: 2px 6px 2px 0;
  color: var(--ink-faint);
  list-style: none;
  border-radius: var(--radius-chip);
}
summary.tool-row { cursor: pointer; }
summary.tool-row::-webkit-details-marker { display: none; }
summary.tool-row:hover { background: var(--hover-tint); }
summary.tool-row:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: -1px; }
.tool-icon { font-size: 14px; }
.tool-label { display: flex; gap: 0 8px; flex-wrap: wrap; align-items: baseline; min-width: 0; }
.tool-name { font: 500 12px/1.5 var(--font-mono); color: var(--ink-soft); overflow-wrap: anywhere; }
.tool-preview {
  flex: 1 1 5em;
  min-width: 0;
  overflow: hidden;
  font: 11px/1.5 var(--font-mono);
  text-overflow: ellipsis;
  white-space: nowrap;
}
/* 工具结果摘要在折叠行内直接可见(不再只在展开后);与参数预览同列换行 */
.tool-preview.is-result { flex: 1 1 100%; color: var(--ink-soft); }
.tool-call[data-state='error'] .tool-preview.is-result { color: var(--tone-danger-dot); }
.tool-state { font-size: 11px; }
.tool-call:is([data-state='running'], [data-state='error']) .tool-name { color: var(--ink); }
.tool-call[data-state='error'] .tool-state { color: var(--call-tone); }
.tool-chevron { font-size: 12px; }
.tool-chevron.is-hidden { visibility: hidden; }
.tool-call[open] .tool-chevron { transform: rotate(90deg); }
.tool-call[open] .tool-preview { display: none; }
.tool-detail {
  display: grid;
  gap: 6px;
  min-width: 0;
  margin-block: 1px 5px;
  margin-inline-start: 20px;
  padding: 6px 8px;
  background: var(--paper-deep);
  border: 1px solid var(--line);
  border-radius: var(--radius-chip);
}
.tool-args, .tool-result pre {
  margin: 0;
  font: 12px/1.55 var(--font-mono);
  color: var(--ink-soft);
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
.tool-result-label { display: block; margin-block-end: 2px; font-size: 11px; color: var(--ink-faint); }
.tool-plan { min-width: 0; margin-block: 4px; padding-block: 4px; border-block-start: 1px solid var(--line); }
.tool-plan-heading {
  display: flex;
  gap: 6px;
  align-items: center;
  margin-block-end: 2px;
  font-size: 12px;
  font-weight: 600;
  color: var(--ink-soft);
}
.tool-plan-heading > span { flex: 0 0 14px; font-size: 14px; }
.tool-checklist { margin: 0; padding: 0; list-style: none; }
.tool-checklist li {
  display: grid;
  grid-template-columns: 14px minmax(0, 1fr) auto;
  gap: 6px;
  align-items: baseline;
  min-height: 23px;
  padding-inline-end: 6px;
  font-size: 12px;
  color: var(--ink-soft);
  overflow-wrap: anywhere;
}
.tool-checklist li > :first-child { color: var(--ink-faint); }
.tool-checklist [data-status='in_progress'] > :first-child { color: var(--tone-info-dot); }
.tool-checklist [data-status='completed'] > :first-child { color: var(--tone-success-dot); }
.todo-state { font-size: 11px; color: var(--ink-faint); }
</style>
