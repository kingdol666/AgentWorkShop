/**
 * custom_api_query —— 绑定可用自定义 API 数据源的只读取数工具。
 * 与内置 daq_query 独立：用户自定义请求参数/响应字段/描述；stats 统计、rows 样例、raw 原始、export 原始文件导出。
 */
import type { HostToolResult } from '../host-tool-bridge/types'
import { getAgentNodeBindingRepo } from '../node-bindings.repo'
import { channelBoundLineId } from './ops-tools'
import { getCustomApiRepo } from '../../data-api/custom-api.repo'
import {
  computeCustomApiStats, executeCustomApi, exportCustomApiResponse, formatCustomApiStats,
  mapCustomApiRows, parseCustomApiResponse,
} from '../../data-api/custom-api-runner'
import type { CustomApiNode } from '../../data-api/custom-api.types'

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

function apiLineText(nodes: CustomApiNode[]): string {
  if (nodes.length === 0) return '你尚未绑定任何自定义 API 数据源，频道也未绑定到已挂载 API 的产线。请先在「数据管理 → 自定义 API」创建数据源并由用户/管理员绑定到本 Agent（或绑定产线并使用同一 lineId）。'
  return nodes.map(n => `- ${n.name}(${n.id})${n.lineId ? ` [line=${n.lineId}]` : ''}: ${n.description || '(无描述)'}; 参数: ${n.params.length ? n.params.map(p => `${p.name}:${p.in}/${p.type}${p.required ? '*' : ''}${p.description ? `(${p.description})` : ''}`).join(', ') : '(无)'}; 输出字段: ${n.fields.length ? n.fields.map(f => `${f.name}=${f.path}`).join(', ') : '(自动识别)'}`).join('\n')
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
      ? '\n\n调用方式: custom_api_query(api_id, action="stats"|"rows"|"raw"|"export", params={...}, file_name="report.csv")。'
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
  if (!['stats', 'rows', 'raw', 'export'].includes(action)) {
    return { text: `未知 action=${action}；支持 stats / rows / raw / export / list。`, isError: true }
  }
  try {
    const { response, values } = await executeCustomApi(node, args.params ?? {})
    const parsed = parseCustomApiResponse(node, response)
    const mapped = mapCustomApiRows(node, parsed)
    const stats = computeCustomApiStats(mapped.mapped)
    const header = `自定义 API「${node.name}」(${node.id}) 调用成功: HTTP ${response.status}，content-type=${response.contentType || '(空)'}，响应 ${response.body.length}B，格式=${parsed.format}，解析行数=${parsed.rows.length}，参数=${JSON.stringify(Object.keys(values))}`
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

export async function testCustomApiNode(node: CustomApiNode, params?: Record<string, unknown>): Promise<Record<string, unknown>> {
  const t0 = Date.now()
  try {
    const { response } = await executeCustomApi(node, params ?? {})
    const parsed = parseCustomApiResponse(node, response)
    const mapped = mapCustomApiRows(node, parsed)
    const stats = computeCustomApiStats(mapped.mapped)
    return {
      ok: true,
      latencyMs: Date.now() - t0,
      status: response.status,
      contentType: response.contentType,
      bytes: response.body.length,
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
