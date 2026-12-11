<script setup lang="ts">
defineProps<{
  icon: string
  label: string
  detail?: string
}>()
</script>

<template>
  <details class="activity-disclosure">
    <summary class="activity-summary">
      <span
        class="activity-icon"
        :class="icon"
        aria-hidden="true"
      />
      <span class="activity-heading">
        <span class="activity-label">{{ label }}</span>
        <span
          v-if="detail || $slots.detail"
          class="activity-detail"
        ><slot name="detail">{{ detail }}</slot></span>
      </span>
      <span
        class="i-tabler-chevron-right activity-chevron"
        aria-hidden="true"
      />
    </summary>
    <div class="activity-content">
      <slot />
    </div>
  </details>
</template>

<style scoped>
.activity-disclosure { min-width: 0; }
.activity-summary {
  display: grid;
  grid-template-columns: 14px minmax(0, 1fr) 12px;
  gap: 8px;
  align-items: center;
  min-height: 30px;
  padding: 3px 6px;
  font-size: 12px;
  line-height: 1.5;
  color: var(--ink-soft);
  cursor: pointer;
  list-style: none;
  border-radius: var(--radius-chip);
}
.activity-summary::-webkit-details-marker { display: none; }
.activity-summary:hover { background: var(--hover-tint); }
.activity-summary:focus-visible { outline: 2px solid var(--chat-focus, var(--tone-info-dot)); outline-offset: -1px; }
.activity-icon { font-size: 14px; }
.activity-heading {
  display: flex;
  flex-wrap: wrap;
  gap: 0 9px;
  align-items: baseline;
  overflow-wrap: anywhere;
}
.activity-label { font-weight: 600; }
.activity-detail {
  min-width: 0;
  font-size: 11px;
  font-variant-numeric: tabular-nums;
  color: var(--ink-faint);
}
.activity-chevron { font-size: 12px; color: var(--ink-faint); transition: transform 150ms ease; }
.activity-disclosure[open] > .activity-summary .activity-chevron { transform: rotate(90deg); }
.activity-content {
  min-width: 0;
  margin-block: 1px 5px;
  margin-inline-start: 13px;
  padding-inline-start: 12px;
  border-inline-start: 1px solid var(--line);
}
@media (prefers-reduced-motion: reduce) {
  .activity-chevron { transition: none; }
}
</style>
