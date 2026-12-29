<script setup lang="ts">
/**
 * 概要统计:Channels / Agents / 存活进程(含孤儿)/ 服务进程(PID + 运行时长 + 快照时间)。
 *
 * 纯呈现:四个读数全部由页面从唯一快照切片下发,组件不取数、不订阅。
 */
import type { MonitorSnapshot } from '@/app/pages/monitor/types'
import { formatLocalClock } from '@/app/composables/workshop/useLocalTime'
import { useMonitorFormat } from '@/app/pages/monitor/composables/useMonitorFormat'

defineProps<{
  /** 概要计数(快照未到位为 undefined,卡片显示 '–') */
  counts?: MonitorSnapshot['counts']
  serverPid?: number
  uptimeMs?: number
  /** 服务端快照生成时刻(ISO) */
  generatedAt?: string
  /** 本地"最后更新时刻"(页面每次轮询成功后写入) */
  lastUpdated: string
}>()

const { t } = useI18n()
const { uptimeText } = useMonitorFormat()
</script>

<template>
  <!-- 概要统计(CSS grid:antd Grid 样式在部分构建下缺失,col 会退化 100% 宽) -->
  <div class="stat-grid">
    <a-card class="aw-panel stat">
      <p class="stat-label">
        {{ t('monitor.channels') }}
      </p>
      <p class="stat-value aw-mono">
        {{ counts?.channels ?? '–' }}
      </p>
    </a-card>
    <a-card class="aw-panel stat">
      <p class="stat-label">
        {{ t('monitor.agents') }}
      </p>
      <p class="stat-value aw-mono">
        {{ counts?.agents ?? '–' }}
      </p>
    </a-card>
    <a-card class="aw-panel stat">
      <p class="stat-label">
        {{ t('monitor.aliveProcesses') }}
      </p>
      <p class="stat-value aw-mono">
        {{ counts?.aliveProcesses ?? '–' }}
        <span
          v-if="(counts?.orphanProcesses ?? 0) > 0"
          class="orphan-badge"
        >
          +{{ counts?.orphanProcesses }} {{ t('monitor.orphan') }}
        </span>
      </p>
    </a-card>
    <a-card class="aw-panel stat">
      <p class="stat-label">
        {{ t('monitor.server') }}
      </p>
      <p class="stat-value aw-mono small">
        PID {{ serverPid ?? '–' }} · {{ uptimeMs === undefined ? '' : uptimeText(uptimeMs) }}
      </p>
      <p
        class="stat-updated"
        :title="generatedAt"
      >
        {{ t('monitor.updated') }} {{ formatLocalClock(generatedAt) || lastUpdated || '—' }}
      </p>
    </a-card>
  </div>
</template>

<style scoped>
.stat-grid {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 14px;
}
.stat-grid .stat { min-width: 0; margin: 0; }
.stat-grid .stat :deep(.ant-card-body) { padding: 14px 18px; }
.stat-label { margin: 0 0 8px; font-size: 13px; font-weight: 500; color: var(--ink-soft); overflow-wrap: anywhere; }
.stat-value { margin: 0; font-size: 30px; font-weight: 600; line-height: 1.15; color: var(--ink); }
.stat-value.small { font-size: 16px; line-height: 1.35; }
.stat-updated { margin: 4px 0 0; font-size: 12px; color: var(--ink-soft); font-variant-numeric: tabular-nums; }
.orphan-badge { margin-left: 6px; padding: 2px 6px; color: var(--tone-warning-dot); background: var(--tone-warning-bg); border-radius: var(--radius-chip); }
.small { font-size: 12px; }
@media (max-width: 1100px) {
  .stat-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); }
}
@media (max-width: 640px) {
  .stat-value.small { font-size: 13px; }
  .stat-label { margin-bottom: 4px; }
}
</style>
