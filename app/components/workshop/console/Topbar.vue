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
import { useWsConnectionStore, type WsState } from '@/app/stores/workshop/connection'
import type { CenterView } from '@/app/pages/workshop/composables/useWorkspaceShell'
import WorkbenchNotificationBell from './WorkbenchNotificationBell.vue'
import BackendStatusButton from '@/app/components/backend/BackendStatusButton.vue'

/** 通知跳转目标(workspaceId 由频道反查;查不到时为 null) */
export type WorkbenchNotificationTarget = {
  workspaceId: string | null
  channelId: string | null
  sessionId: string | null
}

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
  (e: 'openA2a' | 'openPalette' | 'openWorkspaceSettings'): void
  /** 通知条目跳转:组件不写路由,交给页面经草稿守卫路径路由 */
  (e: 'openNotification', target: WorkbenchNotificationTarget): void
}>()

const entities = useEntitiesStore()
const connection = useWsConnectionStore()
const { t } = useI18n()
const detailsOpen = ref(false)
const recovering = computed(() => connection.sessionSync?.channelId === props.channelId && connection.sessionSync?.status)
const status = computed(() => {
  if (props.connState !== 'open' && (connection.retryCount || connection.pendingReplay)) return t('sessionThread.control.reconnecting')
  if (props.connState === 'open' && (recovering.value || connection.pendingReplay)) {
    return t(recovering.value === 'failed' ? 'sessionThread.control.stale' : 'sessionThread.control.syncing')
  }
  return t(`wsView.connection.${props.connState}`)
})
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
  <header class="topbar">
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
      <BackendStatusButton compact />
      <!-- 审批待办:裸控制台也保留全局 HITL 入口(否则聊天中收不到审批) -->
      <ClientOnly>
        <HitlBell />
      </ClientOnly>
      <!-- 用户通知(邀请/回复/定时任务结果):跳转经页面的受守卫路径 -->
      <ClientOnly>
        <WorkbenchNotificationBell @open="emit('openNotification', $event)" />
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
      <a-popover
        v-if="channelId"
        v-model:open="detailsOpen"
        trigger="click"
        placement="bottomRight"
        :title="$t('sessionThread.control.details')"
      >
        <template #content>
          <div>{{ channelLabel }} · {{ status }}</div>
          <div>{{ $t('wsView.eventSequence', { seq: lastSeq }) }}</div>
        </template>
        <button
          type="button"
          class="ws-state"
          :aria-expanded="detailsOpen"
          :aria-label="`${status} · ${$t('sessionThread.control.details')}`"
          :title="$t('sessionThread.control.details')"
          @keydown.esc="detailsOpen = false"
        >
          <span
            class="dot"
            :style="{ background: recovering || connection.pendingReplay ? 'var(--tone-warning-dot)' : stateColor }"
            aria-hidden="true"
          />
          <span class="state-label">{{ status }}</span>
          <span
            class="i-tabler-chevron-down"
            aria-hidden="true"
          />
        </button>
      </a-popover>
      <button
        class="pane-toggle im"
        :class="{ off: !rightOpen }"
        :aria-label="$t('wsView.k1tx0ppf003')"
        :aria-expanded="rightOpen"
        aria-controls="workspace-project-panel"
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
      <!-- 工作区设置(指令/记忆/知识):桌面期入口;窄屏经命令面板进入,避免标题条溢出 -->
      <button
        class="pane-toggle im toggle-ws-settings"
        :aria-label="$t('wsView.workspaceSettings')"
        :title="$t('wsView.workspaceSettings')"
        @click="emit('openWorkspaceSettings')"
      >
        <span class="i-tabler-settings-2 im-pop" />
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
  </header>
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
  background: var(--ui-chrome);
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
  font-size: 15px;
  font-weight: 600;
  letter-spacing: -0.01em;
  color: var(--chat-ink);
  text-overflow: ellipsis;
  white-space: nowrap;
}
.chan-title.placeholder { color: var(--chat-ink-soft); }
.chan-hash {
  display: inline-grid;
  place-items: center;
  width: 22px;
  height: 22px;
  margin-inline-end: 7px;
  font: 600 12px var(--font-mono);
  vertical-align: 1px;
  color: var(--chat-ink-faint);
  background: var(--chat-surface-raised);
  border-radius: 6px;
}

.dot {
  flex: none;
  width: 6px;
  height: 6px;
  border-radius: 50%;
}
.ws-state {
  display: inline-flex;
  gap: 7px;
  align-items: center;
  min-height: 36px;
  padding-inline: 8px;
  font-size: 13px;
  color: var(--chat-ink-soft);
  white-space: nowrap;
  cursor: pointer;
  background: transparent;
  border: 0;
  border-radius: 8px;
}
.ws-state:hover, .ws-state[aria-expanded='true'] { background: var(--ws-hover); }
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
.ws-state:focus-visible,
.pane-toggle:focus-visible,
.right :deep(.hitl-bell:focus-visible),
.right :deep(.wb-bell:focus-visible) {
  outline: 2px solid var(--ws-focus);
  outline-offset: 2px;
}

.toggle-palette-narrow,
.toggle-left-narrow { display: none; }
.toggle-ws-settings { display: inline-grid; }
.view-switch {
  flex: 1 1 100%;
  min-width: 0;
  padding: 3px;
  overflow: auto hidden;
  scrollbar-width: thin;
  color: var(--chat-ink-soft);
  background: var(--ws-panel);
  border: 1px solid var(--chat-line);
  border-radius: 11px;
}
.view-switch :deep(.ant-segmented-group) { flex-wrap: nowrap; gap: 3px; }
/* Use the item itself so selection stays visible when the strip scrolls. */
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
  .toggle-palette-narrow,
  .toggle-left-narrow { display: inline-grid; }
  .toggle-ws-settings { display: none; }
}
@media (max-width: 640px) {
  .ws-state { padding-inline: 4px; }
  .ws-state { gap: 4px; }
  .ws-state .i-tabler-chevron-down { display: none; }
  .chan-hash { display: none; }
}
/* 320px 级窄机：右侧 8 件套（服务态/审批/通知/两抽屉/A2A/命令面板）会把标题区挤出视口。
   保留核心入口（返回、左侧频道抽屉、HITL、通知、服务态圆点）；检查器由视图切换条进入，
   命令面板在左抽屉内，A2A 调试在窄机不是高频入口。 */
@media (max-width: 420px) {
  .topbar { gap: 6px; padding-inline: 10px; }
  .left { flex: 1 1 4rem; gap: 4px; }
  .right { flex-wrap: wrap; gap: 2px; justify-content: flex-end; max-width: 100%; }
  .right > .pane-toggle:not(.toggle-left-narrow) { display: none; }
  .right :deep(.backend-status-btn .status-label) { display: none; }
  .ws-state { padding-inline: 2px; }
}
@media (pointer: coarse) {
  .ws-state { min-height: 44px; }
  .pane-toggle,
  .right :deep(.hitl-bell),
  .right :deep(.wb-bell) { width: 44px; height: 44px; }
  .left :deep(.app-back-to-main) { min-width: 44px; min-height: 44px; justify-content: center; }
  .view-switch :deep(.ant-segmented-item) { min-height: 44px; }
}
</style>
