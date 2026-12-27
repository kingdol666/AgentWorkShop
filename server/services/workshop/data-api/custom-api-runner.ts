import { createHash, randomUUID } from 'node:crypto'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { ensureDataDir } from '@/shared/config/home.mjs'
import { AppError } from '@/server/utils/errors'
import { authHeadersOf, interpolateSecretBody, interpolateSecretHeader } from '../net/secret-auth'
import { requestStrictHttp, type StrictHttpOptions, type StrictHttpResponse } from '../net/strict-http'
import { agentParamsOf, isSensitiveName, type CustomApiNode, type CustomApiOutputField, type CustomApiParam } from './custom-api.types'

export interface CustomApiParamValues {
  values: Record<string, string | number | boolean>
}

let testTransport: StrictHttpOptions['perform'] | null = null
/** 单测注入：替代真实 socket 传输（仍走 URL/DNS/重定向严格校验）。 */
export function setCustomApiTestTransport(fn: StrictHttpOptions['perform'] | null): void {
  testTransport = fn
}

let testResolveIps: StrictHttpOptions['resolveIps'] | null = null
/** 单测注入：替代 DNS 解析（仍走严格的公网地址校验）。 */
export function setCustomApiTestResolver(fn: StrictHttpOptions['resolveIps'] | null): void {
  testResolveIps = fn
}

function coerceParam(p: CustomApiParam, raw: unknown): string | number | boolean {
  if (p.type === 'number') {
    const n = Number(raw)
    if (!Number.isFinite(n)) throw new AppError(400, 'API_PARAM_TYPE', `参数 ${p.name} 必须是数字(收到 ${String(raw).slice(0, 40)})`)
    return n
  }
  if (p.type === 'boolean') {
    if (typeof raw === 'boolean') return raw
    if (String(raw) === 'true' || String(raw) === '1') return true
    if (String(raw) === 'false' || String(raw) === '0') return false
    throw new AppError(400, 'API_PARAM_TYPE', `参数 ${p.name} 必须是布尔值`)
  }
  if (p.type === 'date') {
    const ms = Date.parse(String(raw))
    if (!Number.isFinite(ms)) throw new AppError(400, 'API_PARAM_TYPE', `参数 ${p.name} 必须是日期/ISO 时间`)
    return String(raw)
  }
  return String(raw).slice(0, 2000)
}

/**
 * 解析参数：固定参数(source=fixed)由平台直接装配且**忽略 Agent 传入的同名值**（Agent 无法
 * 覆盖管理员写死的认证 token/租户等）；Agent 参数(source=agent)按 schema 校验（默认值/必填/类型/枚举）。
 * Agent 传入未声明的参数名时 fail-closed 报错（避免拼写错误被静默忽略）。
 */
export function resolveCustomApiParams(node: CustomApiNode, raw: unknown): CustomApiParamValues {
  const input = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw as Record<string, unknown> : {}
  const values: Record<string, string | number | boolean> = {}
  const fixedNames = new Set<string>()
  for (const p of fixedParamsList(node)) {
    fixedNames.add(p.name)
    values[p.name] = p.value as string | number | boolean
  }
  const declared = new Set<string>()
  for (const p of agentParamsOf(node)) {
    declared.add(p.name)
    let v = input[p.name]
    if (v === undefined || v === null || String(v).trim() === '') v = p.default
    if (v === undefined || v === null || String(v).trim() === '') {
      if (p.required) throw new AppError(400, 'API_PARAM_MISSING', `缺少必填参数 ${p.name}${p.description ? `(${p.description})` : ''}`)
      continue
    }
    const out = coerceParam(p, v)
    if (p.enum && !p.enum.includes(String(out))) throw new AppError(400, 'API_PARAM_ENUM', `参数 ${p.name} 必须属于 [${p.enum.join(', ')}]`)
    values[p.name] = out
  }
  for (const k of Object.keys(input)) {
    if (fixedNames.has(k)) {
      throw new AppError(400, 'API_PARAM_FIXED', `参数 ${k} 是平台固定参数，由平台装配，Agent 不能传入或覆盖`)
    }
    if (!declared.has(k)) {
      throw new AppError(400, 'API_PARAM_UNKNOWN', `参数 ${k} 未在该 API 的 Agent 参数中声明`)
    }
  }
  return { values }
}

function fixedParamsList(node: CustomApiNode): CustomApiParam[] {
  return node.params.filter(p => p.source === 'fixed')
}

function joinUrl(baseUrl: string, path: string): string {
  const base = baseUrl.endsWith('/') ? baseUrl.slice(0, -1) : baseUrl
  if (!path) return base
  return `${base}${path.startsWith('/') ? '' : '/'}${path}`
}

/** 脱敏请求头（认证/密钥类头只保留前后少量字符），供 Postman 式请求查看。 */
export function maskHeaders(headers: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = {}
  for (const [k, v] of Object.entries(headers)) {
    if (isSensitiveName(k) && v.length > 8) out[k] = `${v.slice(0, 4)}…${v.slice(-2)}(${v.length} 字符,已脱敏)`
    else out[k] = v
  }
  return out
}

function maskValue(v: string | number | boolean, sensitive: boolean): string | number | boolean {
  if (!sensitive || typeof v !== 'string' || v.length <= 8) return sensitive ? '***(已脱敏)' : v
  return `${v.slice(0, 2)}…${v.slice(-1)}(${v.length} 字符,已脱敏)`
}

export interface CustomApiRequestSpec {
  url: string
  method: string
  headers: Record<string, string>
  body?: string
  /** multipart 边界 */
  boundary?: string
}

/** Postman 式请求快照（脱敏），供连通测试与 UI「请求/响应查看」。 */
export interface CustomApiRequestView {
  method: string
  url: string
  headers: Record<string, string>
  bodyPreview?: string
  bodyType: CustomApiNode['bodyType']
  queryParams: Record<string, string>
  fixedParams: Array<{ name: string, in: string, value: string | number | boolean | null }>
  agentParams: Array<{ name: string, in: string, value: string | number | boolean | null }>
}

export function requestViewOf(node: CustomApiNode, spec: CustomApiRequestSpec, values: Record<string, string | number | boolean>): CustomApiRequestView {
  const u = new URL(spec.url)
  const queryParams: Record<string, string> = {}
  for (const [k, v] of u.searchParams) queryParams[k] = v
  const mk = (p: CustomApiParam) => ({
    name: p.name,
    in: p.in,
    value: maskValue(values[p.name] as string ?? '', isSensitiveName(p.name)),
  })
  return {
    method: spec.method,
    url: maskUrlTokens(spec.url),
    headers: maskHeaders(spec.headers),
    ...(spec.body !== undefined ? { bodyPreview: spec.body.length > 4000 ? `${spec.body.slice(0, 4000)}…(已截断,共 ${spec.body.length} 字符)` : spec.body } : {}),
    bodyType: node.bodyType,
    queryParams,
    fixedParams: fixedParamsList(node).map(mk),
    agentParams: agentParamsOf(node).map(p => ({ ...mk(p), value: values[p.name] ?? null })),
  }
}

/** URL 中 token/key 类查询参数脱敏 */
function maskUrlTokens(url: string): string {
  return url.replace(/([?&](?:api_?key|apikey|token|access_token|secret|sig|signature)=)([^&]{8})[^&]*/gi, (_m, pre: string, head: string) => `${pre}${head.slice(0, 2)}…(已脱敏)`)
}

/**
 * 构造请求（URL/头/体）。固定参数与 Agent 参数在此合流装配；凭据只经 secret 引用解析。
 */
export async function buildCustomApiRequest(node: CustomApiNode, valuesIn: Record<string, string | number | boolean>): Promise<CustomApiRequestSpec> {
  // 固定参数始终由平台装配（即使调用方只传了 Agent 参数，也不会丢固定参数/不会被覆盖）
  const values: Record<string, string | number | boolean> = { ...valuesIn }
  for (const p of fixedParamsList(node)) values[p.name] = p.value as string | number | boolean
  let path = node.path
  for (const p of node.params) {
    if (p.in !== 'path') continue
    const v = values[p.name]
    if (v !== undefined) path = path.split(`{${p.name}}`).join(encodeURIComponent(String(v)))
  }
  if (/\{[A-Za-z0-9_.-]+\}/.test(path)) {
    const miss = path.match(/\{[A-Za-z0-9_.-]+\}/g)?.join(', ')
    throw new AppError(400, 'API_PATH_PARAM_MISSING', `URL 路径占位符未提供参数: ${miss}`)
  }
  const url = new URL(joinUrl(node.baseUrl, path))
  for (const p of node.params) {
    if (p.in !== 'query') continue
    const v = values[p.name]
    if (v !== undefined) url.searchParams.set(p.name, String(v))
  }
  const headers: Record<string, string> = {}
  for (const [k, v] of Object.entries(node.headers)) {
    const resolved = await interpolateSecretHeader(v)
    if (resolved !== null) headers[k] = resolved
  }
  for (const p of node.params) {
    if (p.in !== 'header') continue
    const v = values[p.name]
    if (v !== undefined) {
      const resolved = await interpolateSecretHeader(String(v))
      if (resolved !== null) headers[p.name] = resolved
    }
  }
  const auth = await authHeadersOf({ secretRef: node.secretRef, authType: node.authType, authHeaderName: node.authHeaderName })
  Object.assign(headers, auth)
  let body: string | undefined
  let boundary: string | undefined
  if (node.method !== 'GET' && node.bodyType !== 'none') {
    if (node.bodyType === 'form') {
      const form = new URLSearchParams()
      for (const p of node.params) {
        if (p.in !== 'form') continue
        const v = values[p.name]
        if (v !== undefined) form.set(p.name, String(v))
      }
      body = form.toString()
      headers['content-type'] = 'application/x-www-form-urlencoded'
    }
    else if (node.bodyType === 'multipart') {
      boundary = `----AWCustomApi${randomUUID().replace(/-/g, '').slice(0, 16)}`
      const parts: string[] = []
      for (const p of node.params) {
        if (p.in !== 'form') continue
        const v = values[p.name]
        if (v === undefined) continue
        parts.push(`--${boundary}\r\ncontent-disposition: form-data; name="${p.name}"\r\n\r\n${String(v)}\r\n`)
      }
      parts.push(`--${boundary}--\r\n`)
      body = parts.join('')
      headers['content-type'] = `multipart/form-data; boundary=${boundary}`
    }
    else {
      const tpl = node.bodyTemplate || (Object.keys(values).length > 0 ? '{}' : '')
      if (tpl) {
        let text = tpl
        for (const [k, v] of Object.entries(values)) {
          const literal = typeof v === 'string' ? JSON.stringify(v).slice(1, -1) : String(v)
          text = text.split(`{{${k}}}`).join(literal)
        }
        if (/\{\{[A-Za-z0-9_.-]+\}\}/.test(text)) {
          const miss = text.match(/\{\{[A-Za-z0-9_.-]+\}\}/g)?.join(', ')
          throw new AppError(400, 'API_BODY_PARAM_MISSING', `请求体模板占位符未填充: ${miss}`)
        }
        body = await interpolateSecretBody(text)
        if (!headers['content-type'] && !Object.keys(headers).some(k => k.toLowerCase() === 'content-type')) headers['content-type'] = 'application/json'
      }
    }
  }
  return { url: url.toString(), method: node.method, headers, ...(body !== undefined ? { body } : {}), ...(boundary ? { boundary } : {}) }
}

export async function executeCustomApi(node: CustomApiNode, rawParams: unknown, opts: { timeoutMs?: number, maxBytes?: number, signal?: AbortSignal, resolveIps?: StrictHttpOptions['resolveIps'], perform?: StrictHttpOptions['perform'] } = {}): Promise<{ response: StrictHttpResponse, values: Record<string, string | number | boolean>, requestView: CustomApiRequestView }> {
  if (!node.enabled) throw new AppError(400, 'API_DISABLED', `自定义 API 已停用: ${node.name}(${node.id})`)
  const { values } = resolveCustomApiParams(node, rawParams)
  const req = await buildCustomApiRequest(node, values)
  const requestView = requestViewOf(node, req, values)
  const response = await requestStrictHttp(req.url, {
    method: req.method,
    headers: req.headers,
    body: req.body,
    timeoutMs: opts.timeoutMs ?? node.timeoutMs,
    maxBytes: opts.maxBytes ?? node.maxBytes,
    signal: opts.signal,
    resolveIps: opts.resolveIps ?? testResolveIps ?? undefined,
    perform: opts.perform ?? testTransport ?? undefined,
  })
  if (response.status < 200 || response.status >= 300) {
    const preview = response.body.toString('utf8', 0, Math.min(300, response.body.length)).replace(/\s+/g, ' ')
    throw new AppError(response.status >= 500 ? 502 : 400, 'API_HTTP_ERROR', `自定义 API 返回 HTTP ${response.status}: ${preview}`)
  }
  return { response, values, requestView }
}

function getPathValue(obj: unknown, path: string): unknown {
  const parts = path.split('.').map(p => p.trim()).filter(Boolean)
  let cur: unknown = obj
  for (const part of parts) {
    if (cur == null) return undefined
    if (part === '[*]') continue
    if (Array.isArray(cur)) {
      if (/^\d+$/.test(part)) {
        cur = cur[Number(part)]
        continue
      }
      return (cur as unknown[]).map(x => getPathValue(x, parts.slice(parts.indexOf(part)).join('.')))
    }
    if (typeof cur !== 'object') return undefined
    cur = (cur as Record<string, unknown>)[part]
  }
  return cur
}

/** 简易 RFC4180 CSV 解析（支持引号、逗号、CRLF；表头为列名）。 */
export function parseCsv(text: string): Array<Record<string, unknown>> {
  const rows: string[][] = []
  let row: string[] = []
  let cell = ''
  let quoted = false
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!
    if (quoted) {
      if (c === '"') {
        if (text[i + 1] === '"') {
          cell += '"'
          i++
        }
        else quoted = false
      }
      else cell += c
      continue
    }
    if (c === '"') quoted = true
    else if (c === ',') {
      row.push(cell)
      cell = ''
    }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++
      row.push(cell)
      cell = ''
      if (row.some(x => x.trim() !== '')) rows.push(row)
      row = []
    }
    else cell += c
  }
  if (cell !== '' || row.length > 0) {
    row.push(cell)
    if (row.some(x => x.trim() !== '')) rows.push(row)
  }
  if (rows.length < 2) return []
  const headers = rows[0]!.map(h => h.trim())
  return rows.slice(1).map(r => Object.fromEntries(headers.map((h, i) => [h, r[i] ?? ''])))
}

export interface ParsedCustomApiPayload {
  format: 'json' | 'csv' | 'text' | 'binary'
  rows: Array<Record<string, unknown>>
  rawText: string
  json: unknown
  parseError: string
}

function resolveFormat(node: CustomApiNode, contentType: string, body: Buffer): 'json' | 'csv' | 'text' | 'binary' {
  const ct = contentType.toLowerCase()
  const configured = node.responseFormat
  if (configured === 'json' || configured === 'csv' || configured === 'text') return configured
  if (ct.includes('json')) return 'json'
  if (ct.includes('csv')) return 'csv'
  if (ct.includes('text/') || ct.includes('xml') || ct.includes('yaml') || ct.includes('x-www-form-urlencoded')) return 'text'
  const head = body.toString('utf8', 0, Math.min(1, body.length)).trim()
  if (head === '{' || head === '[') return 'json'
  return 'binary'
}

export function parseCustomApiResponse(node: CustomApiNode, response: StrictHttpResponse): ParsedCustomApiPayload {
  const format = resolveFormat(node, response.contentType, response.body)
  if (format === 'binary') {
    return { format, rows: [], rawText: '', json: null, parseError: '' }
  }
  const rawText = response.body.toString('utf8')
  if (format === 'csv') {
    try {
      const rows = parseCsv(rawText)
      return { format, rows, rawText, json: null, parseError: '' }
    }
    catch (err) {
      return { format, rows: [], rawText, json: null, parseError: err instanceof Error ? err.message : String(err) }
    }
  }
  if (format === 'text') return { format, rows: [], rawText, json: null, parseError: '' }
  let json: unknown = null
  let parseError = ''
  try {
    json = JSON.parse(rawText)
  }
  catch (err) {
    parseError = err instanceof Error ? err.message : String(err)
  }
  let target: unknown = json
  if (node.dataPath) target = getPathValue(json, node.dataPath)
  let rows: Array<Record<string, unknown>> = []
  if (Array.isArray(target)) rows = target.filter(x => x && typeof x === 'object' && !Array.isArray(x)) as Array<Record<string, unknown>>
  else if (target && typeof target === 'object') rows = [target as Record<string, unknown>]
  else if (target !== undefined && target !== null && node.fields.length > 0) rows = [{ value: target }]
  if (rows.length === 0 && !node.dataPath && json && typeof json === 'object' && !Array.isArray(json)) {
    const obj = json as Record<string, unknown>
    for (const key of ['rows', 'items', 'records', 'list', 'results', 'data']) {
      const cand = obj[key]
      if (Array.isArray(cand) && cand.every(x => x && typeof x === 'object' && !Array.isArray(x))) {
        rows = cand as Array<Record<string, unknown>>
        break
      }
    }
  }
  return { format, rows, rawText, json, parseError }
}

export interface MappedCustomApiField {
  field: CustomApiOutputField
  values: Array<number | string | boolean | null>
}

function coerceField(field: CustomApiOutputField, raw: unknown): number | string | boolean | null {
  if (raw === undefined || raw === null) return null
  if (field.type === 'number') {
    if (typeof raw === 'number') return Number.isFinite(raw) ? raw : null
    const n = Number(String(raw).replace(/,/g, '').trim())
    return Number.isFinite(n) ? n : null
  }
  if (field.type === 'boolean') {
    if (typeof raw === 'boolean') return raw
    return ['true', '1', 'yes', 'on'].includes(String(raw).toLowerCase())
  }
  return String(raw)
}

export function mapCustomApiRows(node: CustomApiNode, parsed: ParsedCustomApiPayload): { fields: CustomApiOutputField[], mapped: MappedCustomApiField[], mappedRows: Array<Record<string, unknown>> } {
  let fields = node.fields
  if (fields.length === 0 && parsed.rows.length > 0) {
    fields = Object.keys(parsed.rows[0] ?? {}).slice(0, 30).map(name => ({
      name,
      path: name,
      type: typeof parsed.rows[0]![name] === 'number' ? 'number' : 'string',
    })) as CustomApiOutputField[]
  }
  const mapped: MappedCustomApiField[] = fields.map(f => ({ field: f, values: parsed.rows.map(r => coerceField(f, getPathValue(r, f.path))) }))
  const mappedRows = parsed.rows.map((_, i) => Object.fromEntries(mapped.map(m => [m.field.name, m.values[i] ?? null])))
  return { fields, mapped, mappedRows }
}

export interface CustomApiFieldStat {
  name: string
  label?: string
  unit?: string
  type: string
  count: number
  min: number | null
  max: number | null
  mean: number | null
  std: number | null
  p50: number | null
  p95: number | null
  first: number | null
  last: number | null
  delta: number | null
}

function quantile(sorted: number[], q: number): number | null {
  if (sorted.length === 0) return null
  const pos = (sorted.length - 1) * q
  const lo = Math.floor(pos)
  const hi = Math.ceil(pos)
  if (lo === hi) return sorted[lo]!
  return sorted[lo]! + (sorted[hi]! - sorted[lo]!) * (pos - lo)
}

export function computeCustomApiStats(mapped: MappedCustomApiField[]): CustomApiFieldStat[] {
  const out: CustomApiFieldStat[] = []
  for (const entry of mapped) {
    const f = entry.field
    if (f.type !== 'number') continue
    const nums = entry.values.filter((v): v is number => typeof v === 'number' && Number.isFinite(v))
    const sorted = [...nums].sort((a, b) => a - b)
    const mean = nums.length ? nums.reduce((a, b) => a + b, 0) / nums.length : null
    const std = mean != null && nums.length > 1
      ? Math.sqrt(nums.reduce((a, b) => a + (b - mean) ** 2, 0) / (nums.length - 1))
      : null
    out.push({
      name: f.name,
      ...(f.label ? { label: f.label } : {}),
      ...(f.unit ? { unit: f.unit } : {}),
      type: f.type,
      count: nums.length,
      min: sorted.length ? sorted[0]! : null,
      max: sorted.length ? sorted[sorted.length - 1]! : null,
      mean,
      std,
      p50: quantile(sorted, 0.5),
      p95: quantile(sorted, 0.95),
      first: nums.length ? nums[0]! : null,
      last: nums.length ? nums[nums.length - 1]! : null,
      delta: nums.length >= 2 ? nums[nums.length - 1]! - nums[0]! : null,
    })
  }
  return out
}

export function formatCustomApiStats(stats: CustomApiFieldStat[]): string {
  if (stats.length === 0) return '(无数值字段可统计)'
  return stats.map((s) => {
    const u = s.unit ? ` ${s.unit}` : ''
    const fmt = (n: number | null) => (n == null ? 'n/a' : String(Math.round(n * 1e6) / 1e6))
    return `${s.label || s.name}: n=${s.count} min=${fmt(s.min)} max=${fmt(s.max)} mean=${fmt(s.mean)} std=${fmt(s.std)} p50=${fmt(s.p50)} p95=${fmt(s.p95)} first=${fmt(s.first)} last=${fmt(s.last)} Δ=${fmt(s.delta)}${u}`
  }).join('\n')
}

function safeFileName(name: string, fallback: string): string {
  const base = String(name || '').replace(/\\/g, '/').split('/').pop() ?? ''
  const clean = base.replace(/[^A-Za-z0-9_.-]+/g, '_').replace(/^\.+/, '').slice(0, 120)
  return clean || fallback
}

function extensionOf(node: CustomApiNode, response: StrictHttpResponse, parsed: ParsedCustomApiPayload): string {
  const ct = response.contentType.toLowerCase()
  if (ct.includes('pdf')) return 'pdf'
  if (ct.includes('spreadsheet') || ct.includes('excel') || ct.includes('xlsx')) return 'xlsx'
  if (ct.includes('zip')) return 'zip'
  if (ct.includes('json')) return 'json'
  if (ct.includes('csv')) return 'csv'
  if (parsed.format === 'json') return 'json'
  if (parsed.format === 'csv') return 'csv'
  if (parsed.format === 'text') return 'txt'
  return 'bin'
}

function maskParams(values: Record<string, string | number | boolean>): Record<string, string | number | boolean> {
  const out: Record<string, string | number | boolean> = {}
  for (const [k, v] of Object.entries(values)) {
    out[k] = isSensitiveName(k) ? '***' : v
  }
  return out
}

export interface CustomApiExportResult {
  exportId: string
  dir: string
  file: string
  manifestPath: string
  fileName: string
  bytes: number
  sha256: string
  rowCount: number
  format: ParsedCustomApiPayload['format']
  stats: CustomApiFieldStat[]
}

export function exportCustomApiResponse(node: CustomApiNode, response: StrictHttpResponse, parsed: ParsedCustomApiPayload, mapped: MappedCustomApiField[], opts: { values?: Record<string, string | number | boolean>, fileName?: string } = {}): CustomApiExportResult {
  const exportId = `apix-${Date.now().toString(36)}-${randomUUID().slice(0, 6)}`
  const dir = join(ensureDataDir(), 'api-exports', exportId)
  mkdirSync(dir, { recursive: true })
  const ext = extensionOf(node, response, parsed)
  const fileName = safeFileName(opts.fileName || '', `response.${ext}`)
  const finalName = fileName.includes('.') ? fileName : `${fileName}.${ext}`
  const file = join(dir, finalName)
  writeFileSync(file, response.body)
  const sha256 = createHash('sha256').update(response.body).digest('hex')
  const stats = computeCustomApiStats(mapped)
  const rowCount = parsed.rows.length
  const manifestPath = join(dir, 'manifest.json')
  let rowsFile: string | undefined
  if (parsed.rows.length > 0) {
    rowsFile = join(dir, 'mapped-rows.json')
    writeFileSync(rowsFile, JSON.stringify(mapped.map((_, i) => Object.fromEntries(mapped.map(m => [m.field.name, m.values[i] ?? null]))), null, 2))
  }
  const manifest = {
    schemaVersion: 1,
    exportId,
    at: new Date().toISOString(),
    api: { id: node.id, name: node.name, description: node.description, lineId: node.lineId, method: node.method, baseUrl: node.baseUrl, path: node.path },
    params: maskParams(opts.values ?? {}),
    response: { status: response.status, contentType: response.contentType, bytes: response.body.length, sha256, format: parsed.format, rowCount },
    fields: node.fields,
    stats,
    files: [finalName, ...(rowsFile ? ['mapped-rows.json'] : [])],
  }
  writeFileSync(manifestPath, JSON.stringify(manifest, null, 2))
  return { exportId, dir, file, manifestPath, fileName: finalName, bytes: response.body.length, sha256, rowCount, format: parsed.format, stats }
}
