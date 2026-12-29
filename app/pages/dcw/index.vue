<script setup lang="ts">
/**
 * 产线运营控制台(DCW Console)—— /dcw 总览页。
 * 后端能力自描述 + 产线清单(状态/产品/Recipe 计数)、卡片上的快捷启停、
 * 产线增删改与控制模板目录;点进 /dcw/[id] 进入单产线专业控制台。
 *
 * 页面只做编排:数据/动作在 composables,栅格与弹窗在 components,
 * 样式在 dcw-page.css(与原 <style scoped> 逐字一致的全局层)。
 */
import { computed, ref } from 'vue'
import { DCW_LINE_COLORS } from '#shared/dcw-protocol'
import { useDcwStream } from '~/composables/workshop/useDcwStream'
import { useDcwCards } from './composables/useDcwCards'
import { useDcwFilter } from './composables/useDcwFilter'
import { useDcwLineMutations } from './composables/useDcwLineMutations'
import { useDcwQuickActions } from './composables/useDcwQuickActions'
import { useExpConfirmations } from './composables/useExpConfirmations'
import './dcw-page.css'

const { t, locale } = useI18n()
const zh = computed(() => locale.value.startsWith('zh'))

const dcw = useDcwStream()
void dcw.load()

// ---------- 产线总览(卡片/未归属计数) ----------
const { cards, unassignedCount, recipesOf } = useDcwCards()

// ---------- 清单筛选(94 条历史线的管理页:导航先于遍历) ----------
const { filterState, searchText, runningCount, shownCards } = useDcwFilter(cards)

// ---------- 新建产线(默认色按现有产线数轮转) ----------
const nextColor = computed(() => DCW_LINE_COLORS[dcw.lines.length % DCW_LINE_COLORS.length] ?? '#3aa0ff')

// ---------- 新建/编辑/删除与卡片快捷启停 ----------
const { createOpen, createSaving, createError, openCreate, doCreateLine, editOpen, editSaving, editError, editTarget, openEdit, doEditLine, delOpen, delBusy, delErr, delPurge, delCard, openDelete, doDeleteLine } = useDcwLineMutations()
const { quickBusy, quickErr, quickPick, quickStart, quickStop } = useDcwQuickActions(t)

// ---------- 本地调整待确认角标(一次拉全量 pending,前端按产线分组计数;60s 节拍,避免逐行请求) ----------
const { items: expPending } = useExpConfirmations({ intervalMs: 60_000 })
const pendingExpByLine = computed<Record<string, number>>(() => {
  const map: Record<string, number> = {}
  for (const c of expPending.value)
    map[c.lineId] = (map[c.lineId] ?? 0) + 1
  return map
})

// ---------- 控制模板管理 ----------
const tplOpen = ref(false)
</script>

<template>
  <div class="page">
    <div class="aw-page-head">
      <div>
        <h1>{{ $t('dcw.k1b2tk5c009') }}</h1>
        <p class="sub">
          {{ zh ? '管理产线运行、产品配方与控制节点。' : 'Line runs, product recipes, and control nodes.' }}
        </p>
      </div>
      <div
        v-if="dcw.loaded && !dcw.error"
        class="badges mono"
      >
        <span
          v-if="unassignedCount"
          class="badge warn-badge"
          :title="$t('dcw.k1i5a9vw001')"
        >{{ $t('dcw.k3ootr6049') }} {{ unassignedCount }}</span>
        <span class="badge">{{ $t('dcw.k3wj9n050') }} {{ dcw.lines.length }}</span>
        <button
          class="badge tpl-btn"
          @click="tplOpen = true"
        >
          {{ $t('dcw.k11nndsp051') }} {{ dcw.templates.length }}
        </button>
      </div>
    </div>

    <p
      v-if="quickErr"
      class="banner bad"
      role="alert"
    >
      {{ quickErr }}
    </p>

    <!-- 清单筛选:状态分段 + 名称搜索(复用 aw-seg / 页内 inp 语言) -->
    <AwStateBlock
      v-if="dcw.snapshotStatus === 'stale'"
      state="error"
      :title="dcw.loaded ? (zh ? '正在显示上次的产线快照，开跑已禁用' : 'Showing the last line snapshot. Starting lines is disabled.') : undefined"
      :hint="dcw.error"
      :retry="dcw.load"
      compact
    />
    <AwStateBlock
      v-else-if="!dcw.loaded || dcw.snapshotStatus === 'refreshing'"
      state="loading"
      compact
    />

    <div
      v-if="dcw.loaded"
      class="fleet-filter"
    >
      <div class="aw-seg">
        <button
          type="button"
          :class="{ on: filterState === 'all' }"
          :aria-pressed="filterState === 'all'"
          @click="filterState = 'all'"
        >
          {{ $t('common.all') }} {{ cards.length }}
        </button>
        <button
          type="button"
          :class="{ on: filterState === 'running' }"
          :aria-pressed="filterState === 'running'"
          @click="filterState = 'running'"
        >
          {{ $t('dcw.k1eox1el055') }} {{ runningCount }}
        </button>
        <button
          type="button"
          :class="{ on: filterState === 'idle' }"
          :aria-pressed="filterState === 'idle'"
          @click="filterState = 'idle'"
        >
          {{ $t('dcw.k149r6y7059') }} {{ cards.length - runningCount }}
        </button>
      </div>
      <input
        v-model="searchText"
        class="inp fleet-search"
        type="search"
        :placeholder="$t('dcw.filterSearchPh')"
        :aria-label="$t('dcw.filterSearchPh')"
      >
    </div>

    <AwStateBlock
      v-if="dcw.loaded && !dcw.error && dcw.lines.length === 0"
      state="empty"
      :title="$t('dcw.k1sk85vs018')"
      compact
    />
    <div
      v-else-if="dcw.loaded && !dcw.error && shownCards.length === 0"
      class="banner no-matches"
      role="status"
    >
      <span>{{ $t('dcw.filterEmpty') }}</span>
      <button
        class="aw-pill outline"
        type="button"
        @click="filterState = 'all'; searchText = ''"
      >
        {{ $t('daq.k1fygck2066') }}
      </button>
    </div>

    <!-- 产线卡片栅格 -->
    <div
      v-if="dcw.loaded"
      class="line-grid aw-stagger"
    >
      <DcwLineCard
        v-for="c in shownCards"
        :key="c.line.id"
        v-model:pick="quickPick[c.line.id]"
        :card="c"
        :state="dcw.lineStateOf(c.line.id)"
        :recipes="recipesOf(c.line.id)"
        :quick-busy="quickBusy"
        :snapshot-fresh="dcw.snapshotFresh"
        :snapshot-status="dcw.snapshotStatus"
        :pending-exp="pendingExpByLine[c.line.id] ?? 0"
        @edit="openEdit"
        @remove="openDelete"
        @start="quickStart"
        @stop="quickStop"
      />

      <!-- 新建产线卡 -->
      <button
        class="line-card new-card"
        @click="openCreate"
      >
        <span class="i-tabler-plus" />
        {{ $t('dcw.k1efe391017') }}
      </button>
    </div>

    <DcwCreateLineModal
      v-model:open="createOpen"
      :saving="createSaving"
      :error="createError"
      :next-color="nextColor"
      @submit="doCreateLine"
      @close="createOpen = false"
    />

    <DcwEditLineModal
      v-model:open="editOpen"
      :card="editTarget"
      :saving="editSaving"
      :error="editError"
      :next-color="nextColor"
      @submit="doEditLine"
      @close="editOpen = false"
    />

    <DcwDeleteLineModal
      v-model:open="delOpen"
      v-model:purge="delPurge"
      :card="delCard"
      :busy="delBusy"
      :error="delErr"
      @confirm="doDeleteLine"
      @close="delOpen = false"
    />

    <DcwTemplateModal v-model:open="tplOpen" />
  </div>
</template>

<style scoped>
.page { display: flex; flex-direction: column; gap: var(--gap-block); min-width: 0; }
.page > .aw-page-head { gap: 10px 16px; padding-bottom: 12px; margin-bottom: 0; }
.page > .aw-page-head::after { content: none; }
.aw-page-head .sub { margin: 4px 0 0; font-size: 13px; color: var(--ink-soft); }
.aw-page-head .badges { max-width: 100%; flex-wrap: wrap; }
.no-matches { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; justify-content: space-between; margin: 0; }
.fleet-filter { margin-bottom: 0; gap: 8px; padding: 10px 12px; background: var(--paper-raised); border-radius: var(--radius-panel); }
.fleet-filter .aw-seg { max-width: 100%; }
.fleet-filter .aw-seg button, .badges { font-variant-numeric: tabular-nums; }
.fleet-search { max-width: 100%; min-height: 34px; background: var(--paper); }
.fleet-search:focus-visible, .tpl-btn:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: 2px; }
.line-grid > .line-card { min-width: 0; }
.line-grid :deep(.lc-name) { overflow-wrap: anywhere; }
.line-grid :deep(.lc-stats) { font-variant-numeric: tabular-nums; }
.line-grid > .new-card { min-height: 96px; font-size: 15px; color: var(--accent); background: var(--paper-raised); border-color: var(--line-strong); }
@media (max-width: 640px) {
  .page, .line-grid { gap: 10px; }
  .fleet-filter { padding: 10px; }
  .fleet-filter .aw-seg { flex-wrap: wrap; }
  .fleet-search { flex-basis: 100%; min-height: 40px; }
  .line-grid { grid-template-columns: minmax(0, 1fr); }
}
</style>
