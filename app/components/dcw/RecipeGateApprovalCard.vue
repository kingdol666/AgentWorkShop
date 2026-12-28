<script setup lang="ts">
/** 配方逐动作审批。结构化载荷缺失时展示审批摘要。 */
import type { RecipeGateApprovalRow } from '../../pages/dcw/composables/useRecipeDispatchApprovals'

const props = defineProps<{
  items: RecipeGateApprovalRow[]
  ready: boolean
  uncertain: Set<string>
  decidingId: string
  remainingSec: (row: RecipeGateApprovalRow) => number
}>()

const emit = defineEmits<{ decide: [id: string, approved: boolean] }>()
const comments = defineModel<Record<string, string>>('comments', { required: true })
const { t, te } = useI18n()

function opOf(row: RecipeGateApprovalRow): string {
  const op = row.gate?.op
  if (!op) return t('dcwDetail.recipeGateOpFallback')
  const key = `dcwDetail.recipeGateOp${op.charAt(0).toUpperCase()}${op.slice(1)}`
  return te(key) ? t(key) : op
}

function remainLabelOf(row: RecipeGateApprovalRow): string {
  const seconds = props.remainingSec(row)
  if (seconds === 0) return t('dcwDetail.recipeGateExpired')
  if (!Number.isFinite(seconds)) return t('dcwDetail.apHold')
  if (seconds >= 60) return t('dcwDetail.recipeGateRemainMin', { n: Math.floor(seconds / 60) })
  return t('dcwDetail.recipeGateRemainSec', { n: seconds })
}
</script>

<template>
  <div class="sec">
    <h3 class="sec-label">
      {{ $t('dcwDetail.recipeGateTitle') }}
    </h3>
    <div
      v-for="a in items"
      :key="a.id"
      class="gate-card"
    >
      <div class="gate-head">
        <span class="op-pill">{{ opOf(a) }}</span>
        <strong>{{ a.gate?.recipeName || a.nodeId }}</strong>
        <span
          v-if="a.gate?.emergency"
          class="op-pill emergency"
          :title="$t('dcwDetail.recipeGateEmergencyTip')"
        >{{ $t('dcwDetail.recipeGateEmergency') }}</span>
        <small
          v-if="a.gate?.runId"
          class="dim"
        >{{ $t('dcwDetail.recipeGateRun') }} {{ a.gate.runId.slice(0, 8) }}</small>
        <small
          class="dim expiry"
          :class="{ expired: remainingSec(a) === 0 }"
        >{{ remainLabelOf(a) }}</small>
      </div>
      <div
        v-if="a.gate?.reason"
        class="gate-reason"
      >
        <span class="dim">{{ $t('dcwDetail.recipeGateAgentReason') }}</span>{{ a.gate.reason }}
      </div>
      <table
        v-if="a.gate?.params?.length"
        class="gate-params"
      >
        <thead>
          <tr>
            <th>{{ $t('dcwDetail.recipeGateParam') }}</th>
            <th>{{ $t('dcwDetail.recipeGateFrom') }}</th>
            <th>{{ $t('dcwDetail.recipeGateTo') }}</th>
          </tr>
        </thead>
        <tbody>
          <tr
            v-for="p in a.gate.params"
            :key="p.nodeId"
          >
            <td>{{ p.name }}</td>
            <td class="mono">
              {{ p.from ?? '—' }}{{ p.unit }}
            </td>
            <td class="mono">
              {{ p.to }}{{ p.unit }}
            </td>
          </tr>
        </tbody>
      </table>
      <details
        v-else
        class="dim"
        :open="!a.gate"
      >
        <summary>{{ $t('dcwDetail.recipeGateRawSummary') }}</summary>
        <p class="mono">
          {{ a.detail }}
        </p>
      </details>
      <div class="gate-actions">
        <input
          v-model="comments[a.id]"
          class="inp"
          :readonly="decidingId === a.id"
          :aria-label="$t('dcwDetail.recipeGateCommentPh')"
          :placeholder="$t('dcwDetail.recipeGateCommentPh')"
        >
        <button
          class="mini-btn good"
          type="button"
          :disabled="!ready || !!decidingId || uncertain.has(a.id) || remainingSec(a) === 0"
          @click="emit('decide', a.id, true)"
        >
          {{ $t('dcwDetail.recipeGateApprove') }}
        </button>
        <button
          class="mini-btn danger"
          type="button"
          :disabled="!!decidingId || uncertain.has(a.id) || remainingSec(a) === 0"
          @click="emit('decide', a.id, false)"
        >
          {{ $t('dcwDetail.recipeGateReject') }}
        </button>
      </div>
    </div>
  </div>
</template>

<style scoped>
.gate-card { border: 1px solid var(--line); border-radius: 8px; padding: 10px 12px; margin: 8px 0; display: grid; gap: 8px; }
.gate-head { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.op-pill { border: 1px solid var(--accent); color: var(--accent); border-radius: 999px; padding: 0 8px; font-size: 12px; }
/* 应急徽标:语义 = 告警,走 tone-danger 而非场外 hex(色彩锁) */
.op-pill.emergency { border-color: var(--tone-danger-dot); color: var(--tone-danger-dot); background: var(--tone-danger-bg); }
/* 审批有效期:<60s 转警示色,过期置灰并禁用双侧按钮 */
.expiry.expired { color: var(--ink-fainter); text-decoration: line-through; }
.gate-reason { font-size: 13px; line-height: 1.5; }
.gate-params { width: 100%; font-size: 12px; border-collapse: collapse; }
.gate-params th, .gate-params td { text-align: left; padding: 3px 8px; border-bottom: 1px dashed var(--line); }
.gate-actions { display: flex; gap: 8px; }
.gate-actions .inp { flex: 1; }
</style>
