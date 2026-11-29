/**
 * scripts/onboarding/provision-line.mjs —— 产线供给(skill 阶段3):建线+DCW/DAQ 节点+量程+配方+采集总控。
 * 幂等:以指纹标签(AW-LINE:<hash>)写入线 description,重跑复用既有线并按"线+节点名"匹配节点;
 *      量程/步长与配置不一致时 PATCH 对齐(配置为权威)。
 * 红线:受保护演示线(ln-d7e0a2a2)绝不可命中;配方参数的 node 用名字引用,脚本负责解析。
 * 输入 JSON:
 * {
 *   "line":  {"name":"注塑验收线", "description":"可选补充"},
 *   "nodes": [
 *     {"kind":"dcw","name":"机筒1区SP","driver":"modbus-tcp","driverConfig":{...},
 *      "unit":"℃","min":120,"max":300,"decimals":1,"stepLimit":5,"holdIntervalMs":120000,
 *      "templateRef":"dcw-temp-sp"},
 *     {"kind":"daq","name":"熔体温度PV","driver":"modbus-tcp","driverConfig":{...},
 *      "unit":"℃","min":0,"max":350,"warnLow":150,"warnHigh":290,"intervalMs":2000}
 *   ],
 *   "recipe":  {"name":"注塑基线配方","params":[{"node":"机筒1区SP","value":180}]},
 *   "startLine": false
 * }
 * 结束时向 stdout 打印一行 JSON 摘要({lineId,dcw,daq,recipeId,reused})供后续脚本管道使用。
 * 用法:node scripts/onboarding/provision-line.mjs <config.json|->
 */
import { api, login, ok, summary, readConfig, fingerprint, findByTag, assertNotProtected, assertOnboardingOwnership } from './lib.mjs'

const cfg = await readConfig()
await assertOnboardingOwnership(cfg)
const tok = await login()
const tag = fingerprint('LINE', cfg.line.name)

// ---------- 1. 产线(幂等) ----------
const linesList = await api('GET', '/api/workshop/dcw/lines', undefined, tok)
let line = findByTag(linesList.data?.lines, tag)
let reused = !!line
if (!line) {
  const j = await api('POST', '/api/workshop/dcw/lines', {
    name: cfg.line.name,
    description: `${tag}${cfg.line.description ? ' ' + cfg.line.description : ''}`,
    // 模拟产线标记(C9):接入配置显式声明时生效;V2/V3 写验收要求目标线 simulated=true
    simulated: cfg.line.simulated === true,
  }, tok)
  ok('建产线', j.code === 0 && !!j.data?.line?.id, j.message ?? '')
  line = j.data?.line
}
else {
  ok('产线已存在(指纹复用)', true, `${line.id} ${line.name}`)
  if (cfg.line.simulated === true && line.simulated !== true) {
    const p = await api('PATCH', `/api/workshop/dcw/lines/${line.id}`, { simulated: true }, tok)
    ok('产线 simulated 标记对齐', p.code === 0 && p.data?.line?.simulated === true, p.message ?? '')
  }
}
assertNotProtected(line.id, '产线')
const lineId = line.id

// ---------- 2. 节点(DCW 写控 / DAQ 数采;名字匹配幂等) ----------
const agg = await api('GET', '/api/workshop/dcw', undefined, tok)
const dcwAll = agg.data?.nodes ?? []
const daqList = await api('GET', '/api/workshop/daq', undefined, tok)
const daqAll = daqList.data?.nodes ?? []
const dcwMap = {}, daqMap = {}

// ---------- 1b. 跨线写点冲突预检(对产线负责:两个产线的写控节点打到同一物理寄存器
// = 双保写心跳互打,必然猎振 —— 2026-10-10 注塑二线推演实证发现,故设硬闸) ----------
function writeFingerprint(n) {
  const c = n.driverConfig ?? {}
  switch (n.driver) {
    case 'modbus-tcp':
    case 'modbus-rtu':
    case 'serial':
      return `${n.driver}://${c.host}:${c.port}/${c.unitId ?? 1}:${c.register}:${c.registerType ?? 'holding'}`
    case 'opcua':
      return `opcua://${c.endpoint}::${c.nodeId}`
    case 'mqtt':
      return `mqtt://${c.host}:${c.port}::${c.topic}`
    case 'http':
      return `http://${c.url}`
    default:
      return null // mes-rest/mock 等共享面不参与
  }
}
if (cfg.allowSharedSignals !== true) {
  const existing = dcwAll.filter(x => x.lineId !== lineId)
  const fpIndex = new Map()
  for (const x of existing) {
    const fp = writeFingerprint(x)
    if (fp) fpIndex.set(fp, x)
  }
  const collisions = []
  for (const n of cfg.nodes ?? []) {
    if (n.kind !== 'dcw') continue
    const fp = writeFingerprint(n)
    const hit = fp ? fpIndex.get(fp) : null
    if (hit) collisions.push(`${n.name} ↔ ${hit.name}(线 ${hit.lineId})@ ${fp}`)
  }
  if (collisions.length > 0) {
    console.error(`✖ 跨线写点冲突(${collisions.length}):新线写控节点与既有产线命中同一物理点位,双线保写必然互打猎振:`)
    for (const c of collisions) console.error('   ·', c)
    console.error('  处置:改选不冲突信号,或确认两线共用同一物理点后配置 "allowSharedSignals": true 显式豁免。')
    process.exit(1)
  }
  ok('跨线写点冲突预检', true, `既有他线写控 ${existing.length} 节点,冲突 0`)
}

for (const n of cfg.nodes ?? []) {
  const pool = n.kind === 'daq' ? daqAll : dcwAll
  const found = pool.find(x => x.lineId === lineId && x.name === n.name)
  // mes-rest 映射面自动字符串化(2026-10-10 投用轮坑:readMap/writeMap/historyMap/headers
  // 必须是 JSON 字符串存 driverConfig —— 输入面允许写对象,这里统一转换,消灭编码坑)
  const driverConfig = { ...(n.driverConfig ?? {}) }
  if (n.driver === 'mes-rest') {
    for (const key of ['readMap', 'writeMap', 'historyMap', 'headers']) {
      if (driverConfig[key] != null && typeof driverConfig[key] === 'object') {
        driverConfig[key] = JSON.stringify(driverConfig[key])
      }
    }
  }
  if (found) {
    ;(n.kind === 'daq' ? daqMap : dcwMap)[n.name] = found.id
    ok(`节点复用[${n.name}]`, true, found.id)
    // 配置为权威:复用节点时对齐量程/步长/写入保持/采样节拍/单位/精度/driverConfig。
    // 否则文档修正后重跑会静默保留旧寄存器或旧 hold 心跳,属于接入级逻辑漏洞。
    const patch = {}
    if (found.min !== n.min) patch.min = n.min
    if (found.max !== n.max) patch.max = n.max
    if (n.unit !== undefined && found.unit !== n.unit) patch.unit = n.unit
    if (n.decimals !== undefined && found.decimals !== n.decimals) patch.decimals = n.decimals
    if (n.warnLow !== undefined && found.warnLow !== n.warnLow) patch.warnLow = n.warnLow
    if (n.warnHigh !== undefined && found.warnHigh !== n.warnHigh) patch.warnHigh = n.warnHigh
    if (n.semantics !== undefined && found.semantics !== n.semantics) patch.semantics = n.semantics
    if (n.kind === 'dcw') {
      if (n.stepLimit !== undefined && found.stepLimit !== n.stepLimit) patch.stepLimit = n.stepLimit
      if (n.holdIntervalMs !== undefined && found.holdIntervalMs !== n.holdIntervalMs) patch.holdIntervalMs = n.holdIntervalMs
    }
    else if (n.intervalMs !== undefined && found.intervalMs !== n.intervalMs) {
      patch.intervalMs = n.intervalMs
    }
    // 节点级 metric 阈值覆盖以配置为权威(2026-11-29:模板阈值可能不适用于本工艺)
    if (n.kind === 'daq' && n.metricRules !== undefined) patch.metricRules = n.metricRules
    // driverConfig 以配置为权威;节点视图的 secretRef 可能是掩码,这里写回配置中的引用名(非 token)
    if (n.driverConfig) patch.driverConfig = driverConfig
    if (Object.keys(patch).length > 0) {
      const p = await api('PATCH', `/api/workshop/${n.kind === 'daq' ? 'daq' : 'dcw'}/${found.id}`, patch, tok)
      ok(`节点配置对齐[${n.name}]`, p.code === 0 || !!p.data, `${Object.keys(patch).join(',')} ${p.message ?? ''}`.slice(0, 120))
    }
    continue
  }
  const body = n.kind === 'daq'
    ? {
        name: n.name, lineId, driver: n.driver, driverConfig,
        templateRef: n.templateRef,
        unit: n.unit ?? '', decimals: n.decimals ?? 1, min: n.min, max: n.max,
        warnLow: n.warnLow, warnHigh: n.warnHigh, intervalMs: n.intervalMs,
        metricRules: n.metricRules,
        semantics: n.semantics,
      }
    : {
        name: n.name, lineId, driver: n.driver, driverConfig,
        unit: n.unit ?? '', decimals: n.decimals ?? 1, min: n.min, max: n.max,
        stepLimit: n.stepLimit, holdIntervalMs: n.holdIntervalMs ?? 120000,
        holdObserve: n.holdObserve ?? null,
        templateRef: n.templateRef, transform: n.transform,
        semantics: n.semantics,
      }
  const j = await api('POST', n.kind === 'daq' ? '/api/workshop/daq' : '/api/workshop/dcw', body, tok)
  const id = j.data?.node?.id ?? j.data?.id ?? j.data?.daqNode?.id
  ok(`建${n.kind === 'daq' ? '数采' : '写控'}节点[${n.name}]`, !!id, id ?? j.message ?? '')
  if (id) (n.kind === 'daq' ? daqMap : dcwMap)[n.name] = id
}

// ---------- 3. 配方(参数 node 名字解析;同名单线复用) ----------
let recipeId
let productId
if (cfg.recipe) {
  const recipes = agg.data?.recipes ?? []
  const found = recipes.find(r => r.name === cfg.recipe.name && (r.lineId ?? lineId) === lineId)
  const params = (cfg.recipe.params ?? []).map((p) => {
    const nodeId = dcwMap[p.node] ?? p.node // 允许直接传 id
    if (!nodeId || !String(nodeId).startsWith('dw-')) throw new Error(`配方参数引用的节点不存在:${p.node}(先在 nodes 里定义 dcw 节点)`)
    return { nodeId, value: p.value, min: p.min, max: p.max, stepLimit: p.stepLimit }
  })
  if (found) {
    recipeId = found.id
    productId = found.productId
    ok('配方复用', true, `${recipeId} v${found.version}`)
    // 配置为权威:复用配方时对齐参数(节点/值/窗口/stepLimit);不因同名就静默保留旧基线
    const brief = arr => JSON.stringify([...arr].map(p => ({
      nodeId: p.nodeId, value: p.value, ...(p.min != null ? { min: p.min } : {}), ...(p.max != null ? { max: p.max } : {}), ...(p.stepLimit != null ? { stepLimit: p.stepLimit } : {}),
    })).sort((a, b) => String(a.nodeId).localeCompare(String(b.nodeId))))
    if (brief(found.params ?? []) !== brief(params)) {
      const p = await api('PATCH', `/api/workshop/dcw/recipes/${recipeId}`, { params }, tok)
      ok('配方参数对齐', p.code === 0 || !!p.data, p.message ?? '')
    }
  }
  else {
    // 产品:配方必须归属产品;缺省自动建一个"线名+默认产品"
    productId = cfg.productId
    if (!productId) {
      const pj = await api('POST', '/api/workshop/dcw/products', {
        name: cfg.product?.name ?? `${cfg.line.name}·默认产品`, lineId,
      }, tok)
      productId = pj.data?.product?.id ?? pj.data?.id
      ok('建产品', !!productId, productId ?? pj.message ?? '')
      if (!productId) process.exit(1)
    }
    const j = await api('POST', '/api/workshop/dcw/recipes', {
      name: cfg.recipe.name, productId, params, lineId,
    }, tok)
    recipeId = j.data?.recipe?.id ?? j.data?.id
    ok('建配方', !!recipeId, recipeId ?? j.message ?? '')
  }
}

// ---------- 4. 可选开跑(运行门语义;已在跑会 CONFLICT,视为通过) ----------
if (cfg.startLine && recipeId) {
  const j = await api('POST', `/api/workshop/dcw/lines/${lineId}/start`, { recipeId }, tok)
  if (j.code === 0) ok('开跑批次', true, j.data?.run?.id ?? '')
  else if (j.code === 'CONFLICT') ok('开跑批次(已运行复用)', true, `批次保持运行:${String(j.message ?? '').slice(0, 100)}`)
  else ok('开跑批次', false, j.message ?? String(j.code ?? ''))
}

// ---------- 5. 数采采集总控(全局 running 门;2026-10-28 全流程实测补) ----------
// fresh 实例不开总控则节点建完也不采样,verify-line V1 数采落库必红(每节点空转 120s)。
// startAll 幂等(重复调用返回 running:true);基础设施降级(S10 启动屏障)必须如实报红。
if ((cfg.nodes ?? []).some(n => n.kind === 'daq')) {
  const j = await api('POST', '/api/workshop/daq/controller', { action: 'start' }, tok)
  const running = j.code === 0 && j.data?.controller?.running === true
  ok('采集总控启动', running,
    running ? `running=true interval=${j.data?.controller?.defaultIntervalMs ?? '?'}ms` : String(j.message ?? j.code ?? '').slice(0, 120))
}

console.log('\n' + JSON.stringify({ lineId, dcw: dcwMap, daq: daqMap, recipeId, productId, reused }))
summary('产线供给')
