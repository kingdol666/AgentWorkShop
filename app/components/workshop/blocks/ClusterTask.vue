<script setup lang="ts">
/**
 * 任务集群 — 同任务状态链(去重连续)+ 最新进度条 + assignee。
 * 状态链为 SUBMITTED → ASSIGNED → WORKING → WAITING → COMPLETED 等。
 */
import { computed } from 'vue'
import { useEntitiesStore } from '@/app/stores/workshop/entities'
import type { EventBlock } from '@/app/composables/workshop/useEventBlocks'

const { t } = useI18n()

const props = defineProps<{ block: EventBlock }>()

const entities = useEntitiesStore()
const cid = computed(() => props.block.events[0]?.channelId ?? '')

const states = computed(() => {
  const out: string[] = []
  for (const e of props.block.events) {
    const s = e.type === 'task.status'
      ? (e.payload as { state?: string }).state
      : e.type === 'task.paused' ? 'PAUSED' : e.type === 'task.resumed' ? 'RESUMED' : undefined
    if (!s) continue
    if (out[out.length - 1] !== s) out.push(s)
  }
  return out
})
const title = computed(() => {
  const ev = props.block.events.find(e => e.type === 'task.status' || e.type === 'task.progress')
  const tid = props.block.taskId ?? ''
  const savedTitle = (ev?.payload as { title?: string } | undefined)?.title
  return savedTitle || entities.taskTitle(cid.value, tid)
})
const assignee = computed(() => {
  const ev = props.block.events.find(e => e.type === 'task.status' && (e.payload as { assigneeId?: string }).assigneeId)
  return ev ? entities.agentName(cid.value, (ev.payload as { assigneeId?: string }).assigneeId) : ''
})
const progress = computed(() => {
  for (let index = props.block.events.length - 1; index >= 0; index -= 1) {
    const event = props.block.events[index]!
    if (event.type !== 'task.progress' && event.type !== 'task.status') continue
    const { progress, state } = event.payload as { progress?: number, state?: string }
    if (state === 'COMPLETED') return 100
    if (typeof progress === 'number' && Number.isFinite(progress)) return Math.max(0, Math.min(100, progress))
  }
  return undefined
})
const STATE_TONE: Record<string, string> = {
  SUBMITTED: 'var(--tone-neutral-dot)',
  ASSIGNED: 'var(--tone-info-dot)',
  WORKING: 'var(--tone-info-dot)',
  WAITING: 'var(--tone-warning-dot)',
  PAUSED: 'var(--tone-warning-dot)',
  RESUMED: 'var(--tone-info-dot)',
  COMPLETED: 'var(--tone-success-dot)',
  FAILED: 'var(--tone-danger-dot)',
  CANCELED: 'var(--tone-neutral-dot)',
}
const toneOf = (state?: string) => (state && STATE_TONE[state]) || 'var(--tone-neutral-dot)'

/**
 * 状态人类语言(open-tag State Language 移植):状态不只靠颜色,chip 同时给出
 * 人类短语 + 等宽枚举代码(标识符可读可复制)。关键区分:"COMPLETED = 经 lead
 * 验收的完成"(completion gate)——executor 跑完只是 WORKING→终态迁移,不是完成。
 */
const STATE_LABEL: Record<string, string> = {
  SUBMITTED: t('clusterTask.k3n8lhn001'),
  ASSIGNED: t('clusterTask.k3n8mf0002'),
  WORKING: t('clusterTask.k3o5tz9003'),
  WAITING: t('clusterTask.k1hpsvap004'),
  COMPLETED: t('clusterTask.k10w8u89005'),
  FAILED: t('clusterTask.k4u7566006'),
  CANCELED: t('clusterTask.k3n5vg5007'),
}
const labelOf = (state: string) => {
  if (state === 'PAUSED') return t('workshopActivity.paused')
  if (state === 'RESUMED') return t('workshopActivity.resumed')
  return STATE_LABEL[state] ?? state
}
</script>

<template>
  <div class="task-cluster">
    <div class="task-heading">
      <span
        class="i-tabler-list-check task-icon"
        aria-hidden="true"
      />
      <span class="task-title">{{ title }}</span>
      <span
        v-if="assignee"
        class="task-assignee"
      >→ {{ assignee }}</span>
      <a-progress
        v-if="progress !== undefined"
        :percent="progress"
        :stroke-color="toneOf(states[states.length - 1])"
        trail-color="var(--paper-tint)"
        size="small"
        class="progress"
        :show-info="true"
      />
    </div>
    <ol
      v-if="states.length"
      class="task-states"
    >
      <li
        v-for="(state, index) in states"
        :key="`${index}:${state}`"
      >
        <span
          v-if="index > 0"
          class="i-tabler-chevron-right chain-arrow"
          aria-hidden="true"
        />
        <span
          class="state-chip"
          :data-state="state"
          :aria-current="index === states.length - 1 ? 'step' : undefined"
          :title="$t('clusterTask.kfwdcd4008', { p0: state })"
        >
          <span
            class="state-dot"
            :style="{ background: toneOf(state) }"
            aria-hidden="true"
          />
          <span>{{ labelOf(state) }}</span>
          <span class="state-code">{{ state }}</span>
        </span>
      </li>
    </ol>
  </div>
</template>

<style scoped>
.task-cluster { min-width: 0; padding: 2px 6px 5px; }
.task-heading {
  display: flex;
  gap: 2px 8px;
  align-items: center;
  flex-wrap: wrap;
  min-height: 26px;
  font-size: 12px;
  line-height: 1.5;
  overflow-wrap: anywhere;
}
.task-icon { flex: 0 0 14px; font-size: 14px; color: var(--ink-faint); }
.task-title { min-width: 0; font-weight: 600; color: var(--ink-soft); }
.task-assignee { font-size: 11px; color: var(--ink-faint); }
.progress { flex: 0 1 140px; min-width: 0; margin: 0 !important; }
.task-states {
  display: flex;
  flex-wrap: wrap;
  gap: 2px 5px;
  margin: 0;
  margin-inline-start: 7px;
  padding: 2px 0 2px 14px;
  border-inline-start: 1px solid var(--line);
  list-style: none;
}
.task-states li, .state-chip { display: inline-flex; align-items: baseline; gap: 5px; min-width: 0; }
.state-chip { flex-wrap: wrap; font-size: 11px; color: var(--ink-soft); overflow-wrap: anywhere; }
.state-chip[aria-current] { color: var(--ink); font-weight: 600; }
.state-code { font: 10px/1.4 var(--font-mono); color: var(--ink-faint); }
.state-dot { flex: 0 0 5px; align-self: center; width: 5px; height: 5px; border-radius: 50%; }
.chain-arrow { flex: 0 0 auto; font-size: 10px; color: var(--ink-faint); }
</style>
