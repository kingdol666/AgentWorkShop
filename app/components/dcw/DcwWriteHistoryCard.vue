<script setup lang="ts">
import { computed } from 'vue'
import { formatLocalClock, formatLocalStamp } from '~/composables/workshop/useLocalTime'
import type { DcwWriteHistoryEntry } from '~/composables/workshop/useDcwStream'
import { receiptOf } from '../../pages/dcw/composables/writeReceipt'
import type { DcwNodeView, LineView } from '#shared/dcw-protocol'

const props = defineProps<{
  lineHistory: DcwWriteHistoryEntry[]
  lineNodes: DcwNodeView[]
  line: LineView
}>()
const recent = computed(() => props.lineHistory.slice(0, 12))
const nodes = computed(() => new Map(props.lineNodes.map(n => [n.id, n])))
</script>

<template>
  <section
    id="write-receipts"
    class="aw-tile receipts"
    tabindex="-1"
    aria-labelledby="receipt-title"
  >
    <header>
      <h2 id="receipt-title">
        {{ $t('dcwDetail.receiptTitle') }}
      </h2>
      <span v-if="recent.length">{{ $t('dcwDetail.receiptScope', { n: recent.length }) }}</span>
      <NuxtLink :to="{ path: '/operations', query: { lineId: line.id } }">
        {{ $t('operations.title') }} <span class="i-tabler-arrow-up-right" />
      </NuxtLink>
    </header>
    <p>{{ $t(recent.length ? 'dcwDetail.receiptHint' : 'dcwDetail.receiptEmpty') }}</p>
    <ol v-if="recent.length">
      <li
        v-for="h in recent"
        :key="h.id"
      >
        <div>
          <b>{{ h.nodeName }}</b>
          <small>{{ h.param }}</small>
        </div>
        <div class="number">
          <b>{{ h.eng }} {{ nodes.get(h.nodeId)?.unit }}</b>
          <small>{{ $t('dcwDetail.k3lh3mz090') }} {{ h.raw ?? '—' }}</small>
        </div>
        <div>
          <DcwReceiptBadge
            :receipt="receiptOf(h)"
            :simulated="h.simulated"
          />
          <small v-if="h.simulated == null">{{ $t('dcwDetail.unknownEnvironment') }}</small>
          <small v-if="h.message">{{ h.message }}</small>
        </div>
        <div>
          <time
            :datetime="h.at"
            :title="h.at"
          >{{ formatLocalStamp(h.at).slice(0, 10) }} {{ formatLocalClock(h.at) }}</time>
          <small>{{ h.recipeRunId ? $t('dcwDetail.k6vgks7181', { p0: h.recipeRunId }) : $t('dcwDetail.noBatch') }}</small>
        </div>
      </li>
    </ol>
  </section>
</template>

<style scoped>
.receipts { scroll-margin-top: 100px; padding: 16px; margin-bottom: 16px; font-size: 14px; overflow-wrap: anywhere; }
header { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
header a { margin-inline-start: auto; color: var(--accent); font-weight: 600; }
h2 { margin: 0; font-size: 18px; }
p, small, header > span { color: var(--ink-soft); font-size: 13px; }
p { margin: 8px 0; }
ol { list-style: none; margin: 0; padding: 0; }
li { display: grid; grid-template-columns: 1fr 0.7fr 1.5fr 1fr; align-items: start; gap: 16px; padding-block: 12px; border-top: 1px solid var(--line); }
li:last-child { padding-bottom: 0; }
small { display: block; margin-top: 4px; }
.number, time { font-variant-numeric: tabular-nums; }
.number { text-align: end; }
@media (max-width: 900px) {
  li { grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); gap: 8px; }
  li > div:last-child { text-align: end; }
}
@media (max-width: 480px) {
  .receipts { padding: 12px; }
  li > div:nth-child(n + 3) { grid-column: 1 / -1; text-align: start; }
}
</style>
