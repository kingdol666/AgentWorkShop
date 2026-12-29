<script setup lang="ts">
/**
 * 控制器总控条 —— 第一行 控制/指标/操作,第二行 产线状态带。
 * 控制器与 meta 是 useDaqStream 的全局单例(直接引用,不复制);
 * 启停/周期下发与面板开合回抛页面。
 */
import type { DaqInfraState } from '@/app/composables/workshop/useDaqStream'
import type { LineView } from '#shared/dcw-protocol'

/** 控制器状态(useDaqStream 内部结构;此处按消费面收窄) */
interface DaqControllerState {
  running: boolean
  defaultIntervalMs: number
  defaultPublishIntervalMs: number
  nodesTotal: number
  nodesOnline: number
}

/** 后端能力自描述(控制器条只消费指标与基础设施态) */
interface DaqMetaState {
  tsdb: string
  queue: string
  produced: number
  consumed: number
  dropped: number
  tsdbDropped?: number
  samplesStored: number
  infra?: DaqInfraState
}

defineProps<{
  meta: DaqMetaState
  ready: boolean
  linesReady: boolean
  /** 产线清单(状态带逐线一 pill;运行态走 lineStateOf 回调) */
  lines: LineView[]
  lineStateOf: (lineId: string) => { active: boolean, productName: string | null, recipeName: string | null }
}>()

const { locale } = useI18n()
const zh = computed(() => locale.value.startsWith('zh'))

const emit = defineEmits<{
  /** 模板实际只发 pause/resume;类型契约与实现对齐(此前声明的 start/stop 是 dead API) */
  action: [action: 'pause' | 'resume']
  config: [intervalMs: number, publishIntervalMs: number]
}>()

/** 控制器状态经 v-model 传入(与页面同一 reactive 对象) */
const controller = defineModel<DaqControllerState>('controller', { required: true })

/**
 * 周期草稿 + 应用(交互宪法:未保存的编辑不得泄漏到全局单例)。
 * 此前 v-model 就地写 controller.defaultIntervalMs —— 输入中途,/daq/[id] 与
 * 仪表盘等其它消费方已经读到未保存值。现在编辑只进草稿,点「应用」才 emit config。
 */
const intervalDraft = ref('')
const publishDraft = ref('')
watch(() => controller.value.defaultIntervalMs, () => {
  intervalDraft.value = ''
})
watch(() => controller.value.defaultPublishIntervalMs, () => {
  publishDraft.value = ''
})

const clampInterval = (v: number): number => Math.min(60000, Math.max(200, Math.round(v)))
const intervalDirty = computed(() => {
  const n = Number(intervalDraft.value)
  return intervalDraft.value !== '' && Number.isFinite(n) && clampInterval(n) !== controller.value.defaultIntervalMs
})
const publishDirty = computed(() => {
  const n = Number(publishDraft.value)
  return publishDraft.value !== '' && Number.isFinite(n) && clampInterval(n) !== controller.value.defaultPublishIntervalMs
})
const cyclesDirty = computed(() => intervalDirty.value || publishDirty.value)

function applyCycles(): void {
  if (!cyclesDirty.value) return
  const iv = intervalDirty.value ? clampInterval(Number(intervalDraft.value)) : controller.value.defaultIntervalMs
  const pv = publishDirty.value ? clampInterval(Number(publishDraft.value)) : controller.value.defaultPublishIntervalMs
  emit('config', iv, pv)
}
</script>

<template>
  <section
    id="daq-controller"
    class="aw-tile ctrl-card"
    aria-labelledby="daq-controller-title"
  >
    <div class="global-scope">
      <div>
        <h2 id="daq-controller-title">
          {{ zh ? "全局采集控制" : "Global acquisition control" }}
        </h2>
        <p>{{ zh ? "作用于所有已启用的采集节点，不会启停产线。" : "Applies to all enabled DAQ nodes. Does not start or stop line runs." }}</p>
      </div>
      <div
        v-if="ready"
        class="global-action"
      >
        <span
          class="global-state"
          :class="{ paused: !controller.running }"
        >{{ controller.running ? (zh ? "采集已启用" : "Acquisition enabled") : (zh ? "采集已暂停" : "Acquisition paused") }}</span>
        <a-popconfirm
          v-if="controller.running"
          :title="$t('daq.pauseAllConfirm')"
          :ok-text="$t('common.confirm')"
          :cancel-text="$t('common.cancel')"
          @confirm="emit('action', 'pause')"
        >
          <button
            type="button"
            class="aw-pill danger"
            :title="$t('daq.k1snap145')"
          >
            <span class="i-tabler-player-pause" />
            {{ $t('daq.kpui00095') }}
          </button>
        </a-popconfirm>
        <button
          v-else
          type="button"
          class="aw-pill outline"
          :title="$t('daq.k1snap145')"
          @click="emit('action', 'resume')"
        >
          <span class="i-tabler-player-play" />
          {{ $t('daq.knxpdpt111') }}
        </button>
      </div>
      <span
        v-else
        class="global-state"
      >{{ zh ? "控制器状态不可用" : "Controller status unavailable" }}</span>
    </div>

    <details
      v-if="ready"
      class="ctrl-settings"
    >
      <summary>{{ zh ? "采集周期与管线指标" : "Acquisition intervals and pipeline metrics" }}</summary>
      <div class="ctrl-row">
        <div class="ctrl-left">
          <label class="cycle mono">
            {{ $t('daq.k1ifahxj016') }}
            <input
              v-model="intervalDraft"
              type="number"
              min="200"
              max="60000"
              step="100"
              :placeholder="String(controller.defaultIntervalMs)"
              :class="{ dirty: intervalDirty }"
              @keyup.enter="applyCycles"
            >ms
          </label>
          <label
            class="cycle mono"
            :title="$t('daq.k1e8lcoo001')"
          >
            {{ $t('daq.k1if98n0017') }}
            <input
              v-model="publishDraft"
              type="number"
              min="0"
              max="60000"
              step="100"
              :placeholder="String(controller.defaultPublishIntervalMs)"
              :class="{ dirty: publishDirty }"
              @keyup.enter="applyCycles"
            >ms
          </label>
          <button
            v-if="cyclesDirty"
            class="aw-pill apply-btn"
            :title="$t('daq.applyCyclesTip')"
            @click="applyCycles"
          >
            <span class="i-tabler-check" />
            {{ $t('daq.applyCycles') }}
          </button>
        </div>
        <div class="ctrl-right">
          <span class="ctrl-metrics mono">
            <span>{{ $t('daq.k45uio067') }} {{ controller.nodesOnline }}/{{ controller.nodesTotal }}</span>
            <span class="sep">·</span>
            <span :title="$t('daq.k1yztsu4002')">{{ $t('daq.k3xagp087') }} {{ meta.produced }}</span>
            <span class="sep">·</span>
            <span :title="$t('daq.ko09iha003')">{{ $t('daq.k427eu088') }} {{ meta.consumed }}</span>
            <span class="sep">·</span>
            <span
              :class="{ warn: (meta.dropped ?? 0) > 0 }"
              :title="$t('daq.k1droptip135')"
            >{{ $t('daq.k3w8go089') }} {{ meta.dropped }}</span>
            <template v-if="meta.tsdbDropped">
              <span class="sep">·</span>
              <span class="warn">{{ $t('daq.storageDrops') }} {{ meta.tsdbDropped }}</span>
            </template>
            <span class="sep">·</span>
            <span :title="$t('daq.kj1jbmw004')">{{ $t('daq.k3wusd090') }} {{ meta.samplesStored }}</span>
          </span>
        </div>
      </div>
    </details>
    <!-- 产线状态带:单行横向滚动,每产线一枚 pill(空心点=待机 / 实心呼吸点=运行中) -->
    <div
      v-if="linesReady"
      class="line-strip"
    >
      <span class="strip-label">
        <span class="i-tabler-route" />
        {{ $t('daq.k1b2o3b6020') }}<small class="mono">{{ lines.length }}</small>
      </span>
      <div class="strip-scroll">
        <NuxtLink
          v-for="l in lines"
          :key="l.id"
          class="line-pill"
          :class="{ on: lineStateOf(l.id).active }"
          :style="{ '--lc': l.color }"
          :to="`/dcw/${l.id}`"
          :title="lineStateOf(l.id).active
            ? $t('daq.k3v957u120', { p0: l.name, p1: lineStateOf(l.id).productName, p2: lineStateOf(l.id).recipeName })
            : $t('daq.k1x7jnru121', { p0: l.name })"
        >
          <span class="lp-dot" />
          <b>{{ l.name }}</b>
          <span class="sr-only">{{ lineStateOf(l.id).active ? $t('dcw.k1eox1el055') : $t('dcw.k149r6y7059') }}</span>
        </NuxtLink>
        <NuxtLink
          v-if="lines.length === 0"
          class="line-pill"
          to="/dcw"
        >
          <span class="lp-dot" />
          <b>{{ $t('daq.k1el12b1022') }}</b>
        </NuxtLink>
      </div>
    </div>
  </section>
</template>

<style scoped>
.ctrl-card { scroll-margin-top: 16px; margin: 0; }
.global-scope {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 10px 18px;
  padding: 10px 12px;
  border-inline-start: 3px solid var(--tone-warning-dot);
  background: var(--paper-deep);
}
.global-scope h2 { margin: 0; font-size: var(--fs-title); color: var(--ink); }
.global-scope p { margin: 3px 0 0; color: var(--ink-soft); overflow-wrap: anywhere; }
.global-action { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
.global-state { color: var(--ink-soft); font-size: 12px; }
.global-state.paused { color: var(--tone-warning-dot); }
.ctrl-settings summary { padding: 5px 0; cursor: pointer; color: var(--ink); font-weight: 600; }
.ctrl-settings .ctrl-row { margin-top: 8px; }
.global-scope button:focus-visible, .ctrl-settings summary:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: 2px; }
@media (max-width: 640px) {
  .global-action { width: 100%; justify-content: space-between; }
  .global-action .aw-pill { min-height: 40px; max-width: 100%; white-space: normal; }
}

/* 草稿态:未保存输入描警示边,与应用按钮成对出现(区别于已生效值) */
.cycle input.dirty {
  border-color: var(--tone-warning-dot);
  color: var(--tone-warning-dot);
}
.apply-btn {
  border: 1px solid var(--tone-warning-dot);
  color: var(--tone-warning-dot);
  background: var(--tone-warning-bg);
}
</style>
