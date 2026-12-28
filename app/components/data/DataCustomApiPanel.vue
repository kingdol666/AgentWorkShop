<template>
  <div class="cap">
    <div class="cap-head">
      <div>
        <h3>{{ t('data.customApi.title') }}</h3>
        <p class="hint">
          {{ t('data.customApi.hint') }}
        </p>
      </div>
      <button
        class="btn"
        @click="openNew"
      >
        {{ t('data.customApi.create') }}
      </button>
    </div>

    <p
      v-if="error"
      class="err"
    >
      {{ error }}
    </p>
    <div
      v-if="!apis.length"
      class="empty"
    >
      {{ t('data.customApi.empty') }}
    </div>
    <div class="cards">
      <div
        v-for="a in apis"
        :key="a.id"
        class="card"
      >
        <div class="card-top">
          <strong>{{ a.name }}</strong>
          <span class="tag">{{ a.method }}{{ a.bodyType && a.bodyType !== 'none' ? ` · ${a.bodyType}` : '' }}</span>
          <span class="tag">{{ a.responseFormat }}</span>
          <span
            v-if="!a.enabled"
            class="tag off"
          >{{ t('data.customApi.disabled') }}</span>
        </div>
        <div class="meta">
          {{ a.id }} · {{ a.baseUrl }}{{ a.path }}<template v-if="a.lineId">
            · {{ t('data.customApi.line') }} {{ a.lineId }}
          </template>
        </div>
        <p class="desc">
          {{ a.description || t('data.customApi.noDesc') }}
        </p>
        <div class="schema">
          {{ t('data.customApi.agentParams') }}: {{ agentParams(a).map(p => `${p.name}:${p.in}/${p.type}${p.required ? '*' : ''}`).join(', ') || t('data.customApi.none') }}
        </div>
        <div class="schema">
          {{ t('data.customApi.fixedParams') }}: {{ fixedParams(a).map(p => `${p.name}:${p.in}`).join(', ') || t('data.customApi.none') }}
        </div>
        <div class="schema">
          {{ t('data.customApi.output') }}: {{ (a.fields || []).map(f => `${f.name}=${f.path}`).join(', ') || t('data.customApi.autoDetect') }}
        </div>
        <div class="actions">
          <button
            class="btn sm"
            @click="edit(a)"
          >
            {{ t('data.customApi.edit') }}
          </button>
          <button
            class="btn sm"
            @click="openTest(a)"
          >
            {{ t('data.customApi.test') }}
          </button>
          <button
            class="btn sm danger"
            @click="remove(a)"
          >
            {{ t('data.customApi.remove') }}
          </button>
        </div>
      </div>
    </div>

    <!-- Postman-style parameter editor -->
    <div
      v-if="editing"
      class="editor"
    >
      <h4>{{ editing.id ? t('data.customApi.editTitle') : t('data.customApi.newTitle') }}</h4>
      <div class="grid">
        <label>{{ t('data.customApi.name') }}<input
          v-model="editing.name"
          class="in"
          :placeholder="t('data.customApi.namePlaceholder')"
        ></label>
        <label>{{ t('data.customApi.lineOptional') }}<select
          v-model="editing.lineId"
          class="in"
        ><option value="">{{ t('data.customApi.globalOption') }}</option><option
          v-for="l in lines"
          :key="l.id"
          :value="l.id"
        >{{ l.name }} · {{ l.id }}</option></select></label>
        <label>{{ t('data.customApi.method') }}<select
          v-model="editing.method"
          class="in"
        ><option>GET</option><option>POST</option><option>PUT</option><option>PATCH</option><option>DELETE</option></select></label>
        <label>{{ t('data.customApi.bodyType') }}<select
          v-model="editing.bodyType"
          class="in"
          :disabled="editing.method === 'GET'"
        ><option value="none">{{ t('data.customApi.bodyNone') }}</option><option value="json">JSON</option><option value="form">Form (urlencoded)</option><option value="multipart">Multipart</option></select></label>
        <label>Base URL<input
          v-model="editing.baseUrl"
          class="in"
          placeholder="https://api.example.com"
        ></label>
        <label>{{ t('data.customApi.path') }}<input
          v-model="editing.path"
          class="in"
          :placeholder="t('data.customApi.pathPlaceholder')"
        ></label>
        <label>{{ t('data.customApi.dataPath') }}<input
          v-model="editing.dataPath"
          class="in"
          :placeholder="t('data.customApi.dataPathPlaceholder')"
        ></label>
        <label>{{ t('data.customApi.responseFormat') }}<select
          v-model="editing.responseFormat"
          class="in"
        ><option value="auto">auto</option><option value="json">json</option><option value="csv">csv</option><option value="text">text</option></select></label>
        <label>{{ t('data.customApi.secretRef') }}<input
          v-model="editing.secretRef"
          class="in"
          :placeholder="t('data.customApi.secretRefPlaceholder')"
        ></label>
        <label>{{ t('data.customApi.authType') }}<select
          v-model="editing.authType"
          class="in"
        ><option value="none">none</option><option value="bearer">bearer</option><option value="header">header</option></select></label>
        <label>{{ t('data.customApi.authHeaderName') }}<input
          v-model="editing.authHeaderName"
          class="in"
          :placeholder="t('data.customApi.authHeaderNamePlaceholder')"
        ></label>
        <label>{{ t('data.customApi.timeoutMs') }}<input
          v-model.number="editing.timeoutMs"
          type="number"
          class="in"
        ></label>
        <label>{{ t('data.customApi.maxBytes') }}<input
          v-model.number="editing.maxBytes"
          type="number"
          class="in"
        ></label>
      </div>
      <label class="full">{{ t('data.customApi.desc') }}<textarea
        v-model="editing.description"
        class="ta"
        rows="2"
      /></label>

      <div class="sec-title">
        {{ t('data.customApi.params') }}
        <span class="hint-inline">{{ t('data.customApi.paramsHint') }}</span>
      </div>
      <table class="ptable">
        <thead>
          <tr><th>{{ t('data.customApi.colSource') }}</th><th>{{ t('data.customApi.colName') }}</th><th>{{ t('data.customApi.colIn') }}</th><th>{{ t('data.customApi.colType') }}</th><th>{{ t('data.customApi.colRequired') }}</th><th>{{ t('data.customApi.colValue') }}</th><th>{{ t('data.customApi.colEnum') }}</th><th>{{ t('data.customApi.colDesc') }}</th><th /></tr>
        </thead>
        <tbody>
          <tr
            v-for="(p, i) in paramRows"
            :key="i"
          >
            <td>
              <select
                v-model="p.source"
                class="in sm"
                @change="onSourceChange(p)"
              >
                <option value="agent">
                  {{ t('data.customApi.srcAgent') }}
                </option><option value="fixed">
                  {{ t('data.customApi.srcFixed') }}
                </option>
              </select>
            </td>
            <td>
              <input
                v-model="p.name"
                class="in sm"
                placeholder="line_id"
              >
            </td>
            <td>
              <select
                v-model="p.in"
                class="in sm"
                :disabled="p.source === 'fixed' && (p.in === 'body' || p.in === 'form')"
              >
                <option value="query">
                  query
                </option><option value="path">
                  path
                </option><option value="header">
                  header
                </option><option
                  value="body"
                  :disabled="editing.bodyType !== 'json'"
                >
                  body (JSON)
                </option><option
                  value="form"
                  :disabled="editing.bodyType !== 'form' && editing.bodyType !== 'multipart'"
                >
                  form
                </option>
              </select>
            </td>
            <td>
              <select
                v-model="p.type"
                class="in sm"
              >
                <option value="string">
                  string
                </option><option value="number">
                  number
                </option><option value="boolean">
                  boolean
                </option><option value="date">
                  date
                </option>
              </select>
            </td>
            <td>
              <input
                v-model="p.required"
                type="checkbox"
                :disabled="p.source === 'fixed'"
              >
            </td>
            <td>
              <input
                v-if="p.source === 'fixed'"
                v-model="p.value"
                class="in sm"
                :placeholder="t('data.customApi.fixedPlaceholder')"
              >
              <input
                v-else
                v-model="p.default"
                class="in sm"
                :placeholder="t('data.customApi.defaultPlaceholder')"
              >
            </td>
            <td>
              <input
                v-model="p.enumText"
                class="in sm"
                placeholder="a|b|c"
              >
            </td>
            <td>
              <input
                v-model="p.description"
                class="in sm"
                :placeholder="t('data.customApi.descPlaceholder')"
              >
            </td>
            <td>
              <button
                class="btn sm danger"
                @click="paramRows.splice(i, 1)"
              >
                ✕
              </button>
            </td>
          </tr>
        </tbody>
      </table>
      <button
        class="btn sm"
        @click="addParam"
      >
        {{ t('data.customApi.addParam') }}
      </button>

      <div class="grid2">
        <label class="full">{{ t('data.customApi.headers') }}<textarea
          v-model="headersText"
          class="ta mono"
          rows="3"
          placeholder="{&quot;X-Auth-Token&quot;: &quot;{{SECRET:ext-api-token}}&quot;}"
        /></label>
        <label
          v-if="editing.bodyType === 'json'"
          class="full"
        >{{ t('data.customApi.bodyTemplate') }}<textarea
          v-model="editing.bodyTemplate"
          class="ta mono"
          rows="3"
          placeholder="{&quot;line&quot;: &quot;{{line_id}}&quot;, &quot;window&quot;: &quot;{{window}}&quot;}"
        /></label>
      </div>
      <p
        v-if="editError"
        class="err"
      >
        {{ editError }}
      </p>
      <div class="actions">
        <button
          class="btn"
          :disabled="saving"
          @click="save"
        >
          {{ saving ? t('data.customApi.saving') : t('data.customApi.save') }}
        </button>
        <button
          class="btn sm"
          @click="editing = null"
        >
          {{ t('data.customApi.cancel') }}
        </button>
      </div>
    </div>

    <!-- Postman-style connection test -->
    <div
      v-if="testing"
      class="editor"
    >
      <h4>{{ t('data.customApi.testTitle') }} · {{ testing.name }}</h4>
      <p class="hint">
        {{ t('data.customApi.testHint') }}
      </p>
      <div class="grid">
        <label
          v-for="p in agentParams(testing)"
          :key="p.name"
        >{{ p.label || p.name }} <span class="hint-inline">{{ p.in }}/{{ p.type }}{{ p.required ? ` · ${t('data.customApi.required')}` : '' }}{{ p.description ? ` · ${p.description}` : '' }}</span><input
          v-model="testParams[p.name]"
          class="in"
          :placeholder="String(p.default ?? '')"
        ></label>
      </div>
      <p
        v-if="!agentParams(testing).length"
        class="hint"
      >
        {{ t('data.customApi.noAgentParams') }}
      </p>
      <div class="actions">
        <button
          class="btn"
          :disabled="testBusy"
          @click="sendTest"
        >
          {{ testBusy ? t('data.customApi.sending') : t('data.customApi.send') }}
        </button>
        <button
          class="btn sm"
          @click="testing = null; testResult = null"
        >
          {{ t('data.customApi.close') }}
        </button>
      </div>
      <div
        v-if="testResult"
        class="pm"
      >
        <div class="pm-head">
          <span :class="['pill', testResult.ok ? 'ok' : 'bad']">{{ testResult.ok ? t('data.customApi.success') : t('data.customApi.failed') }}</span>
          <span
            v-if="testResult.response"
            class="mono"
          >HTTP {{ testResult.response.status }} {{ testResult.response.statusText }} · {{ testResult.response.bytes }} B · {{ testResult.latencyMs }} ms</span>
          <span
            v-else
            class="err"
          >{{ testResult.error }}</span>
        </div>
        <div
          v-if="testResult.request"
          class="pm-block"
        >
          <div class="pm-title">
            {{ t('data.customApi.request') }} <span class="hint-inline">{{ testResult.request.method }} {{ testResult.request.url }}</span>
          </div>
          <div class="pm-cols">
            <div>
              <div class="pm-sub">
                {{ t('data.customApi.requestHeaders') }}
              </div>
              <pre class="pm-pre">{{ fmtHeaders(testResult.request.headers) }}</pre>
              <div class="pm-sub">
                {{ t('data.customApi.fixedParamsPlatform') }}
              </div>
              <pre class="pm-pre">{{ fmtKv(testResult.request.fixedParams) }}</pre>
            </div>
            <div>
              <div class="pm-sub">
                {{ t('data.customApi.agentParamsSent') }}
              </div>
              <pre class="pm-pre">{{ fmtKv(testResult.request.agentParams) }}</pre>
              <div
                v-if="testResult.request.bodyPreview"
                class="pm-sub"
              >
                {{ t('data.customApi.bodyPreview') }} ({{ testResult.request.bodyType }})
              </div>
              <pre
                v-if="testResult.request.bodyPreview"
                class="pm-pre"
              >{{ testResult.request.bodyPreview }}</pre>
            </div>
          </div>
        </div>
        <div
          v-if="testResult.response"
          class="pm-block"
        >
          <div class="pm-title">
            {{ t('data.customApi.response') }} <span class="hint-inline">{{ testResult.response.contentType || t('data.customApi.unknownType') }} · {{ t('data.customApi.parsedRows') }} {{ testResult.rowCount ?? 0 }} {{ t('data.customApi.rows') }} · {{ t('data.customApi.format') }} {{ testResult.format }}</span>
          </div>
          <details>
            <summary>{{ t('data.customApi.responseHeaders') }}</summary>
            <pre class="pm-pre">{{ fmtHeaders(testResult.response.headers) }}</pre>
          </details>
          <pre class="pm-pre body">{{ testResult.response.bodyPreview }}<span v-if="testResult.response.truncated">{{ t('data.customApi.truncated') }}</span></pre>
          <div
            v-if="(testResult.stats || []).length"
            class="pm-sub"
          >
            {{ t('data.customApi.fieldStats') }}
          </div>
          <pre
            v-if="(testResult.stats || []).length"
            class="pm-pre"
          >{{ fmtStats(testResult.stats) }}</pre>
        </div>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { ref } from 'vue'
import { apiFetch } from '@/app/composables/workshop/apiClient'
import { apiErrorMessage } from '@/app/utils/api-error'

const { t } = useI18n()

interface ApiParam {
  name: string
  label?: string
  in: string
  type: string
  source?: string
  value?: string | number | boolean
  required?: boolean
  default?: string | number | boolean
  enum?: string[]
  description?: string
}

interface CustomApi {
  id: string
  name: string
  description: string
  lineId: string
  enabled: boolean
  method: string
  baseUrl: string
  path: string
  params: ApiParam[]
  fields: Array<Record<string, unknown>>
  headers: Record<string, string>
  secretRef: string
  authType: string
  authHeaderName: string
  bodyType: string
  bodyTemplate: string
  timeoutMs: number
  maxBytes: number
  responseFormat: string
  dataPath: string
}

interface ParamRow {
  source: string
  name: string
  in: string
  type: string
  required: boolean
  value: string
  default: string
  enumText: string
  description: string
}

interface TestStat {
  name: string
  label?: string
  unit?: string
  count: number
  min: number | null
  max: number | null
  mean: number | null
  p50: number | null
  p95: number | null
  delta: number | null
}

interface TestResult {
  ok: boolean
  latencyMs?: number
  error?: string
  format?: string
  rowCount?: number
  stats?: TestStat[]
  request?: {
    method: string
    url: string
    headers: Record<string, string>
    bodyPreview?: string
    bodyType: string
    fixedParams: Array<{ name: string, in: string, value: unknown }>
    agentParams: Array<{ name: string, in: string, value: unknown }>
  }
  response?: {
    status: number
    statusText: string
    headers: Record<string, string>
    bytes: number
    contentType: string
    bodyPreview: string
    truncated: boolean
  }
}

const apis = ref<CustomApi[]>([])
const lines = ref<Array<{ id: string, name: string }>>([])
const editing = ref<CustomApi | null>(null)
const paramRows = ref<ParamRow[]>([])
const fieldsText = ref('[]')
const headersText = ref('{}')
const error = ref('')
const editError = ref('')
const saving = ref(false)
const testing = ref<CustomApi | null>(null)
const testParams = ref<Record<string, string>>({})
const testResult = ref<TestResult | null>(null)
const testBusy = ref(false)

function agentParams(a: CustomApi): ApiParam[] {
  return (a.params || []).filter(p => (p.source ?? 'agent') === 'agent')
}
function fixedParams(a: CustomApi): ApiParam[] {
  return (a.params || []).filter(p => p.source === 'fixed')
}

async function load(): Promise<void> {
  error.value = ''
  try {
    const r = await apiFetch<{ apis: CustomApi[] }>({ base: '/api/workshop/custom-apis' })
    apis.value = r.apis || []
    const lr = await apiFetch<{ lines: Array<{ id: string, name: string }> }>({ base: '/api/workshop/dcw/lines' }).catch(() => ({ lines: [] }))
    lines.value = lr.lines || []
  }
  catch (err) { error.value = apiErrorMessage(err) }
}

function openNew(): void {
  editing.value = {
    id: '', name: '', description: '', lineId: '', enabled: true, method: 'GET', baseUrl: '', path: '',
    params: [], fields: [], headers: {}, secretRef: '', authType: 'none', authHeaderName: '',
    bodyType: 'none', bodyTemplate: '', timeoutMs: 15000, maxBytes: 8388608, responseFormat: 'auto', dataPath: '',
  }
  paramRows.value = []
  fieldsText.value = '[]'
  headersText.value = '{}'
  editError.value = ''
}

function edit(a: CustomApi): void {
  editing.value = { ...a }
  paramRows.value = (a.params || []).map(p => ({
    source: p.source ?? 'agent',
    name: p.name,
    in: p.in,
    type: p.type,
    required: p.source === 'fixed' ? false : Boolean(p.required),
    value: p.value === undefined ? '' : String(p.value),
    default: p.default === undefined ? '' : String(p.default),
    enumText: (p.enum || []).join('|'),
    description: p.description || '',
  })) as ParamRow[]
  fieldsText.value = JSON.stringify(a.fields || [], null, 2)
  headersText.value = JSON.stringify(a.headers || {}, null, 2)
  editError.value = ''
}

function onSourceChange(p: ParamRow): void {
  if (p.source === 'fixed') {
    p.required = false
    if (p.in === 'body' || p.in === 'form') p.in = 'query'
  }
}

function addParam(): void {
  paramRows.value.push({ source: 'agent', name: '', in: 'query', type: 'string', required: false, value: '', default: '', enumText: '', description: '' })
}

function parseJson(label: string, text: string): unknown {
  try {
    return JSON.parse(text || 'null')
  }
  catch {
    throw new Error(t('data.customApi.jsonInvalid', { label }))
  }
}

function buildParams(): ApiParam[] {
  const out: ApiParam[] = []
  for (const p of paramRows.value) {
    if (!p.name.trim()) continue
    const name = p.name.trim()
    const base: ApiParam = { name, in: p.in, type: p.type, source: p.source }
    if (p.source === 'fixed') base.value = p.type === 'number' ? Number(p.value) : p.value
    else {
      if (p.required) base.required = true
      if (p.default !== '') base.default = p.type === 'number' ? Number(p.default) : p.default
    }
    if (p.enumText.trim()) base.enum = p.enumText.split('|').map(s => s.trim()).filter(Boolean)
    if (p.description.trim()) base.description = p.description.trim()
    out.push(base)
  }
  return out
}

async function save(): Promise<void> {
  if (!editing.value) return
  saving.value = true
  editError.value = ''
  try {
    if (editing.value.method === 'GET') editing.value.bodyType = 'none'
    const body = {
      ...editing.value,
      params: buildParams(),
      fields: parseJson(t('data.customApi.output'), fieldsText.value),
      headers: parseJson(t('data.customApi.requestHeaders'), headersText.value),
    }
    if (editing.value.id) {
      await apiFetch({ base: `/api/workshop/custom-apis/${editing.value.id}`, init: { method: 'PATCH', body: JSON.stringify(body) } })
    }
    else {
      await apiFetch({ base: '/api/workshop/custom-apis', init: { method: 'POST', body: JSON.stringify(body) } })
    }
    editing.value = null
    await load()
  }
  catch (err) { editError.value = apiErrorMessage(err) }
  finally { saving.value = false }
}

async function remove(a: CustomApi): Promise<void> {
  if (!window.confirm(t('data.customApi.confirmDelete', { name: a.name }))) return
  try {
    await apiFetch({ base: `/api/workshop/custom-apis/${a.id}`, init: { method: 'DELETE' } })
    await load()
  }
  catch (err) { error.value = apiErrorMessage(err) }
}

function openTest(a: CustomApi): void {
  testing.value = a
  testResult.value = null
  const init: Record<string, string> = {}
  for (const p of agentParams(a)) init[p.name] = p.default === undefined ? '' : String(p.default)
  testParams.value = init
}

async function sendTest(): Promise<void> {
  if (!testing.value) return
  testBusy.value = true
  try {
    const params: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(testParams.value)) if (v !== '') params[k] = v
    const r = await apiFetch<TestResult>({ base: `/api/workshop/custom-apis/${testing.value.id}/test`, init: { method: 'POST', body: JSON.stringify({ params }) } })
    testResult.value = r
  }
  catch (err) {
    testResult.value = { ok: false, error: apiErrorMessage(err) }
  }
  finally { testBusy.value = false }
}

function fmtHeaders(h: Record<string, string> | undefined): string {
  if (!h) return t('data.customApi.noneParen')
  return Object.entries(h).map(([k, v]) => `${k}: ${v}`).join('\n') || t('data.customApi.noneParen')
}
function fmtKv(rows: Array<{ name: string, in: string, value: unknown }> | undefined): string {
  if (!rows || !rows.length) return t('data.customApi.noneParen')
  return rows.map(r => `${r.name} (${r.in}) = ${r.value === null || r.value === undefined ? t('data.customApi.notProvided') : String(r.value)}`).join('\n')
}
function fmtStats(stats: TestStat[] | undefined): string {
  if (!stats) return ''
  const fmt = (n: unknown) => (n == null ? 'n/a' : String(Math.round(Number(n) * 1e6) / 1e6))
  return stats.map(s => `${s.label || s.name}: n=${s.count} min=${fmt(s.min)} max=${fmt(s.max)} mean=${fmt(s.mean)} p50=${fmt(s.p50)} p95=${fmt(s.p95)} Δ=${fmt(s.delta)}${s.unit ? ` ${s.unit}` : ''}`).join('\n')
}

void load()
</script>

<style scoped>
.cap { display: flex; flex-direction: column; gap: 12px; }
.cap-head { display: flex; justify-content: space-between; gap: 12px; align-items: flex-start; }
.hint { color: var(--ink-faint); font-size: 12px; margin: 4px 0 0; line-height: 1.5; }
.hint-inline { color: var(--ink-faint); font-size: 12px; font-weight: normal; margin-left: 6px; }
.cards { display: grid; grid-template-columns: repeat(auto-fill, minmax(330px, 1fr)); gap: 12px; }
.card, .editor { background: var(--surface-card); border: 1px solid var(--line); border-radius: 10px; padding: 12px; }
.card-top { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; }
.tag { font-size: 11px; padding: 2px 7px; border-radius: 99px; background: var(--paper-deep); color: var(--ink-soft); }
.tag.off { color: var(--ink-faint); }
.meta { font-size: 12px; color: var(--ink-faint); margin: 5px 0; word-break: break-all; }
.desc { font-size: 13px; margin: 4px 0; }
.schema { font-size: 12px; color: var(--ink-soft); margin-top: 3px; line-height: 1.5; }
.sec-title { font-size: 13px; font-weight: 600; margin-top: 6px; }
.ptable { width: 100%; border-collapse: collapse; font-size: 12px; }
.ptable th { text-align: left; padding: 6px 4px; color: var(--ink-faint); font-weight: 500; }
.ptable td { padding: 4px 4px; vertical-align: middle; }
.btn { border: 1px solid var(--line); background: var(--paper); color: var(--ink); border-radius: 8px; padding: 6px 12px; cursor: pointer; }
.btn.sm { padding: 4px 9px; font-size: 12px; }
.btn.danger { color: #c0392b; }
.btn:disabled { opacity: 0.5; cursor: default; }
.err { color: #c0392b; font-size: 12px; }
.empty { color: var(--ink-faint); padding: 20px; text-align: center; }
.editor { margin-top: 8px; display: flex; flex-direction: column; gap: 10px; }
.grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(240px, 1fr)); gap: 10px; }
.grid2 { display: grid; grid-template-columns: 1fr; gap: 10px; }
label { display: flex; flex-direction: column; gap: 4px; font-size: 12px; color: var(--ink-soft); }
.in, .ta { border: 1px solid var(--line); border-radius: 7px; padding: 6px 8px; background: var(--paper); color: var(--ink); font-size: 13px; }
.in.sm { padding: 3px 6px; font-size: 12px; width: 100%; }
.mono, .pm-pre { font-family: ui-monospace, monospace; font-size: 12px; }
.pm { display: flex; flex-direction: column; gap: 10px; border-top: 1px solid var(--line); padding-top: 10px; }
.pm-head { display: flex; gap: 10px; align-items: center; flex-wrap: wrap; }
.pill { font-size: 12px; padding: 2px 10px; border-radius: 99px; font-weight: 600; }
.pill.ok { background: #dcfce7; color: #166534; }
.pill.bad { background: #fee2e2; color: #991b1b; }
.pm-block { border: 1px solid var(--line); border-radius: 8px; padding: 10px; display: flex; flex-direction: column; gap: 8px; }
.pm-title { font-size: 13px; font-weight: 600; }
.pm-cols { display: grid; grid-template-columns: 1fr 1fr; gap: 10px; }
.pm-sub { font-size: 12px; color: var(--ink-faint); margin-top: 4px; }
.pm-pre { background: var(--paper-deep); padding: 8px; border-radius: 7px; white-space: pre-wrap; word-break: break-all; max-height: 240px; overflow: auto; margin: 0; }
.pm-pre.body { max-height: 320px; }
</style>
