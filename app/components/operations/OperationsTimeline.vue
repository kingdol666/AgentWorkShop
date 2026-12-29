<script setup lang="ts">
/**
 * 统一操作流水:分类统计条 + 垂直时间线(新→旧)。
 *
 * 每条 = 分类色轨 + 图标 + 摘要 + 操作者徽章(Agent/用户/系统)+ 时间;
 * 写控行带结构化变更(prevValue → eng),行内可展开完整详情 JSON。
 * 数据由页面传入(REST 快照 + WS 实时帧合并后的同一数组)。
 */
import { computed, onMounted, onUnmounted, ref, shallowRef, watch } from 'vue'
import { receiptOf } from '@/app/pages/dcw/composables/writeReceipt'
import { useLogsScope } from '@/app/pages/logs/composables/useLogsScope'
import { ackOf, classifyOpsRow, CATEGORY_ICONS, diffOf, operationKey, type OperationCategory } from '@/app/pages/operations/composables/useOperationsFeed'
import type { OpsLogRow } from '@/app/composables/workshop/useOpsLog'
import { formatLocalClock, formatLocalStamp } from '@/app/composables/workshop/useLocalTime'

const props = defineProps<{
  rows: OpsLogRow[]
  loading: boolean
  error: string
  /** 当前激活的分类筛选(统计 chip 高亮;空 = 未筛选) */
  activeKind?: string
  queryVersion: number
}>()

const expandedId = ref('')
const { lineName } = useLogsScope()
const top = ref<HTMLElement>()
const history = shallowRef<OpsLogRow[]>()
const visibleRows = computed(() => history.value ?? props.rows)
const pendingCount = computed(() => {
  if (!history.value) return 0
  const seen = new Set(history.value.map(operationKey))
  return props.rows.filter(r => !seen.has(operationKey(r))).length
})
let observer: IntersectionObserver | undefined

/* 操作流水一次合并 200 条(快照 + WS),整条直出是 1.2 万像素的单页。
 * 25 条/页:保留"最近发生了什么"的密度,同时给出稳定的翻页参照。 */
const PAGE_SIZE = 25
const page = ref(1)
const pagedRows = computed(() =>
  visibleRows.value.slice((page.value - 1) * PAGE_SIZE, page.value * PAGE_SIZE).map((row) => {
    const write = row.action.startsWith('dcw.write.')
    const diff = write ? diffOf(row) : null
    const receipt = write
      ? receiptOf({
          ack: ackOf(row) ?? undefined,
          ok: row.action === 'dcw.write.rejected' ? false : diff?.ok,
        })
      : null
    return { row, key: operationKey(row), diff, receipt }
  }),
)

function freeze() {
  if (!history.value && props.rows.length) history.value = props.rows.slice()
}

function showLatest() {
  page.value = 1
  expandedId.value = ''
  history.value = undefined
}

function toggle(key: string, row: OpsLogRow) {
  expandedId.value = expandedId.value === key ? '' : key
  if (expandedId.value) {
    freeze()
    emit('expand', row)
  }
  else if (page.value === 1 && !pendingCount.value) history.value = undefined
}

watch(page, (n) => {
  if (n > 1) freeze()
  else showLatest()
})
watch(() => props.queryVersion, showLatest)
onMounted(() => {
  if (!top.value || typeof IntersectionObserver === 'undefined') return
  observer = new IntersectionObserver(([entry]) => {
    if (!entry) return
    if (entry.boundingClientRect.bottom < 0) freeze()
    else if (entry.isIntersecting && page.value === 1 && !expandedId.value && !pendingCount.value) history.value = undefined
  })
  observer.observe(top.value)
})
onUnmounted(() => observer?.disconnect())

function catOf(row: OpsLogRow): OperationCategory {
  return classifyOpsRow(row)
}

function detailOf(row: OpsLogRow): string {
  if (!row.detailJson) return ''
  try {
    return JSON.stringify(JSON.parse(row.detailJson), null, 2)
  }
  catch {
    return row.detailJson
  }
}

const CAT_ORDER: OperationCategory[] = ['write', 'daq', 'aml', 'recipe', 'rollback', 'alarm', 'line', 'manual', 'analysis', 'system']
function statsPairs(): Array<{ key: OperationCategory, count: number }> {
  const out: Record<string, number> = {}
  for (const r of visibleRows.value) {
    const c = catOf(r)
    out[c] = (out[c] ?? 0) + 1
  }
  return CAT_ORDER.filter(c => out[c]).map(c => ({ key: c, count: out[c] ?? 0 }))
}

const emit = defineEmits<{ filter: [key: OperationCategory], expand: [row: OpsLogRow] }>()
/** 统计 chip 点击 = 按该分类筛选(此前注释自认"留待后续"的死交互,2026-11-06 启用) */
function onStatClick(key: OperationCategory): void {
  emit('filter', key)
}
</script>

<template>
  <section class="ops-stream">
    <div ref="top" />
    <button
      v-if="pendingCount"
      class="new-records pill-btn"
      type="button"
      @click="showLatest(); top?.scrollIntoView({ block: 'start' })"
    >
      <span class="i-tabler-arrow-up" />
      {{ $t('operations.newRecords', { n: pendingCount }) }}
    </button>
    <div
      v-if="rows.length > 0"
      class="stream-stats"
    >
      <button
        v-for="s in statsPairs()"
        :key="s.key"
        type="button"
        class="stream-stat"
        :class="[{ active: activeKind === s.key }, s.key]"
        :title="$t('operations.filterByCat', { cat: $t(`operations.cat.${s.key}`) })"
        @click="onStatClick(s.key)"
      >
        <span :class="CATEGORY_ICONS[s.key]" />
        <b class="mono">{{ s.count }}</b>
        <small>{{ $t(`operations.cat.${s.key}`) }}</small>
      </button>
    </div>

    <div
      v-if="error"
      class="stream-state error"
    >
      <span class="i-tabler-alert-circle" />
      {{ error }}
    </div>
    <div
      v-if="!error && loading && rows.length === 0"
      class="stream-state"
    >
      <span class="i-tabler-loader-2 spin" />
      {{ $t('operations.loading') }}
    </div>
    <div
      v-else-if="!error && rows.length === 0"
      class="stream-state"
    >
      <span class="i-tabler-activity-heartbeat" />
      {{ $t('operations.empty') }}
    </div>

    <ol
      v-if="visibleRows.length"
      class="stream-list"
    >
      <li
        v-for="{ row, key, diff, receipt } in pagedRows"
        :key="key"
        class="op-row"
        :class="[catOf(row), { open: expandedId === key }]"
      >
        <button
          class="op-main"
          :disabled="!row.detailJson && !(row.id === 0 && receipt)"
          :aria-expanded="expandedId === key"
          @click="toggle(key, row)"
        >
          <span class="op-icon">
            <span :class="CATEGORY_ICONS[catOf(row)]" />
          </span>
          <span class="op-body">
            <span class="op-top">
              <span class="op-cat">{{ $t(`operations.cat.${catOf(row)}`) }}</span>
              <strong class="op-line">{{ lineName(row.lineId) || row.lineId }}</strong>
              <DcwReceiptBadge
                v-if="receipt"
                :receipt="receipt"
              >{{ $t(`operations.ack.${receipt}`) }}</DcwReceiptBadge>
              <span
                class="op-summary"
                :title="row.summary"
              >{{ row.summary || row.action }}</span>
            </span>
            <span class="op-sub">
              <span
                class="op-actor"
                :class="row.actorKind"
              >{{ row.actorKind === 'agent' ? $t('operations.actorAgent') : row.actorKind === 'user' ? $t('operations.actorUser') : $t('operations.actorSystem') }} · {{ row.actorName }}</span>
              <span
                v-if="diff && (diff.prev != null || diff.next != null)"
                class="op-diff"
              >
                <span>{{ diff.prev ?? $t('operations.previousUnknown') }}</span>
                <span aria-hidden="true">→</span>
                <b>{{ $t('dcwDetail.target') }} {{ diff.next ?? '—' }} {{ diff.unit }}</b>
              </span>
              <span v-if="diff?.message && receipt !== 'readback-verified'">{{ diff.message }}</span>
            </span>
          </span>
          <time
            class="op-time mono"
            :datetime="row.at"
          >{{ formatLocalStamp(row.at).slice(0, 10) }} <b>{{ formatLocalClock(row.at) }}</b></time>
        </button>
        <pre
          v-if="expandedId === key"
          class="op-detail mono"
        >{{ row.action }} · {{ row.targetId }}
        {{ detailOf(row) || $t('operations.noDetail') }}</pre>
      </li>
    </ol>

    <div
      v-if="rows.length > 0"
      class="stream-foot"
    >
      <span class="stream-total">{{ $t('operations.totalCount', { n: visibleRows.length }) }}</span>
      <a-pagination
        v-model:current="page"
        :page-size="PAGE_SIZE"
        :total="visibleRows.length"
        :show-size-changer="false"
        :show-less-items="true"
        size="small"
      />
    </div>
  </section>
</template>

<style scoped>
.ops-stream {
  padding: 12px 14px;
  background: var(--surface-card);
  border: 1px solid var(--line);
  border-radius: var(--radius-panel);
}
.stream-stats { display: flex; flex-wrap: wrap; gap: 6px; margin-bottom: 10px; }
.stream-stat {
  display: inline-flex; align-items: center; gap: 6px;
  min-height: 36px; padding: 6px 10px; font-size: 13px; color: var(--ink-soft);
  background: var(--paper-deep);
  border: 1px solid var(--line); border-radius: var(--radius-chip);
  cursor: pointer; font-family: inherit;
}
.stream-stat:hover { border-color: var(--line-strong); color: var(--ink); }
.stream-stat.active { border-color: var(--accent); color: var(--accent); background: color-mix(in srgb, var(--accent) 8%, var(--paper-deep)); }
.stream-stat b { font-size: 14px; color: var(--ink); }
.stream-stat small { font-size: 13px; color: var(--ink-faint); }
.stream-stat.write span:first-child { color: var(--accent-amber); }
.stream-stat.daq span:first-child { color: var(--accent-moss); }
.stream-stat.aml span:first-child { color: var(--accent-violet); }
.stream-stat.alarm span:first-child { color: var(--tone-danger-dot); }
.stream-stat.rollback span:first-child { color: var(--accent-vermilion); }
.stream-stat.recipe span:first-child { color: var(--accent-cobalt); }

.stream-state { display: flex; align-items: center; justify-content: center; gap: 8px; min-height: 120px; font-size: 12px; color: var(--ink-faint); }
.stream-state.error { color: var(--tone-danger-dot); }
.spin { animation: opsSpin 1.1s linear infinite; }
@keyframes opsSpin { to { transform: rotate(360deg); } }

.stream-list { list-style: none; margin: 0; padding: 0; }
.op-row { border-left: 2px solid var(--line-strong); margin: 0 0 4px; border-radius: 6px; background: color-mix(in srgb, var(--paper-deep) 40%, transparent); }
.op-row.write { border-left-color: var(--accent-amber); }
.op-row.daq { border-left-color: var(--accent-moss); }
.op-row.aml { border-left-color: var(--accent-violet); }
.op-row.recipe { border-left-color: var(--accent-cobalt); }
.op-row.rollback { border-left-color: var(--accent-vermilion); }
.op-row.alarm { border-left-color: var(--tone-danger-dot); background: color-mix(in srgb, var(--tone-danger-dot) 7%, transparent); }

.op-main { display: grid; grid-template-columns: 26px minmax(0, 1fr) auto; gap: 8px; align-items: center; width: 100%; padding: 12px; color: inherit; text-align: left; background: transparent; border: 0; cursor: default; }
.op-main:not(:disabled) { cursor: pointer; }
.op-main:not(:disabled):hover { background: var(--hover-tint); }
.op-icon { display: grid; place-items: center; width: 22px; height: 22px; font-size: 14px; color: var(--ink-faint); }
.op-row.write .op-icon { color: var(--accent-amber); }
.op-row.daq .op-icon { color: var(--accent-moss); }
.op-row.aml .op-icon { color: var(--accent-violet); }
.op-row.recipe .op-icon { color: var(--accent-cobalt); }
.op-row.rollback .op-icon { color: var(--accent-vermilion); }
.op-row.alarm .op-icon { color: var(--tone-danger-dot); }

.op-body { display: flex; flex-direction: column; gap: 6px; min-width: 0; overflow-wrap: anywhere; }
.op-top { display: flex; align-items: baseline; gap: 8px; min-width: 0; }
.op-cat { flex: none; padding: 1px 7px; font-size: 13px; letter-spacing: .06em; color: var(--ink-soft); background: color-mix(in srgb, var(--ink) 7%, transparent); border-radius: var(--radius-chip); }
.op-line { color: var(--ink); font-size: 14px; overflow-wrap: anywhere; }
.new-records { position: sticky; top: 8px; z-index: 2; display: flex; margin: 0 auto; }
.op-summary { overflow: hidden; font-size: 14px; color: var(--ink); text-overflow: ellipsis; white-space: nowrap; }
.op-sub { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; font-size: 13px; color: var(--ink-faint); }
.op-actor.agent { color: var(--tone-info-dot); }
.op-actor.user { color: var(--ink-soft); }
.op-diff { display: inline-flex; flex-wrap: wrap; align-items: center; gap: 6px; font-size: 14px; font-variant-numeric: tabular-nums; }
.op-diff b { color: var(--ink); }
.op-time { display: grid; justify-items: end; gap: 4px; font-size: 13px; color: var(--ink-soft); }
.op-time b { color: var(--ink); font-variant-numeric: tabular-nums; }

/* 流水页脚:总数 + 分页 */
.stream-foot {
  display: flex;
  gap: 12px;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  padding-top: 10px;
  margin-top: 6px;
  border-top: 1px solid var(--divider-hair);
}
.stream-total { font-family: var(--font-mono); font-size: 13px; color: var(--ink-faint); font-variant-numeric: tabular-nums; }

.op-detail { overflow: auto; max-height: 220px; margin: 0 10px 10px 44px; padding: 8px 10px; font-size: 13px; line-height: 1.5; color: var(--ink-soft); background: var(--paper-deep); border: 1px solid var(--line); border-radius: var(--radius-control); }

@media (max-width: 640px) {
  .ops-stream { padding: 8px; }
  .op-main { grid-template-columns: 18px minmax(0, 1fr); padding: 10px 8px; }
  .op-icon { width: 18px; }
  .op-time { grid-row: 1; grid-column: 2; display: flex; gap: 8px; }
  .op-body { grid-column: 1 / -1; }
  .op-summary { white-space: normal; }
  .op-detail { margin-left: 10px; }
  .stream-stat { min-height: 44px; }
}
@media (prefers-reduced-motion: reduce) { .spin { animation: none; } }
</style>
