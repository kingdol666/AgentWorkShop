/**
 * 数采查询与帧检索(daq_query / daq_frames)
 * (由 server/services/workshop/agents/industrial-tools.ts 按职责拆出;内容逐行原文搬运)
 */
import { daqRuntimeSettings } from '../../settings'
import { findDaqTemplate } from '../../daq/daq-templates'
import { getActiveLineRun } from '../../dcw/line-run'
import { getAgentNodeBindingRepo } from '../node-bindings.repo'
import { getDaqNodeRepo } from '../../daq/daq-node.repo'
import { getDcwController } from '../../dcw/dcw-controller'
import { getDcwRecipeRepo, resolveRunSampleScope } from '../../dcw/dcw-recipe.repo'
import { recipeDefinitionHash } from './recipe-snapshot'
import { channelBoundLineId } from './ops-tools'
import type { ChannelSessionExecutionScope } from '../host-tool-bridge/types'
import { queryLatest, queryTaggedLatest } from '../../daq/storage/latest-window'
import { qualityPlausibility } from '../../daq/quality'

/**
 * 数采目标集解析(工具共用鉴权面):
 *   ① Agent 绑定(kind=daq);② v28 频道绑线只读扩权 —— 频道绑定产线下的数采节点
 *   并入读取集(与 ops_log/line_context 的绑线只读扩权同族;本函数仅服务只读查询面)。
 * node_id/line_id 只能缩小范围,不能放大(越权节点一律拒绝)。
 */
export function daqTargetsOf(agentId: string, nodeIdArg: unknown, lineIdArg: unknown):
  { targets: string[], daqBindings: ReturnType<ReturnType<typeof getAgentNodeBindingRepo>['byAgent']> }
  | { error: { text: string, isError: true } } {
  const repo = getAgentNodeBindingRepo()
  const daqBindings = repo.byAgent(agentId).filter(b => b.kind === 'daq')
  // v28:频道绑线的数采节点并入可见集(只读)
  const boundLine = channelBoundLineId(agentId)
  const boundLineNodes = boundLine
    ? getDaqNodeRepo().all().filter(n => n.lineId === boundLine).map(n => n.id)
    : []
  const readable = new Set([...daqBindings.map(b => b.nodeId), ...boundLineNodes])
  if (readable.size === 0) {
    return { error: { text: '你尚未绑定任何数采节点,频道也未绑定产线,无权查询采集数据。请在数字孪生界面绑定数采节点,或将频道绑定到目标产线(绑线后可只读查询该线数采数据)。', isError: true } }
  }
  const wantedList = (Array.isArray(nodeIdArg)
    ? nodeIdArg.map(v => String(v))
    : String(nodeIdArg ?? '').split(','))
    .map(s => s.trim())
    .filter(Boolean)
  if (wantedList.length > 20) {
    return { error: { text: `一次最多查询 20 个数采节点(收到 ${wantedList.length});请分组查询或按 line_id 过滤。`, isError: true } }
  }
  for (const w of wantedList) {
    if (!readable.has(w)) {
      return { error: { text: `无权查询节点 ${w}。你有权访问的数采节点:${[...readable].join(', ')}`, isError: true } }
    }
  }
  const lineFilter = lineIdArg ? String(lineIdArg).trim() : ''
  const lineOf = (id: string): string => getDaqNodeRepo().byId(id)?.lineId ?? ''
  const wrongLine = lineFilter ? wantedList.filter(id => lineOf(id) !== lineFilter) : []
  if (wrongLine.length > 0) {
    return { error: { text: `节点 ${wrongLine.join(', ')} 不属于产线 ${lineFilter}(实际归属:${wrongLine.map(id => lineOf(id) || '未分配').join('/')}),line_id 与 node_id 过滤冲突。`, isError: true } }
  }
  let targets = wantedList.length > 0 ? wantedList : [...readable]
  if (lineFilter && wantedList.length === 0) {
    const onLine = targets.filter(id => lineOf(id) === lineFilter)
    if (onLine.length === 0) {
      return { error: { text: `你有权访问的数采节点中没有归属产线 ${lineFilter} 的(各节点归属:${[...readable].map(id => `${id}=${lineOf(id) || '未分配'}`).join('; ')})。`, isError: true } }
    }
    targets = onLine
  }
  return { targets, daqBindings }
}

/**
 * 工具:daq_query —— 数采数据检索(产线/产品/配方/批次/时间/节点;结果带物理语义)
 *
 * **默认作用域 = 当前活动批次**:调用方未显式给 `product_id`/`recipe_id`/`run_id`,
 * 且该节点所属产线有活动批次(LineRun)时,自动按活动 `recipe_id` 过滤,并在结果头
 * 打印 `批次 run/配方`。理由:样本在入库时逐条打标当轮配方,不默认识别"当前跑什么",
 * Agent 很容易把上一轮配方的样本混进本轮判读(实测:不传过滤 10 点/均值 246.99,
 * 只取当前配方 3 点/均值 247.99,差异足以改变 keep/rollback 结论)。
 * 需要跨配方对比或历史复盘时显式传 `scope: 'all'`(或直接给 product_id/recipe_id/run_id)。
 */
/** 时间参数解析:epoch 毫秒 或 ISO 8601(含 date-only、带时区偏移);非法 → null(调用方必须报错) */
function epochOfArg(v: unknown): number | null {
  if (v == null) return null
  const s = String(v).trim()
  if (!s) return null
  if (/^\d+$/.test(s)) {
    const n = Number(s)
    return Number.isFinite(new Date(n).getTime()) && n > 0 ? n : null
  }
  if (!/^\d{4}-\d{2}-\d{2}(?:[Tt ]|$)/.test(s)) return null
  const ms = Date.parse(s)
  return Number.isFinite(ms) ? ms : null
}

export type DaqQueryExecutionScope = ChannelSessionExecutionScope

/** Session-bound data must carry exact product/line tags; untagged legacy rows fail closed. */
export function filterTaggedSessionRows<T extends { lineId?: string | null, productId?: string | null }>(
  rows: readonly T[],
  scope?: Pick<ChannelSessionExecutionScope, 'lineId' | 'productId'>,
): T[] {
  if (!scope) return [...rows]
  return rows.filter(row => row.lineId === scope.lineId && row.productId === scope.productId)
}

export async function toolDaqQuery(agentId: string, args: {
  node_id?: string
  /** 多字段查询(逗号分隔或数组;与 node_id 二选一,最多 20 个) */
  node_ids?: string | string[]
  line_id?: string
  product_id?: string
  recipe_id?: string
  run_id?: string
  scope?: string
  last_minutes?: number | string
  /** 起始时间:ISO 8601(如 2026-10-01T08:00:00+08:00)或 epoch 毫秒 */
  from?: string | number
  /** 结束时间:同上;缺省 = now */
  to?: string | number
  from_ms?: number | string
  to_ms?: number | string
  bucket_ms?: number | string
  limit?: number | string
  agg?: string
}, scope?: DaqQueryExecutionScope): Promise<{ text: string, isError?: boolean }> {
  const trustedScope = scope
    ? {
        sessionId: String(scope.sessionId ?? '').trim(),
        productId: String(scope.productId ?? '').trim(),
        lineId: String(scope.lineId ?? '').trim(),
        recipes: scope.recipes,
      }
    : undefined
  if (trustedScope && (!trustedScope.sessionId || !trustedScope.productId || !trustedScope.lineId || !Array.isArray(trustedScope.recipes))) {
    return { text: '会话产品作用域缺少可信 sessionId/productId/lineId,拒绝查询。', isError: true }
  }
  const provided = (v: unknown): boolean => v !== undefined && v !== null && String(v).trim() !== ''
  if (trustedScope) {
    if (provided(args.product_id) && String(args.product_id).trim() !== trustedScope.productId) {
      return { text: `product_id ${String(args.product_id).trim()} 与会话固定产品 ${trustedScope.productId} 不一致,拒绝查询。`, isError: true }
    }
    if (provided(args.line_id) && String(args.line_id).trim() !== trustedScope.lineId) {
      return { text: `line_id ${String(args.line_id).trim()} 与会话固定产线 ${trustedScope.lineId} 不一致,拒绝查询。`, isError: true }
    }
    if (provided(args.recipe_id)) {
      const recipeId = String(args.recipe_id).trim()
      const frozen = trustedScope.recipes.find(recipe => recipe.id === recipeId)
      if (!frozen) return { text: `recipe_id ${recipeId} 不在会话配方快照中,拒绝查询。`, isError: true }
      const current = getDcwRecipeRepo().byId(recipeId)
      if (!current || current.productId !== trustedScope.productId || current.lineId !== trustedScope.lineId || (current.version ?? 1) !== frozen.version || recipeDefinitionHash(current) !== frozen.contentHash) {
        return { text: `recipe_id ${recipeId} 已与会话配方快照不一致,拒绝查询。`, isError: true }
      }
    }
    if (provided(args.run_id)) {
      const runId = String(args.run_id).trim()
      const run = getDcwRecipeRepo().runById(runId)
      const runRecipe = run ? trustedScope.recipes.find(recipe => recipe.id === run.recipeId) : undefined
      if (!run || run.productId !== trustedScope.productId || run.lineId !== trustedScope.lineId || !runRecipe || (run.recipeVersion && run.recipeVersion !== runRecipe.version)) {
        return { text: `run_id ${runId} 不属于会话固定产品 ${trustedScope.productId} / 产线 ${trustedScope.lineId},拒绝查询。`, isError: true }
      }
    }
  }
  const auth = daqTargetsOf(agentId, args.node_ids ?? args.node_id, trustedScope?.lineId ?? args.line_id)
  if ('error' in auth) return auth.error
  const { targets } = auth
  const lineFilter = trustedScope?.lineId ?? (args.line_id ? String(args.line_id).trim() : '')
  if (trustedScope) {
    const wrongLine = targets.filter((id) => {
      const nodeLine = getDaqNodeRepo().byId(id)?.lineId ?? ''
      return nodeLine !== trustedScope.lineId
    })
    if (wrongLine.length > 0) {
      return { text: `节点 ${wrongLine.join(', ')} 不属于会话固定产线 ${trustedScope.lineId},拒绝查询。`, isError: true }
    }
  }

  // 参数校验:显式传入的非法值必须报错,不能静默回退(否则 Agent 以为按自己的窗口/条数查了)

  const toArg = args.to ?? args.to_ms
  const fromArg = args.from ?? args.from_ms
  const toParsed = epochOfArg(toArg)
  if (provided(toArg) && toParsed == null) {
    return { text: `to 必须是 ISO 8601 时间(如 2026-10-01T08:00:00+08:00)或正的 epoch 毫秒(收到 ${String(toArg)})。`, isError: true }
  }
  const fromParsed = epochOfArg(fromArg)
  if (provided(fromArg) && fromParsed == null) {
    return { text: `from 必须是 ISO 8601 时间(如 2026-10-01T08:00:00+08:00)或正的 epoch 毫秒(收到 ${String(fromArg)})。`, isError: true }
  }
  if (provided(args.last_minutes) && (!Number.isFinite(Number(args.last_minutes)) || Number(args.last_minutes) <= 0)) {
    return { text: `last_minutes 必须大于 0(收到 ${String(args.last_minutes)})。`, isError: true }
  }
  const explicitRunEarly = args.run_id ? String(args.run_id).trim() : ''
  const runScope = explicitRunEarly ? resolveRunSampleScope(explicitRunEarly) : null
  let toMs = toParsed ?? Date.now()
  let fromMs = fromParsed
    ?? toMs - (provided(args.last_minutes) ? Number(args.last_minutes) : 30) * 60_000
  if (runScope?.resolvedByWindow) {
    // 配方试验/历史批次的 rr-* id 不用于样本 tag(样本记在活动产线批次上):
    // 默认直接取该批次时间窗;显式时间参数与批次窗取交集。
    const hasExplicitTime = provided(toArg) || provided(fromArg) || provided(args.last_minutes)
    if (!hasExplicitTime) {
      fromMs = runScope.fromMs
      toMs = runScope.toMs
    }
    else {
      fromMs = Math.max(fromMs, runScope.fromMs)
      toMs = Math.min(toMs, runScope.toMs)
    }
  }
  if (!Number.isFinite(new Date(fromMs).getTime()) || !Number.isFinite(new Date(toMs).getTime()) || fromMs >= toMs) {
    return { text: `时间窗非法或与批次 ${explicitRunEarly} 时段无交集:from(${fromMs})必须小于 to(${toMs})。`, isError: true }
  }
  // agg 仅选择序列展示值,摘要始终按真实样本计数、加权及取极值。
  const aggRaw = String(args.agg ?? '').trim().toLowerCase()
  if (aggRaw && !['avg', 'min', 'max'].includes(aggRaw)) {
    return { text: `agg 只能是 avg|min|max(收到 ${String(args.agg)})。`, isError: true }
  }
  const agg = (aggRaw || 'avg') as 'avg' | 'min' | 'max'
  // 时间间隔参数(bucket_ms 降采样桶宽):缺省与下限来自 daq.query.*(live 配置,热重载)
  const { query: qCfg, sampling } = daqRuntimeSettings()
  if (provided(args.bucket_ms) && (!Number.isFinite(Number(args.bucket_ms)) || Number(args.bucket_ms) < 0)) {
    return { text: `bucket_ms 必须是非负数字(0=使用默认桶宽,收到 ${String(args.bucket_ms)})。`, isError: true }
  }
  const rawBucket = provided(args.bucket_ms) ? Number(args.bucket_ms) : NaN
  const bucketMs = Number.isFinite(rawBucket) && rawBucket > 0
    ? Math.max(qCfg.minBucketMs, Math.min(3_600_000, Math.round(rawBucket)))
    : qCfg.defaultBucketMs
  if (provided(args.limit) && (!Number.isSafeInteger(Number(args.limit)) || Number(args.limit) <= 0)) {
    return { text: `limit 必须是正整数(收到 ${String(args.limit)})。`, isError: true }
  }
  const limit = Math.min(Math.max(Math.round(Number(args.limit)) || 500, 1), 2000)
  const fetchLimit = limit + 1 // 多取一桶以区分恰好满窗与截断

  const requestedProduct = args.product_id ? String(args.product_id) : ''
  const explicitRecipe = args.recipe_id ? String(args.recipe_id) : ''
  const explicitRun = args.run_id ? String(args.run_id) : ''
  const runResolvedByWindow = Boolean(runScope?.resolvedByWindow)
  const effectiveRunId = explicitRun && !runResolvedByWindow ? explicitRun : undefined
  const effectiveRecipe = explicitRecipe || (runResolvedByWindow ? runScope!.run.recipeId : '')
  const effectiveProduct = requestedProduct || (runResolvedByWindow ? runScope!.run.productId : '')
  const requestedScoped = Boolean(requestedProduct || explicitRecipe || explicitRun)
  const explicitScoped = requestedScoped
  /** scope=all:跨配方读取,但可信会话仍固定产品维度 */
  const wantAll = !requestedScoped && String(args.scope ?? '').trim().toLowerCase() === 'all'
  const explicitProduct = trustedScope?.productId ?? requestedProduct

  const { getTsdb, waitForTsdb, tsdbQueryHistory, tsdbRetentionInfo } = await import('../../daq/storage')
  await waitForTsdb()
  const tsdb = getTsdb()
  // 分层保留:窗口早于原始样本保留期 → 自动改走 1m/1h 聚合(不静默返回空)
  const rawRetentionH = tsdbRetentionInfo().rawRetentionH
  const rawCutoffMs = Date.now() - rawRetentionH * 3_600_000
  const needHistory = fromMs < rawCutoffMs
  // 各节点库内最新样本(用于「库内滞后」;查询本身走 tail 取窗口末尾,末元素才是最新)
  const latestMap = new Map<string, { tsMs: number, value: number }>()
  try {
    // R57 性能修复:只按目标节点取最新（索引 LIMIT 1），避免每次 daq_query 全表 GROUP BY。
    // queryTaggedLatest(fromMs=0, limit=1) 返回的是**最早**一条，不能替代。
    const latestRows = await tsdb.latest(targets)
    for (const nodeId of targets) {
      const row = latestRows.get(nodeId)
      if (row) latestMap.set(nodeId, { tsMs: row.tsMs, value: row.value })
    }
  }
  catch { /* 新鲜度指标可选,读不到不影响查询 */ }

  const sections: string[] = []
  let okNodes = 0
  let failedNodes = 0
  /** 实际生效的过滤口径(逐节点累计,用于文末 provenance 与表头) */
  const applied: Array<{ nodeId: string, lineId: string, runId?: string, recipeId?: string, source: 'explicit' | 'active-run' | 'session' | 'none' }> = []
  for (const nodeId of targets) {
    const node = getDaqNodeRepo().byId(nodeId)
    if (!node) {
      sections.push(`■ 节点 ${nodeId}:不存在或已删除,无法查询`)
      failedNodes++
      continue
    }
    const tpl = findDaqTemplate(node.templateKey)
    // 节点级 semantics 是模板语义的**覆盖**(如场景复用温度模板承载克重信号):
    // 表头/物理意义必须优先节点自己的声明,否则 Agent 会按模板的「熔体/箱体温度」误判。
    const ch = (node.semantics || '').trim().slice(0, 60) || tpl?.ch || node.templateKey
    const physicalMeaning = (node.semantics || '').trim() || tpl?.semantics || ''
    // 默认口径:该节点所属产线的**活动批次**(未开跑 → 不过滤,保持原有语义)
    const nodeLine = node.lineId || ''
    const activeRun = !trustedScope && !explicitScoped && !wantAll && nodeLine ? getActiveLineRun(nodeLine) : null
    const scopeRun = trustedScope
      ? { runId: effectiveRunId || undefined, recipeId: effectiveRecipe || undefined, productId: trustedScope.productId, source: (requestedScoped ? 'explicit' : 'session') as 'explicit' | 'session' }
      : explicitScoped
        ? { runId: effectiveRunId || undefined, recipeId: effectiveRecipe || undefined, productId: effectiveProduct || undefined, source: 'explicit' as const }
        : activeRun
          ? { runId: activeRun.runId, recipeId: activeRun.recipeId, productId: activeRun.productId, source: 'active-run' as const }
          : { runId: undefined, recipeId: undefined, productId: undefined, source: 'none' as const }
    applied.push({ nodeId, lineId: nodeLine, runId: scopeRun.runId, recipeId: scopeRun.recipeId, source: scopeRun.source })
    try {
      let points: Array<{ at: number, value?: number, avg?: number, min?: number, max?: number, cnt?: number }>
      let historyNote = ''
      // Scoped sessions and all explicit product/run selectors use tagged queries;
      // scope=all only disables recipe/run filtering and never product isolation.
      const useTagged = Boolean(trustedScope || scopeRun.recipeId || scopeRun.runId || scopeRun.productId)
      if (needHistory) {
        // 超出原始保留期:走分层历史(1m/1h 聚合;跨边界时老段聚合 + 新段原始)
        const h = await tsdbQueryHistory(nodeId, {
          fromMs,
          toMs,
          bucketMs,
          limit: fetchLimit,
          lineId: nodeLine || undefined,
          productId: scopeRun.productId,
          recipeId: scopeRun.recipeId,
          runId: scopeRun.runId,
        })
        points = h.points
        const label = h.resolution === 'minute'
          ? '1 分钟聚合'
          : h.resolution === 'hour' ? '1 小时聚合' : h.resolution === 'mixed' ? '聚合+原始拼接' : '原始样本'
        historyNote = `数据分辨率=${label};${h.coverage.note}`
        if (h.coverage.availableFromMs != null && h.coverage.availableFromMs > fromMs) {
          historyNote += `;实际最早可查 ${new Date(h.coverage.availableFromMs).toISOString().slice(0, 16)}`
        }
      }
      else if (useTagged) {
        const series = await queryTaggedLatest(tsdb, {
          lineId: nodeLine || undefined,
          productId: scopeRun.productId,
          recipeId: scopeRun.recipeId,
          runId: scopeRun.runId,
          nodeIds: [nodeId],
          fromMs,
          toMs,
          bucketMs,
          limit: fetchLimit,
        })
        points = series.get(nodeId) ?? []
      }
      else {
        points = await queryLatest(tsdb, nodeId, { lineId: nodeLine || undefined, fromMs, toMs, bucketMs, limit: fetchLimit })
      }
      const runWindowNote = runScope?.resolvedByWindow
        ? ` (run_id=${explicitRun} 为配方试验/历史批次,样本按活动产线批次打标;已按批次时间窗 ${new Date(runScope.fromMs).toISOString().slice(11, 19)}~${new Date(runScope.toMs).toISOString().slice(11, 19)} + 线/产品/配方标签解析)`
        : ''
      const scopeTag = (scopeRun.source === 'explicit'
        ? `批次过滤(显式)${scopeRun.runId ? ` run=${scopeRun.runId}` : ''}${scopeRun.recipeId ? ` 配方=${scopeRun.recipeId}` : ''}${scopeRun.productId ? ` 产品=${scopeRun.productId}` : ''}`
        : scopeRun.source === 'session'
          ? `会话固定产品过滤 产品=${scopeRun.productId}${scopeRun.runId ? ` run=${scopeRun.runId}` : ''}${scopeRun.recipeId ? ` 配方=${scopeRun.recipeId}` : ''}${wantAll ? '(跨配方/批次)' : ''}`
          : scopeRun.source === 'active-run'
            ? `当前活动批次 run=${scopeRun.runId ?? ''} 配方「${(scopeRun.recipeId && getDcwController().listRecipes().find(r => r.id === scopeRun.recipeId)?.name) || scopeRun.recipeId}」(${scopeRun.recipeId})(可直接把 run_id/recipe_id 回传给 daq_query 或 aml_dataset_build)`
            : wantAll
              ? '全量窗口(scope=all,不做配方过滤)'
              : '未过滤(该产线当前未开跑 → 无活动批次可限定)') + runWindowNote
      // 表头携带节点 id(2026-10-30):多节点查询时模型/人可把数值精确回指到节点
      const qualityNote = `质量 ${node.quality}: ${qualityPlausibility(node.quality)}`
      const head = `■ ${node.name}[id=${nodeId}](${ch})单位 ${node.unit},正常量程 ${node.min}~${node.max}${node.unit},当前状态 ${node.state},${qualityNote},时间窗 ${new Date(fromMs).toISOString().slice(0, 16)} ~ ${new Date(toMs).toISOString().slice(0, 16)}(降采样 ${bucketMs}ms,聚合 ${agg})${physicalMeaning ? `\n  物理意义: ${physicalMeaning}` : ''}\n  ${scopeTag}${historyNote ? `\n  ${historyNote}` : ''}`
      const readout: string[] = ['末桶和均值仅反映查询窗口，不能据此声称当前已稳定']
      const live = getActiveLineRun(nodeLine)
      // Never attach a global head to another product/run or to a historical query.
      if (nodeLine && live && !live.starting && !provided(toArg) && !wantAll
        && !runResolvedByWindow && (!scopeRun.runId || live.runId === scopeRun.runId)
        && (!scopeRun.productId || live.productId === scopeRun.productId)
        && (!scopeRun.recipeId || live.recipeId === scopeRun.recipeId)
        && (!trustedScope || trustedScope.recipes.some(r => r.id === live.recipeId))) {
        const at = Date.parse(node.lastAt ?? '')
        const age = Date.now() - at
        if (node.enabled && node.quality === 'good' && (node.state === 'ok' || node.state === 'warn')
          && Number.isFinite(node.value) && at > Date.parse(live.startedAt) && age >= 0 && age <= 3000) {
          readout.push(`控制器瞬时读数 ${node.value}${node.unit}，采样 ${node.lastAt}，查询时年龄 ${age}ms；交班前须复核`)
        }
        else readout.push('当前瞬时读数未证实，请复核采样时间与质量')
      }
      if (points.length === 0) {
        sections.push(`${head}\n  窗口内无数据(产线未运行或过滤条件不匹配;仅产线运行中的样本被持久化打标)`)
        okNodes++
        continue
      }
      if (points.length > limit) {
        readout.push(`结果截断,仅统计最新 ${limit} 桶,不能据此排除更早的越限`)
        points = points.slice(-limit)
      }
      const buckets = points.map(p => ({
        at: p.at,
        avg: p.avg ?? p.value ?? Number.NaN,
        min: p.min ?? p.value ?? Number.NaN,
        max: p.max ?? p.value ?? Number.NaN,
        cnt: p.cnt ?? (p.value == null ? 0 : 1),
      }))
      if (buckets.some(p => ![p.avg, p.min, p.max].every(Number.isFinite) || p.min > p.max || !Number.isSafeInteger(p.cnt) || p.cnt < 1)) {
        sections.push(`${head}\n  采样桶缺少有效计数或极值,无法判读`)
        failedNodes++
        continue
      }
      const samples = buckets.reduce((sum, b) => sum + b.cnt, 0)
      const avg = buckets.reduce((sum, b) => sum + b.avg * b.cnt, 0) / samples
      const min = Math.min(...buckets.map(b => b.min))
      const max = Math.max(...buckets.map(b => b.max))
      const last = buckets[buckets.length - 1]!
      const interval = node.effectiveInterval(sampling.defaultIntervalMs, sampling.minIntervalMs)
      readout.push(`当前配置采样周期 ${interval}ms,极值仅覆盖已入库读数,无法排除采样间隔内的峰值`)
      if (samples < 2 || buckets.some((b, i) => i > 0 && b.at - buckets[i - 1]!.at > bucketMs + interval)) {
        readout.push('采样分辨率不足或存在空窗,请核对原始采样和报警记录')
      }
      // latest 按节点全局查询,不能把其他产品/批次的时间当成当前窗口的样本新鲜度。
      const dbLatest = useTagged ? undefined : latestMap.get(nodeId)
      const dbAgeS = dbLatest == null ? null : Math.max(0, Math.round((Date.now() - dbLatest.tsMs) / 1000))
      const rw = node.lineId ? getActiveLineRun(node.lineId) : null
      const recipeR = rw ? getDcwController().listRecipes().find(r => r.id === rw.recipeId) : undefined
      const rwin = recipeR?.daqWindows?.find(w2 => w2.nodeId === nodeId)
      if (rw && rwin) {
        const inWin = (rwin.min == null || min >= rwin.min) && (rwin.max == null || max <= rwin.max)
        readout.push(`对照活动配方「${rw.recipeName}」监控窗口 [${rwin.min ?? '-∞'}, ${rwin.max ?? '+∞'}]:${inWin ? '已采样值均在窗口内' : '**查询段存在越限读数,请核对报警记录**'}`)
      }
      {
        const dcwAll = getDcwController().listViews().filter(d => d.lineId === node.lineId && d.value != null)
        if (dcwAll.length > 0) {
          readout.push(`同产线数控设定: ${dcwAll.map(d => `${d.name}=${d.value}${d.unit}`).join(';')}(判读时考虑设定↔实际量的耦合与滞后)`)
        }
      }
      const tail = buckets.slice(-12).map((p) => {
        const at = new Date(p.at).toISOString().slice(11, bucketMs < 1000 ? 23 : 19)
        return `${at}=${agg} ${Number(p[agg].toFixed(3))}(n=${p.cnt},min=${p.min},max=${p.max})`
      })
      // 数据面声明:数值来自时序库(daq_samples),最新样本时间/滞后可核验 ——
      // Agent 不必(也不应)假设"刚发生的写入立刻可读",滞后秒数就是它的证据。
      readout.push(`数据源=时序库(库内样本);末桶起点 ${new Date(last.at).toISOString()}${dbAgeS != null ? `,节点全局库内最新 ${new Date(dbLatest!.tsMs).toISOString().slice(11, 19)}(滞后 ${dbAgeS}s)` : ''}`)
      sections.push(
        `${head}\n  样本 ${samples} 点(${buckets.length} 桶) | 末桶 ${agg} ${last[agg]}${node.unit} | 均值 ${Number(avg.toFixed(3))} | 最小 ${min} | 最大 ${max}\n  最近序列: ${tail.join('; ')}\n  工况判读: ${readout.join(' | ')}`,
      )
      okNodes++
    }
    catch (err) {
      sections.push(`■ ${node.name}:查询失败 ${err instanceof Error ? err.message : String(err)}`)
      failedNodes++
    }
  }
  // 文末口径声明:逐节点列出**实际生效**的过滤来源(显式 / 活动批次 / 未过滤),
  // 便于审计"这条结论用的是哪个批次的数据",也避免"以为默认过滤了其实没有"。
  const scopedNodes = applied.filter(a => a.source === 'active-run')
  const unscoped = applied.filter(a => a.source === 'none')
  const provLines: string[] = []
  if (lineFilter) provLines.push(`产线 ${lineFilter}`)
  if (explicitProduct) provLines.push(`产品 ${explicitProduct}`)
  if (explicitRecipe) provLines.push(`配方 ${explicitRecipe}`)
  if (explicitRun) provLines.push(`批次 ${explicitRun}`)
  if (explicitScoped) provLines.push('—— 显式过滤值优先,逐样本打标精确切批')
  else if (trustedScope && wantAll) provLines.push('—— 会话固定产品内 scope=all:跨配方/批次查询,产品过滤仍生效')
  else if (trustedScope) provLines.push('—— 会话固定产品过滤生效')
  else if (wantAll) provLines.push('—— scope=all:不做配方过滤,窗口内跨配方样本全部返回')
  else if (scopedNodes.length > 0) {
    const ids = [...new Set(scopedNodes.map(a => `${a.recipeId ?? '-'}${a.runId ? `@${a.runId}` : ''}`))]
    provLines.push(`—— 默认作用域:仅当前活动批次 ${ids.join(', ')}(逐样本打标;跨配方对比请传 scope=all)`)
  }
  if (unscoped.length > 0) {
    provLines.push(`—— 未过滤节点(所在产线未开跑,无活动批次可限定):${unscoped.map(a => a.nodeId).join(', ')};含未开线时段样本(按节点所属产线打标,product/recipe/run 为空)`)
  }
  const prov = provLines.length > 0 ? `\n(过滤条件:${provLines.join(' ')})` : ''
  const head = failedNodes > 0
    ? `数采数据查询结果(${targets.length} 个节点,成功 ${okNodes} / 失败 ${failedNodes}):`
    : `数采数据查询结果(${targets.length} 个节点):`
  return {
    text: `${head}\n\n${sections.join('\n\n')}${prov}\n\n数值均为经标定钩子处理后的真实物理量纲;调整工艺前请结合 my_industrial_nodes 的节点判读方法与操作守则。`,
    ...(failedNodes > 0 ? { isError: true } : {}),
  }
}
/** 工具:daq_frames —— 多形态帧检索(v2:测厚/扫描仪多点轮廓与 CCD 图像元数据)。
 *  向量返回点列摘要(≤16 点预览 + 派生指标);图像返回对象引用与内容 URL(像素不入 LLM)。 */
export async function toolDaqFrames(agentId: string, args: {
  node_id?: string
  line_id?: string
  kind?: string
  last_minutes?: number | string
  from_ms?: number | string
  to_ms?: number | string
  limit?: number | string
  include_points?: boolean | string
  point_limit?: number | string
}, scope?: ChannelSessionExecutionScope): Promise<{ text: string, isError?: boolean }> {
  if (scope && (!scope.sessionId || !scope.productId || !scope.lineId || !Array.isArray(scope.recipes))) {
    return { text: '会话产品作用域不完整,数采帧查询拒绝执行。', isError: true }
  }
  if (scope && args.line_id && String(args.line_id).trim() !== scope.lineId) {
    return { text: `line_id 与 Session 固定产线 ${scope.lineId} 不一致,拒绝查询。`, isError: true }
  }
  const auth = daqTargetsOf(agentId, args.node_id, scope?.lineId ?? args.line_id)
  if ('error' in auth) return auth.error
  const { targets } = auth
  if (args.kind != null && String(args.kind).trim() !== '' && args.kind !== 'vector' && args.kind !== 'image') {
    return { text: `kind 只能是 vector 或 image(收到 ${String(args.kind)})。`, isError: true }
  }
  const kind = args.kind === 'vector' || args.kind === 'image' ? args.kind : undefined
  const provided = (v: unknown): boolean => v !== undefined && v !== null && String(v).trim() !== ''
  if (provided(args.to_ms) && (!Number.isFinite(Number(args.to_ms)) || Number(args.to_ms) <= 0)) {
    return { text: `to_ms 必须是正的 epoch 毫秒(收到 ${String(args.to_ms)})。`, isError: true }
  }
  if (provided(args.from_ms) && (!Number.isFinite(Number(args.from_ms)) || Number(args.from_ms) <= 0)) {
    return { text: `from_ms 必须是正的 epoch 毫秒(收到 ${String(args.from_ms)})。`, isError: true }
  }
  if (provided(args.last_minutes) && (!Number.isFinite(Number(args.last_minutes)) || Number(args.last_minutes) <= 0)) {
    return { text: `last_minutes 必须大于 0(收到 ${String(args.last_minutes)})。`, isError: true }
  }
  const toMs = provided(args.to_ms) ? Number(args.to_ms) : Date.now()
  const fromMs = provided(args.from_ms)
    ? Number(args.from_ms)
    : toMs - (provided(args.last_minutes) ? Number(args.last_minutes) : 30) * 60_000
  if (fromMs >= toMs) {
    return { text: `时间窗非法:from_ms(${fromMs})必须小于 to_ms(${toMs})。`, isError: true }
  }
  if (provided(args.limit) && (!Number.isFinite(Number(args.limit)) || Number(args.limit) <= 0)) {
    return { text: `limit 必须是正整数(收到 ${String(args.limit)})。`, isError: true }
  }
  const limit = Math.min(Math.max(Math.round(Number(args.limit)) || 20, 1), 100)
  const includePoints = args.include_points === true || args.include_points === 'true'
  const pointLimitRaw = Number(args.point_limit)
  const pointLimit = includePoints
    ? Math.min(Math.max(Math.round(Number.isFinite(pointLimitRaw) && pointLimitRaw > 0 ? pointLimitRaw : 128), 1), 1024)
    : 16
  const { getTsdb, waitForTsdb } = await import('../../daq/storage')
  await waitForTsdb()
  const tsdb = getTsdb()

  const sections: string[] = []
  let okNodes = 0
  let failedNodes = 0
  for (const nodeId of targets) {
    const node = getDaqNodeRepo().byId(nodeId)
    if (!node) {
      sections.push(`■ 节点 ${nodeId}:不存在或已删除,无法查询`)
      failedNodes++
      continue
    }
    const tpl = findDaqTemplate(node.templateKey)
    const signalKind = tpl?.signalKind ?? 'scalar'
    if (signalKind === 'scalar') {
      sections.push(`■ ${node.name}:单点标量节点(模板 ${node.templateKey}),无帧数据 —— 请用 daq_query 查时序数值。`)
      okNodes++
      continue
    }
    try {
      const framesRaw = scope
        ? tsdb.queryTaggedFrames
          ? await tsdb.queryTaggedFrames(nodeId, { fromMs, toMs, kind, limit, lineId: scope.lineId, productId: scope.productId })
          : null
        : await tsdb.queryFrames(nodeId, { fromMs, toMs, kind, limit })
      if (framesRaw === null) {
        sections.push(`■ ${node.name}:时序后端未实现带产品标签的帧查询,Session 读取 fail-closed。`)
        failedNodes++
        continue
      }
      const frames = scope ? filterTaggedSessionRows(framesRaw, scope) : framesRaw
      if (frames.length === 0) {
        sections.push(`■ ${node.name}(${(node.semantics || '').trim().slice(0, 60) || tpl?.ch || node.templateKey}):窗口内无帧(产线未运行或过滤条件不匹配;仅产线运行中的帧被持久化)`)
        okNodes++
        continue
      }
      const vmeta = tpl?.vector
      const base = vmeta?.pointIndexBase === 0 ? 0 : 1
      const labelOf = (i: number): string => {
        const labels = vmeta?.labels
        if (Array.isArray(labels) && labels[i]) return labels[i]!
        const prefix = vmeta?.pointLabelPrefix
        return prefix ? `${prefix}${i + base}` : `#${i + base}`
      }
      // 布局量程/单位以节点实际配置为准（模板 vector 默认量程可能被节点自定义量程覆盖）
      const rangeMin = Number.isFinite(Number(node.min)) ? Number(node.min) : vmeta?.min
      const rangeMax = Number.isFinite(Number(node.max)) ? Number(node.max) : vmeta?.max
      const rangeUnit = node.unit || tpl?.unit || ''
      const actualPoints = frames.find(f => f.kind === 'vector' && Array.isArray(f.points) && f.points.length > 0)?.points?.length ?? vmeta?.points ?? 0
      const layout = vmeta
        ? ` | 单位 ${rangeUnit};量程 ${rangeMin}~${rangeMax}${vmeta.axis ? `;轴 ${vmeta.axis}` : ''};点位 ${actualPoints} 个(${labelOf(0)}…${labelOf(Math.max(0, (vmeta.points ?? actualPoints) - 1))})${vmeta.pointUnit ? `,点单位 ${vmeta.pointUnit}` : ''}`
        : ` | 单位 ${rangeUnit};量程 ${rangeMin}~${rangeMax}`
      const head = `■ ${node.name}(${(node.semantics || '').trim().slice(0, 60) || tpl?.ch || node.templateKey})形态 ${signalKind},帧数 ${frames.length},时间窗 ${new Date(fromMs).toISOString().slice(0, 16)} ~ ${new Date(toMs).toISOString().slice(0, 16)}${layout}${(node.semantics || tpl?.semantics) ? `\n  物理意义: ${(node.semantics || tpl?.semantics || '').trim()}` : ''}`
      const lines = frames.slice(0, 10).map((f) => {
        const at = new Date(f.at).toISOString().slice(11, 19)
        if (f.kind === 'vector') {
          const pts = f.points ?? []
          const shown = pts.slice(0, pointLimit).map((p, i) => `${labelOf(i)}=${Number(p.toFixed(3))}`).join(',')
          return `  ${at} 轮廓 ${pts.length} 点[${shown}${pts.length > pointLimit ? `,…(另有 ${pts.length - pointLimit} 点,调大 point_limit≤1024 或 daq_export)` : ''}] 指标 {${Object.entries(f.metrics).slice(0, 6).map(([k, v]) => `${k}=${v}`).join(', ')}}`
        }
        const width = f.meta.width ?? '?'
        const height = f.meta.height ?? '?'
        return `  ${at} 图像 ${width}x${height} ${f.meta.mime ?? 'image/png'} 对象=${String(f.meta.objectKey ?? '-').slice(-24)} 指标 {${Object.entries(f.metrics).slice(0, 4).map(([k, v]) => `${k}=${v}`).join(', ')}}(像素不入上下文;前端画廊可看)`
      })
      sections.push(`${head}\n${lines.join('\n')}${frames.length > 10 ? `\n  (仅展示最近 10 帧)` : ''}`)
      okNodes++
    }
    catch (err) {
      sections.push(`■ ${node.name}:帧查询失败 ${err instanceof Error ? err.message : String(err)}`)
      failedNodes++
    }
  }
  const head = failedNodes > 0
    ? `数采帧查询结果(${targets.length} 个节点,成功 ${okNodes} / 失败 ${failedNodes}):`
    : `数采帧查询结果(${targets.length} 个节点):`
  return {
    text: `${head}\n\n${sections.join('\n\n')}\n\n向量=多点工程量轮廓(完整点列前端可查);图像=像素在对象存储,指标供判读(brightness 过低=曝光不足/遮挡)。`,
    ...(failedNodes > 0 ? { isError: true } : {}),
  }
}
