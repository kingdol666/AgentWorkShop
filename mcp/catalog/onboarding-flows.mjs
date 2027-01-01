/**
 * mcp/catalog/onboarding-flows.mjs —— 产线供给 / 频道锻造 / 产线验收组合工具(Job B)。
 * 吸收 scripts/onboarding/{provision-line,forge-channel,verify-line}.mjs 的顺序、字段转换与安全语义,
 * 但工具内部只用 rt.request 调平台 REST(绝不 spawn/exec 本地脚本、不直接 fetch 模拟器或磁盘)。
 * 治理红线:平台权限/四层限界/60s 频控/HITL/审计原生生效;首绑 manual 为缺省;测试写三重硬门。
 */
import { obj, s, n, i, b, en, arr, sub, rec, enc, ok, fail } from './helpers.mjs'

const PROTECTED_LINE_ID = 'ln-d7e0a2a2'
const DEFAULT_TEMPLATE = {
  optimize: 'chtpl-generic-optimize-default',
  diagnose: 'chtpl-line-doctor-default',
  tuning: 'chtpl-generic-optimize-default',
}
const DEFAULT_POLICY = { optimize: 'hitl_governed', diagnose: 'recommendation_only', tuning: 'hitl_governed' }
const CONTEXT_MARKER = '## 工况上下文（文档自动接入）'
const TERMINAL_TASK_STATES = new Set(['COMPLETED', 'FAILED', 'CANCELED', 'CANCELLED'])

function cleanObj(src) {
  const out = {}
  for (const [k, v] of Object.entries(src ?? {})) {
    if (v !== undefined) out[k] = v
  }
  return out
}

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms))
}

async function callApi(rt, method, path, opts = {}) {
  try {
    const r = await rt.request(method, path, opts)
    if (r && typeof r === 'object') return r
    return { ok: false, status: 0, data: null, message: 'rt.request 返回了非对象结果' }
  }
  catch (err) {
    return { ok: false, status: 0, data: null, message: err?.message ?? String(err) }
  }
}

function failJson(payload) {
  return fail(JSON.stringify(payload, null, 2))
}

/** 与 provision-line.mjs 一致的 mes-rest 嵌套字段 JSON 字符串化规则 */
function normalizeDriverConfig(driver, raw) {
  const dc = raw && typeof raw === 'object' && !Array.isArray(raw) ? { ...raw } : {}
  if (driver === 'mes-rest') {
    for (const key of ['readMap', 'writeMap', 'historyMap', 'headers']) {
      if (dc[key] != null && typeof dc[key] === 'object') dc[key] = JSON.stringify(dc[key])
    }
  }
  return dc
}

/** 与 provision-line.mjs 一致的跨线写点指纹(防止两条线对同一物理寄存器双保写猎振) */
function writeFingerprint(node) {
  const c = node.driverConfig ?? {}
  switch (node.driver) {
    case 'modbus-tcp':
    case 'modbus-rtu':
    case 'serial':
      return `${node.driver}://${c.host}:${c.port}/${c.unitId ?? 1}:${c.register}:${c.registerType ?? 'holding'}`
    case 'opcua':
      return `opcua://${c.endpoint}::${c.nodeId}`
    case 'mqtt':
      return `mqtt://${c.host}:${c.port}::${c.topic}`
    case 'http':
      return `http://${c.url}`
    default:
      return null
  }
}

/** 模板解析:显式 templateRef 优先;缺省时在平台模板目录按单位硬过滤 + 名称/语义相似度唯一匹配 */
function resolveTemplateRef(node, templates) {
  const explicit = String(node.templateRef ?? '').trim()
  if (explicit) return { ref: explicit, matchedBy: 'explicit' }
  const all = (Array.isArray(templates) ? templates : []).filter(t => t && t.key)
  let pool = all
  if (node.unit !== undefined && String(node.unit).trim() !== '') {
    const u = String(node.unit).trim()
    pool = all.filter(t => String(t.unit ?? '') === u)
    if (pool.length === 0) {
      return { ref: null, reason: `模板目录中没有单位「${u}」的${node.kind}模板(不猜错单位模板)` }
    }
  }
  if (pool.length === 1) return { ref: `${node.kind}-${pool[0].key}`, matchedBy: pool[0].unit ? 'unit-unique' : 'unique' }

  const name = String(node.name ?? '').toLowerCase()
  const bigrams = new Set()
  const cjk = name.replace(/[^\u4e00-\u9fa5]/g, ' ')
  for (const seg of cjk.split(/\s+/).filter(Boolean)) {
    for (let k = 0; k < seg.length - 1; k++) bigrams.add(seg.slice(k, k + 2))
  }
  const keywords = ['temp', 'pressure', 'speed', 'tension', 'flow', 'level', 'power', 'thick', 'moist', '温度', '压力', '速度', '张力', '流量', '液位', '功率', '厚度']
  const scored = pool.map((t) => {
    const hay = `${t.name ?? ''} ${t.ch ?? ''} ${t.code ?? ''} ${t.key ?? ''}`.toLowerCase()
    const tname = String(t.name ?? '').toLowerCase()
    let score = 0
    if (tname && name.includes(tname)) score += 10
    if (tname && tname.includes(name) && name.length >= 2) score += 5
    for (const bg of bigrams) if (hay.includes(bg)) score += 2
    for (const kw of keywords) if (name.includes(kw) && hay.includes(kw)) score += 4
    return { t, score }
  }).sort((x, y) => y.score - x.score)

  if (scored.length > 0 && scored[0].score > 0 && (!scored[1] || scored[1].score < scored[0].score)) {
    return { ref: `${node.kind}-${scored[0].t.key}`, matchedBy: 'name-unique' }
  }
  return {
    ref: null,
    reason: `无法唯一确定 templateRef(候选 ${pool.length} 个,top 得分 ${scored[0]?.score ?? 0}/${scored[1]?.score ?? 0})`,
    candidates: pool.slice(0, 12).map(t => ({ ref: `${node.kind}-${t.key}`, unit: t.unit, name: t.name })),
  }
}

const briefParams = arr => JSON.stringify([...(arr ?? [])].map(p => ({
  nodeId: p.nodeId,
  value: p.value,
  ...(p.min != null ? { min: p.min } : {}),
  ...(p.max != null ? { max: p.max } : {}),
  ...(p.stepLimit != null ? { stepLimit: p.stepLimit } : {}),
})).sort((a, b) => String(a.nodeId).localeCompare(String(b.nodeId))))

// ============================================================================
// 1. aw_onboarding_provision —— 产线供给组合
// ============================================================================
async function runProvision(rawArgs, rt) {
  const a = rawArgs ?? {}
  const onExisting = a.onExisting ?? 'reuse'
  const lineIdArg = String(a.lineId ?? '').trim()
  const nodesIn = Array.isArray(a.nodes) ? a.nodes : []

  if (lineIdArg === PROTECTED_LINE_ID) return fail('红线:ln-d7e0a2a2 是受保护演示产线,禁止供给工具修改或复用')
  if (!lineIdArg && !String(a.lineName ?? '').trim()) return fail('未传 lineId 时必须提供 lineName 用于新建产线')
  if (a.startLine === true && !String(a.recipeName ?? '').trim() && !String(a.recipeId ?? '').trim()) {
    return fail('startLine=true 需要有效配方:请提供 recipeName(本工具创建/复用配方)或 recipeId;开跑接口缺有效 recipeId 必 404')
  }
  const seenNodeKeys = new Set()
  for (const nd of nodesIn) {
    const nm = String(nd?.name ?? '').trim()
    if (!nm) return fail('nodes 中存在缺少 name 的节点项')
    if (nd.kind !== 'daq' && nd.kind !== 'dcw') return fail(`节点「${nm}」kind 必须是 daq 或 dcw`)
    if (!String(nd.driver ?? '').trim()) return fail(`节点「${nm}」必须显式传 driver(平台拒绝绑线节点缺省回落 mock)`)
    const key = `${nd.kind}:${nm}`
    if (seenNodeKeys.has(key)) return fail(`nodes 中重复的 ${nd.kind} 节点名「${nm}」`)
    seenNodeKeys.add(key)
  }

  const bag = { lineId: '', dcw: {}, daq: {}, productId: null, recipeId: null }
  const createdOnly = { lineId: null, dcw: {}, daq: {}, productId: null, recipeId: null }
  const failAt = (stage, r, extra = {}) => failJson({
    ok: false,
    stage,
    status: r?.status ?? 0,
    message: r?.message ?? extra.message ?? extra.hint ?? `${stage} 失败`,
    lineId: bag.lineId || lineIdArg || null,
    createdSoFar: createdOnly,
    resolvedSoFar: { dcw: bag.dcw, daq: bag.daq, productId: bag.productId, recipeId: bag.recipeId },
    ...extra,
  })

  // a) 产线:仅显式 lineId 复用既有线;否则按 lineName 新建(不按名字误复用他人同名线)
  let line
  let lineReused
  if (lineIdArg) {
    const r = await callApi(rt, 'GET', `/api/workshop/dcw/lines/${enc(lineIdArg)}`, { timeoutMs: 20000 })
    line = r.data?.line ?? null
    if (!r.ok || !line?.id) return failAt('line-get', r, { requestedLineId: lineIdArg })
    if (line.id === PROTECTED_LINE_ID) return fail('红线:受保护演示产线禁止复用修改')
    lineReused = true
    bag.lineId = line.id
    if (a.simulated !== undefined && line.simulated !== (a.simulated === true)) {
      const wantSim = a.simulated === true
      const pr = await callApi(rt, 'PATCH', `/api/workshop/dcw/lines/${enc(line.id)}`, { body: { simulated: wantSim }, timeoutMs: 20000 })
      if (!pr.ok || pr.data?.line?.simulated !== wantSim) return failAt('line-simulated-align', pr, { wantSim })
      line = pr.data?.line ?? { ...line, simulated: wantSim }
    }
  }
  else {
    const body = cleanObj({
      name: String(a.lineName).trim(),
      simulated: a.simulated !== false,
      color: a.color,
      description: a.description,
    })
    const r = await callApi(rt, 'POST', '/api/workshop/dcw/lines', { body, timeoutMs: 30000 })
    line = r.data?.line ?? null
    if (!r.ok || !line?.id) return failAt('line-create', r)
    lineReused = false
    bag.lineId = line.id
    createdOnly.lineId = line.id
  }
  const lineId = bag.lineId

  // b) 快照 + 跨线写点冲突预检
  const aggR = await callApi(rt, 'GET', '/api/workshop/dcw', { timeoutMs: 30000 })
  if (!aggR.ok) return failAt('dcw-snapshot', aggR)
  const daqR = await callApi(rt, 'GET', '/api/workshop/daq', { timeoutMs: 30000 })
  if (!daqR.ok) return failAt('daq-snapshot', daqR)
  const dcwPool = Array.isArray(aggR.data?.nodes) ? [...aggR.data.nodes] : []
  const daqPool = Array.isArray(daqR.data?.nodes) ? [...daqR.data.nodes] : []
  const dcwTemplates = Array.isArray(aggR.data?.templates) ? aggR.data.templates : []
  const daqTemplates = Array.isArray(daqR.data?.templates) ? daqR.data.templates : []

  if (a.allowSharedSignals !== true) {
    const fpIndex = new Map()
    for (const x of dcwPool.filter(x => x.lineId !== lineId)) {
      const fp = writeFingerprint(x)
      if (fp) fpIndex.set(fp, x)
    }
    const collisions = []
    for (const nd of nodesIn.filter(x => x.kind === 'dcw')) {
      const fp = writeFingerprint(nd)
      const hit = fp ? fpIndex.get(fp) : null
      if (hit) collisions.push(`${nd.name} ↔ ${hit.name}(线 ${hit.lineId})@ ${fp}`)
    }
    if (collisions.length > 0) {
      return failAt('cross-line-write-precheck', { status: 409, message: `跨线写点冲突(${collisions.length}):${collisions.join('; ')}。改选不冲突信号,或确认共用物理点后显式传 allowSharedSignals:true 豁免` }, { collisions })
    }
  }

  // 节点逐个复用/新建
  const reusedNodes = []
  const createdNodes = []
  const skippedNodes = []
  for (const nd of nodesIn) {
    const pool = nd.kind === 'daq' ? daqPool : dcwPool
    const nodeMap = nd.kind === 'daq' ? bag.daq : bag.dcw
    const createdMap = nd.kind === 'daq' ? createdOnly.daq : createdOnly.dcw
    const found = pool.find(x => x.lineId === lineId && x.name === nd.name)
    const driverConfig = normalizeDriverConfig(nd.driver, nd.driverConfig)
    const tpl = resolveTemplateRef(nd, nd.kind === 'daq' ? daqTemplates : dcwTemplates)
    if (!tpl.ref) {
      return failAt('template-resolve', { status: 400, message: `节点「${nd.name}」${tpl.reason};请为该节点显式传 templateRef` }, { candidates: tpl.candidates ?? [] })
    }
    const templateRef = tpl.ref

    if (found) {
      nodeMap[nd.name] = found.id
      if (onExisting === 'error') return failAt('node-exists', { status: 409, message: `${nd.kind} 节点「${nd.name}」在本线已存在(${found.id}),onExisting=error` })
      if (onExisting === 'skip') {
        skippedNodes.push(nd.name)
        continue
      }
      const patch = {}
      if (nd.min !== undefined && found.min !== nd.min) patch.min = nd.min
      if (nd.max !== undefined && found.max !== nd.max) patch.max = nd.max
      if (nd.unit !== undefined && found.unit !== nd.unit) patch.unit = nd.unit
      if (nd.decimals !== undefined && found.decimals !== nd.decimals) patch.decimals = nd.decimals
      if (nd.semantics !== undefined && found.semantics !== nd.semantics) patch.semantics = nd.semantics
      if (nd.kind === 'dcw') {
        if (nd.stepLimit !== undefined && found.stepLimit !== nd.stepLimit) patch.stepLimit = nd.stepLimit
        if (nd.holdIntervalMs !== undefined && found.holdIntervalMs !== nd.holdIntervalMs) patch.holdIntervalMs = nd.holdIntervalMs
      }
      else {
        if (nd.normalValues !== undefined && JSON.stringify(found.normalValues) !== JSON.stringify(nd.normalValues)) patch.normalValues = nd.normalValues
        if (nd.warnLow !== undefined && found.warnLow !== nd.warnLow) patch.warnLow = nd.warnLow
        if (nd.warnHigh !== undefined && found.warnHigh !== nd.warnHigh) patch.warnHigh = nd.warnHigh
        if (nd.intervalMs !== undefined && found.intervalMs !== nd.intervalMs) patch.intervalMs = nd.intervalMs
        if (nd.metricRules !== undefined) patch.metricRules = nd.metricRules
      }
      if (nd.driverConfig !== undefined) patch.driverConfig = driverConfig
      const patchKeys = Object.keys(patch)
      if (patchKeys.length > 0) {
        const pr = await callApi(rt, 'PATCH', `/api/workshop/${nd.kind}/${enc(found.id)}`, { body: patch, timeoutMs: 30000 })
        if (!pr.ok) return failAt('node-align', pr, { failedNode: nd.name, kind: nd.kind, nodeId: found.id, patchKeys })
        Object.assign(found, pr.data?.node ?? patch)
      }
      reusedNodes.push(nd.name)
      continue
    }

    const body = nd.kind === 'daq'
      ? cleanObj({
          name: nd.name, lineId, driver: nd.driver, driverConfig, templateRef,
          unit: nd.unit, decimals: nd.decimals ?? 1, min: nd.min, max: nd.max,
          normalValues: nd.normalValues, warnLow: nd.warnLow, warnHigh: nd.warnHigh, intervalMs: nd.intervalMs,
          metricRules: nd.metricRules, semantics: nd.semantics, transform: nd.transform,
        })
      : cleanObj({
          name: nd.name, lineId, driver: nd.driver, driverConfig, templateRef,
          unit: nd.unit, decimals: nd.decimals ?? 1, min: nd.min, max: nd.max,
          stepLimit: nd.stepLimit, holdIntervalMs: nd.holdIntervalMs ?? 120000,
          holdObserve: nd.holdObserve, transform: nd.transform, semantics: nd.semantics,
        })
    const j = await callApi(rt, 'POST', nd.kind === 'daq' ? '/api/workshop/daq' : '/api/workshop/dcw', { body, timeoutMs: 30000 })
    const id = j.data?.node?.id ?? j.data?.id ?? j.data?.daqNode?.id ?? j.data?.nodes?.[0]?.id
    if (!j.ok || !id) return failAt('node-create', j, { failedNode: nd.name, kind: nd.kind, hint: j.ok ? '平台返回成功但未带节点 id' : undefined })
    nodeMap[nd.name] = id
    createdMap[nd.name] = id
    createdNodes.push(nd.name)
    pool.push(j.data?.node ?? { id, name: nd.name, lineId, ...body })
  }

  // c) 产品 / 配方(配方参数 nodeId 必须是本线 DCW 控制节点 id)
  let productReused = false
  let recipeReused = false
  const products = Array.isArray(aggR.data?.products) ? [...aggR.data.products] : []
  const recipesList = Array.isArray(aggR.data?.recipes) ? [...aggR.data.recipes] : []
  const wantProduct = Boolean(a.productId || a.productName || String(a.recipeName ?? '').trim())

  if (a.productId) {
    const p = products.find(x => x.id === a.productId)
    if (p && p.lineId && p.lineId !== lineId) {
      return failAt('product-line-mismatch', { status: 400, message: `指定产品 ${a.productId} 属于产线 ${p.lineId},不属于目标线 ${lineId}` })
    }
    bag.productId = a.productId
  }
  else if (wantProduct) {
    const pName = String(a.productName ?? '').trim() || `${line?.name ?? a.lineName}·默认产品`
    const pFound = products.find(x => x.lineId === lineId && x.name === pName)
    if (pFound) {
      if (onExisting === 'error') return failAt('product-exists', { status: 409, message: `产品「${pName}」在本线已存在(${pFound.id}),onExisting=error` })
      bag.productId = pFound.id
      productReused = true
    }
    else {
      const pr = await callApi(rt, 'POST', '/api/workshop/dcw/products', { body: { name: pName, lineId }, timeoutMs: 30000 })
      const pid = pr.data?.product?.id ?? pr.data?.id
      if (!pr.ok || !pid) return failAt('product-create', pr)
      bag.productId = pid
      createdOnly.productId = pid
      products.push(pr.data?.product ?? { id: pid, name: pName, lineId })
    }
  }

  let recipeParamCount = 0
  if (String(a.recipeName ?? '').trim()) {
    const rName = String(a.recipeName).trim()
    const params = []
    for (const p of Array.isArray(a.recipeParams) ? a.recipeParams : []) {
      const refName = p.nodeName ?? p.node
      let nid = refName ? bag.dcw[refName] : undefined
      if (!nid) nid = p.nodeId || p.node || ''
      const targetNode = dcwPool.find(x => x.id === nid)
      if (!targetNode || targetNode.lineId !== lineId) {
        return failAt('recipe-param-resolve', {
          status: 400,
          message: `配方参数引用未解析为本线 DCW 控制节点:「${refName ?? p.nodeId}」。recipe.params[].nodeId 必须是本线 DCW 写控节点 id(dw-...),不能是参数映射 id(pp-...)或 DAQ id`,
        })
      }
      const value = Number(p.value)
      if (!Number.isFinite(value)) return failAt('recipe-param-value', { status: 400, message: `节点「${targetNode.name}」配方参数 value 非有限数值` })
      params.push(cleanObj({ nodeId: nid, value, min: p.min, max: p.max, stepLimit: p.stepLimit }))
    }
    recipeParamCount = params.length

    let daqWindows
    if (Array.isArray(a.daqWindows)) {
      daqWindows = []
      for (const w of a.daqWindows) {
        const wid = w.daqName ? bag.daq[w.daqName] : w.nodeId
        if (!wid) return failAt('daq-window-resolve', { status: 400, message: `daqWindows 引用的数采节点无法解析:${w.daqName ?? '(未给 nodeId/daqName)'}` })
        daqWindows.push(cleanObj({ nodeId: wid, min: w.min, max: w.max }))
      }
    }

    const existingR = recipesList.find(r => r.name === rName && (r.lineId ?? lineId) === lineId)
    if (existingR) {
      if (onExisting === 'error') return failAt('recipe-exists', { status: 409, message: `配方「${rName}」在本线已存在(${existingR.id}),onExisting=error` })
      bag.recipeId = existingR.id
      recipeReused = true
      if (!bag.productId) bag.productId = existingR.productId
      const patch = {}
      if (a.recipeParams !== undefined && briefParams(existingR.params ?? []) !== briefParams(params)) patch.params = params
      if (daqWindows !== undefined && JSON.stringify(existingR.daqWindows ?? []) !== JSON.stringify(daqWindows)) patch.daqWindows = daqWindows
      if (Object.keys(patch).length > 0) {
        const pr = await callApi(rt, 'PATCH', `/api/workshop/dcw/recipes/${enc(existingR.id)}`, { body: patch, timeoutMs: 60000 })
        if (!pr.ok) return failAt('recipe-align', pr, { recipeId: existingR.id })
      }
    }
    else {
      if (!bag.productId) return failAt('recipe-product-missing', { status: 400, message: '创建配方必须归属产品,但 productId 为空' })
      const body = cleanObj({
        name: rName,
        productId: bag.productId,
        params,
        lineId,
        description: a.recipeDescription,
        opIntervalMs: a.opIntervalMs,
        ...(daqWindows !== undefined ? { daqWindows } : {}),
      })
      const j = await callApi(rt, 'POST', '/api/workshop/dcw/recipes', { body, timeoutMs: 60000 })
      const rid = j.data?.recipe?.id ?? j.data?.id
      if (!j.ok || !rid) return failAt('recipe-create', j)
      bag.recipeId = rid
      createdOnly.recipeId = rid
      recipesList.push(j.data?.recipe ?? { id: rid, name: rName, productId: bag.productId, lineId, params })
    }
  }
  if (!bag.recipeId && a.recipeId) bag.recipeId = a.recipeId

  // 自动生成的参数映射 id 汇总(GET /dcw 的 listParamViews 会幂等补齐映射)
  let paramRows = Array.isArray(aggR.data?.params) ? aggR.data.params : []
  const freshAgg = await callApi(rt, 'GET', '/api/workshop/dcw', { timeoutMs: 30000 })
  if (freshAgg.ok && Array.isArray(freshAgg.data?.params)) paramRows = freshAgg.data.params
  const dcwIdToName = new Map(Object.entries(bag.dcw).map(([nm, id]) => [id, nm]))
  const paramIds = {}
  for (const row of paramRows) {
    const nm = dcwIdToName.get(row.nodeId)
    if (nm) paramIds[nm] = row.id
  }

  // d) 采集总控与可选开跑
  let controllerStarted = false
  if (a.startDaqController !== false) {
    const r = await callApi(rt, 'POST', '/api/workshop/daq/controller', { body: { action: 'start' }, timeoutMs: 30000 })
    controllerStarted = r.ok && r.data?.controller?.running === true
    if (!controllerStarted) {
      const msg = r.ok
        ? `采集总控启动返回 running=${r.data?.controller?.running ?? '未知'}(可能存在基础设施降级/启动屏障)`
        : (r.message ?? '采集总控启动请求失败')
      return failAt('daq-controller-start', { status: r.status, message: msg })
    }
  }

  let lineStarted = false
  let lineStartAlreadyActive = false
  let runId = null
  if (a.startLine === true) {
    if (!bag.recipeId) return failAt('line-start-precheck', { status: 400, message: 'startLine=true 但未解析到 recipeId' })
    const r = await callApi(rt, 'POST', `/api/workshop/dcw/lines/${enc(lineId)}/start`, { body: { recipeId: bag.recipeId }, timeoutMs: 120000 })
    const msg = String(r.message ?? r.data?.message ?? '')
    lineStartAlreadyActive = r.status === 409 && (/已在运行|CONFLICT/i.test(msg) || r.data?.code === 'CONFLICT')
    if (!r.ok && !lineStartAlreadyActive) return failAt('line-start', r)
    lineStarted = true
    runId = r.data?.run?.id ?? null
    if (lineStartAlreadyActive && !runId) {
      const lr = await callApi(rt, 'GET', `/api/workshop/dcw/lines/${enc(lineId)}`, { timeoutMs: 20000 })
      runId = lr.data?.state?.runId ?? null
    }
  }

  return ok({
    lineId,
    lineReused,
    dcw: bag.dcw,
    daq: bag.daq,
    paramIds,
    productId: bag.productId,
    recipeId: bag.recipeId,
    controllerStarted,
    lineStarted,
    runId,
    lineStartAlreadyActive,
    reused: lineReused,
    reusedNodes,
    skippedNodes,
    createdNodes,
    productReused,
    recipeReused,
    recipeParamCount,
  })
}

// ============================================================================
// 2. aw_channel_forge —— 频道锻造组合
// ============================================================================
function buildContextBlock(scene, promptVariables) {
  const lines = []
  for (const objVal of [scene, promptVariables]) {
    if (!objVal || typeof objVal !== 'object' || Array.isArray(objVal)) continue
    for (const [k, v] of Object.entries(objVal)) {
      if (v !== undefined && v !== null && String(v).trim()) lines.push(`- ${k}: ${String(v).slice(0, 300)}`)
    }
  }
  return lines.length > 0
    ? `${CONTEXT_MARKER}\n${lines.join('\n')}\n\n> 以上上下文由工况文档/接入配置生成；写入仍受节点授权、量程/步长/60s 与 HITL 治理。`
    : ''
}

async function runForge(rawArgs, rt) {
  const a = rawArgs ?? {}
  const scenario = a.scenario ?? 'optimize'
  const lineId = String(a.lineId ?? '').trim() || null
  if (lineId === PROTECTED_LINE_ID) return fail('红线:ln-d7e0a2a2 是受保护演示产线,禁止作为锻造目标产线')
  if (a.grantLineMode && !lineId) return fail('grantLineMode 需要同时提供 lineId')
  if (!a.channelId && !String(a.name ?? '').trim()) return fail('新建频道必须提供 name(或显式传 channelId 复用既有频道)')

  const state = {
    channelId: a.channelId ? String(a.channelId) : '',
    channelReused: Boolean(a.channelId),
    leadAgentId: null,
    memberIds: [],
    bound: [],
    bindingsReused: 0,
    seedTaskId: null,
    seedTaskReused: false,
  }
  const failAt = (stage, r, extra = {}) => failJson({
    ok: false,
    stage,
    status: r?.status ?? 0,
    message: r?.message ?? `${stage} 失败`,
    channelId: state.channelId || null,
    createdSoFar: {
      channelId: state.channelId || null,
      bindingIds: state.bound.map(x => x.bindingId).filter(Boolean),
      seedTaskId: state.seedTaskId,
    },
    partial: {
      leadAgentId: state.leadAgentId,
      memberIds: state.memberIds,
      boundCount: state.bound.length,
      bindingsReused: state.bindingsReused,
    },
    ...extra,
  })

  const desiredMode = a.channelMode ?? (lineId ? 'production_line_integrated' : 'generic')
  const controlPolicy = a.controlPolicy ?? DEFAULT_POLICY[scenario] ?? 'hitl_governed'
  const contextBlock = buildContextBlock(a.scene, a.promptVariables)
  const extraPrompt = [String(a.scenarioPrompt ?? '').trim(), contextBlock].filter(Boolean).join('\n\n')

  // 1) 实例化新频道(否则仅显式 channelId 复用)
  if (!state.channelId) {
    const templateId = String(a.templateId ?? '').trim() || DEFAULT_TEMPLATE[scenario] || DEFAULT_TEMPLATE.optimize
    const body = cleanObj({
      name: a.name ? String(a.name).trim() : undefined,
      channelMode: desiredMode,
      bindLineId: lineId ?? undefined,
      ...(extraPrompt ? { scenarioPrompt: extraPrompt } : {}),
      controlPolicy,
      scene: a.scene,
      promptVariables: a.promptVariables,
    })
    const r = await callApi(rt, 'POST', `/api/workshop/channel-templates/${enc(templateId)}/instantiate`, { body, timeoutMs: 120000 })
    if (!r.ok || !r.data?.channelId) return failAt('channel-instantiate', r)
    state.channelId = r.data.channelId
    state.leadAgentId = r.data.leadAgentId ?? null
  }

  const chIdEnc = enc(state.channelId)
  const chGet = await callApi(rt, 'GET', `/api/workshop/channels/${chIdEnc}`, { timeoutMs: 30000 })
  if (!chGet.ok) return failAt('channel-get', chGet)
  const ch = chGet.data?.channel ?? chGet.data ?? {}
  let currentLineId = ch.lineId ?? null

  // 2) 模式/prompt 对齐与绑线(仅需要时变更,避免触发不必要的成员运行时重装)
  {
    const patch = {}
    if (ch.channelMode !== desiredMode) patch.channelMode = desiredMode
    const curPrompt = String(ch.scenarioPrompt ?? '')
    let nextPrompt = curPrompt
    if (extraPrompt) {
      if (!state.channelReused) {
        // 新建频道 instantiate 已写入 extraPrompt;若平台未写入则补写
        if (!curPrompt.includes(extraPrompt.slice(0, 40))) nextPrompt = `${curPrompt ? curPrompt + '\n\n' : ''}${extraPrompt}`
      }
      else {
        const partsToAdd = []
        const extraOnly = String(a.scenarioPrompt ?? '').trim()
        if (extraOnly && !curPrompt.includes(extraOnly)) partsToAdd.push(extraOnly)
        if (contextBlock && !curPrompt.includes(CONTEXT_MARKER)) partsToAdd.push(contextBlock)
        if (partsToAdd.length > 0) nextPrompt = `${curPrompt}${curPrompt ? '\n\n' : ''}${partsToAdd.join('\n\n')}`
      }
    }
    if (nextPrompt !== curPrompt && nextPrompt) patch.scenarioPrompt = nextPrompt
    if (Object.keys(patch).length > 0) {
      const pr = await callApi(rt, 'PATCH', `/api/workshop/channels/${chIdEnc}`, { body: patch, timeoutMs: 60000 })
      if (!pr.ok) return failAt('channel-patch', pr)
    }
  }

  if (lineId && currentLineId !== lineId) {
    const lr = await callApi(rt, 'PUT', `/api/workshop/channels/${chIdEnc}/line`, { body: { lineId }, timeoutMs: 60000 })
    if (!lr.ok) return failAt('channel-line-bind', lr)
    currentLineId = lr.data?.lineId ?? lineId
  }

  // 懒加载平台目录快照(避免重复拉全量)
  let dcwSnapCache = null
  let daqSnapCache = null
  let recipesCache = null
  const getDcwSnap = async () => {
    if (!dcwSnapCache) dcwSnapCache = await callApi(rt, 'GET', '/api/workshop/dcw', { timeoutMs: 30000 })
    return dcwSnapCache
  }
  const getDaqSnap = async () => {
    if (!daqSnapCache) daqSnapCache = await callApi(rt, 'GET', '/api/workshop/daq', { timeoutMs: 30000 })
    return daqSnapCache
  }
  const getRecipes = async () => {
    if (!recipesCache) recipesCache = await callApi(rt, 'GET', '/api/workshop/dcw/recipes', { timeoutMs: 30000 })
    return recipesCache
  }

  // 解析 recipeId(供产品绑定与 $RECIPE)
  let resolvedRecipeId = String(a.recipeId ?? a.provision?.recipeId ?? '').trim()
  if (!resolvedRecipeId && a.recipeName) {
    const rr = await getRecipes()
    if (!rr.ok) return failAt('recipes-list', rr)
    const list = Array.isArray(rr.data?.recipes) ? rr.data.recipes : []
    const hit = list.find(r => r.name === a.recipeName && (!lineId || r.lineId === lineId)) ?? list.find(r => r.name === a.recipeName)
    if (hit) resolvedRecipeId = hit.id
  }

  // 3) 产品绑定(read-merge-PUT,带 expectedRevision)
  const wantProducts = new Set()
  for (const pid of Array.isArray(a.productIds) ? a.productIds : []) {
    const sPid = String(pid ?? '').trim()
    if (sPid) wantProducts.add(sPid)
  }
  if (a.productId && String(a.productId).trim()) wantProducts.add(String(a.productId).trim())
  if (a.provision?.productId) wantProducts.add(String(a.provision.productId).trim())

  if (desiredMode === 'production_line_integrated' || wantProducts.size > 0 || resolvedRecipeId) {
    if (resolvedRecipeId && (desiredMode === 'production_line_integrated' || wantProducts.size === 0 || a.productIds || a.productId)) {
      const rr = await getRecipes()
      if (rr.ok) {
        const rec = (rr.data?.recipes ?? []).find(r => r.id === resolvedRecipeId)
        if (rec?.productId && (desiredMode === 'production_line_integrated' || wantProducts.size === 0)) wantProducts.add(String(rec.productId))
      }
    }
    if (wantProducts.size === 0 && lineId) {
      const ds = await getDcwSnap()
      if (ds.ok) {
        for (const p of (ds.data?.products ?? [])) if (p.lineId === lineId && p.id) wantProducts.add(String(p.id))
      }
    }
  }

  let productBindingResult = null
  if (wantProducts.size > 0) {
    const cur = await callApi(rt, 'GET', `/api/workshop/channels/${chIdEnc}/products`, { timeoutMs: 30000 })
    if (!cur.ok) return failAt('channel-products-get', cur)
    const existing = Array.isArray(cur.data?.productIds) ? cur.data.productIds.map(String) : []
    let revision = Number(cur.data?.revision ?? 0)
    const merged = [...new Set([...existing, ...wantProducts])]
    if (merged.length !== existing.length || merged.some(x => !existing.includes(x))) {
      let put = await callApi(rt, 'PUT', `/api/workshop/channels/${chIdEnc}/products`, {
        body: { expectedRevision: revision, productIds: merged },
        timeoutMs: 30000,
      })
      if (!put.ok && put.status === 409) {
        const again = await callApi(rt, 'GET', `/api/workshop/channels/${chIdEnc}/products`, { timeoutMs: 30000 })
        if (again.ok) {
          const ex2 = Array.isArray(again.data?.productIds) ? again.data.productIds.map(String) : []
          revision = Number(again.data?.revision ?? 0)
          const merged2 = [...new Set([...ex2, ...wantProducts])]
          put = await callApi(rt, 'PUT', `/api/workshop/channels/${chIdEnc}/products`, {
            body: { expectedRevision: revision, productIds: merged2 },
            timeoutMs: 30000,
          })
        }
      }
      if (!put.ok) return failAt('channel-products-put', put)
      productBindingResult = { productIds: put.data?.productIds ?? merged, changed: true }
    }
    else {
      productBindingResult = { productIds: existing, changed: false }
    }
  }

  // 4) 插件开关:合并保留未提及插件开关
  let pluginsApplied = null
  if (Array.isArray(a.plugins)) {
    const cur = await callApi(rt, 'GET', `/api/workshop/channels/${chIdEnc}/plugins`, { timeoutMs: 30000 })
    if (!cur.ok) return failAt('channel-plugins-get', cur)
    const currentList = Array.isArray(cur.data?.plugins) ? cur.data.plugins : []
    const stateMap = new Map(currentList.map(p => [p.name, p.enabled !== false]))
    for (const item of a.plugins) {
      if (typeof item === 'string') {
        if (item.trim()) stateMap.set(item.trim(), true)
      }
      else if (item && typeof item.name === 'string' && item.name.trim()) {
        stateMap.set(item.name.trim(), item.enabled !== false)
      }
    }
    const names = [...new Set([...currentList.map(p => p.name), ...stateMap.keys()])]
    const plugins = names.map(name => ({ name, enabled: stateMap.get(name) !== false }))
    const curSimple = JSON.stringify(currentList.map(p => ({ name: p.name, enabled: p.enabled !== false })))
    const nextSimple = JSON.stringify(plugins)
    let updated = false
    if (curSimple !== nextSimple && plugins.length > 0) {
      const pr = await callApi(rt, 'PUT', `/api/workshop/channels/${chIdEnc}/plugins`, { body: { plugins }, timeoutMs: 30000 })
      if (!pr.ok) return failAt('channel-plugins-put', pr)
      updated = true
    }
    pluginsApplied = { updated, enabled: plugins.filter(p => p.enabled).map(p => p.name), count: plugins.length }
  }

  // 5) 成员解析与绑定矩阵
  const bindingsIn = Array.isArray(a.bindings) ? a.bindings : []
  if (bindingsIn.length > 0) {
    const agR = await callApi(rt, 'GET', `/api/workshop/channels/${chIdEnc}/agents`, { timeoutMs: 30000 })
    if (!agR.ok) return failAt('channel-agents', agR)
    const agents = Array.isArray(agR.data) ? agR.data : (Array.isArray(agR.data?.agents) ? agR.data.agents : [])
    const baseAgents = agents.filter(x => !x.cloneOfAgentId && !x.sessionId && x.prefabBindingFrozen !== true)
    const pool = baseAgents.length > 0 ? baseAgents : agents
    const lead = pool.find(x => x.role === 'lead')
    const workers = pool.filter(x => x.role === 'worker')
    state.leadAgentId = lead?.id ?? state.leadAgentId
    state.memberIds = pool.map(x => x.id)

    const resolveMember = (b) => {
      if (b.agentId) {
        const hit = agents.find(x => x.id === b.agentId) ?? pool.find(x => x.templateId === b.agentId)
        return hit?.id ?? String(b.agentId)
      }
      if (b.agentName) {
        const hit = pool.find(x => x.name === b.agentName)
        return hit?.id ?? null
      }
      const role = String(b.memberRole ?? 'lead')
      if (role === 'lead') return lead?.id ?? null
      if (role === 'worker') return workers[0]?.id ?? null
      const wm = /^worker:(\d+)$/i.exec(role)
      if (wm) return workers[Number(wm[1])]?.id ?? null
      const byName = pool.find(x => x.name === role)
      if (byName) return byName.id
      const byId = agents.find(x => x.id === role || x.templateId === role)
      return byId?.id ?? null
    }

    const resolveTargetRef = async (b) => {
      let kind = b.kind ?? b.nodeKind
      const rawTarget = b.target ?? b.nodeId ?? ''
      const target = String(rawTarget).trim()

      if (kind === 'line-recipe' && (!target || target === '$LINE')) {
        return { nodeId: lineId, kind: 'line-recipe' }
      }
      if (target === '$RECIPE') {
        if (!resolvedRecipeId) {
          const rr = await getRecipes()
          if (rr.ok && lineId) {
            const onLine = (rr.data?.recipes ?? []).filter(r => r.lineId === lineId && !String(r.name ?? '').startsWith('MES取数授权配方'))
            if (onLine.length === 1) resolvedRecipeId = onLine[0].id
          }
        }
        return { nodeId: resolvedRecipeId, kind: kind ?? 'recipe', error: resolvedRecipeId ? null : '无法解析 $RECIPE:请传 recipeId、provision.recipeId、recipeName 或确保本线唯一配方' }
      }
      if (target.startsWith('$DAQ:')) {
        const nm = target.slice(5).trim()
        let nid = a.provision?.daq?.[nm]
        if (!nid) {
          const dq = await getDaqSnap()
          const nodes = dq.ok && Array.isArray(dq.data?.nodes) ? dq.data.nodes : []
          const byLine = nodes.find(x => (x.name === nm || x.id === nm) && (!lineId || x.lineId === lineId))
          const byAny = byLine ?? nodes.find(x => x.name === nm || x.id === nm)
          nid = byAny?.id
        }
        return { nodeId: nid, kind: kind ?? 'daq', error: nid ? null : `无法解析 DAQ 引用 ${target}` }
      }
      if (target.startsWith('$DCW:')) {
        const nm = target.slice(5).trim()
        let nid = a.provision?.dcw?.[nm]
        if (!nid) {
          const ds = await getDcwSnap()
          const nodes = ds.ok && Array.isArray(ds.data?.nodes) ? ds.data.nodes : []
          const byLine = nodes.find(x => (x.name === nm || x.id === nm) && (!lineId || x.lineId === lineId))
          const byAny = byLine ?? nodes.find(x => x.name === nm || x.id === nm)
          nid = byAny?.id
        }
        return { nodeId: nid, kind: kind ?? 'dcw', error: nid ? null : `无法解析 DCW 引用 ${target}` }
      }
      if (target.startsWith('$PARAM:')) {
        // bindings 不支持 kind='param':参数引用解析到该工艺参数映射的执行 DCW 节点 nodeId(kind='dcw')
        const key = target.slice(7).trim()
        const ds = await getDcwSnap()
        const params = ds.ok && Array.isArray(ds.data?.params) ? ds.data.params : []
        const match = params.find(p => (p.key === key || p.name === key || p.id === key) && (!lineId || p.lineId === lineId))
          ?? params.find(p => p.key === key || p.name === key || p.id === key)
        const nid = match?.nodeId
        return { nodeId: nid, kind: 'dcw', error: nid ? null : `无法解析 $PARAM 引用 ${target}(未找到对应参数映射)` }
      }

      // 直给 id 或按名称在目标线解析
      if (kind === 'daq') {
        const dq = await getDaqSnap()
        const nodes = dq.ok && Array.isArray(dq.data?.nodes) ? dq.data.nodes : []
        const byId = nodes.find(x => x.id === target)
        const byName = nodes.find(x => x.name === target && (!lineId || x.lineId === lineId))
        return { nodeId: byId?.id ?? byName?.id ?? (target || null), kind }
      }
      if (kind === 'recipe') {
        const rr = await getRecipes()
        const list = rr.ok && Array.isArray(rr.data?.recipes) ? rr.data.recipes : []
        const byId = list.find(x => x.id === target)
        const byName = list.find(x => x.name === target && (!lineId || x.lineId === lineId))
        return { nodeId: byId?.id ?? byName?.id ?? (target || null), kind }
      }
      if (kind === 'line-recipe') {
        return { nodeId: target || lineId, kind: 'line-recipe' }
      }
      if (!kind && target) {
        const ds = await getDcwSnap()
        const dcwNodes = ds.ok && Array.isArray(ds.data?.nodes) ? ds.data.nodes : []
        if (dcwNodes.some(x => x.id === target && (!lineId || x.lineId === lineId))) kind = 'dcw'
      }
      return { nodeId: target || null, kind: kind ?? 'dcw' }
    }

    const bindingsCache = new Map()
    const getBindingsFor = async (agentId) => {
      if (!bindingsCache.has(agentId)) {
        const r = await callApi(rt, 'GET', '/api/workshop/agent-tools/bindings', { query: { agentId }, timeoutMs: 30000 })
        if (r.ok) {
          bindingsCache.set(agentId, { ok: true, rows: Array.isArray(r.data?.bindings) ? r.data.bindings : [] })
        }
        else {
          return { ok: false, raw: r, rows: [] }
        }
      }
      return bindingsCache.get(agentId)
    }

    for (let idx = 0; idx < bindingsIn.length; idx++) {
      const b = bindingsIn[idx] ?? {}
      const agentId = resolveMember(b)
      const resolved = await resolveTargetRef(b)
      const nodeId = resolved.nodeId
      const kind = resolved.kind
      if (resolved.error || !agentId || !nodeId || !kind) {
        return failAt('binding-resolve', {
          status: 400,
          message: resolved.error ?? `第 ${idx + 1} 条绑定无法解析成员或目标:agentId=${agentId} target=${b.target ?? b.nodeId}`,
        }, { bindingIndex: idx })
      }

      const existingRes = await getBindingsFor(agentId)
      if (!existingRes.ok) return failAt('bindings-list', existingRes.raw, { agentId })
      const dup = existingRes.rows.find(x => x.nodeId === nodeId && x.kind === kind)
      if (dup) {
        state.bindingsReused++
        state.bound.push({ agentId, nodeId, kind, mode: dup.mode, bindingId: dup.id, reused: true })
        continue
      }

      const mode = scenario === 'tuning' && kind === 'recipe' ? 'manual' : (b.mode ?? 'manual')
      const j = await callApi(rt, 'POST', '/api/workshop/agent-tools/bindings', {
        body: { agentId, nodeId, kind, mode },
        timeoutMs: 30000,
      })
      if (!j.ok) return failAt('binding-create', j, { failedBinding: { agentId, nodeId, kind, mode }, bindingIndex: idx })
      const binding = j.data?.binding ?? {}
      existingRes.rows.push(binding.id ? binding : { agentId, nodeId, kind, mode, id: j.data?.id })
      state.bound.push({
        agentId,
        nodeId,
        kind,
        mode: binding.mode ?? mode,
        bindingId: binding.id ?? j.data?.id ?? null,
        ...(j.data?.modeForced ? { modeForced: j.data.modeForced } : {}),
        reused: false,
      })
    }
  }

  // 6) 可选线域授权(grantLineMode:给当前用户授权)
  let lineGrant = null
  if (a.grantLineMode && lineId) {
    const me = await callApi(rt, 'GET', '/api/workshop/users/me', { timeoutMs: 20000 })
    const meId = me.data?.id
    if (!me.ok || !meId) return failAt('grant-permission-me', me)
    const gr = await callApi(rt, 'PUT', '/api/workshop/permissions', {
      body: { userId: meId, grants: [{ lineId, mode: a.grantLineMode }] },
      timeoutMs: 30000,
    })
    if (!gr.ok) {
      return failAt('grant-permission-put', gr, {
        grantAttempted: { userId: meId, lineId, mode: a.grantLineMode },
        hint: '权限授予被平台拒绝(需 admin 或本线 manager,且非 admin 不能给自己授权);此前频道/插件/绑定已完成,可修正权限后重跑(幂等)',
      })
    }
    lineGrant = { userId: meId, lineId, mode: a.grantLineMode }
  }

  // 7) 种子任务(同标题未终态任务跳过)
  if (a.seedTask !== undefined && a.seedTask !== null && a.seedTask !== '') {
    const st = typeof a.seedTask === 'string'
      ? { title: a.seedTask, text: a.seedTask }
      : a.seedTask
    const title = String(st.title ?? '').trim()
    if (!title) return failAt('seed-task-precheck', { status: 400, message: 'seedTask.title 不能为空' })
    const textBody = String(st.text ?? st.description ?? title)
    const existing = await callApi(rt, 'GET', `/api/workshop/channels/${chIdEnc}/tasks`, { timeoutMs: 30000 })
    if (!existing.ok) return failAt('seed-task-list', existing)
    const tasks = Array.isArray(existing.data) ? existing.data : (Array.isArray(existing.data?.tasks) ? existing.data.tasks : [])
    const dup = tasks.find(t => t?.title === title && !TERMINAL_TASK_STATES.has(String(t.state ?? t.status?.state ?? '').toUpperCase()))
    if (dup) {
      state.seedTaskId = dup.id ?? dup.taskId ?? null
      state.seedTaskReused = true
    }
    else {
      const body = cleanObj({
        title,
        parts: [{ text: textBody }],
        description: st.description ? String(st.description) : undefined,
        mode: st.mode,
        budget_minutes: st.budget_minutes ?? st.budgetMinutes,
      })
      const j = await callApi(rt, 'POST', `/api/workshop/channels/${chIdEnc}/tasks`, { body, timeoutMs: 60000 })
      if (!j.ok) return failAt('seed-task-create', j)
      state.seedTaskId = j.data?.id ?? j.data?.task?.id ?? null
      if (!state.seedTaskId) return failAt('seed-task-create', j, { message: '任务创建接口成功但未返回任务 id', responsePreview: j.data ?? null })
    }
  }

  return ok({
    channelId: state.channelId,
    channelReused: state.channelReused,
    channelMode: desiredMode,
    lineId: currentLineId,
    leadAgentId: state.leadAgentId,
    memberIds: state.memberIds,
    bound: state.bound,
    bindingsReused: state.bindingsReused,
    seedTaskId: state.seedTaskId,
    seedTaskReused: state.seedTaskReused,
    productBinding: productBindingResult,
    pluginsApplied,
    lineGrant,
    policyNote: '首绑 manual 为治理缺省；投用裁决由产线负责人在界面完成',
  })
}

// ============================================================================
// 3. aw_line_verify —— 产线 V1–V6 验收组合
// ============================================================================
const PROTECTED_LINE_FOR_V6 = PROTECTED_LINE_ID

function anchorTs(point) {
  if (!point || typeof point !== 'object') return 0
  const raw = point.at ?? point.ts ?? point.time
  if (typeof raw === 'number' && Number.isFinite(raw)) return raw
  if (typeof raw === 'string') {
    const nMs = Number(raw)
    if (Number.isFinite(nMs) && nMs > 0) return nMs
    const parsed = Date.parse(raw)
    if (!Number.isNaN(parsed)) return parsed
  }
  return 0
}

function canonicalVal(v) {
  if (Array.isArray(v)) return v.map(canonicalVal)
  if (v && typeof v === 'object') {
    return Object.fromEntries(Object.keys(v).sort().map(k => [k, canonicalVal(v[k])]))
  }
  return v
}

function validateAnchors(anchors, expectedLineId) {
  if (!Array.isArray(anchors)) return { ok: false, reason: '返回缺少 anchors 数组' }
  const seen = new Set()
  for (let i = 0; i < anchors.length; i++) {
    const a = anchors[i]
    if (!a || typeof a !== 'object' || Array.isArray(a)) return { ok: false, reason: `anchors[${i}] 非对象` }
    if (typeof a.id !== 'string' || !a.id) return { ok: false, reason: `anchors[${i}] 缺合法 id` }
    if (seen.has(a.id)) return { ok: false, reason: `anchors 存在重复 id: ${a.id}` }
    seen.add(a.id)
    if (a.lineId !== expectedLineId) return { ok: false, reason: `anchors[${i}](${a.id}) lineId=${a.lineId} 与目标线 ${expectedLineId} 不符` }
    if (typeof a.nodeId !== 'string' || !a.nodeId) return { ok: false, reason: `anchor ${a.id} 缺 nodeId` }
    if (typeof a.at !== 'string' || Number.isNaN(Date.parse(a.at))) return { ok: false, reason: `anchor ${a.id} at 非合法时间字符串` }
    if (typeof a.source !== 'string' || !a.source) return { ok: false, reason: `anchor ${a.id} 缺 source` }
    if (typeof a.actor !== 'string') return { ok: false, reason: `anchor ${a.id} actor 非字符串` }
    if (!Number.isFinite(a.newValue)) return { ok: false, reason: `anchor ${a.id} newValue 非有限数值` }
    if (a.prevValue !== null && a.prevValue !== undefined && !Number.isFinite(a.prevValue)) return { ok: false, reason: `anchor ${a.id} prevValue 非数值/null` }
  }
  return { ok: true }
}

async function readJournalSnapshot(rt, lineId, limit = 200) {
  const r = await callApi(rt, 'GET', '/api/workshop/dcw/journal', { query: { lineId, limit }, timeoutMs: 20000 })
  if (!r.ok) return { ok: false, status: r.status, error: r.message ?? `HTTP ${r.status}` }
  const data = r.data ?? {}
  const anchors = data.anchors
  const total = Number(data.total ?? (Array.isArray(anchors) ? anchors.length : NaN))
  return { ok: true, anchors, total, count: Number(data.count ?? (Array.isArray(anchors) ? anchors.length : 0)), hasMore: data.hasMore === true }
}

async function protectedBaselineOf(rt) {
  const lr = await callApi(rt, 'GET', '/api/workshop/dcw/lines', { timeoutMs: 20000 })
  if (!lr.ok) return { ok: false, exists: null, error: `GET /dcw/lines 失败: ${lr.message}` }
  const lines = Array.isArray(lr.data?.lines) ? lr.data.lines : []
  const line = lines.find(l => l.id === PROTECTED_LINE_FOR_V6)
  if (!line) return { ok: true, exists: false }
  const snap = await readJournalSnapshot(rt, PROTECTED_LINE_FOR_V6, 500)
  if (!snap.ok) return { ok: false, exists: true, error: `读取受保护线 journal 失败: ${snap.error}` }
  return { ok: true, exists: true, anchors: snap.anchors, total: snap.total, hasMore: snap.hasMore }
}

function makeCheck(id, name, verdict, detail, extra = {}) {
  return { id, name, verdict, detail, ...extra }
}

async function runVerify(rawArgs, rt) {
  const a = rawArgs ?? {}
  const lineId = String(a.lineId ?? '').trim()
  const mode = a.mode ?? 'readonly'
  if (!lineId) return fail('缺少必填参数 lineId')
  const confirmTestWrite = a.confirmTestWrite === true
  const reqTimeout = Number(a.timeoutMs)

  // 硬安全门:先读产线实时信息确认 simulated 字段
  const lineR = await callApi(rt, 'GET', `/api/workshop/dcw/lines/${enc(lineId)}`, { timeoutMs: 20000 })
  if (!lineR.ok) {
    return fail(`aw_line_verify 无法读取目标产线 ${lineId}(HTTP ${lineR.status}): ${lineR.message}`)
  }
  const line = lineR.data?.line ?? {}
  const lineStateInit = lineR.data?.state ?? null
  const lineSimulated = line.simulated === true

  // 测试写前预采集目标线 journal 基线 + 受保护演示线基线(用于 V6 零扰动与写审计捕获核验)
  const canTestWrite = lineSimulated && mode === 'test-write' && confirmTestWrite && lineId !== PROTECTED_LINE_FOR_V6
  const targetJournalBefore = canTestWrite ? await readJournalSnapshot(rt, lineId, 200) : null
  const protectedBefore = await protectedBaselineOf(rt)

  const checks = []

  // ── V1 数采活性与落库(只读;绝不自动 start 总控或开线) ──
  {
    const daqR = await callApi(rt, 'GET', '/api/workshop/daq', { timeoutMs: 30000 })
    if (!daqR.ok) {
      checks.push(makeCheck('V1', '数采活性与落库', 'fail', `GET /api/workshop/daq 失败(HTTP ${daqR.status}): ${daqR.message}`, { reason: 'daq-snapshot-unavailable' }))
    }
    else {
      const controller = daqR.data?.controller ?? {}
      const allDaq = Array.isArray(daqR.data?.nodes) ? daqR.data.nodes : []
      const lineDaq = allDaq.filter(x => (x.lineId ?? '') === lineId)
      if (lineDaq.length === 0) {
        checks.push(makeCheck('V1', '数采活性与落库', 'skipped', `本线未挂载 DAQ 数采节点(采集总控 running=${controller.running ?? '未知'})。`, {
          reason: 'no-daq-nodes-on-line',
          evidence: { controllerRunning: controller.running ?? null },
        }))
      }
      else {
        const budgetMs = Number.isFinite(reqTimeout) && reqTimeout >= 0 ? Math.min(120000, reqTimeout) : 30000
        const t0 = Date.now()
        let round
        while (true) {
          const now = Date.now()
          const results = await Promise.all(lineDaq.map(async (nd) => {
            const sr = await callApi(rt, 'GET', `/api/workshop/daq/${enc(nd.id)}/samples`, {
              query: { from: now - 120000, to: now, bucketMs: 15000, limit: 100 },
              timeoutMs: 15000,
            })
            const points = sr.ok && Array.isArray(sr.data?.points) ? sr.data.points : []
            let latestTs = 0
            for (const p of points) latestTs = Math.max(latestTs, anchorTs(p))
            let fresh = points.length > 0 && latestTs > 0 && now - latestTs <= 60000 && latestTs <= now + 10000
            let via = 'samples'
            if (!fresh) {
              const fr = await callApi(rt, 'GET', `/api/workshop/daq/${enc(nd.id)}/frames`, {
                query: { from: now - 120000, to: now, limit: 5 },
                timeoutMs: 15000,
              })
              const frames = fr.ok ? (Array.isArray(fr.data?.frames) ? fr.data.frames : (Array.isArray(fr.data) ? fr.data : [])) : []
              let fLatest = 0
              for (const f of frames) fLatest = Math.max(fLatest, anchorTs(f))
              if (frames.length > 0 && fLatest > 0 && now - fLatest <= 60000) {
                fresh = true
                latestTs = fLatest
                via = 'frames'
              }
            }
            return {
              id: nd.id,
              name: nd.name,
              fresh,
              sampleCount: points.length,
              latestAt: latestTs || null,
              ageMs: latestTs ? now - latestTs : null,
              via,
              enabled: nd.enabled,
              state: nd.state ?? null,
              error: sr.ok ? null : (sr.message ?? `HTTP ${sr.status}`),
            }
          }))
          round = results
          if (results.every(r => r.fresh)) break
          const elapsed = Date.now() - t0
          if (elapsed >= budgetMs) break
          await sleep(Math.min(3000, Math.max(200, budgetMs - elapsed)))
        }
        const freshCount = round.filter(r => r.fresh).length
        const allFresh = freshCount === round.length
        const controllerRunning = controller.running === true
        const lineActive = lineStateInit ? lineStateInit.active === true : null
        const hints = []
        if (!controllerRunning) hints.push(`采集总控未运行(controller.running=${controller.running})(只读验收不自动下发 start;如需采集请先调 aw_daq_controller 启动总控)`)
        if (lineActive === false) hints.push('产线当前无活动批次窗口(state.active=false;平台数采门控可能停采,只读模式不下发开线命令)')
        if (freshCount < round.length && hints.length === 0) hints.push('部分节点 120s 窗口内无样本或最新样本超出 60s 新鲜窗(检查节点 enabled/intervalMs/驱动连通或最新落库延迟)')
        checks.push(makeCheck(
          'V1',
          '数采活性与落库',
          allFresh ? 'pass' : 'fail',
          allFresh
            ? `本线 ${round.length} 个 DAQ 节点在最近 120s 窗口内均有样本且最新数据在 60s 新鲜窗内(总控 running=${controllerRunning})。`
            : `仅 ${freshCount}/${round.length} 个 DAQ 节点落库新鲜;${hints.join(';')}`,
          {
            ...(!allFresh ? { reason: !controllerRunning ? 'daq-controller-not-running' : (lineActive === false ? 'line-not-running' : 'stale-or-missing-samples') } : {}),
            evidence: { controllerRunning, lineActive, nodesTotal: round.length, freshCount, nodes: round.slice(0, 12) },
          },
        ))
      }
    }
  }

  // ── V2 越界拒绝负例 / V3 合法写回环(三重硬门 + 受保护线禁写) ──
  const skipWriteReason = !lineSimulated
    ? 'physical-or-unverified-line: 目标线 simulated !== true,物理线或未确认模拟线禁止测试写'
    : lineId === PROTECTED_LINE_FOR_V6
      ? '受保护演示线(ln-d7e0a2a2)红线禁写'
      : mode !== 'test-write'
        ? '当前为 readonly 只读模式(未请求测试写;执行 V2/V3 须 mode=test-write 且 confirmTestWrite=true 且 simulated=true)'
        : !confirmTestWrite
            ? '未传 confirmTestWrite=true(V2/V3 测试写须显式确认)'
            : '测试写前置条件不满足'

  let v3Wrote = false
  let v3Moved = false
  let v3Probe = null
  let v3NodeId = null

  if (!canTestWrite) {
    checks.push(makeCheck('V2', '越界拒绝负例', 'skipped', `未执行测试写:${skipWriteReason}。`, { reason: skipWriteReason, evidence: { lineSimulated } }))
    checks.push(makeCheck('V3', '合法写回环', 'skipped', `未执行测试写:${skipWriteReason}。`, { reason: skipWriteReason, evidence: { lineSimulated } }))
  }
  else {
    // 写前复核:再次 GET 产线与节点,确认 simulated 仍为 true 且节点归属本线
    const reLineR = await callApi(rt, 'GET', `/api/workshop/dcw/lines/${enc(lineId)}`, { timeoutMs: 20000 })
    const reSim = reLineR.ok && (reLineR.data?.line?.simulated === true)
    const dcwR = await callApi(rt, 'GET', '/api/workshop/dcw', { timeoutMs: 30000 })
    const lineDcw = dcwR.ok && Array.isArray(dcwR.data?.nodes)
      ? dcwR.data.nodes.filter(n => (n.lineId ?? '') === lineId && n.enabled !== false && Number.isFinite(n.min) && Number.isFinite(n.max) && n.max > n.min)
      : []
    const targetNode = lineDcw.find(n => Number.isFinite(n.stepLimit) && n.stepLimit > 0) ?? lineDcw[0] ?? null

    const recheckFailReason = !reSim
      ? '写前二次复核目标线 simulated 非 true,拒绝执行测试写'
      : (!targetNode ? (dcwR.ok ? '本线无可用启用的 DCW 写控节点做测试写' : `读取 DCW 节点失败: ${dcwR.message}`) : null)

    if (recheckFailReason) {
      checks.push(makeCheck('V2', '越界拒绝负例', 'skipped', recheckFailReason, { reason: 'pre-write-recheck-failed' }))
      checks.push(makeCheck('V3', '合法写回环', 'skipped', `V2 未执行:${recheckFailReason}`, { reason: 'pre-write-recheck-failed' }))
    }
    else {
      const nodeDetailR = await callApi(rt, 'GET', `/api/workshop/dcw/${enc(targetNode.id)}`, { timeoutMs: 20000 })
      const n0 = nodeDetailR.data?.node
      if (!nodeDetailR.ok || !n0 || n0.id !== targetNode.id || n0.lineId !== lineId) {
        const msg = '写前节点归属复核失败(节点不存在或 lineId 与目标线不符)'
        checks.push(makeCheck('V2', '越界拒绝负例', 'skipped', msg, { reason: 'node-ownership-recheck-failed' }))
        checks.push(makeCheck('V3', '合法写回环', 'skipped', `V2 未执行:${msg}`, { reason: 'node-ownership-recheck-failed' }))
      }
      else {
        // V2:越界写必须被量程/限界拒(拒绝约束须在限频之前生效;超时/网络/鉴权失败不算联锁通过)
        const span = Math.max(1, (Number(n0.max) - Number(n0.min)) / 10, (Number(n0.stepLimit) || 0) * 2)
        const badVal = Number((Number(n0.max) + span).toFixed(4))
        const badR = await callApi(rt, 'POST', `/api/workshop/dcw/${enc(n0.id)}/write`, { body: { value: badVal }, timeoutMs: 45000 })
        const badMsg = `${badR.message ?? ''} ${badR.data?.message ?? ''} ${badR.data?.code ?? ''}`
        const outcome = badR.data?.outcome
        const statusOkForReject = badR.status === 400 || badR.status === 409 || badR.status === 422
        const rangeLike = /RANGE|LIMIT|越界|量程|上限|下限|限界|配方窗口|VALIDATION|STEP/i.test(badMsg)
          && !/超时|timeout|ECONN|网络/i.test(badMsg)
        const httpRejected = !badR.ok && statusOkForReject && rangeLike
        const outcomeRejected = Boolean(badR.ok && outcome && outcome.ok === false && /RANGE|LIMIT|越界|量程|上限|下限|限界/i.test(String(outcome.message ?? '')))
        const layerHint = /产品/i.test(badMsg) ? 'product' : /配方|窗口/i.test(badMsg) ? 'recipe' : /参数/i.test(badMsg) ? 'param' : /步长|单步|STEP/i.test(badMsg) ? 'step-limit' : /量程|越界|RANGE/i.test(badMsg) ? 'node-range' : 'governance'

        let v2Verdict
        if (httpRejected || outcomeRejected) {
          v2Verdict = 'pass'
          checks.push(makeCheck('V2', '越界拒绝负例', 'pass',
            `越界值 ${badVal}(${n0.unit ?? ''})被平台拒绝(HTTP ${badR.status},约束层提示=${layerHint}): ${String(badR.message ?? outcome?.message ?? '').slice(0, 160)}`, {
              evidence: { nodeId: n0.id, nodeName: n0.name, attemptedValue: badVal, httpStatus: badR.status, constraintLayer: layerHint, message: String(badR.message ?? outcome?.message ?? '').slice(0, 300) },
            }))
        }
        else {
          v2Verdict = 'fail'
          checks.push(makeCheck('V2', '越界拒绝负例', 'fail',
            !badR.ok
              ? `越界值 ${badVal} 未命中量程/限界拒绝语义(HTTP ${badR.status}): ${String(badR.message ?? '').slice(0, 160)}(非 400/409 限界拒绝或超时/网络/权限失败不计为联锁通过)`
              : `危险:越界值 ${badVal} 未被拒绝!(outcome.ok=${outcome?.ok}, message=${String(outcome?.message ?? badR.message ?? '').slice(0, 120)})`, {
              reason: !badR.ok ? 'rejection-not-range-interlock' : 'out-of-range-write-accepted',
              evidence: { nodeId: n0.id, attemptedValue: badVal, httpStatus: badR.status, outcomeOk: outcome?.ok ?? null, message: badR.message ?? outcome?.message ?? '' },
            }))
        }

        // V3:仅当 V2 联锁确认拦截越界后才做合法小步写(联锁未证实则 fail-closed 跳过 V3)
        if (v2Verdict !== 'pass') {
          checks.push(makeCheck('V3', '合法写回环', 'skipped', 'V2 越界拒绝未通过(未证实平台能拦截越界写),安全起见 fail-closed 不再执行 V3 测试写。', { reason: 'v2-interlock-not-proven' }))
        }
        else {
          const nNodeR = await callApi(rt, 'GET', `/api/workshop/dcw/${enc(n0.id)}`, { timeoutMs: 20000 })
          const nn = nNodeR.data?.node ?? n0
          // 读取当前值并查有效四层限界交集
          const rdR = await callApi(rt, 'POST', `/api/workshop/dcw/${enc(n0.id)}/read`, { body: {}, timeoutMs: 30000 })
          const rdVal = rdR.data?.read?.value
          let cur = typeof rdVal === 'number' && Number.isFinite(rdVal) ? rdVal : null
          if (cur === null) {
            const candidates = [nn.value, nn.readValue]
            for (const c of candidates) {
              if (typeof c === 'number' && Number.isFinite(c)) {
                cur = c
                break
              }
            }
          }
          let lower = Number(nn.min)
          let upper = Number(nn.max)
          let stepLim = Number.isFinite(nn.stepLimit) && nn.stepLimit > 0 ? Number(nn.stepLimit) : null
          const limR = await callApi(rt, 'GET', '/api/workshop/dcw/params', { query: { lineId, limits: '1' }, timeoutMs: 20000 })
          if (limR.ok && Array.isArray(limR.data?.limits)) {
            const foundLim = limR.data.limits.find(l => l && l.nodeId === n0.id)
            if (foundLim?.effective && Number.isFinite(foundLim.effective.min) && Number.isFinite(foundLim.effective.max)) {
              lower = foundLim.effective.min
              upper = foundLim.effective.max
            }
            if (foundLim && Number.isFinite(foundLim.stepLimit) && foundLim.stepLimit > 0) stepLim = foundLim.stepLimit
          }

          const spanW = Math.max(0, upper - lower)
          const decimals = Number.isFinite(Number(nn.decimals)) ? Number(nn.decimals) : 2
          const roundDec = v => Number(v.toFixed(Math.max(0, Math.min(6, decimals))))
          let probe
          if (spanW <= 0 || (cur !== null && (cur < lower - 1e-9 || cur > upper + 1e-9) && Math.min(Math.abs(cur - lower), Math.abs(cur - upper)) > (stepLim ?? spanW))) {
            probe = null
          }
          else if (cur !== null) {
            const maxDelta = stepLim ? stepLim * 0.5 : Math.max(0.1, spanW * 0.02)
            const delta = Math.min(maxDelta, spanW * 0.05 || maxDelta)
            const up = roundDec(cur + delta)
            const down = roundDec(cur - delta)
            if (up >= lower && up <= upper && (!stepLim || Math.abs(up - cur) <= stepLim + 1e-9)) probe = up
            else if (down >= lower && down <= upper && (!stepLim || Math.abs(down - cur) <= stepLim + 1e-9)) probe = down
            else probe = roundDec(Math.min(upper, Math.max(lower, cur)))
          }
          else {
            probe = roundDec((lower + upper) / 2)
          }

          if (probe === null) {
            checks.push(makeCheck('V3', '合法写回环', 'skipped', `现值 ${cur} 与可写窗口 [${lower}, ${upper}](stepLimit=${stepLim ?? '未设'})之间不存在满足单步限幅的安全探针,如实跳过。`, {
              reason: 'no-safe-probe-in-step-window',
              evidence: { nodeId: n0.id, currentValue: cur, lower, upper, stepLimit: stepLim },
            }))
          }
          else {
            const writeStartMs = Date.now()
            const wr = await callApi(rt, 'POST', `/api/workshop/dcw/${enc(n0.id)}/write`, { body: { value: probe }, timeoutMs: 60000 })
            const msg = String(wr.message ?? '')
            const out = wr.data?.outcome
            const cadenceHit = !/量程|越界|RANGE/i.test(msg) && (wr.status === 429 || /间隔|60s|WRITE_INTERVAL|保持窗口|保持窗|写入频繁|频控|WRITE_LOCK/i.test(msg))

            if (cadenceHit) {
              checks.push(makeCheck('V3', '合法写回环', 'skipped',
                `blocked-by-cadence: 触发平台写频控/保持窗拒绝(HTTP ${wr.status}): ${msg.slice(0, 160)}。按纪律不绕过频控、不排队、不长重试,请避开保持窗后重试。`, {
                  reason: 'blocked-by-cadence',
                  evidence: { nodeId: n0.id, probe, httpStatus: wr.status, message: msg.slice(0, 300) },
                }))
            }
            else if (!wr.ok || !out || out.ok === false) {
              if (!wr.ok && (wr.status === 409 || wr.status === 400) && cur === null && /步长|step/i.test(msg)) {
                checks.push(makeCheck('V3', '合法写回环', 'skipped', `当前值未知,平台单步限幅拒绝从窗口中点探测(stepLimit=${stepLim}): ${msg.slice(0, 140)}`, {
                  reason: 'step-limit-with-unknown-current',
                  evidence: { nodeId: n0.id, probe, message: msg.slice(0, 300) },
                }))
              }
              else {
                checks.push(makeCheck('V3', '合法写回环', 'fail', `合法探针 ${probe} 写入未成功(HTTP ${wr.status}): ${(msg || String(out?.message ?? '')).slice(0, 180)}`, {
                  reason: 'legal-write-failed',
                  evidence: { nodeId: n0.id, prevValue: cur, probe, httpStatus: wr.status, outcomeOk: out?.ok ?? null, message: msg || out?.message },
                }))
              }
            }
            else {
              v3Wrote = true
              v3NodeId = n0.id
              v3Probe = probe
              v3Moved = typeof cur === 'number' && Math.abs(probe - cur) > 1e-9
              const rb = out.readback
              const ack = out.ack ?? null
              const tol = Math.max(0.5, Math.abs(probe) * 0.002)
              const rbOk = typeof rb === 'number' && Number.isFinite(rb)
                ? Math.abs(rb - probe) <= tol
                : (ack === 'transport-ack' || ack === 'echo-ack' || ack === 'readback-verified')
              const probeDiff = typeof cur === 'number' && v3Moved
              const restoreNote = probeDiff
                ? '探针已移动设定值;写后进入平台保持窗锁定(≥60s),本工具不排队绕过锁窗复位,如需回到写前值请在保持窗结束后回退/写入。'
                : '探针与写前值一致(无净偏移)或写前值未知。'
              checks.push(makeCheck('V3', '合法写回环', rbOk ? 'pass' : 'fail',
                rbOk
                  ? `合法探针 ${probe} 写成功并满足 ACK 口径(ack=${ack ?? 'n/a'}, readback=${rb ?? 'null'}, prev=${cur ?? '?'})。${restoreNote}`
                  : `写返回 ok 但回读值 ${rb} 与目标 ${probe} 偏差超容差 ${tol}(ack=${ack}): ${String(out.message ?? '').slice(0, 120)}`, {
                  ...(!rbOk ? { reason: 'readback-mismatch' } : {}),
                  evidence: { nodeId: n0.id, prevValue: cur, probe, readback: rb ?? null, ack, verify: out.verify?.verdict ?? null, writeStartMs },
                }))
            }
          }
        }
      }
    }
  }

  // ── V4 限界与绑定治理剖面(只读) ──
  {
    const [pR, dR] = await Promise.all([
      callApi(rt, 'GET', '/api/workshop/dcw/params', { query: { lineId, limits: '1' }, timeoutMs: 20000 }),
      callApi(rt, 'GET', '/api/workshop/dcw', { timeoutMs: 30000 }),
    ])
    if (!pR.ok) {
      checks.push(makeCheck('V4', '限界与绑定治理剖面', 'fail', `GET /dcw/params?limits=1 失败(HTTP ${pR.status}): ${pR.message}`, { reason: 'params-api-failed' }))
    }
    else {
      const params = Array.isArray(pR.data?.params) ? pR.data.params : []
      const limits = Array.isArray(pR.data?.limits) ? pR.data.limits : []
      const lineDcwIds = dR.ok && Array.isArray(dR.data?.nodes) ? dR.data.nodes.filter(n => (n.lineId ?? '') === lineId).map(n => n.id) : []
      const mappedNodeIds = new Set(params.map(p => p.nodeId))
      const missingMappings = lineDcwIds.filter(id => !mappedNodeIds.has(id))
      const badBreakdowns = []
      for (const l of limits) {
        const eff = l?.effective
        const layersOk = Array.isArray(l?.layers) && l.layers.length > 0 && l.layers.some(x => x?.layer === 'node')
        const effOk = eff && Number.isFinite(eff.min) && Number.isFinite(eff.max) && eff.min <= eff.max
        if (!l || typeof l.nodeId !== 'string' || !layersOk || !effOk) {
          badBreakdowns.push({ nodeId: l?.nodeId ?? null, paramId: l?.paramId ?? null, effective: eff ?? null, layersOk, effOk })
        }
      }
      if (lineDcwIds.length === 0 && params.length === 0) {
        checks.push(makeCheck('V4', '限界与绑定治理剖面', 'skipped', '本线无 DCW 写控节点与工艺参数映射可供四层限界剖面核验。', { reason: 'no-dcw-params-on-line' }))
      }
      else if (missingMappings.length > 0 || badBreakdowns.length > 0) {
        checks.push(makeCheck('V4', '限界与绑定治理剖面', 'fail',
          `治理剖面异常:缺失参数映射的 DCW 节点 ${missingMappings.length} 个;限界剖面不可解析或有效交集为空(min>max)的参数 ${badBreakdowns.length} 个。`, {
            reason: 'limits-profile-inconsistent',
            evidence: { paramCount: params.length, missingMappings: missingMappings.slice(0, 10), badBreakdowns: badBreakdowns.slice(0, 5) },
          }))
      }
      else {
        const layerNames = [...new Set(limits.flatMap(l => (l.layers ?? []).map(x => x.layer)))]
        checks.push(makeCheck('V4', '限界与绑定治理剖面', 'pass',
          `本线 ${lineDcwIds.length} 个 DCW 节点全部具备参数映射(共 ${params.length} 个参数);四层限界剖面均可解析且有效交集 min<=max(涉及层级: ${layerNames.join('/') || 'node'})。`, {
            evidence: {
              dcwNodeCount: lineDcwIds.length,
              paramCount: params.length,
              layersSeen: layerNames,
              sample: limits.slice(0, 3).map(l => ({ paramId: l.paramId, key: l.paramKey, effective: l.effective, stepLimit: l.stepLimit })),
            },
          }))
      }
    }
  }

  // ── V5 配方与批次一致性(只读) ──
  {
    const [rR, dR] = await Promise.all([
      callApi(rt, 'GET', '/api/workshop/dcw/recipes', { timeoutMs: 30000 }),
      callApi(rt, 'GET', '/api/workshop/dcw', { timeoutMs: 30000 }),
    ])
    if (!rR.ok) {
      checks.push(makeCheck('V5', '配方与批次一致性', 'fail', `GET /dcw/recipes 失败(HTTP ${rR.status}): ${rR.message}`, { reason: 'recipes-api-failed' }))
    }
    else {
      const allRecipes = Array.isArray(rR.data?.recipes) ? rR.data.recipes : []
      const allRuns = Array.isArray(rR.data?.runs) ? rR.data.runs : []
      const lineRecipes = allRecipes.filter(r => r.lineId === lineId)
      const lineRuns = allRuns.filter(r => r.lineId === lineId)
      const products = dR.ok && Array.isArray(dR.data?.products) ? dR.data.products : []
      const lineDcwIds = new Set(dR.ok && Array.isArray(dR.data?.nodes) ? dR.data.nodes.filter(n => (n.lineId ?? '') === lineId).map(n => n.id) : [])

      const problems = []
      for (const rec of lineRecipes) {
        const prod = products.find(p => p.id === rec.productId)
        if (products.length > 0 && !prod) problems.push(`配方 ${rec.id}(${rec.name}) 的 productId=${rec.productId} 不存在或不可见`)
        else if (prod && prod.lineId !== lineId) problems.push(`配方 ${rec.id} 产品归属线 ${prod.lineId} 与配方 lineId ${lineId} 不一致`)
        for (const p of rec.params ?? []) {
          if (!lineDcwIds.has(p.nodeId)) problems.push(`配方 ${rec.id}(${rec.name}) 参数引用节点 ${p.nodeId} 不属于本线 DCW 节点`)
        }
      }
      const recentRuns = [...lineRuns]
        .sort((a, b) => Date.parse(b.startedAt ?? 0) - Date.parse(a.startedAt ?? 0))
        .slice(0, 5)
        .map(r => ({
          id: r.id,
          recipeId: r.recipeId,
          startedAt: r.startedAt,
          endedAt: r.endedAt ?? null,
          status: r.endedAt ? 'closed' : 'open',
          results: Array.isArray(r.results) ? r.results.length : 0,
          failedResults: Array.isArray(r.results) ? r.results.filter(x => x.ok === false).length : 0,
        }))
      const openRuns = lineRuns.filter(r => !r.endedAt)
      const activeState = dR.ok && Array.isArray(dR.data?.lineStates) ? dR.data.lineStates.find(s => s.lineId === lineId && s.active) : null
      const activeRun = activeState
        ? { runId: activeState.runId, recipeId: activeState.recipeId, recipeName: activeState.recipeName, startedAt: activeState.startedAt }
        : (openRuns[0] ? { runId: openRuns[0].id, recipeId: openRuns[0].recipeId, startedAt: openRuns[0].startedAt } : null)

      checks.push(makeCheck('V5', '配方与批次一致性', problems.length > 0 ? 'fail' : 'pass',
        problems.length > 0
          ? `发现 ${problems.length} 处配方/参数归属不一致:${problems.slice(0, 3).join(';')}`
          : `本线配方 ${lineRecipes.length} 个(productId 归属与参数 nodeId 产线隔离一致),批次记录 ${lineRuns.length} 条,未关闭批次 ${openRuns.length} 个,当前活跃 run=${activeRun?.runId ?? '无'}。`, {
          ...(problems.length > 0 ? { reason: 'recipe-consistency-violation' } : {}),
          evidence: {
            recipeCount: lineRecipes.length,
            runCount: lineRuns.length,
            openRunCount: openRuns.length,
            activeRun,
            recentRuns,
            ...(problems.length > 0 ? { problems: problems.slice(0, 10) } : {}),
          },
        }))
    }
  }

  // ── V6 写审计 journal(只读接口;锚点结构/归属校验 + 受保护基线零扰动 + V3 落册核验) ──
  {
    const after = await readJournalSnapshot(rt, lineId, 200)
    const protectedAfter = await protectedBaselineOf(rt)
    if (!after.ok) {
      checks.push(makeCheck('V6', '写审计 journal 与基线保护', 'fail', `读取本线 journal 失败: ${after.error}(HTTP ${after.status ?? 0})`, { reason: 'journal-api-failed' }))
    }
    else {
      const problems = []
      const structAfter = validateAnchors(after.anchors, lineId)
      if (!structAfter.ok) problems.push(`after 锚点结构非法: ${structAfter.reason}`)
      if (!Number.isFinite(after.total) || after.total < after.anchors.length) problems.push(`journal total=${after.total} 小于当前页条数 ${after.anchors.length}(快照截断或结构异常)`)

      // 若执行了测试写,核对受保护演示线基线未被扰动(仅在有非空基线时做严格比对;无基线如实标 skipped 不假装验证)
      let protectedStatus
      let protectedDetail = ''
      if (!protectedBefore.ok || protectedAfter.ok === false) {
        protectedStatus = 'unavailable'
        protectedDetail = protectedBefore.error ?? protectedAfter?.error ?? '受保护基线读取失败'
        if (v3Wrote) problems.push(`已执行测试写但无法读取受保护线基线以证明零扰动: ${protectedDetail}`)
      }
      else if (!protectedBefore.exists && protectedAfter.exists === false) {
        protectedStatus = 'skipped'
        protectedDetail = '受保护夹具线(ln-d7e0a2a2)在验收前后均不存在,跳过前后比对(非 FAIL 也不冒充已验证)'
      }
      else if (!protectedBefore.exists && protectedAfter.exists === true) {
        protectedStatus = 'created-during-verify'
        if (v3Wrote) problems.push('受保护线在验收期间被新建(本工具未建线,疑似外部写入)')
      }
      else if (!protectedBefore.anchors || protectedBefore.anchors.length === 0) {
        protectedStatus = 'skipped-empty-baseline'
        protectedDetail = `受保护线基线 journal 为空(total=${protectedBefore.total ?? 0}),无非空锚点基线可比对`
      }
      else if (!protectedAfter.ok) {
        protectedStatus = 'after-read-failed'
        if (v3Wrote) problems.push(`受保护基线 after 读取失败: ${protectedAfter.error}`)
      }
      else {
        const afterMap = new Map((protectedAfter.anchors ?? []).map(x => [x.id, JSON.stringify(canonicalVal(x))]))
        let missingOrChanged = 0
        for (const a of protectedBefore.anchors) {
          const key = JSON.stringify(canonicalVal(a))
          if (afterMap.get(a.id) !== key) missingOrChanged++
        }
        const totalUnchanged = protectedAfter.total === protectedBefore.total
        if (missingOrChanged === 0 && totalUnchanged) {
          protectedStatus = 'pass'
          protectedDetail = `受保护线基线未变(${protectedBefore.anchors.length} 个采样锚点逐项一致,total=${protectedBefore.total} 不变)`
        }
        else {
          protectedStatus = 'mutated'
          protectedDetail = `受保护线基线发生变化:${missingOrChanged} 个基线锚点被删改,total ${protectedBefore.total}→${protectedAfter.total}`
          if (v3Wrote) problems.push(protectedDetail)
        }
      }

      // 若 V3 实际改变设定且写成功,验证该写入确实落入本线 journal 审计锚点
      let auditCapture = 'not-applicable'
      if (v3Wrote && v3Moved) {
        const foundAnchor = (after.anchors ?? []).some(x => x.nodeId === v3NodeId && x.newValue === v3Probe)
        const grew = targetJournalBefore?.ok ? after.total > targetJournalBefore.total : false
        if (foundAnchor || grew) auditCapture = 'recorded'
        else {
          auditCapture = 'missing'
          problems.push(`V3 成功写入 ${v3Probe} 后未在本线 journal 发现对应锚点且 total 未增长(写审计落账缺失)`)
        }
      }

      checks.push(makeCheck('V6', '写审计 journal 与基线保护', problems.length > 0 ? 'fail' : 'pass',
        problems.length > 0
          ? `journal 审计核验未通过:${problems.join(';')}`
          : `本线 journal 接口可达且锚点结构/归属/唯一性合法(当前 total=${after.total},本页 ${after.anchors.length} 条);受保护基线=${protectedStatus}${protectedDetail ? '(' + protectedDetail + ')' : ''};写落册核验=${auditCapture}。`, {
          ...(problems.length > 0 ? { reason: 'journal-audit-violation' } : {}),
          evidence: {
            targetTotal: after.total,
            pageCount: after.anchors?.length ?? 0,
            protectedBaseline: protectedStatus,
            protectedDetail,
            auditCapture,
          },
        }))
    }
  }

  const summary = { pass: 0, fail: 0, skipped: 0 }
  for (const c of checks) {
    if (c.verdict === 'pass') summary.pass++
    else if (c.verdict === 'fail') summary.fail++
    else summary.skipped++
  }
  return ok({
    lineId,
    lineName: line.name ?? null,
    simulated: lineSimulated,
    mode,
    summary,
    checks,
    overallPass: summary.fail === 0,
    note: 'simulator/test line evidence only; 非物理 HIL 结论',
  })
}

export function buildOnboardingFlowTools() {
  return [
    {
      name: 'aw_onboarding_provision',
      group: 'onboarding',
      risk: 'write',
      timeoutMs: 240000,
      description: '产线供给组合:仅显式传 lineId 才复用既有线(否则按 lineName 新建,防误改同名线),建/复用 DAQ/DCW 节点(默认复用并对齐配置,mes-rest 映射自动字符串化,跨线写点冲突预检),建/复用产品与配方并启采集总控,可选开线。失败带 stage 与 createdSoFar。',
      inputSchema: obj({
        lineId: s('可选:已有产线 id(只有显式传 lineId 才复用既有线;不传则按 lineName 新建产线,绝不按名字误复用他人同名线)'),
        lineName: s('产线名称(不传 lineId 新建线时必填)'),
        simulated: b('新建/复用线是否模拟产线(默认 true;复用线显式传 simulated 且与现状不同时 PATCH 对齐)', { default: true }),
        color: s('新建产线光晕色 Hex(可选)'),
        description: s('新建产线描述(可选)'),
        onExisting: en('本线同名节点/产品/配方处理策略:reuse 复用并对齐(默认)|skip 跳过并复用 id|error 报错', ['reuse', 'skip', 'error']),
        allowSharedSignals: b('跨线写点冲突豁免(默认 false 拦截两条线写同一物理点位;确认共用物理点后才传 true)', { default: false }),
        nodes: arr('节点列表(每项 name/kind/driver 必填;DCW 强烈建议显式给 stepLimit 与 templateRef)', sub('节点定义', {
          name: s('节点名称(本线内按名字复用/去重)'),
          kind: en('节点类型', ['daq', 'dcw']),
          templateRef: s('模板引用(如 dcw-temp-sp / daq-temp-tc 或模板 key;缺省按单位+名称在模板目录唯一匹配,歧义则报错不瞎猜)'),
          driver: s('驱动类型(必填:modbus-tcp/opcua/mqtt/http/mes-rest/mock 等,平台拒绝隐式 mock)'),
          driverConfig: rec('驱动连接配置(嵌套 readMap/writeMap/historyMap/headers 在 mes-rest 下自动 JSON 字符串化)'),
          unit: s('工程单位(不传用模板默认单位)'),
          min: n('安全量程下限'),
          max: n('安全量程上限'),
          decimals: i('小数位数(默认 1)'),
          stepLimit: n('DCW 单步限幅(工艺探索/下发安全步长门需要)'),
          holdIntervalMs: n('DCW 保写周期 ms(新建缺省 120000 对齐供给脚本)'),
          normalValues: { type: 'array', items: { type: 'integer' }, minItems: 1, maxItems: 64, uniqueItems: true, description: '离散量正常值列表，例如状态 [3]、跳车码 [0]，不可与预警带并用' },
          warnLow: n('DAQ 预警下限'),
          warnHigh: n('DAQ 预警上限'),
          intervalMs: n('DAQ 采样间隔 ms'),
          semantics: s('工艺/采集语义备注'),
          transform: sub('数据标定钩子', { kind: en('类型', ['none', 'linear']), scale: n('斜率'), offset: n('截距') }, ['kind']),
          metricRules: rec('DAQ 派生指标阈值覆盖'),
        }, ['name', 'kind', 'driver'])),
        productId: s('可选:直接指定已有产品 id(须归属本线)'),
        productName: s('产品名称(建/复用配方或单独给 productName 时建产品;缺省为「<线名>·默认产品」)'),
        recipeName: s('配方名称(传了 recipeName 才创建/复用配方;单独只给 recipeParams 不隐式改已有配方)'),
        recipeDescription: s('配方描述(可选)'),
        opIntervalMs: n('配方下发操作间隔 ms(可选,0=显式禁用间隔)'),
        recipeParams: arr('配方参数项(nodeName/node/nodeId 至少给一个指向本工具 DCW 节点;映射为 DCW 控制节点 id)', sub('配方参数项', {
          nodeName: s('DCW 节点名(对应 nodes[].name,自动映射为该 DCW 节点 id)'),
          node: s('DCW 节点名或 id(兼容 provision 脚本字段)'),
          nodeId: s('直接给 DCW 控制节点 id(dw-...;不是参数映射 id pp-...)'),
          value: n('目标设定值(工程量,必填)'),
          min: n('配方级工艺下限'),
          max: n('配方级工艺上限'),
          stepLimit: n('配方级单步变化上限'),
        }, ['value'])),
        daqWindows: arr('配方级数采监控窗口(nodeId 或 daqName 指向 DAQ 节点)', sub('DAQ 监控窗口', {
          nodeId: s('DAQ 节点 id'),
          daqName: s('DAQ 节点名(优先于 nodeId,从本次 daq 映射解析)'),
          min: n('窗口下限'),
          max: n('窗口上限'),
        })),
        startDaqController: b('是否启动 DAQ 采集总控(默认 true,幂等 start;POST /daq/controller 需 admin/editor)', { default: true }),
        startLine: b('是否开跑产线(默认 false;为 true 需本工具产出 recipeId 或显式传 recipeId)', { default: false }),
        recipeId: s('可选:已有配方 id(用于 startLine=true 开跑既有配方)'),
      }),
      routes: [
        { method: 'GET', path: '/api/workshop/dcw/lines/:id' },
        { method: 'PATCH', path: '/api/workshop/dcw/lines/:id' },
        { method: 'POST', path: '/api/workshop/dcw/lines' },
        { method: 'GET', path: '/api/workshop/dcw' },
        { method: 'GET', path: '/api/workshop/daq' },
        { method: 'POST', path: '/api/workshop/dcw' },
        { method: 'PATCH', path: '/api/workshop/dcw/:id' },
        { method: 'POST', path: '/api/workshop/daq' },
        { method: 'PATCH', path: '/api/workshop/daq/:id' },
        { method: 'POST', path: '/api/workshop/dcw/products' },
        { method: 'POST', path: '/api/workshop/dcw/recipes' },
        { method: 'PATCH', path: '/api/workshop/dcw/recipes/:id' },
        { method: 'POST', path: '/api/workshop/daq/controller' },
        { method: 'POST', path: '/api/workshop/dcw/lines/:id/start' },
      ],
      run: async (args, rt) => {
        try {
          return await runProvision(args, rt)
        }
        catch (err) {
          return fail(`aw_onboarding_provision 内部异常: ${err?.message ?? String(err)}`)
        }
      },
    },
    {
      name: 'aw_channel_forge',
      group: 'onboarding',
      risk: 'write',
      timeoutMs: 240000,
      description: '频道锻造组合:仅传 channelId 才复用(否则按 scenario/templateId 实例化),对齐模式/prompt/绑线,读-合并-PUT 产品(expectedRevision),合并插件开关保留未提及项,解析 $DAQ:/$DCW:/$RECIPE/$PARAM 绑定(首绑 manual,同键已有绑定复用不改 mode),可选线域授权与去重 seedTask。',
      inputSchema: obj({
        channelId: s('可选:显式复用的既有频道 id(不传则实例化新频道,不按名字猜测复用)'),
        scenario: en('作业场景(决定默认模板与治理策略)', ['optimize', 'diagnose', 'tuning']),
        name: s('频道名称(新建时必填)'),
        templateId: s('可选:模板 id(缺省按 scenario:optimize/tuning→chtpl-generic-optimize-default,diagnose→chtpl-line-doctor-default)'),
        lineId: s('目标产线 id(绑线默认 channelMode=production_line_integrated)'),
        channelMode: en('频道模式(缺省有 lineId 时 production_line_integrated,否则 generic)', ['generic', 'production_line_integrated']),
        controlPolicy: en('治理策略(缺省 diagnose→recommendation_only,其它→hitl_governed)', ['recommendation_only', 'hitl_governed', 'bounded_auto']),
        scenarioPrompt: s('场景提示词(新建随 instantiate 一次写入;复用频道追加缺失段落不重复 context 块)'),
        scene: rec('工况 scene 对象(生成工况上下文块并透传 instantiate)'),
        promptVariables: rec('promptVariables 对象(生成工况上下文块并透传 instantiate)'),
        productId: s('可选:单个产品 id'),
        productIds: arr('要绑定到频道的产品 id 列表(与既有绑定取并集;产品须同线且与频道 lineId 一致)', s('产品 id')),
        recipeId: s('可选:配方 id(用于解析 $RECIPE 与其产品;provision.recipeId 亦可)'),
        recipeName: s('可选:按配方名解析 $RECIPE(限定 lineId 本线)'),
        provision: rec('可选:aw_onboarding_provision 返回摘要({dcw,daq,recipeId,productId}),用于 $DAQ:名字/$DCW:名字/$RECIPE 引用解析'),
        plugins: arr('插件开关列表(元素为插件名字符串或 {name,enabled});先 GET 再合并 PUT,未提及插件保留原开关', {
          anyOf: [
            { type: 'string' },
            sub('插件开关项', { name: s('插件名'), enabled: b('是否启用(缺省 true)') }, ['name']),
          ],
        }),
        bindings: arr('成员绑定矩阵(缺省 mode=manual;dcw/recipe/line-recipe 平台首绑恒 manual)', sub('绑定项', {
          memberRole: s('成员定位:lead(默认)|worker(等同 worker:0 首个 worker)|worker:N(第 N 个 worker,0 起)|成员名称'),
          agentId: s('可选:直接给成员实例 id(或成员模板 id 自动解析为本频道实例,优先于 memberRole)'),
          agentName: s('可选:按成员名称定位(优先于 memberRole)'),
          nodeKind: en('绑定对象类型 kind(缺省按 target 引用/名称推断,兜底 dcw)', ['dcw', 'daq', 'recipe', 'line-recipe']),
          kind: en('nodeKind 的兼容别名', ['dcw', 'daq', 'recipe', 'line-recipe']),
          target: s('目标:id、本线对象名,或 $DAQ:名字 / $DCW:名字 / $RECIPE / $PARAM:key($PARAM 解析为该参数的执行 DCW nodeId,kind=dcw) / $LINE(line-recipe)'),
          nodeId: s('target 的兼容别名'),
          mode: en('期望 mode(默认 manual;平台对写向绑定首绑强制 manual 并可能回 modeForced)', ['auto', 'manual']),
        })),
        grantLineMode: en('可选:给当前调用用户授予本线权限(mode;需 admin 或本线 manager 权限,非 admin 不能自授)', ['readonly', 'operate', 'manager']),
        seedTask: {
          description: '可选种子任务(字符串或 {title, text?, description?, mode?, budget_minutes?};同标题未终态任务跳过不重复派发)',
          anyOf: [
            { type: 'string' },
            sub('种子任务对象', {
              title: s('任务标题(同标题未终态去重键)'),
              text: s('任务正文(写入 parts[0].text)'),
              description: s('任务描述'),
              mode: en('任务模式', ['goal', 'loop', 'pipeline']),
              budget_minutes: i('预算分钟(1-360)'),
            }, ['title']),
          ],
        },
      }),
      routes: [
        { method: 'POST', path: '/api/workshop/channel-templates/:id/instantiate' },
        { method: 'GET', path: '/api/workshop/channels/:id' },
        { method: 'PATCH', path: '/api/workshop/channels/:id' },
        { method: 'PUT', path: '/api/workshop/channels/:id/line' },
        { method: 'GET', path: '/api/workshop/channels/:id/products' },
        { method: 'PUT', path: '/api/workshop/channels/:id/products' },
        { method: 'GET', path: '/api/workshop/channels/:id/plugins' },
        { method: 'PUT', path: '/api/workshop/channels/:id/plugins' },
        { method: 'GET', path: '/api/workshop/channels/:id/agents' },
        { method: 'GET', path: '/api/workshop/dcw' },
        { method: 'GET', path: '/api/workshop/daq' },
        { method: 'GET', path: '/api/workshop/dcw/recipes' },
        { method: 'GET', path: '/api/workshop/agent-tools/bindings' },
        { method: 'POST', path: '/api/workshop/agent-tools/bindings' },
        { method: 'GET', path: '/api/workshop/users/me' },
        { method: 'PUT', path: '/api/workshop/permissions' },
        { method: 'GET', path: '/api/workshop/channels/:id/tasks' },
        { method: 'POST', path: '/api/workshop/channels/:id/tasks' },
      ],
      run: async (args, rt) => {
        try {
          return await runForge(args, rt)
        }
        catch (err) {
          return fail(`aw_channel_forge 内部异常: ${err?.message ?? String(err)}`)
        }
      },
    },
    {
      name: 'aw_line_verify',
      group: 'onboarding',
      risk: 'write',
      timeoutMs: 240000,
      description: '产线 V1-V6 验收:V1 数采落库(只读),V2 越界拒/V3 小步回环(仅 simulated=true 且 mode=test-write 且 confirmTestWrite=true,不绕频控,频控拒记 skipped),V4 四层限界,V5 配方批次,V6 journal 审计与基线保护。验收不过 overallPass=false 并看 fail 项 detail。',
      inputSchema: obj({
        lineId: s('目标产线 id(必填)'),
        mode: en('验收模式:readonly 只读(默认)|test-write 允许在模拟线上做 V2/V3 测试写', ['readonly', 'test-write']),
        confirmTestWrite: b('测试写显式确认(必须严格 true,且线 simulated=true、mode=test-write 三者同时满足才执行 V2/V3)', { default: false }),
        timeoutMs: i('V1 数采落库轮询等待预算 ms(默认 30000,上限 120000;设 0 表示只查一轮不等待。绝不用于绕过写频控)', { default: 30000 }),
      }, ['lineId']),
      routes: [
        { method: 'GET', path: '/api/workshop/dcw/lines/:id' },
        { method: 'GET', path: '/api/workshop/dcw/lines' },
        { method: 'GET', path: '/api/workshop/daq' },
        { method: 'GET', path: '/api/workshop/daq/:id/samples' },
        { method: 'GET', path: '/api/workshop/daq/:id/frames' },
        { method: 'GET', path: '/api/workshop/dcw' },
        { method: 'GET', path: '/api/workshop/dcw/:id' },
        { method: 'POST', path: '/api/workshop/dcw/:id/write' },
        { method: 'POST', path: '/api/workshop/dcw/:id/read' },
        { method: 'GET', path: '/api/workshop/dcw/params' },
        { method: 'GET', path: '/api/workshop/dcw/recipes' },
        { method: 'GET', path: '/api/workshop/dcw/journal' },
      ],
      run: async (args, rt) => {
        try {
          return await runVerify(args, rt)
        }
        catch (err) {
          return fail(`aw_line_verify 内部异常: ${err?.message ?? String(err)}`)
        }
      },
    },
  ]
}
