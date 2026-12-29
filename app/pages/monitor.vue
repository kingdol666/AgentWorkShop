<script setup lang="ts">
/**
 * 运行时资源监控页 —— 系统/运维视角。
 * 监控已装配的 ChannelRuntime / AgentRuntime 与全部已启动的 harness 进程(含孤儿),
 * 支持终止进程(终止后对应 AgentRuntime 随之 stop/卸载),防止进程持续运行找不到归属造成资源浪费。
 * 数据源:GET /api/system/monitor(用户 token);终止:POST /api/system/monitor/terminate。
 *
 * 页面只做编排:轮询 / 5s 自动刷新 / 终止动作在 composables/useMonitorData(副作用只注册一次),
 * 终端面板开关在 composables/useMonitorTerminal,快照与列的类型在 types.ts;
 * 区块与三张表在 components/monitor/*(页面私有子组件刻意不放 app/pages ——
 * 该目录下任何 .vue,含子目录里的,都会被 Nuxt 当成路由)。
 */
import MonitorAgentTable from '../components/monitor/MonitorAgentTable.vue'
import MonitorChannelTable from '../components/monitor/MonitorChannelTable.vue'
import MonitorLoginGate from '../components/monitor/MonitorLoginGate.vue'
import MonitorPageHead from '../components/monitor/MonitorPageHead.vue'
import MonitorProcessTable from '../components/monitor/MonitorProcessTable.vue'
import MonitorStatGrid from '../components/monitor/MonitorStatGrid.vue'
import OmpTerminalPanel from '../components/workshop/terminal/OmpTerminalPanel.vue'
import { useUserStore } from '../stores/workshop/user'
import { useMonitorData } from './monitor/composables/useMonitorData'
import { useMonitorTerminal } from './monitor/composables/useMonitorTerminal'

definePageMeta({ layout: 'default' })

const route = useRoute()
const userStore = useUserStore()

const { terminalOpen, terminalPid, terminalAgentId, terminalChannelId, terminalSubtitle, openTerminal } = useMonitorTerminal()

// 快照是唯一副本:autoRefresh 的 5s 定时器、token 变化的重拉、卸载清理都在 composable 里
// 成对注册(页面不再自行注册任何 setInterval/onUnmounted,避免多份订阅)
const {
  snapshot,
  loading,
  autoRefresh,
  lastUpdated,
  pollError,
  terminating,
  poll,
  doTerminateAgent,
  doTerminatePid,
} = useMonitorData({ onInitialPoll: openFromQuery })

// HITL 徽标跳转定位:?agentId=&channelId= → 自动打开该 agent 的终端面板(omp 未
// spawn 时无进程行,保持关闭;用后即清 query,刷新/再进不重复弹开)
function openFromQuery(): void {
  const agentId = route.query.agentId
  if (typeof agentId !== 'string' || !agentId) return
  const channelId = typeof route.query.channelId === 'string' ? route.query.channelId : ''
  const proc = snapshot.value?.processes.find(p => p.agentId === agentId && (!channelId || p.channelId === channelId))
  // Agent-deep links must work even before the process table observes a PID.
  // OmpTerminalPanel can resolve/retry by agentId+channelId and will attach when
  // the persistent harness becomes visible; requiring a PID made HITL clicks a no-op.
  openTerminal(proc?.pid ?? null, proc?.name ?? agentId, proc?.role ?? 'agent', agentId, channelId || null)
  void navigateTo({ path: '/monitor' }, { replace: true })
}

// HITL can be clicked while already on /monitor. In that case Nuxt updates only
// the query and does not remount the page, so the initial-poll callback is not
// invoked again. Re-poll then resolve the agent/process deep link.
watch(
  () => [route.query.agentId, route.query.channelId],
  async ([agentId]) => {
    if (typeof agentId !== 'string' || !agentId) return
    await poll()
    openFromQuery()
  },
)

// The browser restores its session before hydration. Keep both initial trees identical.
const mounted = useMounted()
</script>

<template>
  <div class="monitor">
    <!-- 页头:标题 + 视图范围徽标 + 自动刷新开关 / 手动刷新 -->
    <MonitorPageHead
      v-model:auto-refresh="autoRefresh"
      :scope="snapshot?.scope"
      :loading="loading"
      @refresh="poll"
    />

    <!-- 未登录门 -->
    <AwStateBlock
      v-if="!mounted"
      state="loading"
    />
    <MonitorLoginGate v-else-if="!userStore.isLoggedIn" />

    <template v-else>
      <div
        v-if="pollError"
        class="snapshot-warning"
        role="status"
      >
        <i
          class="i-tabler-alert-triangle"
          aria-hidden="true"
        />
        <span>{{ $t('monitor.loadFailed') }} · {{ pollError }}</span>
        <span v-if="snapshot">{{ $t('monitor.showingSnapshot', { time: lastUpdated }) }}</span>
      </div>
      <!-- 概要统计 -->
      <MonitorStatGrid
        :counts="snapshot?.counts"
        :server-pid="snapshot?.serverPid"
        :uptime-ms="snapshot?.uptimeMs"
        :generated-at="snapshot?.generatedAt"
        :last-updated="lastUpdated"
      />

      <!-- ChannelRuntime 表 -->
      <MonitorChannelTable
        :rows="snapshot?.channels ?? []"
        :loading="loading && !snapshot"
      />

      <!-- AgentRuntime 表 -->
      <MonitorAgentTable
        :rows="snapshot?.agents ?? []"
        :loading="loading && !snapshot"
        :terminating="terminating"
        @open-terminal="openTerminal"
        @terminate="doTerminateAgent"
      />

      <!-- harness 进程表 -->
      <MonitorProcessTable
        :rows="snapshot?.processes ?? []"
        :loading="loading && !snapshot"
        :terminating="terminating"
        :orphan-count="snapshot?.counts.orphanProcesses"
        @open-terminal="openTerminal"
        @terminate="doTerminatePid"
      />

      <!-- harness 原生终端(omp rpc-ui 镜像 · 实时 TUI 渲染 + HITL 控制) -->
      <OmpTerminalPanel
        v-model:open="terminalOpen"
        :pid="terminalPid"
        :agent-id="terminalAgentId"
        :channel-id="terminalChannelId"
        :subtitle="terminalSubtitle"
      />
    </template>
  </div>
</template>

<style scoped>
.monitor { display: flex; flex-direction: column; gap: var(--gap-block); min-width: 0; }
.snapshot-warning {
  display: flex; flex-wrap: wrap; gap: 6px 10px; align-items: center;
  padding: 10px 14px; color: var(--tone-warning-dot); background: var(--tone-warning-bg);
  border-inline-start: 3px solid currentColor; overflow-wrap: anywhere;
}
.snapshot-warning span:last-child { font-weight: 600; }
.monitor > .aw-page-head { gap: 10px 16px; padding-bottom: 12px; margin-bottom: 0; }
.monitor > .aw-page-head::after { content: none; }
.monitor > .aw-panel { min-width: 0; border-radius: var(--radius-panel); }
.monitor > .aw-panel :deep(.ant-table-thead > tr > th) {
  background: var(--paper-deep);
  color: var(--ink-soft);
}
.monitor > .aw-panel :deep(.aw-mono) { font-variant-numeric: tabular-nums; }
.monitor > .stat-grid { gap: 10px; min-width: 0; }
.stat-grid :deep(.stat-value), .stat-grid :deep(.stat-updated) { overflow-wrap: anywhere; }
/* Keep one set of controls and confirmations. Stacked cells use the same
   localized labels as the header, including optional admin-only columns. */
@media (max-width: 900px) {
  .monitor > .aw-panel :deep(.ant-card-body) { padding: 0 14px; }
  .monitor :deep(.ant-table-content table) { display: block; width: 100% !important; min-width: 0 !important; }
  .monitor :deep(.ant-table-content colgroup), .monitor :deep(.ant-table-measure-row) { display: none; }
  .monitor :deep(.ant-table-thead) { position: absolute; overflow: hidden; width: 1px; height: 1px; clip-path: inset(50%); }
  .monitor :deep(.ant-table-tbody) { display: block; }
  .monitor :deep(.ant-table-row) {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 8px 14px;
    padding: 14px 0;
  }
  .monitor :deep(.ant-table-row + .ant-table-row) { border-top: 1px solid var(--line); }
  .monitor :deep(.ant-table-row > td[data-label]) {
    position: static !important;
    display: block; min-width: 0; padding: 0; font-size: 14px; color: var(--ink);
    white-space: normal; overflow-wrap: anywhere; background: transparent; border: none;
  }
  .monitor :deep(.ant-table-row > td[data-label]::before) {
    display: block; margin-bottom: 2px; font-size: 12px; color: var(--ink-soft); content: attr(data-label);
  }
  .monitor :deep(.ant-table-row > td[data-field="name"]),
  .monitor :deep(.ant-table-row > td[data-field="command"]),
  .monitor :deep(.ant-table-row > td[data-field="actions"]) { grid-column: 1 / -1; }
  .monitor :deep(.ant-table-row > td[data-field="name"]) { font-size: 16px; font-weight: 600; }
  .monitor :deep(.ant-table-row > td[data-field="actions"]::after),
  .monitor :deep(.ant-table-row > td[data-field="actions"]::before) { display: none; }
  .monitor :deep(.ant-table-row .ant-space) { flex-wrap: wrap; }
  .monitor :deep(.ant-table-row button) { min-height: 44px; padding-inline: 14px; }
  .monitor :deep(.ant-card-head-wrapper) { flex-wrap: wrap; gap: 4px 12px; }
}
@media (max-width: 640px) {
  .monitor { gap: 10px; }
  .monitor > .stat-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 8px; }
  .stat-grid :deep(.stat .ant-card-body) { padding: 10px; }
}
</style>
