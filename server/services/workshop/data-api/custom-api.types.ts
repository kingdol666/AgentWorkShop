import { randomUUID } from 'node:crypto'
import { AppError, ErrorCodes } from '@/server/utils/errors'
import { assertStrictUrl } from '../net/strict-http'

export type CustomApiParamIn = 'query' | 'path' | 'header' | 'body'
export type CustomApiParamType = 'string' | 'number' | 'boolean' | 'date'
export type CustomApiFieldType = 'number' | 'string' | 'boolean' | 'date'

export interface CustomApiParam {
  name: string
  label?: string
  in: CustomApiParamIn
  type: CustomApiParamType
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
  method: 'GET' | 'POST' | 'PUT' | 'PATCH'
  baseUrl: string
  path: string
  params: CustomApiParam[]
  headers: Record<string, string>
  secretRef: string
  authType: 'none' | 'bearer' | 'header'
  authHeaderName: string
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
  bodyTemplate?: unknown
  timeoutMs?: unknown
  maxBytes?: unknown
  responseFormat?: unknown
  dataPath?: unknown
  fields?: unknown
}

const METHODS = new Set(['GET', 'POST', 'PUT', 'PATCH', 'DELETE'])
const PARAM_INS = new Set(['query', 'path', 'header', 'body'])
const PARAM_TYPES = new Set(['string', 'number', 'boolean', 'date'])
const FIELD_TYPES = new Set(['number', 'string', 'boolean', 'date'])
const FORMATS = new Set(['auto', 'json', 'csv', 'text'])
const NAME_RE = /^[A-Za-z0-9_.-]{1,64}$/

function str(v: unknown, max = 4000): string {
  return typeof v === 'string' ? v.trim().slice(0, max) : ''
}

function normalizeParam(raw: unknown, idx: number): CustomApiParam {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new AppError(400, ErrorCodes.VALIDATION_ERROR, `params[${idx}] 必须是对象`)
  }
  const o = raw as Record<string, unknown>
  const name = str(o.name, 64)
  if (!NAME_RE.test(name)) {
    throw new AppError(400, ErrorCodes.VALIDATION_ERROR, `params[${idx}].name 非法: ${name || '(空)'}`)
  }
  const where = (str(o.in, 16) || 'query')
  if (!PARAM_INS.has(where)) {
    throw new AppError(400, ErrorCodes.VALIDATION_ERROR, `params[${idx}].in 必须是 query/path/header/body`)
  }
  const type = (str(o.type, 16) || 'string')
  if (!PARAM_TYPES.has(type)) {
    throw new AppError(400, ErrorCodes.VALIDATION_ERROR, `params[${idx}].type 非法: ${type}`)
  }
  const out: CustomApiParam = { name, in: where as CustomApiParamIn, type: type as CustomApiParamType }
  if (str(o.label, 120)) out.label = str(o.label, 120)
  if (o.required === true) out.required = true
  if (o.default !== undefined && o.default !== null && String(o.default).trim() !== '') out.default = o.default as string | number | boolean
  if (Array.isArray(o.enum)) out.enum = o.enum.map(x => String(x)).filter(Boolean).slice(0, 100)
  if (str(o.description, 400)) out.description = str(o.description, 400)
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
  const pick = <T>(next: unknown, prev: T): T => (next === undefined ? prev : next as T)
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
  const params = rawParams.slice(0, 50).map((p, i) => normalizeParam(p, i))
  const fields = rawFields.slice(0, 100).map((f, i) => normalizeField(f, i))
  const headersRaw = input.headers !== undefined ? input.headers : existing?.headers ?? {}
  if (!headersRaw || typeof headersRaw !== 'object' || Array.isArray(headersRaw)) throw new AppError(400, ErrorCodes.VALIDATION_ERROR, 'headers 必须是 JSON 对象')
  const headers: Record<string, string> = {}
  for (const [k, v] of Object.entries(headersRaw as Record<string, unknown>).slice(0, 30)) headers[k.slice(0, 100)] = String(v).slice(0, 2000)
  const authRaw = input.authType !== undefined ? str(input.authType, 16) : existing?.authType ?? 'none'
  if (!['none', 'bearer', 'header'].includes(authRaw)) throw new AppError(400, ErrorCodes.VALIDATION_ERROR, `authType 非法: ${authRaw}`)
  const formatRaw = input.responseFormat !== undefined ? str(input.responseFormat, 16) : existing?.responseFormat ?? 'auto'
  if (!FORMATS.has(formatRaw)) throw new AppError(400, ErrorCodes.VALIDATION_ERROR ?? 'VALIDATION_ERROR', `responseFormat 非法: ${formatRaw}`)
  const timeout = Number(input.timeoutMs !== undefined ? input.timeoutMs : existing?.timeoutMs ?? 15000)
  const maxBytes = Number(input.maxBytes !== undefined ? input.maxBytes : existing?.maxBytes ?? 8388608)
  const now = new Date().toISOString()
  return {
    id: existing?.id ?? `api-${randomUUID().slice(0, 8)}`,
    name,
    description: input.description !== undefined ? str(input.description, 2000) : existing?.description ?? '',
    lineId: input.lineId !== undefined ? str(input.lineId, 100) : existing?.lineId ?? '',
    enabled: input.enabled !== undefined ? input.enabled !== false : existing?.enabled ?? true,
    method: methodRaw as CustomApiNode['method'],
    baseUrl,
    path: input.path !== undefined ? str(input.path, 1000) : existing?.path ?? '',
    params,
    headers,
    secretRef: input.secretRef !== undefined ? str(input.secretRef, 100) : existing?.secretRef ?? '',
    authType: authRaw as CustomApiNode['authType'],
    authHeaderName: input.authHeaderName !== undefined ? str(input.authHeaderName, 100) : existing?.authHeaderName ?? '',
    bodyTemplate: input.bodyTemplate !== undefined ? str(input.bodyTemplate, 20000) : existing?.bodyTemplate ?? '',
    timeoutMs: Number.isFinite(timeout) ? Math.min(60_000, Math.max(1_000, Math.round(timeout))) : 15000,
    maxBytes: Number.isFinite(maxBytes) ? Math.min(32 * 1024 * 1024, Math.max(1024, Math.round(maxBytes))) : 8388608,
    responseFormat: formatRaw as CustomApiNode['responseFormat'],
    dataPath: input.dataPath !== undefined ? str(input.dataPath, 200) : existing?.dataPath ?? '',
    fields,
    createdAt: existing?.createdAt ?? now,
    updatedAt: now,
  }
}

