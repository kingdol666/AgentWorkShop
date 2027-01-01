<script setup lang="ts">
/**
 * 产线运行控制 —— 开跑必设配方;窗口内数采逐样本打标。
 * 运行态 ls 由页面(server 权威)下发;产品/配方选择经 v-model 就地读写页面状态。
 */
import { computed, getCurrentInstance, onMounted, ref, watch } from 'vue'
import { message, Modal } from 'ant-design-vue'
import type { LineRunState, ProductView, RecipeView } from '#shared/dcw-protocol'
import { apiFetch } from '@/app/composables/workshop/apiClient'
import { apiErrorMessage } from '@/app/utils/api-error'

type DcwSnapshotStatus = 'unloaded' | 'refreshing' | 'fresh' | 'stale'

const props = defineProps<{
  snapshotFresh: boolean
  snapshotStatus: DcwSnapshotStatus
  ls: LineRunState
  lineProducts: ProductView[]
  lineRecipes: RecipeView[]
  lineBusy: boolean
  lineMsg: string
  lineErr: string
}>()
function t(key: string): string {
  const fn = getCurrentInstance()?.appContext?.config?.globalProperties?.$t as ((k: string) => string) | undefined
  return typeof fn === 'function' ? fn(key) : key
}

const snapshotUnknown = computed(() => props.snapshotStatus === 'refreshing' || props.snapshotStatus === 'stale')
type Field = { status: 'unknown' | 'healthy' | 'fault', state: number | null, tripCode: number | null }
const field = ref<Field | null>(null)
// Batch state comes from the stream. Never use it as a fallback for PLC feedback.
onMounted(() => {
  watch(() => props.ls.lineId, (id, _, onCleanup) => {
    field.value = null
    if (!id) return
    const controller = new AbortController()
    let timer: ReturnType<typeof setTimeout>
    onCleanup(() => {
      controller.abort()
      clearTimeout(timer)
    })
    async function refreshField() {
      try {
        const data = await apiFetch<{ field: Field }>({
          base: `/api/workshop/dcw/lines/${encodeURIComponent(id)}?field=1`,
          init: { signal: controller.signal, cache: 'no-store' },
          retries: 0,
          timeoutMs: 3000,
        })
        if (!controller.signal.aborted) field.value = data.field
      }
      catch {
        if (!controller.signal.aborted) field.value = null
      }
      if (!controller.signal.aborted) timer = setTimeout(refreshField, field.value?.status === 'unknown' ? 15000 : 2000)
    }
    void refreshField()
  }, { immediate: true })
})

const emit = defineEmits<{ start: [], stop: [], refresh: [] }>()

const lineProductId = defineModel<string>('productId', { required: true })
const lineRecipeId = defineModel<string>('recipeId', { required: true })
const setupHint = computed(() => {
  if (!props.lineProducts.length) return 'dcw.setupProduct'
  if (!lineProductId.value) return ''
  if (!props.lineRecipes.length) return 'dcw.setupRecipe'
  return props.lineRecipes.some(r => r.params.length) ? '' : 'dcw.setupParams'
})
const validRecipe = computed(() => props.lineRecipes.some(r => r.id === lineRecipeId.value && r.params.length))
const driftRecoverBusy = ref(false)
const drift = computed(() => props.ls.active ? props.ls.drift ?? null : null)
const driftedNodes = computed(() => drift.value?.status === 'drifted' ? drift.value.drifted : [])
const unknownNodes = computed(() => drift.value?.unknown ?? [])
const controlledNodes = computed(() => drift.value?.controlled ?? [])

function confirmDriftRecovery(): void {
  if (!props.ls.recipeId || driftedNodes.value.length === 0 || driftRecoverBusy.value) return
  const evidence = [
    `${t('dcwDetail.driftDesc')} ${driftedNodes.value.map(d => `${d.nodeName} ${d.expected}→${d.actual ?? '?'}`).join('; ')}`,
    unknownNodes.value.length ? `${t('dcwDetail.driftUnknown')}: ${unknownNodes.value.map(d => `${d.nodeName}:${d.reason ?? 'unknown'}`).join('; ')}` : '',
    controlledNodes.value.length ? `controlled: ${controlledNodes.value.map(d => `${d.nodeName} ${d.expected}→${d.actual ?? '?'}`).join('; ')}` : '',
  ].filter(Boolean).join('\n')
  Modal.confirm({
    title: t('dcwDetail.driftRecoverConfirm'),
    content: evidence,
    okText: t('dcwDetail.driftRecover'),
    cancelText: t('common.cancel'),
    okButtonProps: { danger: true },
    onOk: async () => {
      driftRecoverBusy.value = true
      try {
        const result = await apiFetch<{ pending?: boolean, run?: { results?: Array<{ ok: boolean, verify?: { verdict?: string } }> } }>({
          base: `/api/workshop/dcw/recipes/${encodeURIComponent(props.ls.recipeId!)}/apply`,
          init: {
            method: 'POST',
            body: JSON.stringify({
              recovery: true,
              runId: props.ls.runId,
              expectedCheckedAt: drift.value?.checkedAt,
              reason: '操作员在漂移页核对证据后确认恢复活动批次冻结基线',
            }),
          },
        })
        if (result.pending) {
          message.info(t('dcwDetail.driftRecoverRequested'))
        }
        else {
          const results = result.run?.results ?? []
          const green = results.filter(r => r.ok && (r.verify?.verdict === 'verified' || r.verify?.verdict === undefined)).length
          if (results.length > 0 && green === results.length) message.success(t('dcwDetail.driftRecoverRequested'))
          else message.warning(`${t('dcwDetail.driftRecoverRequested')} (${green}/${results.length})`)
        }
        emit('refresh')
      }
      catch (err) {
        message.error(apiErrorMessage(err))
      }
      finally {
        driftRecoverBusy.value = false
      }
    },
  })
}
</script>

<template>
  <section class="aw-tile line-run-card">
    <div class="line-status">
      <span
        class="line-dot"
        :class="{ on: ls.active }"
      />
      <div class="line-info">
        <b>{{ ls.active ? $t('dcwDetail.k1pxrhx0154') : $t('dcwDetail.k1b2hxmx170') }}</b>
        <small
          v-if="!field || field.status === 'unknown' || snapshotUnknown"
          class="dim"
        >{{ $t('dcwDetail.fieldUnknown') }}</small>
        <small
          v-else
          :class="field.status === 'fault' ? 'field-fault' : 'dim'"
        >{{ $t(field.status === 'fault' ? 'dcwDetail.fieldFault' : field.state === 3 ? 'dcwDetail.fieldRun' : 'dcwDetail.fieldIdle', { state: field.state ?? '—', trip: field.tripCode ?? '—' }) }}</small>
        <small
          v-if="ls.active"
          class="mono dim"
        >{{ ls.productName }} · {{ ls.recipeName }} · {{ $t('dcwDetail.k400lb075') }} {{ ls.runId }} · {{ $t('dcwDetail.k3zkt2166') }} {{ ls.startedAt?.slice(11, 19) }} {{ $t('dcwDetail.k69vag8168') }} {{ ls.taggedSamples }} {{ $t('dcwDetail.k4118o085') }}</small>
        <a
          v-else-if="setupHint && !snapshotUnknown"
          href="#line-recipes"
          class="setup-link"
        >{{ $t(setupHint) }} <i class="i-tabler-arrow-down" /></a>
        <small
          v-else
          class="dim"
        >{{ $t('dcwDetail.k19pof14024') }}</small>
      </div>
    </div>
    <div
      v-if="drift?.status === 'drifted'"
      class="drift-banner bad"
    >
      <div>
        <b>{{ $t('dcwDetail.driftTitle') }} ({{ driftedNodes.length }})</b>
        <small>{{ $t('dcwDetail.driftDesc') }} {{ driftedNodes.map(d => `${d.nodeName} ${d.expected}→${d.actual ?? '?'}`).join('; ') }}</small>
      </div>
      <button
        class="pill-btn stop"
        :disabled="driftRecoverBusy || lineBusy"
        @click="confirmDriftRecovery"
      >
        {{ $t('dcwDetail.driftRecover') }}
      </button>
    </div>
    <p
      v-else-if="drift?.status === 'unknown'"
      class="drift-banner"
    >
      {{ $t('dcwDetail.driftUnknown') }}{{ drift.reason ? ` (${drift.reason})` : '' }}
    </p>
    <div class="line-ctl">
      <!-- 运行中不再展示“开跑表单”:两个空下拉会让人误以为还要选产品/配方。
           运行态只保留停线入口,参数在上方摘要里只读呈现。 -->
      <template v-if="!ls.active && !snapshotUnknown">
        <label class="ctl-sel">
          <span>{{ $t('dcwDetail.k3waz1025') }}</span>
          <select
            v-model="lineProductId"
            class="inp"
            :disabled="!lineProducts.length"
            @change="lineRecipeId = ''"
          >
            <option value="">
              {{ $t('dcwDetail.kuisodh026') }}
            </option>
            <option
              v-for="p in lineProducts"
              :key="p.id"
              :value="p.id"
            >
              {{ p.name }}
            </option>
          </select>
        </label>
        <label class="ctl-sel">
          <span>{{ $t('dcwDetail.k48grv027') }}</span>
          <select
            v-model="lineRecipeId"
            class="inp"
            :disabled="!lineProductId || !lineRecipes.length"
          >
            <option value="">
              {{ $t('dcwDetail.kutxzsz028') }}
            </option>
            <option
              v-for="r in lineRecipes"
              :key="r.id"
              :value="r.id"
              :disabled="r.params.length === 0"
            >
              {{ r.name }}{{ r.params.length === 0 ? $t('dcwDetail.k1hicmch155') : $t('dcwDetail.k1lzfi4g180', { p0: r.params.length }) }}
            </option>
          </select>
        </label>
        <button
          class="pill-btn"
          :disabled="!snapshotFresh || lineBusy || !lineProductId || !validRecipe"
          :title="!lineRecipeId ? $t('dcwDetail.startNeedRecipe') : $t('dcwDetail.startTip')"
          @click="emit('start')"
        >
          {{ $t('dcwDetail.kfb8vml029') }}
        </button>
      </template>
      <!-- 停线会中断在跑产线的数采与写控,属高危:二次确认(交互宪法 §2-1) -->
      <a-popconfirm
        v-else
        :title="$t('dcwDetail.stopConfirmTitle')"
        :ok-text="$t('common.stopLine')"
        :cancel-text="$t('common.cancel')"
        :ok-button-props="{ danger: true }"
        placement="topRight"
        @confirm="emit('stop')"
      >
        <button
          class="pill-btn stop"
          :disabled="lineBusy"
        >
          {{ $t('dcwDetail.k1xyhd2y030') }}
        </button>
      </a-popconfirm>
    </div>
    <p
      v-if="lineErr"
      class="banner bad"
      style="margin-top: 10px;"
    >
      {{ lineErr }}
    </p>
    <p
      v-if="lineMsg"
      class="banner good"
      style="margin-top: 10px;"
    >
      {{ lineMsg }}
    </p>
  </section>
</template>

<style scoped>
/* 共享工具类随标记搬入本组件:scoped 的 data-v 归属不跨组件,
   凡在多组件出现的规则(.mono/.dim/.inp/.mini-btn/.modal-mask/.banner/.nodes-table/.sec-label/.st-pill 等)
   在此各持一份逐字相同的副本,以保证每个元素命中的声明集与拆分前一致,同时不引入任何全局选择器。 */

.mono { font-family: var(--font-mono); font-variant-numeric: tabular-nums; }
.dim { opacity: 0.55; }

.banner { padding: 9px 14px; margin: 0 0 12px; font-size: 12.5px; border-radius: var(--radius-chip); }
.banner.bad { color: var(--tone-danger-dot); background: var(--tone-danger-bg); border: 1px solid color-mix(in srgb, var(--tone-danger-dot) 40%, transparent); }
.banner.good { color: var(--tone-success-dot); background: var(--tone-success-bg); border: 1px solid color-mix(in srgb, var(--tone-success-dot) 40%, transparent); }

.inp { padding: 5px 9px; font-size: 12.5px; color: var(--ink); background: var(--paper-deep); border: 1px solid var(--line-strong); border-radius: var(--radius-chip); }

/* 注意:类名不能叫 .line-card —— dcw-page.css 的产线卡是**全局作用域**,
 * 同名会把 flex-direction:column 叠进来,导致运行卡内容被居中(实测 /dcw/[id])。 */
.line-run-card { display: flex; flex-wrap: wrap; gap: 16px; align-items: center; justify-content: space-between; padding: 14px 18px; margin-bottom: 14px; }
.line-status { display: flex; gap: 12px; align-items: center; min-width: 260px; }
.line-dot { width: 12px; height: 12px; border-radius: 50%; background: var(--tone-neutral-dot); box-shadow: 0 0 0 4px color-mix(in srgb, var(--tone-neutral-dot) 20%, transparent); }
.line-dot.on { background: var(--tone-success-dot); box-shadow: 0 0 0 4px color-mix(in srgb, var(--tone-success-dot) 22%, transparent); animation: linePulse 1.6s infinite; }
@keyframes linePulse { 0%, 100% { box-shadow: 0 0 0 3px color-mix(in srgb, var(--tone-success-dot) 25%, transparent); } 50% { box-shadow: 0 0 0 7px color-mix(in srgb, var(--tone-success-dot) 8%, transparent); } }
.line-info { min-width: 0; overflow-wrap: anywhere; }
.line-info b { font-size: 16px; }
.setup-link { display: flex; gap: 6px; align-items: center; color: var(--accent); font-size: 14px; font-weight: 550; }
.line-info small { display: block; margin-top: 4px; font-size: 13px; }
.line-info .field-fault { color: var(--tone-danger-dot); font-weight: 600; }
.line-ctl { display: flex; flex-wrap: wrap; gap: 10px; align-items: flex-end; }
.drift-banner { flex: 1 0 100%; display: flex; flex-wrap: wrap; gap: 10px; align-items: center; justify-content: space-between; padding: 8px 12px; border-radius: 8px; border: 1px solid color-mix(in srgb, var(--tone-warning-dot) 40%, transparent); background: color-mix(in srgb, var(--tone-warning-dot) 8%, transparent); font-size: 12px; }
.drift-banner.bad { border-color: color-mix(in srgb, var(--tone-danger-dot) 45%, transparent); background: color-mix(in srgb, var(--tone-danger-dot) 8%, transparent); }
.drift-banner small { display: block; margin-top: 3px; color: var(--ink-faint); }
.ctl-sel { display: flex; flex-direction: column; gap: 4px; font-size: 11px; color: var(--ink-faint); }
.ctl-sel .inp { min-width: 150px; }

@media (max-width: 900px) {
/* ══ 窄屏自适应层(≤900 手持/平板竖,≤640 单列)════════════════════════════
   375px 下本页的三类实测缺陷:网关总控条右侧三件套不换行(整块顶出画布)、
   运行控制行的两个 150px 选择器 + 按钮并排超宽、微标签 9~10.5px。 */
  .line-run-card { gap: 12px; padding: 12px; }
  .line-status { min-width: 0; }
  .line-ctl { width: 100%; }
  .ctl-sel { flex: 1 1 140px; min-width: 0; }
  .ctl-sel .inp { min-width: 0; width: 100%; }
  .line-ctl .pill-btn { flex: 1 1 120px; }
  /* 触摸目标:手持命中区 ≥40px(main.css 只在 pointer:coarse 下兜底) */
  .pill-btn,
  .inp {
    min-height: 44px;
  }
}
</style>
