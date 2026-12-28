<script setup lang="ts">
import type { AepHitlItem } from '#shared/workshop-protocol'
import type { DashboardIssue } from '@/app/pages/composables/useDashboardData'
import type { DaqAlarmRow } from '@/app/composables/workshop/useDaqStream'
import { alarmAge, alarmRuleView, splitAlarmNode } from '@/app/utils/alarm-presentation'

const props = withDefaults(defineProps<{
  alarms: DaqAlarmRow[]
  loaded: boolean
  failed: boolean
  units: Record<string, string>
  ackPending: Set<string>
  approvals?: AepHitlItem[]
  approvalCount?: number | null
  issues?: DashboardIssue[]
  lineNames?: Record<string, string>
  stopped: boolean
}>(), {
  approvals: () => [],
  issues: () => [],
  lineNames: () => ({}),
})
const emit = defineEmits<{ ack: [id: string], review: [item: AepHitlItem], retry: [] }>()

const { t, locale } = useI18n()
const expanded = ref(false)
const count = computed(() => props.alarms.length + props.approvals.length + props.issues.length + Number(props.stopped))
const alarmLimit = computed(() => expanded.value ? props.alarms.length : 4 - Number(!!props.approvals.length) - Number(!!props.issues.length || props.stopped))
const visible = computed(() => props.alarms.slice(0, alarmLimit.value))
const visibleApprovals = computed(() => expanded.value ? props.approvals : props.approvals.slice(0, 4 - visible.value.length - Number(!!props.issues.length || props.stopped)))
const visibleIssues = computed(() => expanded.value ? props.issues : props.issues.slice(0, 4 - visible.value.length - visibleApprovals.value.length))
const now = ref(Date.now())
let ageTimer: ReturnType<typeof setInterval> | undefined
onMounted(() => {
  ageTimer = setInterval(() => {
    now.value = Date.now()
  }, 30_000)
})
onBeforeUnmount(() => clearInterval(ageTimer))
const availability = computed(() => {
  const zh = locale.value.startsWith('zh')
  if (props.failed) {
    if (props.alarms.length) return zh ? '告警刷新失败，显示最近已知告警' : 'Could not refresh alarms. Showing last known alarms.'
    return props.loaded
      ? (zh ? '告警刷新失败，当前状态未知' : 'Could not refresh alarms. Current status is unknown.')
      : (zh ? '告警加载失败' : 'Could not load alarms.')
  }
  return props.loaded ? '' : (zh ? '正在加载告警…' : 'Loading alarms…')
})

function unitOf(a: DaqAlarmRow): string {
  const u = props.units?.[a.nodeId] ?? ''
  return u ? ` ${u}` : ''
}

function nodeOf(a: DaqAlarmRow): { device: string, channel: string } {
  return splitAlarmNode(a.nodeName)
}

function ruleText(a: DaqAlarmRow): string {
  const v = alarmRuleView(a.rule, a.value, a.threshold)
  const u = unitOf(a)
  if (v.relation === 'high') return `${t('home.alarm.high')} ${v.threshold}${u}`
  if (v.relation === 'low') return `${t('home.alarm.low')} ${v.threshold}${u}`
  return a.rule
}

function ageText(iso: string): string {
  const age = alarmAge(iso, now.value)
  if (age.unit === 'now') return t('home.alarm.now')
  if (age.unit === 'minute') return t('home.alarm.minutes', { p0: age.n })
  if (age.unit === 'hour') return t('home.alarm.hours', { p0: age.n })
  if (age.unit === 'day') return t('home.alarm.days', { p0: age.n })
  return ''
}

function fullTime(iso: string): string {
  const d = new Date(iso)
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleString()
}
</script>

<template>
  <section
    id="dashboard-queue"
    class="aq aw-bench"
    tabindex="-1"
  >
    <header class="aw-bench-hd">
      <h2 class="aw-bench-title">
        {{ t('home.overview.pending') }}
      </h2>
      <button
        v-if="count > 4"
        type="button"
        :aria-expanded="expanded"
        @click="expanded = !expanded"
      >
        {{ t(expanded ? 'home.overview.less' : 'home.overview.more') }} ({{ count }})
      </button>
      <NuxtLink
        v-else
        to="/daq"
      >
        {{ t('home.shift.queue') }}
        <i class="i-tabler-arrow-right" />
      </NuxtLink>
    </header>

    <div
      v-if="availability"
      class="notice"
      :class="{ warning: failed }"
      role="status"
    >
      <i :class="failed ? 'i-tabler-alert-triangle' : 'i-tabler-clock'" />
      {{ availability }}
      <button
        v-if="failed"
        type="button"
        @click="emit('retry')"
      >
        {{ t('common.stateRetry') }}
      </button>
    </div>

    <div
      v-if="count"
      class="queue-list"
    >
      <article
        v-for="a in visible"
        :key="a.id"
        class="row"
      >
        <NuxtLink
          class="target"
          :to="`/daq/${encodeURIComponent(a.nodeId)}`"
          :title="a.nodeName"
        >
          <span class="icon danger"><i class="i-tabler-alert-triangle" /></span>
          <span class="description">
            <b>{{ nodeOf(a).device || a.nodeName }} {{ nodeOf(a).channel }}</b>
            <span>
              <strong>{{ alarmRuleView(a.rule, a.value, a.threshold).value }}{{ unitOf(a) }}</strong>
              {{ ruleText(a) }} ·
              <time
                :datetime="a.createdAt"
                :title="fullTime(a.createdAt)"
              >{{ ageText(a.createdAt) }}</time>
            </span>
            <small v-if="a.escalation > 0">{{ t('home.alarm.escalated', { p0: a.escalation }) }}</small>
          </span>
        </NuxtLink>
        <button
          type="button"
          class="ack"
          data-testid="alarm-ack"
          :disabled="ackPending.has(a.id)"
          :aria-label="`${t('home.overview.ack')} · ${a.nodeName}`"
          :title="t('home.overview.ackHint')"
          @click="emit('ack', a.id)"
        >
          {{ t('home.shift.ack') }}
        </button>
      </article>

      <button
        v-for="item in visibleApprovals"
        :key="`${item.kind}:${item.id}`"
        type="button"
        class="row"
        :title="item.title"
        @click="emit('review', item)"
      >
        <span class="icon warning"><i class="i-tabler-clipboard-check" /></span>
        <span class="description">
          <b>{{ item.title || t('home.overview.review') }}</b>
          <span>{{ [item.lineId && lineNames[item.lineId], item.agentName, t('home.overview.approval')].filter(Boolean).join(' · ') }}</span>
        </span>
        <i class="i-tabler-chevron-right" />
      </button>

      <NuxtLink
        v-if="stopped"
        to="/daq"
        class="row"
      >
        <span class="icon warning"><i class="i-tabler-player-pause" /></span>
        <b>{{ t('home.overview.stopped') }}</b>
        <i class="i-tabler-chevron-right" />
      </NuxtLink>
      <NuxtLink
        v-for="{ node, reason } in visibleIssues"
        :key="node.id"
        class="row"
        :to="`/daq/${encodeURIComponent(node.id)}`"
        :title="node.name"
      >
        <span
          class="icon"
          :class="reason === 'failed' || reason === 'overLimit' ? 'danger' : 'info'"
        ><i class="i-tabler-activity" /></span>
        <span class="description">
          <b>{{ node.name }} · {{ t(`home.overview.${reason}`) }}</b>
          <span>{{ lineNames[node.lineId] || '—' }} · {{ t('home.overview.lastReading') }} {{ node.lastAt ? ageText(node.lastAt) : '—' }}</span>
        </span>
        <i class="i-tabler-chevron-right" />
      </NuxtLink>
    </div>
    <div
      v-else-if="loaded && !failed"
      class="empty"
      role="status"
    >
      <i class="i-tabler-bell-check" />
      {{ t('home.shift.empty') }}
    </div>
    <div
      v-if="approvalCount === null"
      class="notice"
    >
      <i class="i-tabler-clock" />
      {{ t('home.overview.approvalUnknown') }}
    </div>
  </section>
</template>

<style scoped>
.aq { display: flex; flex-direction: column; scroll-margin-top: 16px; }
.aq .aw-bench-hd { flex-wrap: wrap; align-items: center; justify-content: space-between; margin-bottom: 4px; }
.aq button { padding: 0; font: inherit; text-align: left; cursor: pointer; background: none; border: 0; }
.aq button:disabled { opacity: 0.6; cursor: wait; }
.aq header a, .aq header button, .notice button {
  display: inline-flex;
  gap: 4px;
  align-items: center;
  min-height: 36px;
  font-size: 14px;
  font-weight: 600;
  color: var(--accent);
}
.queue-list { max-height: 272px; overflow: auto; scrollbar-width: thin; }
.aq .row, .target { display: flex; gap: 12px; align-items: center; min-width: 0; color: var(--ink); }
.aq .row { width: 100%; min-height: 66px; padding: 8px 0; font-size: 14px; }
.aq .row + .row { border-top: 1px solid var(--line); }
.aq .row:hover { background: var(--paper); }
.aq .row:focus-visible, .target:focus-visible { outline-offset: -2px; }
.target, .description { flex: 1; }
.description { display: grid; min-width: 0; gap: 4px; font-size: 13px; line-height: 1.5; color: var(--ink-soft); overflow-wrap: anywhere; }
.description b { font-size: 15px; font-weight: 600; color: var(--ink); }
.description small { font-size: 13px; }
.description strong, .danger { color: var(--tone-danger-dot); }
.icon, .aq i { flex: none; }
.icon { display: grid; place-items: center; width: 36px; height: 36px; font-size: 20px; border-radius: var(--radius-control); }
.icon.danger { background: var(--tone-danger-bg); }
.icon.warning { color: var(--tone-warning-dot); background: var(--tone-warning-bg); }
.icon.info { color: var(--tone-info-dot); background: var(--tone-info-bg); }
.row > i { margin-left: auto; font-size: 17px; color: var(--ink-soft); }
.aq .ack {
  flex: none;
  min-width: 52px;
  min-height: 36px;
  padding: 0 8px;
  font-size: 14px;
  font-weight: 550;
  color: var(--accent);
  text-align: center;
  border: 1px solid var(--line-strong);
  border-radius: var(--radius-control);
}
.aq .ack:enabled:hover { border-color: var(--accent); }
.notice, .empty { display: flex; gap: 8px; align-items: center; padding: 8px 0; font-size: 14px; color: var(--ink-soft); }
.notice.warning { color: var(--tone-warning-dot); }
.empty { flex: 1; flex-direction: column; justify-content: center; }
.empty i { font-size: 30px; color: var(--ink-faint); }
@media (max-width: 1023px) {
  .empty { flex-direction: row; justify-content: flex-start; }
  .empty i { font-size: 18px; }
}
@media (max-width: 767px), (pointer: coarse) {
  .aq .ack, .aq header a, .aq header button, .notice button { min-height: 44px; }
  .aq .row, .target { gap: 8px; }
  .icon { width: 28px; height: 32px; font-size: 17px; }
  .queue-list { max-height: 44vh; }
}
</style>
