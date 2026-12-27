/**
 * custom_api_query —— 绑定可用自定义 API 数据源的只读取数工具（Postman 式标准化接口）。
 * 与内置 daq_query 独立：管理员定义固定参数(认证/租户等)与 Agent 参数 schema；Agent 只需关心
 * 工具名 + 需传入的参数（query/path/header/body/form），固定参数由平台装配且 Agent 不可覆盖。
 */
import type { HostToolResult } from '../host-tool-bridge/types'
import { getAgentNodeBindingRepo } from '../node-bindings.repo'
import { channelBoundLineId } from './ops-tools'
import { getCustomApiRepo } from '../../data-api/custom-api.repo'
import {
  computeCustomApiStats, executeCustomApi, exportCustomApiResponse, formatCustomApiStats,
  mapCustomApiRows, parseCustomApiResponse,
} from '../../data-api/custom-api-runner'
import { agentParamsOf, type CustomApiNode, type CustomApiParam } from '../../data-api/custom-api.types'

export function customApiTargetsOf(agentId: string): CustomApiNode[] {
  const repo = getCustomApiRepo()
  const bound = getAgentNodeBindingRepo().byAgent(agentId).filter(b => b.kind === 'api').map(b => b.nodeId)
  const lineId = channelBoundLineId(agentId)
  const seen = new Set<string>()
  const out: CustomApiNode[] = []
  for (const id of bound) {
    const node = repo.byId(id)
    if (node && !seen.has(node.id)) {
      seen.add(node.id)
      out.push(node)
    }
  }
  if (lineId) {
    for (const node of repo.all()) {
      if (node.lineId === lineId && !seen.has(node.id)) {
        seen.add(node.id)
        out.push(node)
      }
    }
  }
  return out
}

/** 单个 Agent 参数的标准入参契约文本 */
function agentParamText(p: CustomApiParam): string {
  const bits = [`${p.name}(${p.in}/${p.type})`]
  if (p.required) bits.push('必填')
  if (p.default !== undefined) bits.push(`默认=${String(p.default)}`)
  if (p.enum) bits.push(`枚举=[${p.enum.join('|')}]`)
  if (p.description) bits.push(p.description)
  return bits.join('，')
}

/** 工具 schema：只暴露 Agent 需传入的参数（固定参数不出现）；Agent 参数统一经 params 对象传入 */
export function customApiToolSchemaOf(_nodes: CustomApiNode[]): Record<string, unknown> {
  const props: Record<string, unknown> = {
    api_id: { type: 'string', description: '自定义 API 数据源 id（来自列表/绑定描述；缺省列出可见 API）' },
    action: { type: 'string', enum: ['stats', 'rows', 'raw', 'export', 'list', 'describe'], description: 'stats 统计摘要（默认）；rows 行样例；raw 原始响应；export 导出原始文件；list 列出可见 API；describe 查看某个 API 的标准入参契约' },
    params: { type: 'object', description: '按该 API 的 Agent 参数 schema 传参（只传 describe/list 中列出的参数；固定参数由平台装配，传入会被拒绝）' },
    limit: { type: 'number', description: '返回/样例行数上限（stats 默认 5，rows 默认 20，最大 50）' },
    file_name: { type: 'string', description: 'export 导出文件名（安全化处理；缺省 response.<ext>）' },
    raw_max_chars: { type: 'number', description: 'raw 动作返回的字符上限（默认 4000，最大 20000）' },
  }
  return {
    type: 'object',
    properties: props,
    // api_id / action / params 为工具控制面，Agent 参数全部走 params 对象（保持统一标准）
    required: [],
    additionalProperties: false,
  }
}

/** Agent 视角的 API 入参契约（不含固定参数值） */
export function customApiContractOf(node: CustomApiNode): string {
  const agent = agentParamsOf(node)
  const fixed = node.params.filter(p => p.source === 'fixed')
  const fixedText = fixed.length
    ? `平台固定参数(${fixed.length}，无需传入): ${fixed.map(p => `${p.name}(${p.in})`).join(', ')}`
    : '平台固定参数: 无'
  return [
    `API「${node.name}」(${node.id}) · ${node.method} ${node.baseUrl}${node.path}`,
    node.description ? `说明: ${node.description}` : '',
    `请求体类型: ${node.bodyType}`,
    `Agent 需传入参数(${agent.length}): ${agent.length ? agent.map(agentParamText).join('; ') : '无（直接调用即可）'}`,
    fixedText,
    `输出字段: ${node.fields.length ? node.fields.map(f => `${f.name}=${f.path}(${f.type}${f.unit ? `,${f.unit}` : ''})`).join(', ') : '自动识别'}`,
    `调用: custom_api_query(api_id="${node.id}", action="stats"|"rows"|"raw"|"export", params={${agent.map(p => p.name).join(', ')}})`,
  ].filter(Boolean).join('\n')
}

function apiLineText(nodes: CustomApiNode[]): string {
  if (nodes.length === 0) return '你尚未绑定任何自定义 API 数据源，频道也未绑定到已挂载 API 的产线。请先在「数据管理 → 自定义 API」创建数据源并由用户/管理员绑定到本 Agent（或绑定产线并使用同一 lineId）。'
  return nodes.map((n) => {
    const agent = agentParamsOf(n)
    const fixed = n.params.filter(p => p.source === 'fixed')
    const params = agent.length
      ? agent.map(p => `${p.name}:${p.in}/${p.type}${p.required ? '*' : ''}${p.description ? `(${p.description})` : ''}`).join(', ')
      : '无'
    const fixedText = fixed.length ? `; 固定参数(平台装配): ${fixed.map(p => `${p.name}:${p.in}`).join(', ')}` : ''
    return `- ${n.name}(${n.id})${n.lineId ? ` [line=${n.lineId}]` : ''}: ${n.description || '(无描述)'}; 参数: ${params}${fixedText}; 输出字段: ${n.fields.length ? n.fields.map(f => `${f.name}=${f.path}`).join(', ') : '(自动识别)'}`
  }).join('\n')
}

function sampleRowsText(mappedRows: Array<Record<string, unknown>>, limit: number): string {
  if (mappedRows.length === 0) return '(无行数据)'
  return mappedRows.slice(0, limit).map((r, i) => `${i + 1}. ${JSON.stringify(r)}`).join('\n')
}

export async function toolCustomApiQuery(agentId: string, args: {
  api_id?: string
  action?: 'stats' | 'rows' | 'raw' | 'export' | 'list'
  params?: Record<string, unknown>
  limit?: number | string
  file_name?: string
  raw_max_chars?: number | string
}, scope?: { sessionId?: string, lineId?: string, productId?: string }): Promise<HostToolResult> {
  const visible = customApiTargetsOf(agentId)
  const action = String(args.action ?? (args.api_id ? 'stats' : 'list')).toLowerCase()
  if (action === 'list' || !args.api_id) {
    const footer = visible.length > 0
      ? '\n\n调用方式: custom_api_query(api_id, action="stats"|"rows"|"raw"|"export", params={...}, file_name="report.csv")；action="describe" 查看某个 API 的标准入参契约（只需传列出的 Agent 参数，固定参数由平台装配）。'
      : ''
    return { text: `可见的自定义 API 数据源(${visible.length}):\n${apiLineText(visible)}${footer}` }
  }
  const apiId = String(args.api_id).trim()
  if (!visible.some(n => n.id === apiId)) {
    return { text: `无权调用自定义 API ${apiId}。\n${apiLineText(visible)}`, isError: true }
  }
  const node = visible.find(n => n.id === apiId)!
  if (scope?.lineId && node.lineId && node.lineId !== scope.lineId) {
    return { text: `自定义 API ${node.name}(${node.id}) 属于产线 ${node.lineId}，与当前会话产线 ${scope.lineId} 不一致，拒绝调用。`, isError: true }
  }
  if (action === 'describe') return { text: customApiContractOf(node) }
  if (!['stats', 'rows', 'raw', 'export'].includes(action)) {
    return { text: `未知 action=${action}；支持 stats / rows / raw / export / list / describe。`, isError: true }
  }
  try {
    const { response, values } = await executeCustomApi(node, args.params ?? {})
    const parsed = parseCustomApiResponse(node, response)
    const mapped = mapCustomApiRows(node, parsed)
    const stats = computeCustomApiStats(mapped.mapped)
    const header = `自定义 API「${node.name}」(${node.id}) 调用成功: HTTP ${response.status}，content-type=${response.contentType || '(空)'}，响应 ${response.body.length}B，格式=${parsed.format}，解析行数=${parsed.rows.length}，参数=${JSON.stringify(Object.keys(values).filter(k => !node.params.some(p => p.name === k && p.source === 'fixed')))}`
    const limitRaw = Number(args.limit)
    const limit = Number.isFinite(limitRaw) ? Math.min(50, Math.max(1, Math.round(limitRaw))) : (action === 'rows' ? 20 : 5)
    if (action === 'raw') {
      if (parsed.format === 'binary') return { text: `${header}\n二进制响应不入 prompt；请用 action="export" 导出文件获取。`, isError: true }
      const maxCharsRaw = Number(args.raw_max_chars)
      const maxChars = Number.isFinite(maxCharsRaw) ? Math.min(20_000, Math.max(100, Math.round(maxCharsRaw))) : 4000
      return { text: `${header}\n原始响应(截断 ${maxChars} 字符):\n${parsed.rawText.slice(0, maxChars)}${parsed.rawText.length > maxChars ? `\n...(已截断，总 ${parsed.rawText.length} 字符；全量请用 action="export")` : ''}` }
    }
    if (action === 'export') {
      const exp = exportCustomApiResponse(node, response, parsed, mapped.mapped, { values, fileName: args.file_name })
      return { text: `${header}\n已导出原始响应: ${exp.file}\n清单: ${exp.manifestPath}\n大小: ${exp.bytes}B sha256=${exp.sha256} 行数=${exp.rowCount} 格式=${exp.format}\n统计:\n${formatCustomApiStats(exp.stats)}\n样例(最多 3 行):\n${sampleRowsText(mapped.mappedRows, 3)}` }
    }
    if (parsed.parseError && parsed.format === 'json') {
      return { text: `${header}\n响应不是合法 JSON: ${parseErrorText(parsed.parseError)}；可用 action="raw" 查看原文或 action="export" 导出原始文件。`, isError: true }
    }
    if (action === 'rows') {
      return { text: `${header}\n字段: ${mapped.fields.map(f => `${f.name}(${f.path},${f.type})`).join(', ') || '(无)'}\n行数据(最多 ${limit} 行, 总 ${mapped.mappedRows.length}):\n${sampleRowsText(mapped.mappedRows, limit)}` }
    }
    return { text: `${header}\n统计:\n${formatCustomApiStats(stats)}\n字段: ${mapped.fields.map(f => `${f.name}(${f.path},${f.type})`).join(', ') || '(无)'}\n样例(最多 ${limit} 行, 总 ${mapped.mappedRows.length}):\n${sampleRowsText(mapped.mappedRows, limit)}${parsed.format === 'text' ? `\n文本响应预览:\n${parsed.rawText.slice(0, 1000)}` : ''}` }
  }
  catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    return { text: `自定义 API「${node.name}」(${node.id}) 调用失败: ${msg}`, isError: true }
  }
}

function parseErrorText(e: string): string {
  return e.slice(0, 200)
}

/**
 * Postman 式连通测试：返回实际发出的请求（脱敏）与收到的响应，供管理员在 UI 上核对
 * 方法/URL/请求头/请求体/响应状态/响应头/响应体预览。非 2xx 不抛错而是如实回显。
 */
export async function testCustomApiNode(node: CustomApiNode, params?: Record<string, unknown>): Promise<Record<string, unknown>> {
  const t0 = Date.now()
  try {
    const { response, requestView } = await executeCustomApi(node, params ?? {})
    const parsed = parseCustomApiResponse(node, response)
    const mapped = mapCustomApiRows(node, parsed)
    const stats = computeCustomApiStats(mapped.mapped)
    const responseHeaders: Record<string, string> = {}
    for (const [k, v] of Object.entries(response.headers)) responseHeaders[k] = Array.isArray(v) ? v.join(', ') : String(v ?? '')
    return {
      ok: true,
      latencyMs: Date.now() - t0,
      request: requestView,
      response: {
        status: response.status,
        statusText: statusTextOf(response.status),
        headers: responseHeaders,
        bytes: response.body.length,
        contentType: response.contentType,
        bodyPreview: parsed.format === 'binary' ? '(binary)' : parsed.rawText.slice(0, 2000),
        truncated: parsed.format !== 'binary' && parsed.rawText.length > 2000,
      },
      format: parsed.format,
      rowCount: parsed.rows.length,
      fields: mapped.fields,
      stats,
      preview: parsed.format === 'binary' ? '(binary)' : parsed.rawText.slice(0, 500),
      parseError: parsed.parseError || undefined,
    }
  }
  catch (err) {
    return { ok: false, latencyMs: Date.now() - t0, error: err instanceof Error ? err.message : String(err) }
  }
}

function statusTextOf(code: number): string {
  const map: Record<number, string> = { 200: 'OK', 201: 'Created', 202: 'Accepted', 204: 'No Content', 301: 'Moved Permanently', 302: 'Found', 400: 'Bad Request', 401: 'Unauthorized', 403: 'Forbidden', 404: 'Not Found', 409: 'Conflict', 422: 'Unprocessable Entity', 500: 'Internal Server Error', 502: 'Bad Gateway', 503: 'Service Unavailable', 504: 'Gateway Timeout' }
  return map[code] ?? ''
}
