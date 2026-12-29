<script setup lang="ts">
defineProps<{
  count: number
  status: 'live' | 'loading' | 'reconnecting' | 'failed'
}>()
</script>

<template>
  <header class="aw-page-head">
    <div>
      <h1>{{ $t('operations.title') }}</h1>
      <p class="sub">
        {{ $t('operations.sub') }}
      </p>
    </div>
    <div
      class="head-actions"
      :data-status="status"
    >
      <span
        class="live-dot"
        aria-hidden="true"
      />
      <span
        role="status"
        :title="status === 'live' ? $t('operations.liveHint') : undefined"
      >{{ $t(`operations.${status}`) }}</span>
      <span class="current-count">{{ $t('operations.totalCount', { n: count }) }}</span>
    </div>
  </header>
</template>

<style scoped>
.head-actions {
  display: flex; flex-wrap: wrap; gap: 8px; align-items: center;
  min-height: 32px; font-size: 13px; color: var(--ink-soft);
}
.sub { margin: 4px 0 0; font-size: 13px; color: var(--ink-soft); }
.live-dot { width: 8px; height: 8px; border-radius: 50%; background: var(--tone-neutral-dot); }
[data-status='live'] .live-dot { background: var(--tone-success-dot); }
[data-status='reconnecting'] .live-dot { background: var(--tone-warning-dot); }
[data-status='failed'] .live-dot { background: var(--tone-danger-dot); }
.current-count { padding-left: 10px; margin-left: 2px; border-left: 1px solid var(--line-strong); font-variant-numeric: tabular-nums; }
</style>
