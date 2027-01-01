/**
 * param_experience_query —— 参数经验检索（批次 M，只读）。
 *
 * 与 operation_provenance 的分工：
 *  - operation_provenance = 事实（某次设定 + 数采 + 判定）；
 *  - param_experience_query = 规律（按节点/变量/修订聚合的结构化主张）。
 * 每条主张回指 intervention_id / daq_evidence_id / run_id，Agent 可继续用
 * operation_provenance / daq_query 下钻原始事实。
 */
import { getAmlRuntime } from '../../aml/runtime'
import { createMemoryRepo } from '../../db/memory.repo'
import { groupParameterEvidence, queryParameterExperience } from '../../experience/claims'
import { currentParameterEnvironment } from '../../experience/parameter-environment'
import { resolveRefFaces } from './tool-verify'
import { channelIdOfAgent } from './ops-tools'
import type { DaqQueryExecutionScope } from './daq-tools'

export async function toolParamExperienceQuery(agentId: string, args: {
  line_id?: string
  product_id?: string
  node_id?: string
  variable?: string
  recipe_revision?: string
  verdict?: string
  deployed_only?: boolean | string
  include_legacy?: boolean | string
  limit?: number | string
}, scope?: DaqQueryExecutionScope): Promise<{ text: string, isError?: boolean }> {
  try {
    const trusted = scope ? { productId: String(scope.productId ?? '').trim(), lineId: String(scope.lineId ?? '').trim() } : undefined
    if (trusted) {
      if (args.product_id && String(args.product_id).trim() !== trusted.productId) {
        return { text: `product_id 与会话固定产品 ${trusted.productId} 不一致，拒绝查询。`, isError: true }
      }
      if (args.line_id && String(args.line_id).trim() !== trusted.lineId) {
        return { text: `line_id 与会话固定产线 ${trusted.lineId} 不一致，拒绝查询。`, isError: true }
      }
    }
    const lineId = String(args.line_id ?? '').trim() || trusted?.lineId || ''
    const productId = String(args.product_id ?? '').trim() || trusted?.productId || ''
    const faces = resolveRefFaces(agentId)
    // 作用域（fail-closed）：频道档只读本 agent 所属频道；产线档按可读产线跨频道共享。
    // 旧实现完全不带频道条件，只靠 `!item.lineId || readableLines…` 在结果层过滤 ——
    // 没有产线锚点的 channel 档主张（任意频道、任意 owner）对所有人可见。
    const ownChannelId = channelIdOfAgent(agentId)
    const ownBindings = ownChannelId ? createMemoryRepo(getAmlRuntime().db).contextFor(ownChannelId) : { lineIds: [], productIds: [] }
    const items = queryParameterExperience(getAmlRuntime().db, {
      lineId: lineId || undefined,
      productId: productId || undefined,
      nodeId: String(args.node_id ?? '').trim() || undefined,
      variable: String(args.variable ?? '').trim() || undefined,
      recipeRevision: String(args.recipe_revision ?? '').trim() || undefined,
      verdict: String(args.verdict ?? '').trim() || undefined,
      deployedOnly: args.deployed_only === true || args.deployed_only === 'true' || args.deployed_only === '1',
      includeLegacy: args.include_legacy === true || args.include_legacy === 'true' || args.include_legacy === '1',
      limit: Number(args.limit ?? 50),
      scopeChannelIds: ownChannelId ? [ownChannelId] : [],
      scopeLineIds: [...new Set([...faces.readableLines, ...ownBindings.lineIds])],
      scopeProductIds: ownBindings.productIds,
    }).filter(item => !item.channelId || item.channelId === ownChannelId
      || (item.lineId !== '' && faces.readableLines.has(item.lineId))
      || (item.lineId === '' && item.productId !== '' && faces.boundNodes.has(item.nodeId)))
    if (items.length === 0) {
      return { text: '没有匹配的参数经验主张（可能需要更多判定/部署，或先用 operation_provenance 查看事实）。' }
    }
    const shown = items.slice(0, 50)
    const lines = [`参数经验主张（本次筛选展示 ${shown.length} 条${lineId ? `，产线 ${lineId}` : ''}${productId ? `，产品 ${productId}` : ''}）：`]
    lines.push('仅汇总展示项，非全量。跨环境或 unknown 环境只供审计。候选非部署，不可直接下发或固化。')
    const groups = groupParameterEvidence(shown, id => currentParameterEnvironment(getAmlRuntime().db, id))
    for (const { first: i, sources, negative, positive, decision } of groups.slice(0, 6)) {
      lines.push(`  ${i.lineId}/${i.productId}/${i.recipeId}@v${i.recipeRevision || '?'} ${i.nodeId} ${i.fromValue ?? '?'}→${i.toValue ?? '?'} 目标 ${i.targetMetric || i.targetNodeId}：干预 ${sources.size} 次（已部署支持 ${positive.size}、回退或反例 ${negative.size}），${decision}。`)
    }
    if (groups.length > 6) lines.push(`共 ${groups.length} 组，仅列前 6 组汇总。`)
    for (const item of shown) {
      const effect = item.effect != null
        ? ` effect=${item.effect.toPrecision(4)}${item.ciLow != null && item.ciHigh != null ? ` CI[${item.ciLow.toPrecision(3)},${item.ciHigh.toPrecision(3)}]` : ''}`
        : ''
      const a = item.assessment
      const target = item.targetDirection === 'band'
        ? `目标 ${fmt(item.targetValue)} ± ${fmt(item.tolerance)}`
        : item.targetDirection
      lines.push(`- ${item.observedAt} ${item.nodeName || item.nodeId}/${item.variable || '参数'} ${item.direction} ${fmt(item.fromValue)}→${fmt(item.toValue)} environment=${item.environment} verdict=${item.verdict} judge=${item.judgeVerdict ?? '—'} polarity=${item.polarity}`)
      lines.push(`  判读指标 ${item.targetMetric || '—'}（${target}）${effect}${a ? ` 判读窗 ${a.windowSeconds}s 前=${fmt(a.preMean)} n=${a.preSampleCount} 后=${fmt(a.postMean)} n=${a.postSampleCount}` : ' 判读窗均值不可用'}`)
      if (item.daq) lines.push(`  独立操作快照（不可代替判读窗）${item.daq.windowSeconds}s DAQ前=${fmt(item.daq.preMean)} 后=${fmt(item.daq.postMean)} 总样本=${item.daq.sampleCount}${item.daq.rawAvailable ? '' : '(raw过期)'}`)
      lines.push(`  状态：${item.memoryStatus || '?'} / ${item.lifecycle || '?'} / deployment=${item.deployment || 'none'} / 主张=${item.claimStatus}；证据 intervention=${item.interventionId} daq=${item.daqEvidenceId || '—'} run=${item.runId || '—'} recipe=${item.recipeId || '—'}@v${item.recipeRevision || '?'}`)
    }
    return { text: lines.join('\n') }
  }
  catch (err) {
    return { text: `参数经验查询失败：${err instanceof Error ? err.message : String(err)}`, isError: true }
  }
}

function fmt(v: unknown): string {
  return typeof v === 'number' && Number.isFinite(v) ? Number(v.toPrecision(6)).toString() : '?'
}
