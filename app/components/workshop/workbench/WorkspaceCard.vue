<script setup lang="ts">
/**
 * workspace 卡片:名称 + channel 实时摘要行 + 进入/删除操作。
 * 摘要数据由页面提供；卡片可按 owner 的显示偏好重排，但导航和删除仍留在页面。
 */
import type { WorkspaceChannelSummary } from '@/app/pages/workshop/composables/useWorkbenchWorkspaces'
import type { WorkspaceMeta } from '@/app/stores/workshop/workspaces'
import { DEFAULT_WORKSPACE_OVERVIEW_CHANNEL_ORDER, type WorkspaceOverviewChannelOrder } from '@/shared/workspace-display-settings'
import WorkspaceDisplaySettings from './WorkspaceDisplaySettings.vue'
import WorkspaceSettingsModal from './WorkspaceSettingsModal.vue'

const props = defineProps<{
  workspace: WorkspaceMeta
  /** channelSummary(workspace.channelIds):行内计数与"同步中"判据 */
  channels: WorkspaceChannelSummary[]
}>()

/** 工作区设置(指令/记忆/知识;所有者专用)弹窗:卡片入口,关闭即卸载 */
const settingsOpen = ref(false)

const { locale } = useI18n()
const order = ref<WorkspaceOverviewChannelOrder>(DEFAULT_WORKSPACE_OVERVIEW_CHANNEL_ORDER)
const orderedChannels = computed(() => {
  if (order.value !== 'name') return props.channels
  const collator = new Intl.Collator(locale.value, { numeric: true, sensitivity: 'base' })
  return [...props.channels].sort((first, second) => collator.compare(first.name, second.name))
})

/** 注意:必须把 defineEmits 的返回值赋给 emit —— 模板里的 `emit(...)` 才解析得到(setup 绑定) */
const emit = defineEmits<{
  open: [id: string]
  remove: [id: string]
}>()
</script>

<template>
  <div class="card">
    <div class="card-head">
      <span class="card-mark"><span class="i-tabler-box" /></span>
      <span class="name">{{ workspace.name }}</span>
      <WorkspaceDisplaySettings
        v-model:overview-channel-order="order"
        :workspace-id="workspace.id"
        :workspace-name="workspace.name"
      />
    </div>
    <div class="card-body">
      <div
        v-for="ch in orderedChannels"
        :key="ch.id"
        class="ch-row"
        @click="emit('open', workspace.id)"
      >
        <span
          class="dot"
          :class="{ live: ch.activeTasks > 0 }"
        />
        <span class="ch-name">{{ ch.name }}</span>
        <span class="ch-meta">
          <template v-if="ch.synced">{{ ch.agents }} {{ $t('wsHome.k1ggoa45028') }} {{ ch.busy }} / {{ $t('wsHome.k3wcox029') }} {{ ch.activeTasks }}</template>
          <template v-else>{{ $t('wsHome.k1bst7s9016') }}</template>
        </span>
      </div>
      <div
        v-if="workspace.channelIds.length === 0"
        class="empty"
      >
        {{ $t('wsHome.k1ylgrbc017') }}
      </div>
    </div>
    <div class="card-foot">
      <button
        class="aw-pill outline im"
        @click="emit('open', workspace.id)"
      >
        <span class="i-tabler-arrow-right im-pop" />
        {{ $t('wsHome.kr1uwwi018') }}
      </button>
      <span class="foot-ops">
        <button
          class="aw-ghost im"
          type="button"
          :title="$t('wsView.workspaceSettings')"
          :aria-label="$t('wsView.workspaceSettings')"
          @click="settingsOpen = true"
        >
          <span class="i-tabler-settings-2" />
        </button>
        <ConfirmPopover
          :title="$t('wsHome.delWsConfirmTitle', { p0: workspace.name })"
          :description="$t('wsHome.delWsConfirmDesc')"
          :ok-text="$t('common.delete')"
          @confirm="emit('remove', workspace.id)"
        >
          <button
            class="aw-ghost im"
            type="button"
            :title="$t('wsHome.delWs')"
            :aria-label="$t('wsHome.delWs')"
            @click.stop
          >
            <span class="i-tabler-trash im-shake" />
          </button>
        </ConfirmPopover>
      </span>
    </div>
    <WorkspaceSettingsModal
      v-if="settingsOpen"
      :workspace-id="workspace.id"
      :workspace-name="workspace.name"
      @close="settingsOpen = false"
    />
  </div>
</template>

<style scoped>
.card {
  display: flex;
  flex-direction: column;
  gap: 14px;
  min-width: 0;
  min-height: 196px;
  padding: clamp(14px, 2vw, 18px);
  background: var(--surface-card);
  border: 1px solid var(--line);
  border-radius: var(--radius-shell);
}

.card:hover, .card:focus-within { border-color: var(--line-strong); }
.card-head { display: flex; gap: 10px; align-items: center; }

.card-mark {
  display: grid;
  flex: none;
  width: 38px;
  height: 38px;
  place-items: center;
  font-size: 18px;
  color: var(--ink-soft);
  background: var(--paper-deep);
  border: 1px solid var(--line);
  border-radius: var(--radius-control);
}

.name { min-width: 0; font-size: 16px; font-weight: 650; color: var(--ink); overflow-wrap: anywhere; }
.card-body { flex: 1 1 auto; min-height: 44px; }

.ch-row {
  display: grid;
  grid-template-columns: 7px minmax(0, 1fr) auto;
  gap: 4px 8px;
  align-items: center;
  min-height: 32px;
  padding: 6px 8px;
  font-size: 12px;
  cursor: pointer;
  border-radius: var(--radius-control);
}

.ch-row + .ch-row { border-top: 1px solid var(--line); }
.ch-row:hover { background: var(--hover-tint); }
.dot { width: 7px; height: 7px; background: var(--line-strong); border-radius: 50%; }
.dot.live { background: var(--tone-success-dot); }
.ch-name { font-weight: 600; overflow-wrap: anywhere; }
.ch-meta { font: 11px/1.5 var(--font-mono); color: var(--ink-faint); overflow-wrap: anywhere; }
.empty { padding: 12px; font-size: 12px; color: var(--ink-faint); background: var(--surface-sunken); border-radius: var(--radius-control); }

.card-foot {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  align-items: center;
  justify-content: space-between;
  padding-top: 12px;
  border-top: 1px solid var(--line);
}

.card-foot .aw-ghost { color: var(--tone-danger-dot); }
.card-foot .aw-ghost:hover, .card-foot .aw-ghost:focus-visible { color: var(--tone-danger-dot); background: var(--tone-danger-bg); }
.foot-ops { display: inline-flex; gap: 4px; align-items: center; }
/* 设置钮是中性操作,不沿用删除钮的危险色 */
.foot-ops .aw-ghost:first-child { color: var(--ink-soft); }
.foot-ops .aw-ghost:first-child:hover,
.foot-ops .aw-ghost:first-child:focus-visible { color: var(--ink); background: var(--hover-tint); }

@media (max-width: 640px) {
  .ch-row { grid-template-columns: 7px minmax(0, 1fr); }
  .ch-meta { grid-column: 2; }
}

@media (pointer: coarse) {
  .card-foot .aw-ghost, .card-foot .aw-pill { min-width: 44px; min-height: 44px; }
}
</style>
