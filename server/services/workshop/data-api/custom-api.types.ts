import { randomUUID } from 'node:crypto'
import { AppError, ErrorCodes } from '@/server/utils/errors'
import { assertStrictUrl } from '../net/strict-http'

/**
 * 参数位置。query/path/header 为 URL 级；body 为 JSON 请求体字段；form 为
 * x-www-form-urlencoded / multipart 表单字段。
 */
export type CustomApiParamIn = 'query' | 'path' | 'header' | 'body' | 'form'
export type CustomApiParamType = 'string' | 'number' | 'boolean' | 'date'
export type CustomApiFieldType = 'number' | 'string' | 'boolean' | 'date'
/**
 * 参数来源（Postman 式标准化接口的核心）：
 *  - fixed：管理员在配置中写死的固定参数（如 header 里的认证 token、固定租户 query）。
 *          不暴露给 Agent、不出现在工具 schema，调用时由平台直接装配。
 *  - agent：由 Agent 每次调用时传入，出现在工具 schema 的 required/properties 中并带描述。
 * 缺省 agent（兼容 R66 旧数据：当时所有参数都由 Agent 传入）。
 */
export type CustomApiParamSource = 'fixed' | 'agent'
export type CustomApiBodyType = 'none' | 'json' | 'form' | 'multipart'
export type CustomApiMethod = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'

export interface CustomApiParam {
  name: string
  label?: string
  in: CustomApiParamIn
  type: CustomApiParamType
  source?: CustomApiParamSource
  /** 仅 source=fixed：固定值 */
  value?: string | number | boolean
  required?: boolean
  default?: string | number | boolean
  enum?: string[]
  description?: string
}

export interface CustomApiOutputField {
  name: string
  label?: string
  path: string
  type: CustomApiFieldType
  unit?: string
  description?: string
  aggregate?: boolean
}

export interface CustomApiNode {
  id: string
  name: string
  description: string
  lineId: string
  enabled: boolean
  method: CustomApiMethod
  baseUrl: string
  path: string
  params: CustomApiParam[]
  /** 固定请求头（键值对；值可用 {{SECRET:REF}} 引用凭据，不落明文） */
  headers: Record<string, string>
  secretRef: string
  authType: 'none' | 'bearer' | 'header'
  authHeaderName: string
  /** 请求体类型：none / json / form / multipart */
  bodyType: CustomApiBodyType
  /** 仅 bodyType=json：请求体模板（{{param}} 占位由 agent 参数填充） */
  bodyTemplate: string
  timeoutMs: number
  maxBytes: number
  responseFormat: 'auto' | 'json' | 'csv' | 'text'
  dataPath: string
  fields: CustomApiOutputField[]
  createdAt: string
  updatedAt: string
}

export interface CustomApiInput {
  name?: unknown
  description?: unknown
  lineId?: unknown
  enabled?: unknown
  method?: unknown
  baseUrl?: unknown
  path?: unknown
  params?: unknown
  headers?: unknown
  secretRef?: unknown
  authType?: unknown
  authHeaderName?: unknown
  bodyType?: unknown
  bodyTemplate?: unknown
  timeoutMs?: unknown
  maxBytes?: unknown
  responseFormat?: unknown
  dataPath?: unknown
  fields?: unknown
}

const METHODS = new Set(['GET', 'POST', 'PUT', 'PATCH', 'DELETE'])
const PARAM_INS = new Set(['query', 'path', 'header', 'body', 'form'])
const PARAM_TYPES = new Set(['string', 'number', 'boolean', 'date'])
const FIELD_TYPES = new Set(['number', 'string', 'boolean', 'date'])
const FORMATS = new Set(['auto', 'json', 'csv', 'text'])
const BODY_TYPES = new Set(['none', 'json', 'form', 'multipart'])
const SOURCES = new Set(['fixed', 'agent'])
const NAME_RE = /^[A-Za-z0-9_.-]{1,64}$/

function str(v: unknown, max = 4000): string {
  return typeof v === 'string' ? v.trim().slice(0, max) : ''
}

export function isSensitiveName(name: string): boolean {
  return /secret|token|password|passwd|key|auth|sign/i.test(name)
}

function normalizeParam(raw: unknown, idx: number): CustomApiParam {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new AppError(400, ErrorCodes.VALIDATION_ERROR, `params[${idx}] 必须是对象`)
  }
  const o = raw as Record<string, unknown>
  const name = str(o.name, 64)
  if (!NAME_RE.test(name)) {
    throw new AppError(400, ErrorCodes.VALIDATION_ERROR, `params[${idx}].name 陮法: ${name || '(空)'}`)
  }
  const where = (str(o.in, 16) || 'query')
  if (!PARAM_INS.has(where)) {
    throw new AppError(400, ErrorCodes.VALIDATION_ERROR, `params[${idx}].in 必须是 query/path/header/body/form`)
  }
  const type = (str(o.type, 16) || 'string')
  if (!PARAM_TYPES.has(type)) {
    throw new AppError(400, ErrorCodes.VALIDATION_ERROR, `params[${idx}].type 非法: ${type}`)
  }
  const sourceRaw = str(o.source, 16)
  const source: CustomApiParamSource = sourceRaw ? (sourceRaw as CustomApiParamSource) : 'agent'
  if (!SOURCES.has(source)) {
    throw new AppError(400, ErrorCodes.VALIDATION_ERROR, `params[${idx}].source 必须是 fixed 或 agent`)
  }
  const out: CustomApiParam = { name, in: where as CustomApiParamIn, type: type as CustomApiParamType, source }
  if (str(o.label, 120)) out.label = str(o.label, 120)
  if (str(o.description, 400)) out.description = str(o.description, 400)
  if (source === 'fixed') {
    if (o.value === undefined || o.value === null || String(o.value).trim() === '') {
      throw new AppError(400, ErrorCodes.VALIDATION_ERROR, `固定参数 ${name} 必须提供 value`)
    }
    let v: string | number | boolean
    if (type === 'number') {
      const n = Number(o.value)
      if (!Number.isFinite(n)) throw new AppError(400, ErrorCodes.VALIDATION_ERROR, `固定参数 ${name} 必须是数字`)
      v = n
    }
    else if (type === 'boolean') v = String(o.value) === 'true' || String(o.value) === '1'
    else v = String(o.value).slice(0, 2000)
    out.value = v
    return out
  }
  if (o.required === true) out.required = true
  if (o.default !== undefined && o.default !== null && String(o.default).trim() !== '') out.default = o.default as string | number | boolean
  if (Array.isArray(o.enum)) out.enum = o.enum.map(x => String(x)).filter(Boolean).slice(0, 100)
  return out
}

function normalizeField(raw: unknown, idx: number): CustomApiOutputField {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new AppError(400, ErrorCodes.VALIDATION_ERROR, `fields[${idx}] 必须是对象`)
  }
  const o = raw as Record<string, unknown>
  const name = str(o.name, 64)
  const path = str(o.path, 200)
  if (!name || !NAME_RE.test(name)) throw new AppError(400, ErrorCodes.VALIDATION_ERROR, `fields[${idx}].name 非法`)
  if (!path) throw new AppError(400, ErrorCodes.VALIDATION_ERROR, `fields[${idx}].path 必填`)
  const type = (str(o.type, 16) || 'string')
  if (!FIELD_TYPES.has(type)) throw new AppError(400, ErrorCodes.VALIDATION_ERROR, `fields[${idx}].type 非法: ${type}`)
  const out: CustomApiOutputField = { name, path, type: type as CustomApiFieldType }
  if (str(o.label, 120)) out.label = str(o.label, 120)
  if (str(o.unit, 40)) out.unit = str(o.unit, 40)
  if (str(o.description, 400)) out.description = str(o.description, 400)
  if (o.aggregate === true) out.aggregate = true
  return out
}

export function normalizeCustomApiInput(input: CustomApiInput, existing?: CustomApiNode): CustomApiNode {
  const name = input.name !== undefined ? str(input.name, 120) : existing?.name ?? ''
  if (!name) throw new AppError(400, ErrorCodes.VALIDATION_ERROR ?? 'VALIDATION_ERROR', '自定义 API 名称必填')
  const baseUrl = input.baseUrl !== undefined ? str(input.baseUrl, 1000) : existing?.baseUrl ?? ''
  if (!baseUrl) throw new AppError(400, ErrorCodes.VALIDATION_ERROR, 'baseUrl 必填')
  assertStrictUrl(baseUrl)
  const methodRaw = input.method !== undefined ? str(input.method, 16).toUpperCase() : existing?.method ?? 'GET'
  if (!METHODS.has(methodRaw)) throw new AppError(400, ErrorCodes.VALIDATION_ERROR, `method 非法: ${methodRaw}`)
  const rawParams = input.params !== undefined ? input.params : existing?.params ?? []
  const rawFields = input.fields !== undefined ? input.fields : existing?.fields ?? []
  if (!Array.isArray(rawParams)) throw new AppError(400, ErrorCodes.VALIDATION_ERROR, 'params 必须是数组')
  if (!Array.isArray(rawFields)) throw new AppError(400, ErrorCodes.VALIDATION_ERROR, 'fields 必须是数组')
  const params = rawParams.slice(0, 80).map((p, i) => normalizeParam(p, i))
  const seen = new Set<string>()
  for (const p of params) {
    const key = `${p.in}:${p.name}`
    if (seen.has(key)) throw new AppError(400, ErrorCodes.VALIDATION_ERROR, `参数重复: ${p.in}/${p.name}`)
    seen.add(key)
  }
  const fields = rawFields.slice(0, 100).map((f, i) => normalizeField(f, i))
  const headersRaw = input.headers !== undefined ? input.headers : existing?.headers ?? {}
  if (!headersRaw || typeof headersRaw !== 'object' || Array.isArray(headersRaw)) throw new AppError(400, ErrorCodes.VALIDATION_ERROR, 'headers 必须是 JSON 对象')
  const headers: Record<string, string> = {}
  for (const [k, v] of Object.entries(headersRaw as Record<string, unknown>).slice(0, 30)) headers[k.slice(0, 100)] = String(v).slice(0, 2000)
  const authRaw = input.authType !== undefined ? str(input.authType, 16) : existing?.authType ?? 'none'
  if (!['none', 'bearer', 'header'].includes(authRaw)) throw new AppError(400, ErrorCodes.VALIDATION_ERROR, `authType 非法: ${authRaw}`)
  const formatRaw = input.responseFormat !== undefined ? str(input.responseFormat, 16) : existing?.responseFormat ?? 'auto'
  if (!FORMATS.has(formatRaw)) throw new AppError(400, ErrorCodes.VALIDATION_ERROR ?? 'VALIDATION_ERROR', `responseFormat 非法: ${formatRaw}`)
  const bodyTemplateInput = input.bodyTemplate !== undefined ? str(input.bodyTemplate, 20000) : existing?.bodyTemplate ?? ''
  const bodyTypeRaw = input.bodyType !== undefined ? str(input.bodyType, 16) : (existing?.bodyType ?? (bodyTemplateInput ? 'json' : 'none'))
  if (!BODY_TYPES.has(bodyTypeRaw)) throw new AppError(400, ErrorCodes.VALIDATION_ERROR, `bodyType 非法: ${bodyTypeRaw}`)
  const bodyType = bodyTypeRaw as CustomApiBodyType
  if (methodRaw === 'GET' && bodyType !== 'none') {
    throw new AppError(400, ErrorCodes.VALIDATION_ERROR, 'GET 请求不能带请求体（bodyType 须为 none）')
  }
  if (bodyType === 'json' && !bodyTemplateInput && !params.some(p => p.in === 'body')) {
    throw new AppError(400, ErrorCodes.VALIDATION_ERROR, 'bodyType=json 需要请求体模板或 body 参数')
  }
  if (bodyType !== 'json' && params.some(p => p.in === 'body')) {
    throw new AppError(400, ErrorCodes.VALIDATION_ERROR, 'body 参数仅适用于 bodyType=json')
  }
  if (params.some(p => p.in === 'form') && bodyType !== 'form' && bodyType !== 'multipart') {
    throw new AppError(400, ErrorCodes.VALIDATION_ERROR, 'form 参数需要 bodyType=form 或 multipart')
  }
  const timeout = Number(input.timeoutMs !== undefined ? input.timeoutMs : existing?.timeoutMs ?? 15000)
  const maxBytes = Number(input.maxBytes !== undefined ? input.maxBytes : existing?.maxBytes ?? 8388608)
  const now = new Date().toISOString()
  return {
    id: existing?.id ?? `api-${randomUUID().slice(0, 8)}`,
    name,
    description: input.description !== undefined ? str(input.description, 2000) : existing?.description ?? '',
    lineId: input.lineId !== undefined ? str(input.lineId, 100) : existing?.lineId ?? '',
    enabled: input.enabled !== undefined ? input.enabled !== false : existing?.enabled ?? true,
    method: methodRaw as CustomApiMethod,
    baseUrl,
    path: input.path !== undefined ? str(input.path, 1000) : existing?.path ?? '',
    params,
    headers,
    secretRef: input.secretRef !== undefined ? str(input.secretRef, 100) : existing?.secretRef ?? '',
    authType: authRaw as CustomApiNode['authType'],
    authHeaderName: input.authHeaderName !== undefined ? str(input.authHeaderName, 100) : existing?.authHeaderName ?? '',
    bodyType,
    bodyTemplate: bodyType === 'json' ? bodyTemplateInput : '',
    timeoutMs: Number.isFinite(timeout) ? Math.min(60_000, Math.max(1_000, Math.round(timeout))) : 15000,
    maxBytes: Number.isFinite(maxBytes) ? Math.min(32 * 1024 * 1024, Math.max(1024, Math.round(maxBytes))) : 8388608,
    responseFormat: formatRaw as CustomApiNode['responseFormat'],
    dataPath: input.dataPath !== undefined ? str(input.dataPath, 200) : existing?.dataPath ?? '',
    fields,
    createdAt: existing?.createdAt ?? now,
    updatedAt: now,
  }
}

/** Agent 需传入的参数（工具 schema 的来源） */
export function agentParamsOf(node: CustomApiNode): CustomApiParam[] {
  return node.params.filter(p => (p.source ?? 'agent') === 'agent')
}

/** 管理员写死的固定参数 */
export function fixedParamsOf(node: CustomApiNode): CustomApiParam[] {
  return node.params.filter(p => p.source === 'fixed')
}
