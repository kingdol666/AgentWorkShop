<script setup lang="ts">
/**
 * 节点清单 —— 筛选工具条(产线/设备/产线运行/状态/模板/驱动/数据时间/名称搜索)
 * + 实时告警与实时事件双面板 + 窗口化节点表。
 * 筛选态是页面的唯一副本(按引用下发并就地读写),窗口切片与占位高度由页面下发。
 */
import type { DaqNodeLive } from '@/app/composables/workshop/useDaqStream'
import { daqStateLabel, type RowState } from '@/app/utils/daq-state'
import type { LineView } from '#shared/dcw-protocol'

/** 筛选态(reactive 对象;useDaqFilters 持有) */
interface DaqFilters {
  lineId: string
  deviceId: string
  template: string
  driver: string
  lineRun: string
  state: string
  time: string
  search: string
}

defineProps<{
  rowStateOf: (node: DaqNodeLive) => RowState
  hasFilters: boolean
  lines: LineView[]
  boundDevices: Array<{ id: string, name: string, count: number }>
  templateOptions: Array<{ ref: string, count: number, label: string }>
  driverOptions: Array<{ kind: string, count: number, label: string }>
  filteredCount: number
  totalCount: number
  /** 实时事件轨(useOpsLog 的 recent;详情在 /logs) */
  opsRecent: Array<{ at: string, actor: string, action: string, actorKind: string, kind: string, summary: string }>
  opsKindLabel: (kind: string) => string
  opsTime: (at: string) => string
  /** 桌面表的窗口化切片 */
  visibleNodes: DaqNodeLive[]
  /** 手机卡列表用的全量过滤结果(不能复用虚拟窗口:手机端表 display:none,窗口会塌缩) */
  mobileNodes: DaqNodeLive[]
  padTopPx: number
  padBottomPx: number
  loading: boolean
  loaded: boolean
  error: string
}>()

const emit = defineEmits<{
  'clear-filters': []
  'open-add': []
  'open-templates': []
  'retry': []
}>()

/** 手持档默认收起筛选:7 个全宽下拉会先吃掉 400px 才看到节点。
 *  跨断点(旋转/拉伸)时同步:窄屏收起,宽屏展开,避免"筛选已生效却看不到入口"。 */
const { locale } = useI18n()
const zh = computed(() => locale.value.startsWith('zh'))
const filtersOpen = ref(true)
let media: MediaQueryList | null = null
const syncFilters = (): void => {
  if (media) filtersOpen.value = !media.matches
}
onMounted(() => {
  media = window.matchMedia('(max-width: 900px)')
  syncFilters()
  media.addEventListener('change', syncFilters)
})
onBeforeUnmount(() => {
  media?.removeEventListener('change', syncFilters)
})

/** 筛选态经 v-model 传入(与页面 useDaqFilters 同一 reactive 对象;下拉就地读写) */
const filters = defineModel<DaqFilters>('filters', { required: true })
/** <table> 引用(窗口计算用;由页面注入的 ref 承载) */
const tableEl = defineModel<HTMLTableElement | null>('tableEl', { required: true })
</script>

<template>
  <a-spin :spinning="loading">
    <section
      class="aw-tile table-card node-workspace"
      aria-labelledby="daq-nodes-title"
    >
      <header class="node-head">
        <div class="node-title">
          <h2 id="daq-nodes-title">
            {{ zh ? "采集节点" : "Acquisition nodes" }}
          </h2>
          <span class="count mono">{{ loaded && !error ? $t('daq.nodeCount', { shown: filteredCount, total: totalCount }) : '—' }}</span>
        </div>
        <div class="node-actions">
          <button
            type="button"
            class="aw-pill outline"
            @click="emit('open-templates')"
          >
            <span
              class="i-tabler-adjustments-horizontal"
              aria-hidden="true"
            />
            {{ $t('daq.k1f5cv0s018') }}
          </button>
          <button
            type="button"
            class="aw-pill"
            @click="emit('open-add')"
          >
            <span
              class="i-tabler-plus"
              aria-hidden="true"
            />
            {{ $t('daq.k1fn0ukb019') }}
          </button>
        </div>
      </header>
      <div class="tbl-toolbar">
        <div class="filter-primary">
          <label class="flt">
            <span>{{ $t('daq.k1fltsrc022') }}</span>
            <input
              v-model="filters.search"
              class="inp-sel flt-search"
              type="search"
              :placeholder="$t('daq.k1fltsph023')"
            >
          </label>

          <button
            type="button"
            class="flt-toggle"
            :aria-expanded="filtersOpen"
            aria-controls="daq-advanced-filters"
            @click="filtersOpen = !filtersOpen"
          >
            <span class="i-tabler-filter" />
            {{ $t('daq.filtersToggle') }}
            <span
              v-if="hasFilters"
              class="flt-on"
            />
            <span
              v-if="hasFilters"
              class="sr-only"
            >{{ $t('daq.filtersActive') }}</span>
          </button>
          <button
            v-if="hasFilters"
            class="mini-btn clear-btn"
            @click="emit('clear-filters')"
          >
            {{ $t('daq.k1fygck2066') }}
          </button>
        </div>
        <div
          v-show="filtersOpen"
          id="daq-advanced-filters"
          class="filters"
        >
          <label class="flt">
            <span>{{ $t('daq.k3wj9n051') }}</span>
            <select
              v-model="filters.lineId"
              class="inp-sel"
            >
              <option value="">
                {{ $t('daq.k1bkl9uj052') }}
              </option>
              <option
                v-for="l in lines"
                :key="l.id"
                :value="l.id"
              >
                {{ l.name }}
              </option>
              <option value="none">
                {{ $t('daq.k3ootr6053') }}
              </option>
            </select>
          </label>
          <label class="flt">
            <span>{{ $t('daq.k1i8rtqt054') }}</span>
            <select
              v-model="filters.deviceId"
              class="inp-sel"
            >
              <option value="">
                {{ $t('daq.k1bkw4m2055') }}
              </option>
              <option
                v-for="d in boundDevices"
                :key="d.id"
                :value="d.id"
              >
                {{ d.name }}({{ d.count }})
              </option>
              <option value="none">
                {{ $t('daq.k3own4q056') }}
              </option>
            </select>
          </label>
          <label
            class="flt"
            :title="$t('daq.khb8mru009')"
          >
            <span>{{ $t('daq.k1b2tkyv057') }}</span>
            <select
              v-model="filters.lineRun"
              class="inp-sel"
            >
              <option value="">
                {{ $t('daq.k3x4t1058') }}
              </option>
              <option value="on">
                {{ $t('daq.k1nxm3p7059') }}
              </option>
              <option value="off">
                {{ $t('daq.k1ulx34e060') }}
              </option>
            </select>
          </label>
          <label class="flt">
            <span>{{ $t('daq.k1iwdfef061') }}</span>
            <select
              v-model="filters.state"
              class="inp-sel"
            >
              <option value="">
                {{ $t('daq.k3x4t1058') }}
              </option>
              <option
                v-for="(label, key) in daqStateLabel"
                :key="key"
                :value="key"
              >
                {{ $t(label) }}
              </option>
            </select>
          </label>
          <label class="flt">
            <span>{{ $t('daq.k1flttpl010') }}</span>
            <select
              v-model="filters.template"
              class="inp-sel"
            >
              <option value="">
                {{ $t('daq.k1flttpl011') }}
              </option>
              <option
                v-for="t in templateOptions"
                :key="t.ref"
                :value="t.ref"
              >
                {{ t.label }}({{ t.count }})
              </option>
            </select>
          </label>
          <label class="flt">
            <span>{{ $t('daq.k1fltdrv012') }}</span>
            <select
              v-model="filters.driver"
              class="inp-sel"
            >
              <option value="">
                {{ $t('daq.k1fltdrv013') }}
              </option>
              <option
                v-for="d in driverOptions"
                :key="d.kind"
                :value="d.kind"
              >
                {{ d.label }}({{ d.count }})
              </option>
            </select>
          </label>
          <label
            class="flt"
            :title="$t('daq.k1flttim014')"
          >
            <span>{{ $t('daq.k1flttim015') }}</span>
            <select
              v-model="filters.time"
              class="inp-sel"
            >
              <option value="">
                {{ $t('daq.k1flttim016') }}
              </option>
              <option value="live">
                {{ $t('daq.k1timlv017') }}
              </option>
              <option value="hour">
                {{ $t('daq.k1timhr018') }}
              </option>
              <option value="day">
                {{ $t('daq.k1timdy019') }}
              </option>
              <option value="old">
                {{ $t('daq.k1timld020') }}
              </option>
              <option value="never">
                {{ $t('daq.k1timnv021') }}
              </option>
            </select>
          </label>
        </div>
      </div>
      <AwStateBlock
        v-if="error"
        state="error"
        :hint="error"
        :retry="() => emit('retry')"
        compact
      />
      <AwStateBlock
        v-else-if="loaded && filteredCount === 0"
        state="empty"
        :title="totalCount === 0 ? (zh ? '尚未配置采集节点' : 'No acquisition nodes configured') : $t('daq.k1w20qew076')"
        :hint="totalCount === 0 ? (zh ? '使用上方按钮添加第一个节点。' : 'Use Add Node above to add your first node.') : undefined"
        compact
      />
      <table
        v-show="filteredCount > 0"
        ref="tableEl"
        class="nodes-table daq-node-table"
      >
        <thead>
          <tr>
            <th>{{ $t('daq.k45uio067') }}</th>
            <th>{{ $t('daq.k42w8s068') }}</th>
            <th>{{ $t('daq.k3mv305069') }}</th>
            <th>{{ $t('daq.k1trnd001') }}</th>
            <th>{{ $t('daq.k1l6g2ga070') }}</th>
            <th>{{ $t('daq.k3zi0nf071') }}</th>
            <th>{{ $t('daq.k4a0la072') }}</th>
            <th>{{ $t('daq.k3wj9n051') }}</th>
            <th :title="$t('daq.k1runtipc131')">
              {{ $t('daq.k1b2tkyv057') }}
            </th>
            <th :title="$t('daq.k1prdrtip132')">
              {{ $t('daq.k1prodrc128') }}
            </th>
            <th>{{ $t('daq.k1i8rtqt054') }}</th>
            <th class="right">
              {{ $t('daq.k40aa6073') }}
            </th>
          </tr>
        </thead>
        <tbody>
          <!-- 上占位行:撑起"已滚过"的高度,让滚动条与真实全量列表一致 -->
          <tr
            v-if="padTopPx > 0"
            class="vs-pad"
            aria-hidden="true"
          >
            <td
              :colspan="12"
              :style="{ height: padTopPx + 'px' }"
            />
          </tr>
          <WorkshopDaqNodeRow
            v-for="n in visibleNodes"
            :key="n.id"
            :n="n"
            :row-state-of="rowStateOf"
          />
          <!-- 下占位行 -->
          <tr
            v-if="padBottomPx > 0"
            class="vs-pad"
            aria-hidden="true"
          >
            <td
              :colspan="12"
              :style="{ height: padBottomPx + 'px' }"
            />
          </tr>
        </tbody>
      </table>

      <div
        v-if="filteredCount > 0"
        class="daq-node-mobile"
      >
        <DaqNodeMobileList
          :nodes="mobileNodes"
          :row-state-of="rowStateOf"
          :lines="lines"
          :loaded="loaded"
        />
      </div>
      <details class="node-events">
        <summary>{{ $t('daq.k1evt002') }}</summary>
        <div class="ops-panels">
          <div class="ops-panel event-panel">
            <div class="panel-head">
              <span class="i-tabler-activity" />
              <b>{{ $t('daq.k1evt002') }}</b>
              <NuxtLink
                class="panel-link"
                to="/logs"
              >
                {{ $t('daq.k1evt003') }}<span class="i-tabler-arrow-right" />
              </NuxtLink>
            </div>
            <div class="panel-body">
              <p
                v-if="opsRecent.length === 0"
                class="panel-empty"
              >
                {{ $t('daq.k1evt004') }}
              </p>
              <div
                v-for="(r, i) in opsRecent"
                v-else
                :key="`${r.at}:${r.actor}:${r.action}:${i}`"
                class="evt-row"
              >
                <span class="mono dim t">{{ opsTime(r.at) }}</span>
                <span
                  class="src-badge"
                  :class="r.actorKind"
                >{{ r.actorKind === 'agent' ? 'Agent' : r.actorKind === 'user' ? $t('logs.src.user') : $t('logs.src.system') }}</span>
                <span
                  class="kind-chip"
                  :class="r.kind"
                >{{ opsKindLabel(r.kind) }}</span>
                <span
                  class="txt"
                  :title="r.summary"
                >{{ r.summary }}</span>
              </div>
            </div>
          </div>
        </div>
      </details>
    </section>
  </a-spin>
</template>

<style scoped>
.node-head, .node-title, .node-actions, .filter-primary { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; min-width: 0; }
.node-head { justify-content: space-between; padding: 10px 14px; background: var(--paper-raised); border-bottom: 1px solid var(--line); }
.node-title h2 { margin: 0; font-size: var(--fs-title); color: var(--ink); }
.node-title .count { margin: 0; padding: 0; color: var(--ink-soft); }
.node-workspace .tbl-toolbar { display: grid; grid-template-columns: minmax(0, 1fr); gap: 8px; }
.filter-primary { align-items: flex-end; }
.filter-primary .flt-toggle { display: inline-flex; align-items: center; gap: 6px; min-height: 32px; margin: 0; padding: 4px 9px; color: var(--ink); background: var(--paper-deep); border: 1px solid var(--line); border-radius: var(--radius-chip); cursor: pointer; }
.filter-primary .inp-sel { min-height: 32px; width: 100%; }
.filter-primary .flt { flex: 0 1 290px; min-width: 0; max-width: 100%; }
.node-workspace .daq-node-table th { font-size: 12px; letter-spacing: 0; color: var(--ink-soft); background: var(--paper-deep); }
.node-workspace .daq-node-table :deep(td), .node-workspace .daq-node-table th { padding-inline: 9px; }
.node-events { padding: 8px 14px; border-top: 1px solid var(--line); }
.node-events summary { cursor: pointer; color: var(--ink); font-weight: 600; }
.node-workspace :is(button, summary):focus-visible { outline: 2px solid var(--focus-ring); outline-offset: 2px; }
@media (max-width: 700px) {
  .node-head, .node-events { padding-inline: 12px; }
  .filter-primary .flt { flex: 1 1 128px; }
  .filter-primary .clear-btn { min-height: 44px; }
  .node-head .node-actions { flex: 1 1 auto; }
  .node-actions .aw-pill { flex: 1; }
  .node-actions .aw-pill, .filter-primary .flt-toggle, .filter-primary .inp-sel { min-height: 44px; max-width: 100%; white-space: normal; }
}
</style>
