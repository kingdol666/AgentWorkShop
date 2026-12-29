<script setup lang="ts">
/**
 * 产线卡片 —— 总览栅格的最小单元。
 * 运行态由父级以 props 下发(server 权威),卡片自身不持有任何副本:
 * 编辑/删除/快捷启停一律 emit 回页面,卡片保持纯呈现。
 */
import { computed } from 'vue'
import type { LineCard } from '../../pages/dcw/types'
import type { LineRunState, RecipeView } from '#shared/dcw-protocol'

type DcwSnapshotStatus = 'unloaded' | 'refreshing' | 'fresh' | 'stale'

const props = defineProps<{
  snapshotFresh: boolean
  snapshotStatus: DcwSnapshotStatus
  card: LineCard
  state: LineRunState
  /** 本产线可选配方(继承自产品;页内派生后下发) */
  recipes: RecipeView[]
  quickBusy: string
  /** 本产线待确认的本地调整数(经验采集;0/未传不显示角标) */
  pendingExp?: number
}>()

const snapshotUnknown = computed(() => props.snapshotStatus === 'refreshing' || props.snapshotStatus === 'stale')

const emit = defineEmits<{
  edit: [card: LineCard]
  remove: [card: LineCard]
  start: [card: LineCard]
  stop: [card: LineCard]
}>()

/** 待机卡的配方选择(逐线记忆;归属页面的 quickPick)。
 *  类型允许 undefined:父级用 `Record<string, string>` 逐线下发,未选过的那条线本来就没有值
 *  (noUncheckedIndexedAccess 下索引结果是 string | undefined),模板里已有 `!pick` 兜底。 */
const pick = defineModel<string | undefined>('pick')
const selection = computed({
  get: () => props.recipes.some(r => r.id === pick.value && r.params.length) ? pick.value : '',
  set: (value: string | undefined) => {
    pick.value = value
  },
})
const setupHint = computed(() => {
  if (!props.card.products) return 'dcw.setupProduct'
  if (!props.recipes.length) return 'dcw.setupRecipe'
  return props.recipes.some(r => r.params.length) ? '' : 'dcw.setupParams'
})
</script>

<template>
  <div
    class="line-card aw-liftable"
    :class="{ idle: !state.active }"
    :style="{ '--lc': card.line.color }"
  >
    <div class="lc-head">
      <div class="lc-ident">
        <span class="lc-dot" />
        <b
          class="lc-name"
          :title="card.line.name"
        >{{ card.line.name }}</b>
      </div>
      <div class="lc-flags">
        <span
          class="lc-mode"
          :class="{ auto: card.line.controlMode === 'auto' }"
          :title="$t(card.line.controlMode === 'observe' ? 'dcw.observeHint' : card.line.controlMode === 'auto' ? 'dcw.autoHint' : 'dcw.manualHint')"
        >{{ $t(card.line.controlMode === 'observe' ? 'dcw.observeMode' : card.line.controlMode === 'auto' ? 'dcw.autoMode' : 'dcw.manualMode') }}</span>
        <span
          class="lc-state"
          :class="{ on: state.active }"
        >{{ state.active ? $t('dcw.k1eox1el055') : $t('dcw.k149r6y7059') }}</span>
        <span
          v-if="pendingExp"
          class="badge warn-badge"
          :title="$t('expConfirm.badgeTip', { p0: pendingExp })"
        >{{ pendingExp }}</span>
      </div>
      <div class="lc-acts">
        <button
          class="lc-act"
          :aria-label="$t('common.edit')"
          :title="$t('common.edit')"
          @click="emit('edit', card)"
        >
          <span class="i-tabler-pencil" />
        </button>
        <button
          class="lc-act danger"
          :aria-label="$t('dcw.k3xakp026')"
          :title="$t('dcw.k3xakp026')"
          @click="emit('remove', card)"
        >
          <span class="i-tabler-trash" />
        </button>
      </div>
    </div>
    <small
      v-if="state.active"
      class="lc-run mono"
    >{{ state.productName }} · {{ state.recipeName }} · {{ $t('dcw.k3zz0f052') }} {{ state.taggedSamples }}</small>
    <small
      v-else
      class="lc-run dim"
      :class="{ ph: !card.line.description }"
    >{{ card.line.description || $t(setupHint || 'dcw.k18moyq1056') }}</small>
    <div class="lc-stats mono">
      <span>{{ $t('dcw.controlsCount') }} <b>{{ card.nodes }}</b></span>
      <span>{{ $t('dcw.k3waz1012') }} <b>{{ card.products }}</b></span>
      <span>{{ $t('dcw.k48grv013') }} <b>{{ card.recipes }}</b></span>
    </div>
    <div class="lc-ctl">
      <template v-if="!state.active && !snapshotUnknown">
        <select
          v-model="selection"
          class="inp"
          :disabled="recipes.length === 0"
          :title="$t(setupHint || 'dcw.k1dhaby4003')"
          :aria-label="$t('dcw.k48grv013')"
        >
          <option value="">
            {{ recipes.length ? $t('dcw.kutxzsz057') : $t('dcw.k1elczt9060') }}
          </option>
          <option
            v-for="r in recipes"
            :key="r.id"
            :value="r.id"
            :disabled="r.params.length === 0"
          >
            {{ r.name }}({{ r.params.length }})
          </option>
        </select>
        <button
          class="pill-btn"
          :disabled="!snapshotFresh || quickBusy === card.line.id || !selection || !!setupHint"
          :title="!selection ? $t(setupHint || 'dcw.k1dhaby4003') : undefined"
          @click="emit('start', card)"
        >
          {{ $t('dcw.k149b4vg014') }}
        </button>
      </template>
      <template v-else>
        <a-popconfirm
          v-if="snapshotUnknown"
          :title="$t('dcwDetail.stopConfirmTitle')"
          :ok-text="$t('common.stopLine')"
          :cancel-text="$t('common.cancel')"
          :ok-button-props="{ danger: true }"
          placement="topRight"
          @confirm="emit('stop', card)"
        >
          <button
            class="pill-btn stop"
            :disabled="quickBusy === card.line.id"
          >
            {{ $t('dcw.k148rclf015') }}
          </button>
        </a-popconfirm>
        <button
          v-else
          class="pill-btn stop"
          :disabled="quickBusy === card.line.id"
          @click="emit('stop', card)"
        >
          {{ $t('dcw.k148rclf015') }}
        </button>
      </template>
    </div>
    <NuxtLink
      class="lc-manage"
      :to="`/dcw/${card.line.id}`"
    >
      {{ $t('dcw.k1fwqw5g016') }}
    </NuxtLink>
  </div>
</template>

<style scoped>
.line-card { min-width: 0; gap: 12px; padding: 16px; }
.line-card .lc-name { font-size: 16px; color: var(--ink); white-space: normal; overflow-wrap: anywhere; }
.lc-head { grid-template-columns: minmax(0, 1fr) auto; gap: 6px; }
.lc-acts { grid-column: 2; grid-row: 1; }
.lc-act { width: 30px; height: 30px; font-size: 16px; opacity: 1; }
.lc-flags { grid-row: 2; grid-column: 1 / -1; flex-wrap: wrap; gap: 10px; }
.lc-mode, .lc-state { font-size: 12px; }
.line-card .lc-run { min-height: 20px; overflow-wrap: anywhere; font-size: 13px; color: var(--ink-soft); opacity: 1; }
.lc-stats { display: grid; grid-template-columns: 1.5fr 1fr 1fr; gap: 6px; padding-block: 10px; margin-top: auto; border-block: 1px solid var(--line); }
.lc-stats span { display: flex; flex-direction: column-reverse; gap: 3px; font: 12px/1.35 var(--font-body); color: var(--ink-soft); }
.lc-stats b { font: 600 20px/1.2 var(--font-mono); }
.lc-ctl .inp, .lc-ctl .pill-btn { min-height: 36px; font-size: 13px; }
.lc-manage { color: var(--accent); font-size: 14px; }
@media (max-width: 900px), (pointer: coarse) {
  .lc-act { width: 44px; height: 44px; }
  .lc-ctl .inp, .lc-ctl .pill-btn, .lc-manage { min-height: 44px; }
  .line-card { gap: 8px; padding: 12px; }
}
</style>
