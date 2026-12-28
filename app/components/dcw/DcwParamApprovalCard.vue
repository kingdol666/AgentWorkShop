<script setup lang="ts">
/** 本产线参数写入与启停审批。页面持有待办与意见草稿。 */
import type { DcwNodeView } from '#shared/dcw-protocol'
import type { DcwApprovalRow } from '../../pages/dcw/composables/useDcwParamApprovals'

const props = defineProps<{
  canApprove: boolean
  uncertain: Set<string>
  nodeById: (id: string) => DcwNodeView | undefined
  items: DcwApprovalRow[]
  decidingId: string
  remainingSec: (a: DcwApprovalRow) => number
  agentName: (a: DcwApprovalRow) => string
  nodeName: (a: DcwApprovalRow) => string
}>()

function review(row: DcwApprovalRow) {
  const p = row.payload as { controlNodeId?: unknown, proposedValue?: unknown } | undefined
  const node = props.nodeById(row.nodeId)
  if (node && p?.controlNodeId === node.id && typeof p.proposedValue === 'number' && Number.isFinite(p.proposedValue)) {
    return { node, target: p.proposedValue, from: node.value, unit: node.unit }
  }
}

const rows = computed(() => props.items.map(ap => ({ ap, change: review(ap) })))

const emit = defineEmits<{ decide: [id: string, approved: boolean] }>()

const comments = defineModel<Record<string, string>>('comments', { required: true })
</script>

<template>
  <section class="aw-tile ap-card">
    <div class="ap-head">
      <b>{{ $t('dcwDetail.apTitle') }}</b>
      <span class="ap-count mono">{{ items.length }}</span>
      <small class="ap-rule">{{ $t('dcwDetail.apRule') }}</small>
    </div>
    <div
      v-for="{ ap, change } in rows"
      :key="ap.id"
      class="ap-row"
    >
      <div class="ap-main">
        <div class="ap-line">
          <span class="ap-node">{{ nodeName(ap) }}</span>
        </div>
        <DcwChangeReview
          v-if="change"
          v-bind="change"
        />
        <span class="ap-detail">{{ ap.detail }}</span>
        <small class="ap-meta">
          <span class="mono">{{ $t('dcwDetail.apInitiator') }} {{ agentName(ap) }}</span>
          <span
            v-if="remainingSec(ap) === 0"
            class="ap-ttl urgent"
          >{{ $t('dcwDetail.recipeGateExpired') }}</span>
          <span
            v-else-if="Number.isFinite(remainingSec(ap))"
            class="ap-ttl mono"
            :class="{ urgent: remainingSec(ap) <= 30 }"
          >{{ $t('dcwDetail.recipeGateRemainSec', { n: remainingSec(ap) }) }}</span>
          <span
            v-else
            class="ap-ttl hold"
          >{{ $t('dcwDetail.apHold') }}</span>
        </small>
      </div>
      <input
        v-model="comments[ap.id]"
        class="inp ap-comment"
        :readonly="decidingId === ap.id"
        :aria-label="$t('dcwDetail.apCommentPh')"
        :placeholder="$t('dcwDetail.apCommentPh')"
      >
      <div class="ap-actions">
        <button
          class="mini-btn ap-ok"
          type="button"
          :disabled="!canApprove || !!decidingId || uncertain.has(ap.id) || remainingSec(ap) === 0"
          @click="emit('decide', ap.id, true)"
        >
          {{ $t('dcwDetail.approveContinue') }}
        </button>
        <button
          class="mini-btn danger"
          type="button"
          :disabled="!!decidingId || uncertain.has(ap.id) || remainingSec(ap) === 0"
          @click="emit('decide', ap.id, false)"
        >
          {{ $t('dcwDetail.apReject') }}
        </button>
      </div>
    </div>
  </section>
</template>

<style scoped>
.ap-card { padding: 16px; margin-bottom: 16px; border-color: var(--line); }
.ap-head, .ap-actions, .ap-meta { display: flex; align-items: center; flex-wrap: wrap; gap: 8px; }
.ap-head { margin-bottom: 12px; font-size: 17px; }
.ap-head small, .ap-meta { color: var(--ink-soft); font-size: 13px; }
.ap-count, .ap-ttl { color: var(--tone-warning-dot); font-size: 14px; font-variant-numeric: tabular-nums; }
.ap-ttl.urgent { color: var(--tone-danger-dot); }
.ap-row { display: grid; grid-template-columns: minmax(0, 1fr) auto; gap: 12px; align-items: start; padding-block: 12px; border-top: 1px solid var(--line); overflow-wrap: anywhere; }
.ap-main { grid-column: 1 / -1; display: grid; gap: 8px; }
.ap-node { font-weight: 600; font-size: 16px; }
.ap-detail { font-size: 14px; line-height: 1.65; white-space: pre-wrap; }
.ap-comment { min-width: 0; padding: 8px 12px; color: var(--ink); background: var(--paper); border: 1px solid var(--line-strong); border-radius: 8px; }
.ap-comment, .mini-btn { min-height: 38px; font-size: 14px; white-space: normal; }
@media (max-width: 768px) {
  .ap-row { grid-template-columns: minmax(0, 1fr); }
  .ap-comment, .mini-btn { min-height: 44px; }
}
</style>
