<script setup lang="ts">
/**
 * 中央列标题条(ChatGPT 会话标题条):频道名为主标题 + 连接态读数 + 右侧图标钮。
 *
 * 2026-11-07 控制台 ChatGPT 化:工作区名移入侧栏头部、品牌移入图标轨、
 * 桌面期视图切换移入图标轨 —— 本条只留「当前频道」的标题语义。
 * 窄屏(≤1023)例外:图标轨不渲染,视图切换条并入本条(独占一行、可横扫)。
 *
 * 状态全部由页面(编排层)经 props/v-model 注入,本组件只做呈现与事件转发,
 * 不持有第二份状态(切换条的双向绑定直接写回页面持有的 view)。
 */
import { useEntitiesStore } from '@/app/stores/workshop/entities'
import type { WsState } from '@/app/stores/workshop/connection'
import type { CenterView } from '@/app/pages/workshop/composables/useWorkspaceShell'

const props = defineProps<{
  /** 工作区名(窄屏标题副行用;桌面期由侧栏承载) */
  wsName?: string
  /** 聚焦 channel;undefined = 无频道(标题与切换条都不出现) */
  channelId?: string
  viewOptions: { value: string, label: string }[]
  /** 窄屏档(≤1023):左侧栏是覆盖式抽屉,视图切换条并入本条 */
  narrow: boolean
  stateColor: string
  connState: WsState
  lastSeq: number
}>()

const view = defineModel<CenterView>('view', { required: true })
const leftOpen = defineModel<boolean>('leftOpen', { required: true })
const rightOpen = defineModel<boolean>('rightOpen', { required: true })

const emit = defineEmits<{
  (e: 'viewKey', ev: KeyboardEvent): void
  (e: 'openA2a' | 'openPalette'): void
}>()

const entities = useEntitiesStore()
/** 标题文字:实体基线未到时退化为 id 前 8 位(可读占位,不是第二个名字来源) */
const channelLabel = computed(() => {
  const id = props.channelId
  if (!id) return ''
  return entities.channels[id]?.name ?? id.slice(0, 8)
})
const toggleRight = (): void => {
  rightOpen.value = !rightOpen.value
}

/** 窄屏抽屉关闭后焦点回到触发钮(键盘闭环的另一半,状态在页面层 watch) */
const drawerTrigger = ref<HTMLButtonElement | null>(null)
function focusDrawerTrigger(): void {
  drawerTrigger.value?.focus({ preventScroll: true })
}
defineExpose({ focusDrawerTrigger })
</script>

<template>
  <div class="topbar">
    <div
      class="left"
      tabindex="-1"
      @keydown="emit('viewKey', $event)"
    >
      <!-- 裸控制台布局没有全局侧栏:固定提供返回主界面(仪表盘)的入口 -->
      <AppBackToMain />
      <span
        v-if="channelId"
        class="chan-title"
        :title="channelId"
      >
        <span class="chan-hash">#</span>{{ channelLabel }}
      </span>
      <span
        v-else
        class="chan-title placeholder"
      >{{ wsName ?? $t('wsView.unknownWs') }}</span>
    </div>
    <div class="right">
      <!-- 审批待办:裸控制台也保留全局 HITL 入口(否则聊天中收不到审批) -->
      <ClientOnly>
        <HitlBell />
      </ClientOnly>
      <!-- 窄屏:频道会话列表入口(覆盖式抽屉;该页一次只看一区) -->
      <button
        ref="drawerTrigger"
        class="pane-toggle im toggle-left-narrow"
        :class="{ off: !leftOpen }"
        :aria-label="$t('wsView.channelListTitle')"
        :aria-expanded="leftOpen"
        :aria-controls="leftOpen ? 'workspace-channel-drawer' : undefined"
        aria-haspopup="dialog"
        :title="$t('wsView.channelListTitle')"
        @click="leftOpen = !leftOpen"
      >
        <span class="i-tabler-list-details im-pop" />
      </button>
      <span
        class="dot"
        :style="{ background: stateColor }"
      />
      <span
        class="ws-state"
        :data-state="connState"
      >{{ connState }}</span>
      <span class="seq">seq {{ lastSeq }}</span>
      <span class="right-rule" />
      <button
        class="pane-toggle im toggle-right-desk"
        :class="{ off: !rightOpen }"
        :aria-label="$t('wsView.k1tx0ppf003')"
        :aria-pressed="rightOpen"
        :title="$t('wsView.k1tx0ppf003')"
        @click="toggleRight"
      >
        <span class="i-tabler-layout-sidebar-right-collapse im-pop" />
      </button>
      <button
        class="pane-toggle im"
        :aria-label="$t('wsView.a2aTitle')"
        :title="$t('wsView.a2aTitle')"
        @click="emit('openA2a')"
      >
        <span class="i-tabler-terminal-2 im-pop" />
      </button>
      <button
        class="pane-toggle im toggle-palette-narrow"
        :aria-label="$t('wsView.k1cvg8sb004')"
        :title="$t('wsView.k1cvg8sb004')"
        @click="emit('openPalette')"
      >
        <span class="i-tabler-command im-pop" />
      </button>
    </div>

    <!-- 窄屏:视图切换条独占一行(桌面期在图标轨,此处不渲染) -->
    <a-segmented
      v-if="narrow && channelId"
      v-model:value="view"
      size="small"
      :options="viewOptions"
      class="view-switch"
      :aria-label="$t('wsView.kqwckjr001')"
      :title="$t('wsView.kqwckjr001')"
      @keydown="emit('viewKey', $event)"
    />
  </div>
</template>

<style scoped>
.topbar {
  display: flex;
  flex: 0 0 auto;
  flex-wrap: wrap;
  gap: 8px 12px;
  align-items: center;
  justify-content: space-between;
  min-height: 58px;
  padding: 8px var(--ws-gutter);
  background: var(--chat-surface);
  border-bottom: 1px solid var(--chat-line);
}
.left,
.right {
  display: flex;
  gap: 8px;
  align-items: center;
  min-width: 0;
}
.left { flex: 1 1 7rem; }
.right {
  flex: 0 0 auto;
  gap: 6px;
  margin-inline-start: auto;
}
.chan-title {
  overflow: hidden;
  font-size: 16px;
  font-weight: 650;
  letter-spacing: -0.02em;
  color: var(--chat-ink);
  text-overflow: ellipsis;
  white-space: nowrap;
}
.chan-title.placeholder { color: var(--chat-ink-soft); }
.chan-hash {
  display: inline-grid;
  place-items: center;
  width: 23px;
  height: 23px;
  margin-inline-end: 6px;
  font: 600 13px var(--font-mono);
  vertical-align: 1px;
  color: var(--ws-accent);
  background: var(--ws-selected);
  border-radius: 7px;
}

/* Status stays textual; the dot and tint are redundant cues. */
.dot {
  position: relative;
  z-index: 1;
  flex: none;
  width: 6px;
  height: 6px;
  margin-inline: 8px -20px;
  border-radius: 50%;
  pointer-events: none;
}
.ws-state {
  --state-ink: var(--chat-ink-soft);
  padding: 4px 8px 4px 20px;
  font: 600 11px/1.25 var(--font-mono);
  letter-spacing: 0.025em;
  text-transform: uppercase;
  color: var(--state-ink);
  background: color-mix(in srgb, var(--state-ink) 9%, var(--chat-surface));
  border: 1px solid color-mix(in srgb, var(--state-ink) 24%, var(--chat-line));
  border-radius: var(--radius-pill);
}
.ws-state[data-state='open'] { --state-ink: var(--tone-success-dot); }
.ws-state[data-state='connecting'] { --state-ink: var(--tone-warning-dot); }
.ws-state[data-state='closed'] { --state-ink: var(--tone-danger-dot); }
.seq {
  font: 11px/1.25 var(--font-mono);
  font-variant-numeric: tabular-nums;
  color: var(--chat-ink-faint);
  white-space: nowrap;
}
.right-rule {
  width: 1px;
  height: 18px;
  margin: 0 2px;
  background: var(--ws-line);
}
.pane-toggle {
  display: inline-grid;
  flex: none;
  place-items: center;
  width: 34px;
  height: 34px;
  padding: 0;
  font-size: 17px;
  color: var(--chat-ink-soft);
  cursor: pointer;
  background: transparent;
  border: 1px solid transparent;
  border-radius: 9px;
  transition: color var(--ws-motion), background-color var(--ws-motion), transform var(--ws-motion);
}
.pane-toggle[aria-pressed='true'] {
  color: var(--ws-accent);
  background: var(--ws-selected);
  border-color: color-mix(in srgb, var(--ws-accent) 26%, transparent);
}
@media (hover: hover) {
  .pane-toggle:hover {
    color: var(--chat-ink);
    background-color: var(--ws-hover);
  }
}
.pane-toggle:active { background-color: var(--ws-selected); }
@media (prefers-reduced-motion: no-preference) {
  .pane-toggle:active { transform: scale(0.96); }
}
.pane-toggle:focus-visible,
.right :deep(.hitl-bell:focus-visible) {
  outline: 2px solid var(--ws-focus);
  outline-offset: 2px;
}

.toggle-palette-narrow,
.toggle-left-narrow { display: none; }
.view-switch {
  flex: 1 1 100%;
  min-width: 0;
  padding: 3px;
  overflow: visible;
  color: var(--chat-ink-soft);
  background: var(--ws-panel);
  border: 1px solid var(--chat-line);
  border-radius: 11px;
}
.view-switch :deep(.ant-segmented-group) {
  flex-wrap: wrap;
  gap: 3px;
}
/* Ant's animated thumb only moves on the x-axis; paint the selected item instead on a wrapped row. */
.view-switch :deep(.ant-segmented-thumb) { display: none; }
.view-switch :deep(.ant-segmented-item) {
  display: inline-flex;
  flex: 1 0 auto;
  align-items: center;
  justify-content: center;
  min-height: 34px;
  font-size: 12px;
  color: var(--chat-ink-soft);
  border: 1px solid transparent;
  border-radius: 8px;
  transition: background-color var(--ws-motion), color var(--ws-motion);
}
.view-switch :deep(.ant-segmented-item-selected),
.view-switch :deep(.ant-segmented-item:has(.ant-segmented-item-input:checked)) {
  font-weight: 600;
  color: var(--ws-accent);
  background: var(--ws-selected);
  border-color: color-mix(in srgb, var(--ws-accent) 26%, transparent);
  box-shadow: none;
}
.view-switch :deep(.ant-segmented-item:has(.ant-segmented-item-input:focus-visible)) {
  outline: 2px solid var(--ws-focus);
  outline-offset: -2px;
}

@media (max-width: 1023.98px) {
  .topbar { gap: 6px 8px; }
  .left,
  .right { gap: 4px; }
  .toggle-right-desk { display: none; }
  .toggle-palette-narrow,
  .toggle-left-narrow { display: inline-grid; }
}
@media (max-width: 640px) {
  .seq,
  .right-rule { display: none; }
  .chan-hash { margin-inline-end: 4px; }
}
@media (pointer: coarse) {
  .pane-toggle,
  .right :deep(.hitl-bell) { width: 44px; height: 44px; }
  .left :deep(.app-back-to-main) { min-width: 44px; min-height: 44px; justify-content: center; }
  .view-switch :deep(.ant-segmented-item) { min-height: 44px; }
}
</style>
