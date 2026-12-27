<template>
  <div class="cap">
    <div class="cap-head">
      <div>
        <h3>自定义 API 数据源</h3>
        <p class="hint">
          对外部数据库/业务 REST 接口定义参数 schema、输出字段与描述；绑定到 Agent 后自动注入 custom_api_query（只读、支持 stats/raw/export，不替代内置数采但可作为产线数据接口使用）。出网仅允许 http/https 且拒绝私网/环回/保留地址。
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
          <span class="tag">{{ a.method }} {{ a.responseFormat }}</span>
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
          参数: {{ (a.params || []).map(p => `${p.name}:${p.in}/${p.type}${p.required ? '*' : ''}`).join(', ') || '无' }}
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
            :disabled="testingId === a.id"
            @click="test(a)"
          >
            {{ testingId === a.id ? '测试中…' : '测试调用' }}
          </button>
          <button
            class="btn sm danger"
            @click="remove(a)"
          >
            删除
          </button>
        </div>
        <pre
          v-if="testResults[a.id]"
          class="result"
        >{{ testResults[a.id] }}</pre>
      </div>
    </div>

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
        <label>方法<select
          v-model="editing.method"
          class="in"
        ><option>GET</option><option>POST</option><option>PUT</option><option>PATCH</option><option>DELETE</option></select></label>
        <label>Base URL<input
          v-model="editing.baseUrl"
          class="in"
          placeholder="https://api.example.com"
        ></label>
        <label>路径<input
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
        <label>凭据引用名<input
          v-model="editing.secretRef"
          class="in"
          placeholder="secretRef（可选）"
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
      <div class="grid2">
        <label class="full">请求参数 schema（JSON 数组：name/in/type/required/default/enum/description）<textarea
          v-model="paramsText"
          class="ta mono"
          rows="5"
        /></label>
        <label class="full">输出字段映射（JSON 数组：name/path/type/unit/label/description）<textarea
          v-model="fieldsText"
          class="ta mono"
          rows="5"
        /></label>
        <label class="full">请求头（JSON 对象，值可用 &#123;&#123;SECRET:REF&#125;&#125;）<textarea
          v-model="headersText"
          class="ta mono"
          rows="3"
        /></label>
        <label class="full">POST body 模板（&#123;&#123;param&#125;&#125; 占位）<textarea
          v-model="editing.bodyTemplate"
          class="ta mono"
          rows="3"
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
  </div>
</template>

<script setup lang="ts">
import { ref } from 'vue'
import { apiFetch } from '@/app/composables/workshop/apiClient'
import { apiErrorMessage } from '@/app/utils/api-error'

interface CustomApi {
  id: string
  name: string
  description: string
  lineId: string
  enabled: boolean
  method: string
  baseUrl: string
  path: string
  params: Array<Record<string, unknown>>
  fields: Array<Record<string, unknown>>
  headers: Record<string, string>
  secretRef: string
  authType: string
  authHeaderName: string
  bodyTemplate: string
  timeoutMs: number
  maxBytes: number
  responseFormat: string
  dataPath: string
}

const apis = ref<CustomApi[]>([])
const lines = ref<Array<{ id: string, name: string }>>([])
const editing = ref<CustomApi | null>(null)
const paramsText = ref('[]')
const fieldsText = ref('[]')
const headersText = ref('{}')
const error = ref('')
const editError = ref('')
const saving = ref(false)
const testingId = ref('')
const testResults = ref<Record<string, string>>({})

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
    bodyTemplate: '', timeoutMs: 15000, maxBytes: 8388608, responseFormat: 'auto', dataPath: '',
  }
  paramsText.value = '[]'
  fieldsText.value = '[]'
  headersText.value = '{}'
  editError.value = ''
}

function edit(a: CustomApi): void {
  editing.value = { ...a }
  paramsText.value = JSON.stringify(a.params || [], null, 2)
  fieldsText.value = JSON.stringify(a.fields || [], null, 2)
  headersText.value = JSON.stringify(a.headers || {}, null, 2)
  editError.value = ''
}

function parseJson(label: string, text: string): unknown {
  try {
    return JSON.parse(text || 'null')
  }
  catch {
    throw new Error(`${label} 不是合法 JSON`)
  }
}

async function save(): Promise<void> {
  if (!editing.value) return
  saving.value = true
  editError.value = ''
  try {
    const body = {
      ...editing.value,
      params: parseJson('参数 schema', paramsText.value),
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

async function test(a: CustomApi): Promise<void> {
  testingId.value = a.id
  try {
    const paramsRaw = window.prompt('测试参数 JSON（可留空使用默认值）', '{}') ?? '{}'
    const params = JSON.parse(paramsRaw)
    const r = await apiFetch<Record<string, unknown>>({ base: `/api/workshop/custom-apis/${a.id}/test`, init: { method: 'POST', body: JSON.stringify({ params }) } })
    testResults.value[a.id] = JSON.stringify(r, null, 2).slice(0, 3000)
  }
  catch (err) {
    testResults.value[a.id] = `测试失败: ${apiErrorMessage(err)}`
  }
  finally { testingId.value = '' }
}

void load()
</script>

<style scoped>
.cap { display: flex; flex-direction: column; gap: 12px; }
.cap-head { display: flex; justify-content: space-between; gap: 12px; align-items: flex-start; }
.hint { color: var(--ink-faint); font-size: 12px; margin: 4px 0 0; line-height: 1.5; }
.cards { display: grid; grid-template-columns: repeat(auto-fill, minmax(330px, 1fr)); gap: 12px; }
.card, .editor { background: var(--surface-card); border: 1px solid var(--line); border-radius: 10px; padding: 12px; }
.card-top { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; }
.tag { font-size: 11px; padding: 2px 7px; border-radius: 99px; background: var(--paper-deep); color: var(--ink-soft); }
.tag.off { color: var(--ink-faint); }
.meta { font-size: 12px; color: var(--ink-faint); margin: 5px 0; word-break: break-all; }
.desc { font-size: 13px; margin: 4px 0; }
.schema { font-size: 12px; color: var(--ink-soft); margin-top: 3px; }
.actions { display: flex; gap: 8px; margin-top: 10px; flex-wrap: wrap; }
.btn { border: 1px solid var(--line); background: var(--paper); color: var(--ink); border-radius: 8px; padding: 6px 12px; cursor: pointer; }
.btn.sm { padding: 4px 9px; font-size: 12px; }
.btn.danger { color: #c0392b; }
.btn:disabled { opacity: 0.5; cursor: default; }
.err { color: #c0392b; font-size: 12px; }
.empty { color: var(--ink-faint); padding: 20px; text-align: center; }
.editor { margin-top: 8px; display: flex; flex-direction: column; gap: 10px; }
.grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(240px, 1fr)); gap: 10px; }
.grid2 { display: grid; grid-template-columns: 1fr 1fr; gap: 10px; }
label { display: flex; flex-direction: column; gap: 4px; font-size: 12px; color: var(--ink-soft); }
.in, .ta { border: 1px solid var(--line); border-radius: 7px; padding: 6px 8px; background: var(--paper); color: var(--ink); font-size: 13px; }
.mono { font-family: ui-monospace, monospace; font-size: 12px; }
.result { background: var(--paper-deep); padding: 8px; border-radius: 7px; font-size: 11px; max-height: 220px; overflow: auto; white-space: pre-wrap; }
</style>
