<template>
  <div class="cap">
    <div class="cap-head">
      <div>
        <h3>自定义 API 数据源</h3>
        <p class="hint">
          Postman 式标准化接口：管理员定义固定参数（认证 token、租户等，Agent 不可见不可改）与 Agent 参数（请求体/表单/查询等，需 Agent 传入并带描述）。Agent 只需调用 custom_api_query 传入 Agent 参数；平台装配固定参数并按本配置发请求。出网仅允许 http/https 且拒绝私网/环回/保留地址。
        </p>
      </div>
      <button
        class="btn"
        @click="openNew"
      >
        新建 API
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
      尚未配置自定义 API 数据源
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
          >已停用</span>
        </div>
        <div class="meta">
          {{ a.id }} · {{ a.baseUrl }}{{ a.path }}<template v-if="a.lineId">
            · 产线 {{ a.lineId }}
          </template>
        </div>
        <p class="desc">
          {{ a.description || '(无描述)' }}
        </p>
        <div class="schema">
          Agent 参数: {{ agentParams(a).map(p => `${p.name}:${p.in}/${p.type}${p.required ? '*' : ''}`).join(', ') || '无' }}
        </div>
        <div class="schema">
          固定参数: {{ fixedParams(a).map(p => `${p.name}:${p.in}`).join(', ') || '无' }}
        </div>
        <div class="schema">
          输出: {{ (a.fields || []).map(f => `${f.name}=${f.path}`).join(', ') || '自动识别' }}
        </div>
        <div class="actions">
          <button
            class="btn sm"
            @click="edit(a)"
          >
            编辑
          </button>
          <button
            class="btn sm"
            @click="openTest(a)"
          >
            连通测试
          </button>
          <button
            class="btn sm danger"
            @click="remove(a)"
          >
            删除
          </button>
        </div>
      </div>
    </div>

    <!-- Postman 式参数编辑器 -->
    <div
      v-if="editing"
      class="editor"
    >
      <h4>{{ editing.id ? '编辑自定义 API' : '新建自定义 API' }}</h4>
      <div class="grid">
        <label>名称<input
          v-model="editing.name"
          class="in"
          placeholder="外部产量统计 API"
        ></label>
        <label>产线（可选）<select
          v-model="editing.lineId"
          class="in"
        ><option value="">全局（需显式绑定 Agent）</option><option
          v-for="l in lines"
          :key="l.id"
          :value="l.id"
        >{{ l.name }} · {{ l.id }}</option></select></label>
        <label>请求方法<select
          v-model="editing.method"
          class="in"
        ><option>GET</option><option>POST</option><option>PUT</option><option>PATCH</option><option>DELETE</option></select></label>
        <label>请求体类型<select
          v-model="editing.bodyType"
          class="in"
          :disabled="editing.method === 'GET'"
        ><option value="none">无</option><option value="json">JSON</option><option value="form">Form (urlencoded)</option><option value="multipart">Multipart</option></select></label>
        <label>Base URL<input
          v-model="editing.baseUrl"
          class="in"
          placeholder="https://api.example.com"
        ></label>
        <label>路径（路径参数用 &#123;name&#125;）<input
          v-model="editing.path"
          class="in"
          placeholder="/v1/production/{line}"
        ></label>
        <label>dataPath（响应行数组路径）<input
          v-model="editing.dataPath"
          class="in"
          placeholder="data.rows"
        ></label>
        <label>响应格式<select
          v-model="editing.responseFormat"
          class="in"
        ><option value="auto">auto</option><option value="json">json</option><option value="csv">csv</option><option value="text">text</option></select></label>
        <label>凭据引用名（如 ext-api-token）<input
          v-model="editing.secretRef"
          class="in"
          placeholder="secretRef（可选；用环境变量 AW_SECRET_<REF> 提供）"
        ></label>
        <label>认证方式<select
          v-model="editing.authType"
          class="in"
        ><option value="none">none</option><option value="bearer">bearer</option><option value="header">header</option></select></label>
        <label>认证头名<input
          v-model="editing.authHeaderName"
          class="in"
          placeholder="X-Api-Key（header 模式）"
        ></label>
        <label>超时 ms<input
          v-model.number="editing.timeoutMs"
          type="number"
          class="in"
        ></label>
        <label>最大响应字节<input
          v-model.number="editing.maxBytes"
          type="number"
          class="in"
        ></label>
      </div>
      <label class="full">描述（注入 Agent 的工具/资源说明）<textarea
        v-model="editing.description"
        class="ta"
        rows="2"
      /></label>

      <div class="sec-title">
        参数（Postman 式）
        <span class="hint-inline">固定参数由平台装配且 Agent 不可见；Agent 参数由 Agent 传入并出现在工具契约中</span>
      </div>
      <table class="ptable">
        <thead>
          <tr><th>来源</th><th>名称</th><th>位置</th><th>类型</th><th>必填</th><th>值 / 默认</th><th>枚举</th><th>描述</th><th /></tr>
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
                  Agent 传入
                </option><option value="fixed">
                  固定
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
                placeholder="固定值"
              >
              <input
                v-else
                v-model="p.default"
                class="in sm"
                placeholder="默认值(可选)"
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
                placeholder="参数说明（Agent 可见）"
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
        + 添加参数
      </button>

      <div class="grid2">
        <label class="full">请求头（JSON 对象，固定头如 X-Auth-Token；值可用 &#123;&#123;SECRET:REF&#125;&#125; 引用凭据）<textarea
          v-model="headersText"
          class="ta mono"
          rows="3"
          placeholder="{&quot;X-Auth-Token&quot;: &quot;{{SECRET:ext-api-token}}&quot;}"
        /></label>
        <label
          v-if="editing.bodyType === 'json'"
          class="full"
        >JSON 请求体模板（&#123;&#123;param&#125;&#125; 占位由 Agent 参数填充）<textarea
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
          {{ saving ? '保存中…' : '保存' }}
        </button>
        <button
          class="btn sm"
          @click="editing = null"
        >
          取消
        </button>
      </div>
    </div>

    <!-- Postman 式连通测试 -->
    <div
      v-if="testing"
      class="editor"
    >
      <h4>连通测试 · {{ testing.name }}</h4>
      <p class="hint">
        只需填 Agent 参数；固定参数、认证头由平台自动装配。下方显示实际发出的请求（认证信息脱敏）与收到的响应。
      </p>
      <div class="grid">
        <label
          v-for="p in agentParams(testing)"
          :key="p.name"
        >{{ p.label || p.name }} <span class="hint-inline">{{ p.in }}/{{ p.type }}{{ p.required ? ' · 必填' : '' }}{{ p.description ? ` · ${p.description}` : '' }}</span><input
          v-model="testParams[p.name]"
          class="in"
          :placeholder="String(p.default ?? '')"
        ></label>
      </div>
      <p
        v-if="!agentParams(testing).length"
        class="hint"
      >
        该 API 无 Agent 参数，直接发送即可。
      </p>
      <div class="actions">
        <button
          class="btn"
          :disabled="testBusy"
          @click="sendTest"
        >
          {{ testBusy ? '发送中…' : '发送' }}
        </button>
        <button
          class="btn sm"
          @click="testing = null; testResult = null"
        >
          关闭
        </button>
      </div>
      <div
        v-if="testResult"
        class="pm"
      >
        <div class="pm-head">
          <span :class="['pill', testResult.ok ? 'ok' : 'bad']">{{ testResult.ok ? '成功' : '失败' }}</span>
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
            请求 <span class="hint-inline">{{ testResult.request.method }} {{ testResult.request.url }}</span>
          </div>
          <div class="pm-cols">
            <div>
              <div class="pm-sub">
                请求头
              </div>
              <pre class="pm-pre">{{ fmtHeaders(testResult.request.headers) }}</pre>
              <div class="pm-sub">
                固定参数（平台装配）
              </div>
              <pre class="pm-pre">{{ fmtKv(testResult.request.fixedParams) }}</pre>
            </div>
            <div>
              <div class="pm-sub">
                Agent 参数（本次传入）
              </div>
              <pre class="pm-pre">{{ fmtKv(testResult.request.agentParams) }}</pre>
              <div
                v-if="testResult.request.bodyPreview"
                class="pm-sub"
              >
                请求体（{{ testResult.request.bodyType }}）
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
            响应 <span class="hint-inline">{{ testResult.response.contentType || '未知类型' }} · 解析 {{ testResult.rowCount ?? 0 }} 行 · 格式 {{ testResult.format }}</span>
          </div>
          <details>
            <summary>响应头</summary>
            <pre class="pm-pre">{{ fmtHeaders(testResult.response.headers) }}</pre>
          </details>
          <pre class="pm-pre body">{{ testResult.response.bodyPreview }}<span v-if="testResult.response.truncated">…(已截断)</span></pre>
          <div
            v-if="(testResult.stats || []).length"
            class="pm-sub"
          >
            字段统计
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
    throw new Error(`${label} 不是合法 JSON`)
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
      fields: parseJson('输出字段映射', fieldsText.value),
      headers: parseJson('请求头', headersText.value),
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
  if (!window.confirm(`删除自定义 API「${a.name}」并移除其绑定？`)) return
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
  if (!h) return '(无)'
  return Object.entries(h).map(([k, v]) => `${k}: ${v}`).join('\n') || '(无)'
}
function fmtKv(rows: Array<{ name: string, in: string, value: unknown }> | undefined): string {
  if (!rows || !rows.length) return '(无)'
  return rows.map(r => `${r.name} (${r.in}) = ${r.value === null || r.value === undefined ? '(未提供)' : String(r.value)}`).join('\n')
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
