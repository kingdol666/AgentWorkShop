/**
 * 快照抽取(降采样 + 截断 + 上传附件)
 * (由 server/plugins-builtin/diag-bridge/index.mjs 按职责拆出;内容逐行原文搬运)
 */
import { SNAPSHOT_BUCKET_MS, SNAPSHOT_LIMIT } from './constants.mjs'
import { authHeadersOf, baseOf, csvCell, fmtNum, safeName, short, uploadFolderOf } from './helpers.mjs'

/** R10/P-03: human-readable, unique CSV column name for a DAQ node.
 *  Header = node name (e.g. "R73·MeltTemp") so IDD's report/watch tables read as process
 *  variables instead of opaque dn-* ids; duplicates get a `#2` suffix; falls back to id. */
function columnNamesOf(lineNodes) {
  const used = new Map()
  return lineNodes.map((n) => {
    let base = String(n?.name ?? '').replace(/[\r\n]+/g, ' ').trim() || String(n?.id ?? '')
    const seen = used.get(base) ?? 0
    used.set(base, seen + 1)
    if (seen > 0) base = `${base}#${seen + 1}`
    return base
  })
}

/** IN-02: dataset context sidecar (`<csv-stem>.report_context.json`) 2.0.
 *  保留 1.0 的 columns(node_id/name/unit/range)、window、line_id;新增
 *  spec_limits(规格上下限)、setpoints(当前控制回路设定值)、ontology(已发布本体引用)。
 *  取不到的段给 status/reason,字段始终存在,不编造数值。 */
function reportContextOf({ line, cols, lineNodes, stamps, perNode, fromMs, toMs, specLimits, setpoints, ontology }) {
  return JSON.stringify({
    schema: 'report_context/2.0',
    source: 'agentworkshop-diag-bridge/snapshot',
    generated_at: new Date().toISOString(),
    line_id: line,
    time_column: 'timestamp',
    time_format: 'iso8601_utc',
    window: { from_ms: fromMs, to_ms: toMs },
    buckets: { bucket_ms: SNAPSHOT_BUCKET_MS, agg: 'avg' },
    row_count: stamps.length,
    columns: cols.map((c, i) => {
      const n = lineNodes[i] ?? {}
      const m = perNode.get(n.id)
      let min = null
      let max = null
      if (m) {
        for (const v of m.values()) {
          if (min == null || v < min) min = v
          if (max == null || v > max) max = v
        }
      }
      return {
        column: c,
        node_id: String(n.id ?? ''),
        name: String(n.name ?? n.id ?? ''),
        unit: n.unit ?? null,
        range: min == null ? null : { min, max },
      }
    }),
    spec_limits: specLimits,
    setpoints,
    ontology,
  }, null, 2)
}

/**
 * IN-02: 聚合 sidecar 的三段上下文(规格限界 / 设定值 / 本体引用)。
 * 数据全部来自宿主服务注入的 DCW/本体聚合面;服务缺失或无活动批次时如实降级,
 * 不回退到估算/占位数值。
 */
async function collectReportContext(ctx, line, lineNodes) {
  let dcw = null
  let ontology
  try {
    dcw = await ctx.services.get('dcw.context')
  }
  catch { dcw = null }
  try {
    ontology = await ctx.services.get('ontology.context')
  }
  catch { ontology = null }

  // ── spec_limits:每个 DAQ 测点对应的 DCW 控制节点规格上下限 ──
  const specItems = []
  let specStatus = 'ok'
  let specReason = ''
  if (dcw) {
    for (const n of lineNodes) {
      const control = dcw.matchDcwByDaq(n.id)
      if (control) {
        const lim = dcw.specLimitsFor(control)
        specItems.push({
          node_id: String(n.id ?? ''),
          name: String(n.name ?? n.id ?? ''),
          unit: n.unit ?? null,
          control_node_id: control.id,
          effective: lim.effective,
          layers: lim.layers,
        })
      }
      else {
        specItems.push({
          node_id: String(n.id ?? ''),
          name: String(n.name ?? n.id ?? ''),
          unit: n.unit ?? null,
          control_node_id: null,
          status: 'unbound',
          reason: '测点未绑定 DCW 控制节点,无规格限界可解析',
        })
      }
    }
  }
  else {
    specStatus = 'unavailable'
    specReason = 'DCW 上下文服务未注入'
  }

  // ── setpoints:活动批次配方在各控制回路的当前设定值 ──
  let setpoints = {
    status: 'unavailable',
    reason: 'DCW 上下文服务未注入',
    recipe_id: null,
    recipe_name: null,
    items: [],
  }
  if (dcw) {
    const active = dcw.activeRecipe(line)
    if (!active.recipe) {
      setpoints = {
        status: 'no-active-run',
        reason: '该产线当前无活动批次,无现行配方设定值',
        recipe_id: null,
        recipe_name: null,
        items: [],
      }
    }
    else {
      const items = (active.recipe.params ?? [])
        .map((p) => {
          const control = dcw.nodeById(p.nodeId)
          return {
            node_id: control?.holdObserve?.daqId ?? null,
            name: control?.name ?? null,
            unit: control?.unit ?? null,
            control_node_id: control?.id ?? p.nodeId,
            value: typeof p.value === 'number' ? p.value : null,
            source: 'active-recipe',
          }
        })
        .filter(it => it.value != null)
      setpoints = {
        status: 'active-recipe',
        reason: '',
        recipe_id: active.recipe.id,
        recipe_name: active.recipe.name,
        items,
      }
    }
  }

  // ── ontology:当前已发布本体引用;无则 null 段 + reason ──
  let ontologyCtx = { available: false, reason: '本体上下文服务未注入' }
  if (ontology) {
    const active = ontology.active(line)
    ontologyCtx = active ? { available: true, ...active } : { available: false, reason: '该产线无已发布本体' }
  }

  return {
    specLimits: { status: specStatus, reason: specReason, items: specItems },
    setpoints,
    ontology: ontologyCtx,
  }
}

export async function snapshotCore(ctx, line, fromMs, toMs) {
  if (!ctx.daq || typeof ctx.daq.nodes !== 'function' || typeof ctx.daq.query !== 'function') {
    return { ok: false, error: '平台 ctx.daq 扩展未就绪(需宿主提供 daq.nodes / daq.query)。' }
  }
  // 1) 产线节点过滤(节点产线归属字段为 lineId,daq-node.repo snapshot 同构)
  const all = await ctx.daq.nodes()
  const lineNodes = (Array.isArray(all) ? all : []).filter(n => n && n.lineId === line)
  if (!lineNodes.length) return { ok: false, error: `产线 ${line} 下无数采节点。` }
  // IN-02:聚合规格限界 / 设定值 / 本体引用三段上下文(取不到如实降级,不编数值)
  const reportCtx = await collectReportContext(ctx, line, lineNodes)

  // 2) 时序查询(bucket 点含 {at,avg,min,max,cnt},raw 点含 {at,value});
  //    打标查询空窗(LineRun 未开跑/空闲段样本无 line_id)时降级为按节点查询
  let map = await ctx.daq.query({
    lineId: line,
    nodeIds: lineNodes.map(n => n.id),
    fromMs,
    toMs,
    bucketMs: SNAPSHOT_BUCKET_MS,
    limit: SNAPSHOT_LIMIT,
  })
  if (!(map instanceof Map) || map.size === 0) {
    map = await ctx.daq.query({
      nodeIds: lineNodes.map(n => n.id),
      fromMs,
      toMs,
      bucketMs: SNAPSHOT_BUCKET_MS,
      limit: SNAPSHOT_LIMIT,
    })
  }

  // 3) pivot:收集全部时间戳排序去重;行=时间戳,列=每节点(bucket 取 avg,raw 取 value)
  const tsSet = new Set()
  const perNode = new Map() // nodeId → Map(at → value)
  for (const [nodeId, points] of (map instanceof Map ? map : [])) {
    if (!Array.isArray(points)) continue
    const m = new Map()
    for (const p of points) {
      if (!p || typeof p.at !== 'number') continue
      const v = typeof p.avg === 'number' ? p.avg : (typeof p.value === 'number' ? p.value : null)
      if (v == null) continue
      m.set(p.at, v)
      tsSet.add(p.at)
    }
    if (m.size) perNode.set(nodeId, m)
  }
  const stamps = [...tsSet].sort((a, b) => a - b)
  if (!stamps.length) return { ok: false, error: `产线 ${line} 在该时窗内无数采样本,请调整时间窗口。` }
  if (stamps.length >= SNAPSHOT_LIMIT) {
    return { ok: false, error: `唯一时间戳数(${stamps.length})≥ 上限 ${SNAPSHOT_LIMIT},数据可能被 limit 截断,请缩小时间窗口后重试。` }
  }

  // 4) 组 CSV(timestamp 用平台本地时区 ISO;缺值留空;表头=节点名,R10/P-03)
  const cols = columnNamesOf(lineNodes)
  const nodeIds = lineNodes.map(n => n.id)
  const rowsCsv = ['timestamp,' + cols.map(csvCell).join(',')]
  for (const ts of stamps) {
    const row = [new Date(ts).toISOString()]
    for (const id of nodeIds) row.push(fmtNum(perNode.get(id)?.get(ts)))
    rowsCsv.push(row.map(csvCell).join(','))
  }
  const csv = rowsCsv.join('\r\n')
  const csvName = safeName(line, toMs)
  const sidecarName = csvName.replace(/\.csv$/i, '.report_context.json')
  const sidecar = reportContextOf({
    line, cols, lineNodes, stamps, perNode, fromMs, toMs,
    specLimits: reportCtx.specLimits,
    setpoints: reportCtx.setpoints,
    ontology: reportCtx.ontology,
  })

  // 5) 原生 fetch + AbortController(60s)multipart 上传(ctx.http 仅 JSON,传文件必须原生)
  //    同时上传 CSV 与 sidecar(P-03);folder 可由 plugins.diag-bridge.upload_folder 配置(P-01)
  const base = baseOf(ctx)
  if (!base) return { ok: false, error: 'diag.base_url 非法(仅允许 http/https 且 host 为 127.0.0.1/localhost)。' }
  const folder = uploadFolderOf(ctx)
  const ac = new AbortController()
  const timer = setTimeout(() => ac.abort(), 60000)
  try {
    // R10/P-01: IDD 数据目录按用户隔离 —— 先幂等创建自己的收件文件夹(POST /api/files/data/folder;
    // 已存在返回 409,忽略,上传阶段再给出属主不符的指引),避免首跑因文件夹不存在/属于他人而 404。
    // 产线归属 run(line_map 命中)还要求数据目录属于 token 属主,否则 IDD /v1/analyze 返回
    // 404 LINE_INPUT_UNAVAILABLE,因此 upload_folder 应指向该 token 属主自己的文件夹。
    try {
      const mk = await fetch(`${base}/api/files/data/folder`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...authHeadersOf(ctx) },
        body: JSON.stringify({ name: folder, description: 'AgentWorkShop diag-bridge snapshots (auto)' }),
        signal: ac.signal,
      })
      if (!mk.ok && mk.status !== 409) await mk.text().catch(() => '')
    }
    catch { /* 目录已存在/接口不可用时交给上传阶段报错 */ }
    const fd = new FormData()
    fd.append('folder', folder)
    fd.append('files', new Blob([csv], { type: 'text/csv' }), csvName)
    fd.append('files', new Blob([sidecar], { type: 'application/json' }), sidecarName)
    const res = await fetch(`${base}/api/files/data/upload`, { method: 'POST', body: fd, signal: ac.signal, headers: authHeadersOf(ctx) })
    const body = await res.json().catch(() => null)
    if (!res.ok) {
      const hint = (res.status === 404 || res.status === 403)
        ? `(数据文件夹「${folder}」不可写:IDD 数据目录按用户隔离,请确认该文件夹属于当前 Token 属主,或把插件设置 upload_folder 改为该属主已有的文件夹)`
        : ''
      throw new Error(`HTTP ${res.status} ${short(body)}${hint}`)
    }
    if (!body || body.success !== true) throw new Error(`success!=true ${short(body)}`)
    const uploaded = Array.isArray(body.data) ? body.data : []
    const rowOf = f => uploaded.find(x => String(x?.path ?? '').toLowerCase().endsWith(f)) ?? null
    const csvPath = String(rowOf('.csv')?.path ?? uploaded[0]?.path ?? '')
    if (!csvPath) throw new Error('上传响应缺少 data[0].path')
    const contextPath = String(rowOf('.report_context.json')?.path ?? '')
    return { ok: true, csvPath, contextPath: contextPath || null, rows: stamps.length, nodes: lineNodes.length, fromMs, toMs }
  }
  catch (err) {
    return { ok: false, error: `快照上传失败: ${err?.message ?? err}` }
  }
  finally {
    clearTimeout(timer)
  }
}

export { reportContextOf, collectReportContext }

// ── 发起诊断(快照 → start → execute → kv 登记;异步,绝不等待) ────────────
