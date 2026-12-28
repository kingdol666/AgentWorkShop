<script setup lang="ts">
/** 配方整包方案与优化器下发审批。批准时提交选中方案的下标。 */
import { computed, ref } from 'vue'
import { approvalLabel } from '../../pages/dcw/composables/writeReceipt'
import { isApprovablePackage, type RecipeDispatchApprovalRow, type RecipeProposePayload } from '../../pages/dcw/composables/useRecipeDispatchApprovals'

const props = defineProps<{
  items: RecipeDispatchApprovalRow[]
  ready: boolean
  uncertain: Set<string>
  simulated?: boolean
  decidingId: string
  remainingSec: (row: RecipeDispatchApprovalRow) => number
}>()

const emit = defineEmits<{ decide: [id: string, approved: boolean, choice?: number] }>()
const comments = defineModel<Record<string, string>>('comments', { required: true })
const selected = ref<Record<string, number>>({})
const rows = computed(() => props.items.map((row) => {
  const payload = row.proposal
  const choice = selected.value[row.id]
  const canApprove = props.ready && choice !== undefined && isApprovablePackage(payload?.packages[choice])
  return { row, payload, choice, canApprove }
}))

function totalParams(payload: RecipeProposePayload): number {
  return payload.packages.reduce((n, pkg) => n + pkg.params.length, 0)
}
</script>

<template>
  <section class="aw-tile rp-card">
    <div class="rp-head">
      <b>{{ $t('recipePropose.title') }}</b>
      <span class="rp-count mono">{{ items.length }}</span>
      <small class="rp-rule">{{ $t('recipePropose.rule') }}</small>
    </div>
    <article
      v-for="{ row, payload, choice, canApprove } in rows"
      :key="row.id"
      class="rp-row"
    >
      <div class="rp-rowhead">
        <span
          v-if="row.optimizer"
          class="rp-recipe"
        >{{ $t('recipePropose.optimizerDispatch') }}</span>
        <small
          class="rp-summary"
          :class="{ 'rp-expired': remainingSec(row) === 0 }"
        >{{ remainingSec(row) === 0
          ? $t('dcwDetail.recipeGateExpired')
          : Number.isFinite(remainingSec(row))
            ? $t('dcwDetail.recipeGateRemainSec', { n: remainingSec(row) })
            : $t('dcwDetail.apHold') }}</small>
      </div>
      <template v-if="payload">
        <!-- AML 活动 / 低置信警示(载荷可选字段,缺省按 normal/无警示不渲染) -->
        <p
          v-if="payload.amlActive"
          class="rp-banner bad"
        >
          {{ $t('recipePropose.amlActive') }}
        </p>
        <p
          v-if="payload.confidence === 'low'"
          class="rp-banner warn"
        >
          {{ $t('recipePropose.lowConfidence') }}
        </p>

        <div class="rp-rowhead">
          <span class="rp-recipe mono">{{ payload.recipeId }}</span>
          <small class="rp-summary">{{ $t('recipePropose.packagesLabel', { p0: payload.packages.length, p1: totalParams(payload) }) }}</small>
        </div>

        <!-- 方案 tab(选中态清晰;在飞裁决时冻结) -->
        <div
          class="rp-tabs"
          role="tablist"
        >
          <button
            v-for="(pkg, pi) in payload.packages"
            :key="pi"
            type="button"
            role="tab"
            class="rp-tab"
            :class="{ active: choice === pi }"
            :aria-selected="choice === pi"
            :disabled="decidingId === row.id"
            @click="selected[row.id] = pi"
          >
            {{ $t('recipePropose.tab', { p0: pi + 1 }) }}
            <span class="rp-tab-name">{{ pkg.name }}</span>
            <span class="rp-tab-count mono">{{ pkg.params.length }}</span>
          </button>
        </div>

        <p
          v-if="!canApprove"
          class="rp-hint"
        >
          {{ $t(choice === undefined ? 'recipePropose.needChoice' : 'recipePropose.noEligibleParams') }}
        </p>

        <!-- 参数对照表(每方案一张,tab 切换显隐;预检不过的行弱化仅展示) -->
        <template
          v-for="(pkg, pi) in payload.packages"
          :key="pi"
        >
          <div
            v-show="choice === pi"
            class="rp-pkg"
          >
            <small class="rp-rationale">{{ pkg.rationale }}</small>
            <div class="rp-table-wrap">
              <table class="rp-table">
                <thead>
                  <tr>
                    <th>{{ $t('recipePropose.paramCol') }}</th>
                    <th>{{ $t('recipePropose.changeCol') }}</th>
                    <th>{{ $t('recipePropose.preflightCol') }}</th>
                    <th>{{ $t('recipePropose.basisCol') }}</th>
                    <th>{{ $t('recipePropose.expRefCol') }}</th>
                  </tr>
                </thead>
                <tbody>
                  <tr
                    v-for="(p, ki) in pkg.params"
                    :key="ki"
                    :class="{ dropped: !p.preflight.ok }"
                  >
                    <td class="rp-param">
                      {{ p.paramName }}
                    </td>
                    <td class="rp-change mono">
                      {{ p.from ?? '—' }} → {{ p.to }}<span
                        v-if="p.unit"
                        class="rp-unit"
                      >{{ p.unit }}</span>
                    </td>
                    <td>
                      <span
                        v-if="p.preflight.ok"
                        class="rp-pf ok"
                      >{{ $t('recipePropose.preflightOk') }}</span>
                      <span
                        v-else
                        class="rp-pf fail"
                        :title="p.preflight.reason"
                      >{{ $t('recipePropose.preflightFail') }}</span>
                    </td>
                    <td class="rp-basis">
                      {{ p.basis }}
                    </td>
                    <td class="rp-expref mono">
                      {{ p.exp_ref }}
                    </td>
                  </tr>
                </tbody>
              </table>
            </div>
          </div>
        </template>
      </template>
      <p
        v-else
        class="rp-detail"
      >
        {{ row.detail }}
      </p>

      <div class="rp-act">
        <input
          v-model="comments[row.id]"
          class="inp rp-comment"
          :readonly="decidingId === row.id"
          :aria-label="$t('recipePropose.commentPh')"
          :placeholder="$t('recipePropose.commentPh')"
        >
        <div class="rp-actions">
          <button
            v-if="payload"
            class="mini-btn rp-ok"
            type="button"
            :disabled="!!decidingId || uncertain.has(row.id) || remainingSec(row) === 0 || !canApprove"
            @click="emit('decide', row.id, true, choice)"
          >
            {{ $t(row.optimizer ? approvalLabel(true, simulated) : 'recipePropose.approveBtn') }}
          </button>
          <button
            class="mini-btn danger"
            type="button"
            :disabled="!!decidingId || uncertain.has(row.id) || remainingSec(row) === 0"
            @click="emit('decide', row.id, false)"
          >
            {{ $t('recipePropose.rejectBtn') }}
          </button>
        </div>
      </div>
    </article>
  </section>
</template>

<style scoped>
/* 共享工具类随标记搬入本组件:scoped 的 data-v 归属不跨组件,
   .mono/.inp 在多组件出现,在此各持一份逐字相同的副本;
   .mini-btn/.aw-tile 为 main.css 全局类,不在此重复。 */

.mono { font-family: var(--font-mono); font-variant-numeric: tabular-nums; }
.inp { padding: 5px 9px; font-size: 12.5px; color: var(--ink); background: var(--paper-deep); border: 1px solid var(--line-strong); border-radius: var(--radius-chip); }

.rp-card { padding: 12px 18px; margin-bottom: 14px; border-color: color-mix(in srgb, var(--tone-warning-dot) 35%, transparent); }
.rp-head { display: flex; gap: 8px; align-items: baseline; }
.rp-head b { font-size: 13.5px; }
.rp-count { padding: 0 7px; font-size: 11.5px; color: var(--tone-warning-dot); border: 1px solid var(--tone-warning-dot); border-radius: 4px; }
.rp-rule { margin-left: auto; font-size: 10.5px; color: var(--ink-faint); }
.rp-expired { color: var(--tone-danger-dot); }

.rp-row { padding: 10px 0; border-top: 1px solid var(--divider-hair); }
.rp-row:first-of-type { border-top: 0; margin-top: 8px; }

/* 警示横幅(AML 活动=红 / 低置信=黄;配色对齐页面 banner 先例) */
.rp-banner { padding: 6px 10px; margin: 0 0 8px; font-size: 12px; border-radius: var(--radius-chip); }
.rp-banner.bad { color: var(--tone-danger-dot); background: var(--tone-danger-bg); border: 1px solid color-mix(in srgb, var(--tone-danger-dot) 40%, transparent); }
.rp-banner.warn { color: var(--tone-warning-dot); background: var(--tone-warning-bg); border: 1px solid color-mix(in srgb, var(--tone-warning-dot) 40%, transparent); }

.rp-rowhead { display: flex; gap: 10px; align-items: baseline; flex-wrap: wrap; }
.rp-recipe { font-weight: 600; font-size: 12.5px; }
.rp-summary { font-size: 11px; color: var(--ink-faint); }

/* 方案 tab:选中态加深底+重边+加粗,未选中弱化 */
.rp-tabs { display: flex; gap: 6px; flex-wrap: wrap; margin-top: 8px; }
.rp-tab { display: inline-flex; gap: 6px; align-items: baseline; padding: 4px 11px; font-family: inherit; font-size: 12px; color: var(--ink-faint); cursor: pointer; background: transparent; border: 1px solid var(--divider-hair); border-radius: 999px; transition: border-color var(--transition-fast), background-color var(--transition-fast), color var(--transition-fast); }
.rp-tab:hover:not(:disabled) { color: var(--ink-soft); border-color: var(--ink-fainter); }
.rp-tab.active { font-weight: 600; color: var(--ink); background: var(--paper-deep); border-color: var(--ink-fainter); }
.rp-tab:disabled { opacity: 0.45; cursor: default; }
.rp-tab-name { overflow: hidden; max-width: 180px; text-overflow: ellipsis; white-space: nowrap; }
.rp-tab-count { font-size: 10.5px; color: var(--ink-faint); }

.rp-hint { margin: 8px 0 0; font-size: 12px; color: var(--ink-faint); }

/* 参数对照表(每方案一张;窄屏横向滚动) */
.rp-pkg { margin-top: 8px; }
.rp-rationale { display: block; margin-bottom: 6px; font-size: 11.5px; color: var(--ink-soft); overflow-wrap: anywhere; }
.rp-table-wrap { overflow-x: auto; }
.rp-table { width: 100%; font-size: 12px; border-collapse: collapse; }
.rp-table th { padding: 4px 10px 4px 0; font-size: 10.5px; font-weight: 500; text-align: left; color: var(--ink-faint); white-space: nowrap; border-bottom: 1px solid var(--divider-hair); }
.rp-table td { padding: 5px 10px 5px 0; vertical-align: top; border-bottom: 1px solid var(--divider-hair); }
.rp-table tr:last-child td { border-bottom: 0; }
.rp-param { font-weight: 600; white-space: nowrap; }
.rp-change { font-size: 12px; color: var(--ink-soft); white-space: nowrap; }
.rp-unit { margin-left: 4px; font-size: 11px; color: var(--ink-faint); }
.rp-pf { display: inline-block; padding: 1px 7px; font-size: 10.5px; border-radius: 4px; white-space: nowrap; }
.rp-pf.ok { color: var(--tone-success-dot); background: var(--tone-success-bg); }
.rp-pf.fail { color: var(--tone-danger-dot); background: var(--tone-danger-bg); cursor: help; }
.rp-basis { min-width: 160px; color: var(--ink-soft); overflow-wrap: anywhere; }
.rp-expref { max-width: 180px; font-size: 11px; color: var(--ink-faint); overflow-wrap: anywhere; }
.rp-table tr.dropped .rp-param,
.rp-table tr.dropped .rp-change,
.rp-table tr.dropped .rp-basis,
.rp-table tr.dropped .rp-expref { opacity: 0.5; }

/* 操作区:意见框 + 按钮组(对齐 DcwParamApprovalCard 的行内操作先例) */
.rp-act { display: flex; gap: 10px; align-items: center; margin-top: 8px; }
.rp-comment { flex: none; width: 280px; padding: 5px 9px; font-size: 12px; }
.rp-actions { display: flex; flex: none; gap: 6px; }
.rp-ok { color: var(--tone-success-dot); }

.rp-detail { margin: 4px 0 0; font-size: 12px; color: var(--ink-soft); overflow-wrap: anywhere; }

@media (max-width: 900px) {
/* ══ 窄屏自适应层(≤900 手持/平板竖):操作区落成一列,触摸目标 ≥40px ══ */
  .rp-card { padding: 12px; }
  .rp-rule { margin-left: 0; }
  .rp-act { flex-wrap: wrap; }
  .rp-comment { flex: 1 1 100%; width: auto; }
  .rp-actions { margin-left: auto; }
  .mini-btn,
  .inp {
    min-height: 40px;
  }
}
</style>
