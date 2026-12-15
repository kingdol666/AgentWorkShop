<script setup lang="ts">
/**
 * 统一操作流水:分类统计条 + 垂直时间线(新→旧)。
 *
 * 每条 = 分类色轨 + 图标 + 摘要 + 操作者徽章(Agent/用户/系统)+ 时间;
 * 写控行带结构化变更(prevValue → eng),行内可展开完整详情 JSON。
 * 数据由页面传入(REST 快照 + WS 实时帧合并后的同一数组)。
 */
import { computed, ref } from 'vue'
import { ackOf, classifyOpsRow, CATEGORY_ICONS, diffOf, type OperationCategory } from '@/app/pages/operations/composables/useOperationsFeed'
import type { OpsLogRow } from '@/app/composables/workshop/useOpsLog'
import { formatLocalClock } from '@/app/composables/workshop/useLocalTime'

const props = defineProps<{
  rows: OpsLogRow[]
  loading: boolean
  error: string
  /** 当前激活的分类筛选(统计 chip 高亮;空 = 未筛选) */
  activeKind?: string
}>()

const expandedId = ref<number | null>(null)

/* 操作流水一次合并 200 条(快照 + WS),整条直出是 1.2 万像素的单页。
 * 25 条/页:保留"最近发生了什么"的密度,同时给出稳定的翻页参照。 */
const PAGE_SIZE = 25
const page = ref(1)
const pagedRows = computed(() =>
  props.rows.slice((page.value - 1) * PAGE_SIZE, page.value * PAGE_SIZE),
)

function toggle(row: OpsLogRow): void {
  expandedId.value = expandedId.value === row.id ? null : row.id
}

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
  for (const r of props.rows) {
    const c = catOf(r)
    out[c] = (out[c] ?? 0) + 1
  }
  return CAT_ORDER.filter(c => out[c]).map(c => ({ key: c, count: out[c] ?? 0 }))
}

const emit = defineEmits<{ filter: [key: OperationCategory] }>()
/** 统计 chip 点击 = 按该分类筛选(此前注释自认"留待后续"的死交互,2026-11-06 启用) */
function onStatClick(key: OperationCategory): void {
  emit('filter', key)
}
</script>

<template>
  <section class="ops-stream">
    <!-- 分类统计:当前流水的构成(点击即按该分类筛选语义留待后续;此处只读) -->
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
      v-else-if="loading && rows.length === 0"
      class="stream-state"
    >
      <span class="i-tabler-loader-2 spin" />
      {{ $t('operations.loading') }}
    </div>
    <div
      v-else-if="rows.length === 0"
      class="stream-state"
    >
      <span class="i-tabler-activity-heartbeat" />
      {{ $t('operations.empty') }}
    </div>

    <ol
      v-else
      class="stream-list"
    >
      <li
        v-for="row in pagedRows"
        :key="`${row.id}-${row.at}-${row.action}`"
        class="op-row"
        :class="[catOf(row), { open: expandedId === row.id }]"
      >
        <button
          class="op-main"
          :disabled="!row.detailJson"
          @click="toggle(row)"
        >
          <span class="op-icon">
            <span :class="CATEGORY_ICONS[catOf(row)]" />
          </span>
          <span class="op-body">
            <span class="op-top">
              <span class="op-cat">{{ $t(`operations.cat.${catOf(row)}`) }}</span>
              <span
                v-if="ackOf(row)"
                class="op-ack"
                :class="ackOf(row)"
                :title="$t('operations.ackTitle')"
              >{{ $t(`operations.ack.${ackOf(row)}`) }}</span>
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
              <template v-if="diffOf(row)">
                <span class="op-diff mono">
                  <del v-if="diffOf(row)!.prev != null">{{ diffOf(row)!.prev }}</del>
                  <template v-if="diffOf(row)!.prev != null"> → </template>
                  <ins>{{ diffOf(row)!.next }}</ins>
                  <span
                    v-if="!diffOf(row)!.ok"
                    class="op-diff-bad"
                  >✕</span>
                </span>
              </template>
              <span class="op-action mono">{{ row.action }}</span>
            </span>
          </span>
          <time class="op-time mono">{{ formatLocalClock(row.at, true) }}</time>
        </button>
        <pre
          v-if="expandedId === row.id && row.detailJson"
          class="op-detail mono"
        >{{ detailOf(row) || $t('operations.noDetail') }}</pre>
      </li>
    </ol>

    <div
      v-if="rows.length > 0"
      class="stream-foot"
    >
      <span class="stream-total">{{ $t('operations.totalCount', { n: rows.length }) }}</span>
      <a-pagination
        v-model:current="page"
        :page-size="PAGE_SIZE"
        :total="rows.length"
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
  padding: 5px 9px; font-size: 11.5px; color: var(--ink-soft);
  background: var(--paper-deep);
  border: 1px solid var(--line); border-radius: var(--radius-chip);
  cursor: pointer; font-family: inherit;
}
.stream-stat:hover { border-color: var(--line-strong); color: var(--ink); }
.stream-stat.active { border-color: var(--accent); color: var(--accent); background: color-mix(in srgb, var(--accent) 8%, var(--paper-deep)); }
.stream-stat b { font-size: 12.5px; color: var(--ink); }
.stream-stat small { font-size: 11px; color: var(--ink-faint); }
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

.op-main { display: grid; grid-template-columns: 26px minmax(0, 1fr) auto; gap: 8px; align-items: center; width: 100%; padding: 8px 10px; color: inherit; text-align: left; background: transparent; border: 0; cursor: default; }
.op-main:not(:disabled) { cursor: pointer; }
.op-main:not(:disabled):hover { background: var(--hover-tint); }
.op-icon { display: grid; place-items: center; width: 22px; height: 22px; font-size: 14px; color: var(--ink-faint); }
.op-row.write .op-icon { color: var(--accent-amber); }
.op-row.daq .op-icon { color: var(--accent-moss); }
.op-row.aml .op-icon { color: var(--accent-violet); }
.op-row.recipe .op-icon { color: var(--accent-cobalt); }
.op-row.rollback .op-icon { color: var(--accent-vermilion); }
.op-row.alarm .op-icon { color: var(--tone-danger-dot); }

.op-body { display: flex; flex-direction: column; gap: 3px; min-width: 0; }
.op-top { display: flex; align-items: baseline; gap: 8px; min-width: 0; }
.op-cat { flex: none; padding: 1px 7px; font: 11px var(--font-mono); letter-spacing: .06em; color: var(--ink-soft); background: color-mix(in srgb, var(--ink) 7%, transparent); border-radius: var(--radius-chip); }
.op-ack {
  flex: none; padding: 1px 7px; font: 11px var(--font-mono); letter-spacing: .04em;
  color: var(--ink-soft); background: color-mix(in srgb, var(--ink) 5%, transparent);
  border: 1px solid var(--line); border-radius: var(--radius-chip);
}
.op-ack.readback-verified { color: var(--tone-success-dot); border-color: color-mix(in srgb, var(--tone-success-dot) 45%, var(--line)); }
.op-ack.echo-ack { color: var(--tone-warning-dot); border-color: color-mix(in srgb, var(--tone-warning-dot) 45%, var(--line)); }
.op-ack.transport-ack { color: var(--tone-info-dot); border-color: color-mix(in srgb, var(--tone-info-dot) 45%, var(--line)); }
.op-ack.unverified { color: var(--tone-danger-dot); border-color: color-mix(in srgb, var(--tone-danger-dot) 45%, var(--line)); }
.op-summary { overflow: hidden; font-size: 12.5px; color: var(--ink); text-overflow: ellipsis; white-space: nowrap; }
.op-sub { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; font-size: 11.5px; color: var(--ink-faint); }
.op-actor.agent { color: var(--tone-info-dot); }
.op-actor.user { color: var(--ink-soft); }
.op-diff { display: inline-flex; align-items: center; gap: 4px; font-size: 11px; }
.op-diff del { color: var(--ink-faint); }
.op-diff ins { color: var(--tone-success-dot); text-decoration: none; }
.op-diff-bad { color: var(--tone-danger-dot); }
.op-action { overflow: hidden; max-width: 260px; text-overflow: ellipsis; white-space: nowrap; }
.op-time { flex: none; font-size: 11px; color: var(--ink-faint); }

/* 流水页脚:总数 + 分页 */
.stream-foot {
  display: flex;
  gap: 12px;
  align-items: center;
  justify-content: space-between;
  padding-top: 10px;
  margin-top: 6px;
  border-top: 1px solid var(--divider-hair);
}
.stream-total { font-family: var(--font-mono); font-size: 11.5px; color: var(--ink-faint); font-variant-numeric: tabular-nums; }

.op-detail { overflow: auto; max-height: 220px; margin: 0 10px 10px 44px; padding: 8px 10px; font-size: 11.5px; line-height: 1.5; color: var(--ink-soft); background: var(--paper-deep); border: 1px solid var(--line); border-radius: var(--radius-control); }

@media (max-width: 640px) {
  /* 时间线没有时间 = 审计不可信:窄屏保留时间列,压缩图标列宽度(2026-11-06 修复);
   * 摘要改两行折行:单行省略号在窄屏会截掉批次号等关键信息 */
  .op-main { grid-template-columns: 18px minmax(0, 1fr) auto; }
  .op-icon { width: 18px; }
  .op-time { font-size: var(--fs-micro); }
  .op-summary {
    white-space: normal;
    display: -webkit-box;
    -webkit-line-clamp: 2;
    -webkit-box-orient: vertical;
  }
  .op-detail { margin-left: 10px; }
}
</style>
