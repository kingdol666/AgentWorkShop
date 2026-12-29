<script setup lang="ts">
/**
 * R70 调控历史面板（只读档案 + 人工追加备注）。
 * 读取严格走服务端授权 API；历史文本为不可信参考数据；备注仅追加、需 operate 权限。
 */
import { computed, onMounted, ref, watch } from 'vue'
import { apiFetch } from '@/app/composables/workshop/apiClient'
import { apiErrorMessage } from '@/app/utils/api-error'

const props = defineProps<{ lineId: string, recipeId?: string }>()
const { t } = useI18n()

interface Change { nodeId: string, nodeName?: string, fromValue: number | null, fromSource?: 'readback' | 'setpoint' | null, toValue: number, unit?: string }
interface Summary {
  id: string
  kind: string
  trigger: string
  lineId: string
  productId: string
  recipeId: string
  conditionKey: string | null
  conditionLabel: string
  hypothesis: string
  rationale: string
  changes: Change[]
  outcome: string
  completeness: string
  status: string
  definitionStatus?: string
  executionStatus?: string
  verificationStatus?: string
  historyRefs?: Array<{ lookupId?: string, recordId?: string }>
  judgeSummary: { keep: number, rollback: number, uncertain: number, pending: number }
  dispatchSummary: { verified: number, unverified: number, failed: number, total: number, at: string } | null
  createdAt: string
  updatedAt: string
}
interface Detail extends Summary {
  dispatch: { perNode: Array<{ nodeId: string | null, nodeName?: string, requestedValue: number, actualValue?: number | null, readbackValue?: number | null, transportAck?: string | null, independentReadback?: boolean | null, ok: boolean, status: string, message?: string }>, runIds: string[], approvalIds: string[] } | null
  judgments: Array<{ id: string, verdict: string, reason: string, by: string, actor: string, at: string, assessment?: { statisticalVerdict: string, effect?: number | null, ciLow?: number | null, ciHigh?: number | null, mde?: number | null } | null }>
  assessments: Array<{ statisticalVerdict: string, effect?: number | null, ciLow?: number | null, ciHigh?: number | null, mde?: number | null }>
  conditionSnapshot: { params: Array<{ nodeId: string, value: number }>, windows: Array<{ nodeId: string, min?: number | null, max?: number | null }> }
  refs: { runIds: string[], optRecordIds: string[], interventionIds: string[], claimIds: string[], reportIds: string[] }
  lessons: Array<{ text: string, by: string, actor: string, at: string }>
}
interface DcwBootstrap { lines?: Array<{ id: string, name: string, simulated?: boolean }>, products?: Array<{ id: string, name: string, lineId: string }>, recipes?: Array<{ id: string, name: string, productId: string, lineId: string }> }

const products = ref<Array<{ id: string, name: string }>>([])
const recipes = ref<Array<{ id: string, name: string, productId: string }>>([])
const productId = ref('')
const selectedRecipeId = ref('')
const environment = ref<'sil' | 'production'>('production')
const items = ref<Summary[]>([])
const total = ref(0)
const loading = ref(false)
const error = ref('')
const selected = ref<Detail | null>(null)
const detailLoading = ref(false)
const detailError = ref('')
const noteText = ref('')
const noteBusy = ref(false)
const noteMsg = ref('')
let metaSeq = 0
let listSeq = 0
let detailSeq = 0

const filteredRecipes = computed(() => recipes.value.filter(r => !productId.value || r.productId === productId.value))
const groups = computed(() => {
  const map = new Map<string, { key: string, label: string, items: Summary[] }>()
  for (const item of items.value) {
    const key = item.conditionKey ?? 'unknown'
    const group = map.get(key) ?? { key, label: item.conditionLabel || key, items: [] }
    group.items.push(item)
    map.set(key, group)
  }
  return [...map.values()]
})
const scopeKey = computed(() => [props.lineId, productId.value, selectedRecipeId.value, environment.value].join('|'))

function fmt(v: number | null | undefined): string {
  return typeof v === 'number' && Number.isFinite(v) ? String(Number(v.toPrecision(8))) : '—'
}

function enumLabel(group: string, value: string | null | undefined): string {
  if (!value) return '—'
  const key = `tuningHistory.${group}.${value}`
  const label = t(key)
  return label === key ? value : label
}

function stamp(value: string | null | undefined): string {
  if (!value) return '—'
  const d = new Date(value)
  return Number.isFinite(d.getTime()) ? d.toLocaleString() : value
}

function changesText({ changes, kind }: Summary): string {
  if (!changes.length) return t(kind === 'direct' ? 'tuningHistory.unrecordedChange' : 'tuningHistory.noValueChange')
  return changes.map((c) => {
    const source = c.fromSource === 'readback'
      ? t('tuningHistory.fromReadback')
      : c.fromSource === 'setpoint'
        ? t('tuningHistory.fromCache')
        : kind === 'direct' ? t('tuningHistory.fromUnknown') : ''
    const before = source ? `${fmt(c.fromValue)} (${source})` : fmt(c.fromValue)
    return `${c.nodeName || c.nodeId} ${before} → ${fmt(c.toValue)}${c.unit ? ` ${c.unit}` : ''}`
  }).join('; ')
}

function clearScope(): void {
  listSeq++
  detailSeq++
  items.value = []
  total.value = 0
  selected.value = null
  error.value = ''
  loading.value = false
  detailLoading.value = false
  detailError.value = ''
  noteMsg.value = ''
  noteText.value = ''
  noteBusy.value = false
}

async function loadMeta(): Promise<void> {
  const seq = ++metaSeq
  const lineId = props.lineId
  error.value = ''
  try {
    const data = await apiFetch<DcwBootstrap>({ base: '/api/workshop/dcw' })
    if (seq !== metaSeq || lineId !== props.lineId) return
    const line = (data.lines ?? []).find(l => l.id === lineId)
    environment.value = line?.simulated === true ? 'sil' : 'production'
    products.value = (data.products ?? []).filter(p => p.lineId === lineId)
    recipes.value = (data.recipes ?? []).filter(r => r.lineId === lineId)
    if (!products.value.some(p => p.id === productId.value)) productId.value = products.value[0]?.id ?? ''
    const desiredRecipe = props.recipeId && recipes.value.some(r => r.id === props.recipeId && (!productId.value || r.productId === productId.value))
      ? props.recipeId
      : (recipes.value.find(r => r.productId === productId.value)?.id ?? '')
    if (selectedRecipeId.value !== desiredRecipe) selectedRecipeId.value = desiredRecipe
    else await loadList()
  }
  catch (err) {
    if (seq === metaSeq && lineId === props.lineId) error.value = apiErrorMessage(err)
  }
}

async function loadList(): Promise<void> {
  const seq = ++listSeq
  const key = scopeKey.value
  error.value = ''
  if (!props.lineId || !productId.value || !selectedRecipeId.value) {
    items.value = []
    total.value = 0
    loading.value = false
    return
  }
  loading.value = true
  try {
    const qs = new URLSearchParams({
      lineId: props.lineId,
      productId: productId.value,
      recipeId: selectedRecipeId.value,
      environment: environment.value,
      limit: '20',
    })
    const data = await apiFetch<{ items: Summary[], total: number }>({ base: `/api/workshop/dcw/tuning-history?${qs.toString()}` })
    if (seq !== listSeq || key !== scopeKey.value) return
    items.value = data.items ?? []
    total.value = data.total ?? items.value.length
  }
  catch (err) {
    if (seq !== listSeq || key !== scopeKey.value) return
    error.value = apiErrorMessage(err)
    items.value = []
    total.value = 0
  }
  finally {
    if (seq === listSeq && key === scopeKey.value) loading.value = false
  }
}

async function openDetail(id: string): Promise<void> {
  const seq = ++detailSeq
  detailLoading.value = true
  detailError.value = ''
  noteMsg.value = ''
  noteText.value = ''
  selected.value = null
  try {
    const data = await apiFetch<{ item: Detail }>({ base: `/api/workshop/dcw/tuning-history/${encodeURIComponent(id)}` })
    if (seq !== detailSeq || !items.value.some(i => i.id === id)) return
    selected.value = data.item
  }
  catch (err) {
    if (seq !== detailSeq) return
    detailError.value = apiErrorMessage(err)
    selected.value = null
  }
  finally {
    if (seq === detailSeq) detailLoading.value = false
  }
}

async function addNote(): Promise<void> {
  if (!selected.value || noteBusy.value) return
  const id = selected.value.id
  const seq = detailSeq
  const text = noteText.value.trim()
  if (!text) return
  noteBusy.value = true
  noteMsg.value = ''
  try {
    const clientRequestId = (globalThis.crypto?.randomUUID?.() ?? `note-${Date.now()}`)
    const data = await apiFetch<{ item: Detail }>({
      base: `/api/workshop/dcw/tuning-history/${encodeURIComponent(id)}/notes`,
      init: { method: 'POST', body: JSON.stringify({ text, clientRequestId }) },
    })
    if (seq !== detailSeq || selected.value?.id !== id) return
    selected.value = data.item
    noteText.value = ''
    noteMsg.value = t('tuningHistory.noteSaved')
    await loadList()
  }
  catch (err) {
    if (seq === detailSeq && selected.value?.id === id) noteMsg.value = apiErrorMessage(err)
  }
  finally {
    if (seq === detailSeq) noteBusy.value = false
  }
}

watch(productId, () => {
  clearScope()
  if (!filteredRecipes.value.some(r => r.id === selectedRecipeId.value)) {
    selectedRecipeId.value = filteredRecipes.value[0]?.id ?? ''
  }
  else {
    void loadList()
  }
})
watch(selectedRecipeId, () => {
  clearScope()
  void loadList()
})
watch(() => props.lineId, () => {
  clearScope()
  void loadMeta()
})
watch(() => props.recipeId, (recipeId) => {
  if (!recipeId) return
  const recipe = recipes.value.find(r => r.id === recipeId)
  if (!recipe) return
  if (productId.value !== recipe.productId) productId.value = recipe.productId
  if (selectedRecipeId.value !== recipeId) selectedRecipeId.value = recipeId
})
onMounted(() => {
  void loadMeta()
})
</script>

<template>
  <section class="aw-tile th-panel">
    <div class="th-head">
      <div>
        <h3>{{ t('tuningHistory.title') }}</h3>
        <p class="th-hint">
          {{ t('tuningHistory.hint') }}
        </p>
      </div>
      <button
        class="pill-btn"
        :disabled="loading"
        @click="loadList"
      >
        {{ t('tuningHistory.refresh') }}
      </button>
    </div>
    <div class="th-filters">
      <label>
        <span>{{ t('tuningHistory.product') }}</span>
        <select
          v-model="productId"
          class="th-inp"
        >
          <option
            v-for="p in products"
            :key="p.id"
            :value="p.id"
          >{{ p.name }}</option>
        </select>
      </label>
      <label>
        <span>{{ t('tuningHistory.recipe') }}</span>
        <select
          v-model="selectedRecipeId"
          class="th-inp"
        >
          <option
            v-for="r in filteredRecipes"
            :key="r.id"
            :value="r.id"
          >{{ r.name }}</option>
        </select>
      </label>
      <span class="th-count">{{ t('tuningHistory.total', { n: total }) }}</span>
    </div>
    <p
      v-if="error"
      class="th-err"
    >
      {{ error }}
    </p>
    <p
      v-else-if="loading"
      class="th-hint"
    >
      {{ t('tuningHistory.loading') }}
    </p>
    <p
      v-else-if="!groups.length"
      class="th-empty"
    >
      {{ t('tuningHistory.empty') }}
    </p>
    <div
      v-for="g in groups"
      :key="g.key"
      class="th-group"
    >
      <h4>{{ g.label }} <code>{{ g.key }}</code> ({{ g.items.length }})</h4>
      <div
        v-for="item in g.items"
        :key="item.id"
        class="th-row"
      >
        <div class="th-row-main">
          <div class="th-row-title">
            <span class="th-kind">{{ enumLabel('kindMap', item.kind) }}</span>
            <code>{{ item.id }}</code>
            <span class="th-time">{{ stamp(item.createdAt) }}</span>
          </div>
          <div class="th-change">
            {{ changesText(item) }}
          </div>
          <div class="th-meta">
            {{ t('tuningHistory.outcome') }}: {{ enumLabel('outcomeMap', item.outcome) }} · {{ t('tuningHistory.status') }}: {{ enumLabel('statusMap', item.status) }} · {{ t('tuningHistory.completeness') }}: {{ enumLabel('completenessMap', item.completeness) }}
            <template v-if="item.dispatchSummary">
              · {{ t('tuningHistory.verified', { v: item.dispatchSummary.verified, t: item.dispatchSummary.total }) }}
            </template>
          </div>
          <div class="th-meta">
            {{ t('tuningHistory.hypothesis') }}: {{ item.hypothesis || '—' }} · {{ t('tuningHistory.rationale') }}: {{ item.rationale || '—' }}
          </div>
        </div>
        <button
          class="pill-btn"
          @click="openDetail(item.id)"
        >
          {{ t('tuningHistory.detail') }}
        </button>
      </div>
    </div>

    <div
      v-if="detailLoading"
      class="th-hint"
    >
      {{ t('tuningHistory.loading') }}
    </div>
    <p
      v-else-if="detailError"
      class="th-err"
    >
      {{ detailError }}
    </p>
    <div
      v-if="selected"
      class="th-detail"
    >
      <div class="th-detail-head">
        <h4>{{ t('tuningHistory.detailTitle', { id: selected.id }) }}</h4>
        <button
          class="pill-btn"
          @click="selected = null"
        >
          {{ t('tuningHistory.close') }}
        </button>
      </div>
      <div class="th-grid">
        <div>
          <b>{{ t('tuningHistory.changes') }}</b>
          <p>{{ changesText(selected) }}</p>
          <p class="th-meta">
            {{ t('tuningHistory.definitionStatus') }}: {{ enumLabel('definitionStatusMap', selected.definitionStatus) }} ·
            {{ t('tuningHistory.executionStatus') }}: {{ enumLabel('executionStatusMap', selected.executionStatus) }} ·
            {{ t('tuningHistory.verificationStatus') }}: {{ enumLabel('verificationStatusMap', selected.verificationStatus) }}
          </p>
        </div>
        <div>
          <b>{{ t('tuningHistory.dispatch') }}</b>
          <p v-if="!selected.dispatch">
            {{ t('tuningHistory.noDispatch') }}
          </p>
          <ul v-else>
            <li
              v-for="(a, i) in selected.dispatch.perNode"
              :key="i"
            >
              {{ a.nodeName || a.nodeId || '—' }} {{ fmt(a.requestedValue) }} → {{ fmt(a.readbackValue ?? a.actualValue) }} · {{ enumLabel('dispatchStatus', a.status) }} / {{ enumLabel('ack', a.transportAck) }} {{ a.independentReadback ? t('tuningHistory.readbackVerified') : '' }} {{ a.message || '' }}
            </li>
          </ul>
        </div>
        <div>
          <b>{{ t('tuningHistory.judgments') }}</b>
          <ul v-if="selected.judgments.length">
            <li
              v-for="j in selected.judgments"
              :key="j.id"
            >
              {{ enumLabel('verdict', j.verdict) }} ({{ enumLabel('by', j.by) }}:{{ j.actor }}) — {{ j.reason }}
              <template v-if="j.assessment">
                · {{ enumLabel('statisticalVerdict', j.assessment.statisticalVerdict) }} effect={{ fmt(j.assessment.effect) }} CI[{{ fmt(j.assessment.ciLow) }},{{ fmt(j.assessment.ciHigh) }}] MDE={{ fmt(j.assessment.mde) }}
              </template>
            </li>
          </ul>
          <p v-else>
            {{ t('tuningHistory.noJudgment') }}
          </p>
          <p
            v-if="selected.assessments?.length"
            class="th-meta"
          >
            {{ t('tuningHistory.assessments') }}:
            <span
              v-for="(a, i) in selected.assessments"
              :key="i"
            >
              {{ enumLabel('statisticalVerdict', a.statisticalVerdict) }} ({{ fmt(a.effect) }})
            </span>
          </p>
        </div>
        <div>
          <b>{{ t('tuningHistory.refs') }}</b>
          <p>{{ t('tuningHistory.runs') }}: {{ selected.refs.runIds.join(', ') || '—' }} · opt: {{ selected.refs.optRecordIds.join(', ') || '—' }} · claims: {{ selected.refs.claimIds.join(', ') || '—' }} · reports: {{ selected.refs.reportIds.join(', ') || '—' }}</p>
          <p
            v-if="selected.historyRefs?.length"
            class="th-meta"
          >
            {{ t('tuningHistory.historyRefs') }}: {{ selected.historyRefs.map(h => `${h.lookupId ?? ''}/${h.recordId ?? ''}`).join(', ') }}
          </p>
        </div>
      </div>
      <div>
        <b>{{ t('tuningHistory.lessons') }}</b>
        <ul v-if="selected.lessons.length">
          <li
            v-for="(l, i) in selected.lessons"
            :key="i"
          >
            {{ stamp(l.at) }} · {{ enumLabel('by', l.by) }}:{{ l.actor }} — {{ l.text }}
          </li>
        </ul>
        <p v-else>
          {{ t('tuningHistory.noLessons') }}
        </p>
        <label class="th-note">
          <span>{{ t('tuningHistory.noteLabel') }}</span>
          <textarea
            v-model="noteText"
            rows="2"
            maxlength="500"
            :placeholder="t('tuningHistory.notePlaceholder')"
          />
        </label>
        <button
          class="pill-btn"
          :disabled="noteBusy || !noteText.trim()"
          @click="addNote"
        >
          {{ noteBusy ? t('tuningHistory.savingNote') : t('tuningHistory.addNote') }}
        </button>
        <span
          v-if="noteMsg"
          class="th-hint"
        >{{ noteMsg }}</span>
      </div>
    </div>
  </section>
</template>

<style scoped>
.th-panel { padding: 14px 18px; margin-bottom: 14px; display: flex; flex-direction: column; gap: 10px; min-width: 0; }
.th-head { display: flex; align-items: flex-start; justify-content: space-between; gap: 12px; flex-wrap: wrap; }
.th-head h3 { margin: 0; font-size: 14px; }
.th-hint { margin: 0; color: var(--ink-faint); font-size: 12px; }
.th-filters { display: flex; flex-wrap: wrap; gap: 10px; align-items: flex-end; }
.th-filters label { display: flex; flex-direction: column; gap: 4px; font-size: 11px; color: var(--ink-faint); }
.th-inp { min-width: 160px; max-width: 100%; border: 1px solid var(--line); border-radius: 7px; padding: 5px 8px; background: var(--paper); color: var(--ink); }
.th-count { font-size: 12px; color: var(--ink-faint); }
.th-err { color: var(--tone-danger-dot); margin: 0; }
.th-empty { margin: 0; color: var(--ink-faint); padding: 12px 0; }
.th-group { min-width: 0; }
.th-group h4 { margin: 6px 0; font-size: 13px; overflow-wrap: anywhere; }
.th-group code { font-family: ui-monospace, monospace; font-size: 11px; color: var(--ink-faint); overflow-wrap: anywhere; }
.th-row { display: flex; flex-wrap: wrap; justify-content: space-between; gap: 10px; align-items: flex-start; padding: 9px 0; border-top: 1px solid var(--line); }
.th-row-main { min-width: 0; flex: 1 1 240px; }
.th-row-title { min-width: 0; overflow-wrap: anywhere; }
.th-kind { font-weight: 600; margin-right: 6px; }
.th-time { margin-left: 6px; color: var(--ink-faint); font-size: 11px; overflow-wrap: anywhere; }
.th-change { margin-top: 3px; font-size: 13px; overflow-wrap: anywhere; }
.th-meta { margin-top: 3px; font-size: 12px; color: var(--ink-faint); overflow-wrap: anywhere; }
.th-detail { border-top: 1px solid var(--line); padding-top: 10px; display: flex; flex-direction: column; gap: 10px; min-width: 0; }
.th-detail-head { display: flex; flex-wrap: wrap; justify-content: space-between; align-items: center; gap: 10px; }
.th-detail-head h4 { margin: 0; overflow-wrap: anywhere; }
.th-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 10px; }
.th-grid > div { min-width: 0; }
.th-grid p, .th-grid ul { margin: 4px 0 0; font-size: 12px; overflow-wrap: anywhere; }
.th-note { display: flex; flex-direction: column; gap: 4px; font-size: 12px; }
.th-note textarea { width: 100%; box-sizing: border-box; border: 1px solid var(--line); border-radius: 7px; padding: 6px 8px; background: var(--paper); color: var(--ink); }
@media (max-width: 899px) { .th-grid { grid-template-columns: 1fr; } }
@media (max-width: 640px) {
  .th-panel { padding: 12px; }
  .th-filters label, .th-inp { width: 100%; min-width: 0; }
  .th-row { align-items: stretch; }
  .th-row .pill-btn, .th-detail-head .pill-btn { min-height: 40px; }
  .th-time { display: block; margin-left: 0; }
}
</style>
