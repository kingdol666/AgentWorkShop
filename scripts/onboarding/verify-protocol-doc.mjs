/**
 * scripts/onboarding/verify-protocol-doc.mjs —— 协议文档的可执行校验。
 *
 * docs/site/guide/connection-protocol.md 的 11 步(连通预检 → 建线 → 建节点 → 采集 →
 * 产品/配方 → 开跑回读 → 受治理下发 → 建频道并绑定 → Agent 绑定 → 产线授权 → 停线拆除)
 * 在此逐步重放并断言:文档写的状态码 / 信封 code / 关键字段必须与实例的真实行为一致。
 * 文档过期(接口改了没人改文档)在这里会直接变红,而不是等到现场照着文档做不通。
 *
 * 前置(与其它接入脚本同纪律):
 *   - 已证明归属的隔离模拟器:AW_ONBOARD_ATTESTATION=<bundle>(sim-attest.mjs 产出);
 *     设备上要有成对的 SP/PV 信号(可由 sim-twin.mjs --blueprint 生成);
 *   - 平台实例可达,admin 可登录(AW_BASE / AW_TOKEN / AW_EMAIL+AW_PASS,见 lib.mjs)。
 * 用法:
 *   AW_BASE=http://127.0.0.1:3306 AW_ONBOARD_ATTESTATION=<bundle> \
 *     node scripts/onboarding/verify-protocol-doc.mjs --devices dev-a,dev-b[, ...]
 * 退出码:0 = 全部断言通过;1 = 有断言失败(每条失败都标了对应的文档步骤)。
 */
import { BASE, login, ok, summary, assertOnboardingOwnership, pollUntil } from './lib.mjs'
import { simNodes, simExport } from '../../bench/lib/sim.mjs'

// 不吃默认地址:3001 可能是别的会话的实例,必须显式 AW_BASE
if (!process.env.AW_BASE) {
  console.error('拒绝:必须显式设置 AW_BASE(不使用默认地址,避免打到别人的实例)')
  process.exit(2)
}
/** 与 lib.api 同信封,但带上 HTTP 状态码(文档断言的是"HTTP 状态 + code"二元组) */
const api = async (m, u, body, t) => {
  const r = await fetch(BASE + u, {
    method: m,
    headers: { 'content-type': 'application/json', ...(t ? { authorization: `Bearer ${t}` } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  const j = await r.json().catch(() => ({}))
  return { ...j, status: r.status }
}

const args = process.argv.slice(2)
const argOf = (k, d = null) => {
  const i = args.indexOf(k)
  return i >= 0 && args[i + 1] && !args[i + 1].startsWith('--') ? args[i + 1] : d
}
const deviceIds = String(argOf('--devices', '')).split(',').map(s => s.trim()).filter(Boolean)
if (deviceIds.length === 0) {
  console.error('用法:--devices <设备id,逗号分隔>(模拟器上带 SP/PV 信号对的设备;至少 1 个)')
  process.exit(2)
}
// 与 provision/forge 同一道归属门:证明不成立时一个平台请求都不发
await assertOnboardingOwnership()
const tok = await login()
const sfx = Date.now().toString(36).slice(-6)
const isSp = s => /-sp$/.test(s.id)
const isScalar = s => (s.format ?? 'scalar') === 'scalar'
const sleep = ms => new Promise(r => setTimeout(r, ms))
/** 每条断言都带文档步骤号:失败时直接指出文档哪一步与实现不一致 */
const check = (n, label, cond, detail = '') => ok(`第 ${n} 步 · ${label}`, Boolean(cond), cond ? '' : String(detail ?? '').slice(0, 200))
const step = n => `第 ${n} 步`

// ── 设备清单:每设备 1 个 SP(写控)+ 1 个 PV(数采),driverConfig 取自模拟器 /export ──
const nodes = await simNodes()
const devices = []
for (const id of deviceIds) {
  const node = nodes.find(n => n.id === id)
  if (!node) {
    ok(`模拟器上存在设备 ${id}`, false, '未找到')
    continue
  }
  const items = (await simExport(id))?.items ?? []
  const pick = (pred) => {
    const sig = (node.signals ?? []).find(s => isScalar(s) && pred(s))
    return sig ? { sig, item: items.find(i => i.signal === sig.name) } : null
  }
  devices.push({ id, protocol: node.protocol, sp: pick(isSp), pv: pick(s => !isSp(s)) })
}
const usable = devices.filter(d => d.sp?.item?.driverConfig && d.pv?.item?.driverConfig)
ok('每个设备都有可导出的 SP/PV 配对', usable.length === devices.length && devices.length > 0, `设备 ${devices.length} / 可用 ${usable.length}`)

// ── 第 1 步:连通性预检(test-driver;失败也是 HTTP 200 + test.ok=false)──────────
console.log(`\n── ${step(1)} 连通性预检`)
for (const d of usable) {
  const t = await api('POST', '/api/workshop/daq/test-driver', { driver: d.protocol, driverConfig: d.pv.item.driverConfig }, tok)
  check(1, `${d.protocol} test-driver ok`, t.code === 0 && t.data?.test?.ok === true, t.message ?? t.data?.test?.message)
}
{
  const probe = usable[0].pv.item.driverConfig
  const dead = { ...probe }
  // 各协议的"不可达端点":有 port 的改端口,只有 url/endpoint 的改端口
  if (dead.port != null) dead.port = 15099
  if (dead.url) dead.url = String(dead.url).replace(/:\d+\//, ':15099/')
  if (dead.endpoint) dead.endpoint = String(dead.endpoint).replace(/:\d+(?=$|\/)/, ':15099')
  const t = await api('POST', '/api/workshop/daq/test-driver', { driver: usable[0].protocol, driverConfig: dead }, tok)
  check(1, '连通失败时仍是 HTTP 200 / code 0,看 data.test.ok=false', t.code === 0 && t.data?.test?.ok === false, JSON.stringify(t).slice(0, 160))
}

// ── 第 2 步:创建产线(simulated 显式 true;省略即 false)────────────────────────
console.log(`\n── ${step(2)} 创建产线`)
const line = await api('POST', '/api/workshop/dcw/lines', { name: `协议文档校验线-${sfx}`, description: 'verify-protocol-doc', simulated: true }, tok)
const lineId = line.data?.line?.id
check(2, '建产线返回 data.line.id 且 simulated=true', Boolean(lineId) && line.data.line.simulated === true, line.message)
const implicit = await api('POST', '/api/workshop/dcw/lines', { name: `协议文档校验线-默认-${sfx}` }, tok)
check(2, '省略 simulated 时为 false', implicit.data?.line?.simulated === false, implicit.message)
if (implicit.data?.line?.id) await api('DELETE', `/api/workshop/dcw/lines/${implicit.data.line.id}`, undefined, tok)

// ── 第 3 步:创建数采与写控节点 ────────────────────────────────────────────────
console.log(`\n── ${step(3)} 创建数采与写控节点`)
const daq = {}, dcw = {}
for (const d of usable) {
  const pv = d.pv, sp = d.sp
  const q = await api('POST', '/api/workshop/daq', {
    name: `${pv.sig.name}·${sfx}`, lineId, driver: d.protocol, driverConfig: pv.item.driverConfig, templateRef: 'daq-temp-tc',
    unit: pv.sig.unit ?? pv.item.unit ?? '-', min: pv.sig.min ?? 0, max: pv.sig.max ?? 100, decimals: pv.sig.decimals ?? 1, intervalMs: 1000,
    semantics: `协议文档校验 PV(${d.protocol})`,
  }, tok)
  daq[d.id] = q.data?.node?.id
  check(3, `${d.protocol} 建数采节点`, Boolean(daq[d.id]), q.message)
  // 第一个写控节点省略 stepLimit / holdIntervalMs,用来核对文档写的默认值
  const omit = Object.keys(dcw).length === 0
  const w = await api('POST', '/api/workshop/dcw', {
    name: `${sp.sig.name}·${sfx}`, lineId, driver: d.protocol, driverConfig: sp.item.driverConfig, templateRef: 'dcw-temp-sp',
    unit: sp.sig.unit ?? sp.item.unit ?? '-', min: sp.sig.min ?? 0, max: sp.sig.max ?? 100, decimals: sp.sig.decimals ?? 1,
    ...(omit ? {} : { stepLimit: 2, holdIntervalMs: 30000 }),
    semantics: `协议文档校验 SP(${d.protocol})`,
  }, tok)
  dcw[d.id] = w.data?.node?.id
  check(3, `${d.protocol} 建写控节点`, Boolean(dcw[d.id]), w.message)
  if (omit && w.data?.node) {
    const n = w.data.node
    const span = n.max - n.min
    const expect = Number(Math.max(10 ** -n.decimals, span * 0.02).toFixed(n.decimals))
    check(3, `省略 stepLimit 取 max(10^-decimals, 量程 2%) = ${expect}`, n.stepLimit === expect, `实际 ${n.stepLimit}`)
    check(3, '省略 holdIntervalMs 即不做保写;writeLockSeconds 默认 60', n.holdIntervalMs == null && n.writeLockSeconds === 60, `hold=${n.holdIntervalMs} lock=${n.writeLockSeconds}`)
  }
}
{
  const first = usable[0]
  const base = { lineId, driverConfig: first.sp.item.driverConfig, unit: '-', min: 0, max: 100, decimals: 1 }
  const noDriver = await api('POST', '/api/workshop/dcw', { ...base, templateRef: 'dcw-temp-sp', name: `无驱动-${sfx}` }, tok)
  check(3, '带 lineId 却不写 driver → 400 VALIDATION_ERROR', noDriver.status === 400 && /VALIDATION_ERROR/.test(noDriver.code), noDriver.message)
  const noTpl = await api('POST', '/api/workshop/daq', { ...base, driver: first.protocol, name: `无模板-${sfx}` }, tok)
  check(3, '数采节点缺 templateRef → 400', noTpl.status === 400 && /templateRef/.test(noTpl.message ?? ''), noTpl.message)
  const emptyUnit = await api('POST', '/api/workshop/daq', { ...base, driver: first.protocol, templateRef: 'daq-temp-tc', unit: '', name: `空单位-${sfx}` }, tok)
  check(3, '单位为空 → 400', emptyUnit.status === 400, emptyUnit.message)
  const bogus = await api('POST', '/api/workshop/daq', { ...base, driver: first.protocol, templateRef: 'daq-temp-tc', unit: '-', name: `未知键-${sfx}`, driverConfig: { ...first.pv.item.driverConfig, bogusKey: 1 } }, tok)
  check(3, '数采节点带未知 driverConfig 键 → 400 并列出允许键', bogus.status === 400 && /未知键/.test(bogus.message ?? ''), bogus.message?.slice(0, 120))
}

// ── 第 4 步:启动采集(开跑前被产线门控:offline、无 lastError、样本为空)──────────
console.log(`\n── ${step(4)} 启动采集`)
{
  const c = await api('POST', '/api/workshop/daq/controller', { action: 'start' }, tok)
  check(4, '采集总控 running=true', c.data?.controller?.running === true, c.message)
  await sleep(4000)
  const id = daq[usable[0].id]
  const s = await api('GET', `/api/workshop/daq/${id}/samples?bucketMs=1000&limit=5`, undefined, tok)
  check(4, '产线未开跑 → 样本为空(不是驱动故障)', Array.isArray(s.data?.points) && s.data.points.length === 0, `points=${s.data?.points?.length}`)
}

// ── 第 5 步:产品与配方 ────────────────────────────────────────────────────────
console.log(`\n── ${step(5)} 产品与配方`)
const product = await api('POST', '/api/workshop/dcw/products', { name: `协议文档校验产品-${sfx}`, lineId }, tok)
const productId = product.data?.product?.id
check(5, '建产品', Boolean(productId), product.message)
const params = usable.map((d, i) => ({ nodeId: dcw[d.id], value: i === 0 ? 152 : Number(((d.sp.sig.min ?? 0) + (d.sp.sig.max ?? 100)) / 2), min: d.sp.sig.min ?? 0, max: d.sp.sig.max ?? 100, stepLimit: 2 }))
const recipe = await api('POST', '/api/workshop/dcw/recipes', {
  name: `协议文档校验配方-${sfx}`, productId, lineId, params,
  daqWindows: usable.map(d => ({ nodeId: daq[d.id], min: d.pv.sig.min ?? 0, max: d.pv.sig.max ?? 100 })),
}, tok)
const recipeId = recipe.data?.recipe?.id
check(5, '建配方(version 从 1 起)', Boolean(recipeId) && recipe.data.recipe.version === 1, recipe.message)

// ── 第 6 步:开跑与回读 ────────────────────────────────────────────────────────
console.log(`\n── ${step(6)} 开跑与回读`)
const startedAt = Date.now()
const start = await api('POST', `/api/workshop/dcw/lines/${lineId}/start`, { recipeId }, tok)
const ack = start.data?.run?.ackSummary
check(6, `开跑逐参数回执 total=${usable.length}`, start.code === 0 && ack?.total === usable.length && ack.failed === 0, `${start.code} ${start.message ?? ''} ${JSON.stringify(ack ?? {})}`)
{
  const st = await api('GET', `/api/workshop/dcw/lines/${lineId}`, undefined, tok)
  check(6, 'GET /dcw/lines/:id 的 data.state.active=true 且带 runId', st.data?.state?.active === true && Boolean(st.data?.state?.runId), JSON.stringify(st.data?.state ?? {}).slice(0, 120))
  for (const d of usable) {
    const r = await api('POST', `/api/workshop/dcw/${dcw[d.id]}/read`, {}, tok)
    const canRead = !['mqtt', 'http'].includes(d.protocol)
    check(6, `${d.protocol} read → ok=${canRead}`, r.data?.read?.ok === canRead, r.data?.read?.message ?? r.message)
  }
  // 开跑后采集恢复
  const id = daq[usable[0].id]
  const got = await pollUntil(async () => {
    const s = await api('GET', `/api/workshop/daq/${id}/samples?bucketMs=1000&limit=5`, undefined, tok)
    return (s.data?.points ?? []).length > 0
  }, { timeoutMs: 30000, stepMs: 2000, label: '开跑后出数' }).then(() => true).catch(() => false)
  check(4, '开跑后数采自动出数', got, '30s 内样本仍为空')
}

// ── 第 7 步:受治理下发(拒绝码与判定顺序)──────────────────────────────────────
console.log(`\n── ${step(7)} 受治理下发`)
{
  const [d0, d1, d2, d3] = usable
  if (d1) {
    const n = (await api('GET', `/api/workshop/dcw/${dcw[d1.id]}`, undefined, tok)).data?.node ?? {}
    const r = await api('POST', `/api/workshop/dcw/${dcw[d1.id]}/write`, { value: n.max + (n.max - n.min) * 10 }, tok)
    check(7, '越界 → 400 NODE_RANGE_EXCEEDED', r.status === 400 && r.code === 'NODE_RANGE_EXCEEDED', `${r.status} ${r.code} ${r.message ?? ''}`)
  }
  if (d2) {
    const r = await api('POST', `/api/workshop/dcw/${dcw[d2.id]}/write`, { value: 999999 }, tok)
    // 步长先于 60s 间隔判定;但越界更先:用"量程内、超过步长"的值才命中 STEP_LIMIT_EXCEEDED
    const n = (await api('GET', `/api/workshop/dcw/${dcw[d2.id]}`, undefined, tok)).data?.node ?? {}
    const r2 = await api('POST', `/api/workshop/dcw/${dcw[d2.id]}/write`, { value: Math.min(n.max, n.value + (n.stepLimit ?? 1) * 3) }, tok)
    check(7, '量程内但超过步长 → 409 STEP_LIMIT_EXCEEDED(先于 60s 间隔)', r2.status === 409 && r2.code === 'STEP_LIMIT_EXCEEDED', `${r2.status} ${r2.code} ${r2.message ?? ''}`)
    check(7, '越界值优先被判为 400(即使同时超步长)', r.status === 400 && /RANGE_EXCEEDED/.test(r.code ?? ''), `${r.status} ${r.code}`)
  }
  if (d3) {
    const r = await api('POST', `/api/workshop/dcw/${dcw[d3.id]}/write`, { value: 'abc' }, tok)
    check(7, '非数值 → 400 VALIDATION_ERROR', r.status === 400 && r.code === 'VALIDATION_ERROR', `${r.status} ${r.code} ${r.message ?? ''}`)
  }
  // 60s 间隔从配方下发算起:刚开跑立即写 → 429;等满后同一步长写成功
  const n0 = (await api('GET', `/api/workshop/dcw/${dcw[d0.id]}`, undefined, tok)).data?.node ?? {}
  const next = Math.min(n0.max, n0.value + Math.min(2, n0.stepLimit ?? 2))
  const early = await api('POST', `/api/workshop/dcw/${dcw[d0.id]}/write`, { value: next }, tok)
  check(7, '距配方下发不足 60s → 429 WRITE_INTERVAL_NOT_ELAPSED', early.status === 429 && early.code === 'WRITE_INTERVAL_NOT_ELAPSED', `${early.status} ${early.code} ${early.message ?? ''}`)
  const wait = Math.max(0, 61_000 - (Date.now() - startedAt))
  console.log(`   等待写入间隔过去(${Math.round(wait / 1000)}s)…`)
  await sleep(wait)
  const late = await api('POST', `/api/workshop/dcw/${dcw[d0.id]}/write`, { value: next }, tok)
  const ackLevel = late.data?.outcome?.ack
  check(7, `间隔过后写入成功(${ackLevel})`, late.code === 0 && late.data?.outcome?.ok === true, `${late.status} ${late.code} ${late.message ?? ''}`)
  check(7, `${d0.protocol} 的回执等级符合文档`, ['modbus-tcp', 'modbus-rtu', 'opcua'].includes(d0.protocol) ? ackLevel === 'readback-verified' : ['transport-ack', 'echo-ack'].includes(ackLevel), `ack=${ackLevel}`)
}

// ── 第 8 步:创建并绑定频道 ───────────────────────────────────────────────────
console.log(`\n── ${step(8)} 创建并绑定频道`)
const channels = []
let memberAgentId
{
  const t = await api('GET', '/api/workshop/channel-templates', undefined, tok)
  const list = Array.isArray(t.data) ? t.data : (t.data?.templates ?? [])
  check(8, `内置模板清单可读(${list.length} 个,含 chtpl-generic-optimize-default)`, list.some(x => x.id === 'chtpl-generic-optimize-default'), `${list.length}`)
  const inst = await api('POST', '/api/workshop/channel-templates/chtpl-generic-optimize-default/instantiate', {
    name: `协议文档校验-模板频道-${sfx}`, channelMode: 'production_line_integrated', bindLineId: lineId, controlPolicy: 'hitl_governed',
  }, tok)
  const instId = inst.data?.channelId
  channels.push(instId)
  check(8, '模板实例化返回 data.channelId', Boolean(instId), inst.message)
  const g = await api('GET', `/api/workshop/channels/${instId}`, undefined, tok)
  check(8, '实例化频道:channelMode=production_line_integrated 且 lineId 正确', g.data?.channelMode === 'production_line_integrated' && g.data?.lineId === lineId, `${g.data?.channelMode} ${g.data?.lineId}`)
  const members = await api('GET', `/api/workshop/channels/${instId}/agents`, undefined, tok)
  const lead = (members.data ?? []).find(a => a.role === 'lead')
  memberAgentId = lead?.id ?? null
  check(8, '成员实例 id 可从 GET /channels/:id/agents 取到(lead)', Boolean(memberAgentId), JSON.stringify(members.data ?? []).slice(0, 120))

  const direct = await api('POST', '/api/workshop/channels', { name: `协议文档校验-直建频道-${sfx}`, channelMode: 'production_line_integrated', lineId, leadAgent: { name: `值班长-${sfx}`, harness: 'mock' } }, tok)
  const directId = direct.data?.channelId
  channels.push(directId)
  check(8, '直接创建返回 channelId / leadAgentId', Boolean(directId) && Boolean(direct.data?.leadAgentId), direct.message)

  const un = await api('PUT', `/api/workshop/channels/${directId}/line`, { lineId: null }, tok)
  check(8, 'PUT line {lineId:null} 解绑', un.code === 0 && !un.data?.channel?.lineId, un.message)
  const modeGeneric = await api('PATCH', `/api/workshop/channels/${directId}`, { channelMode: 'generic' }, tok)
  check(8, 'PATCH channelMode=generic', modeGeneric.data?.channelMode === 'generic', modeGeneric.message)
  const rebind = await api('PUT', `/api/workshop/channels/${directId}/line`, { lineId }, tok)
  const modeBack = await api('PATCH', `/api/workshop/channels/${directId}`, { channelMode: 'production_line_integrated' }, tok)
  check(8, '重新绑线并切回 production_line_integrated', rebind.data?.lineId === lineId && modeBack.data?.channelMode === 'production_line_integrated', `${rebind.message} ${modeBack.message}`)

  // 直建频道此刻未绑产品 → 集成会话必须被拒
  const sess = await api('POST', `/api/workshop/channels/${directId}/sessions`, {}, tok)
  check(8, '未绑产品的集成频道发起会话 → 400 SESSION_PRODUCT_REQUIRED', sess.status === 400 && sess.code === 'SESSION_PRODUCT_REQUIRED', `${sess.status} ${sess.code} ${sess.message ?? ''}`)
  const p0 = await api('GET', `/api/workshop/channels/${directId}/products`, undefined, tok)
  check(8, '产品绑定初值 productIds=[] / revision=0', Array.isArray(p0.data?.productIds) && p0.data.productIds.length === 0 && p0.data.revision === 0, JSON.stringify(p0.data))
  const p1 = await api('PUT', `/api/workshop/channels/${directId}/products`, { expectedRevision: p0.data?.revision, productIds: [productId] }, tok)
  check(8, 'PUT products 成功后 revision 递增', p1.data?.revision === 1 && p1.data?.productIds?.includes(productId), p1.message)
  const stale = await api('PUT', `/api/workshop/channels/${directId}/products`, { expectedRevision: p0.data?.revision, productIds: [productId] }, tok)
  check(8, '过期 revision → 409 CHANNEL_PRODUCT_BINDING_STALE', stale.status === 409 && stale.code === 'CHANNEL_PRODUCT_BINDING_STALE', `${stale.status} ${stale.code}`)
}

// ── 第 9 步:Agent 绑定 ───────────────────────────────────────────────────────
console.log(`\n── ${step(9)} Agent 绑定`)
const bindings = []
{
  const d0 = usable[0]
  const rd = await api('POST', '/api/workshop/agent-tools/bindings', { agentId: memberAgentId, nodeId: daq[d0.id], kind: 'daq', mode: 'auto' }, tok)
  if (rd.data?.binding?.id) bindings.push(rd.data.binding.id)
  check(9, '数采绑定可直接 auto', rd.data?.binding?.mode === 'auto', rd.message)
  const wr = await api('POST', '/api/workshop/agent-tools/bindings', { agentId: memberAgentId, nodeId: dcw[d0.id], kind: 'dcw', mode: 'auto' }, tok)
  const wb = wr.data?.binding
  if (wb?.id) bindings.push(wb.id)
  check(9, '写绑定即使请求 auto 也以 manual 创建,并带 modeForced', wb?.mode === 'manual' && wr.data?.modeForced === 'manual', JSON.stringify(wr.data ?? {}).slice(0, 160))
  if (wb?.id) {
    const noConfirm = await api('PATCH', `/api/workshop/agent-tools/bindings/${wb.id}`, { mode: 'auto' }, tok)
    check(9, '切 auto 不带 confirm → 400 MODE_CONFIRM_REQUIRED', noConfirm.status === 400 && noConfirm.code === 'MODE_CONFIRM_REQUIRED', `${noConfirm.status} ${noConfirm.code}`)
    const yes = await api('PATCH', `/api/workshop/agent-tools/bindings/${wb.id}`, { mode: 'auto', confirm: true }, tok)
    check(9, '带 confirm:true 切到 auto', yes.data?.binding?.mode === 'auto', yes.message)
  }
  const rc = await api('POST', '/api/workshop/agent-tools/bindings', { agentId: memberAgentId, nodeId: recipeId, kind: 'recipe', mode: 'manual' }, tok)
  if (rc.data?.binding?.id) bindings.push(rc.data.binding.id)
  check(9, '配方绑定 kind=recipe(nodeId 传配方 id)', rc.data?.binding?.kind === 'recipe', rc.message)
  const ap = await api('GET', '/api/workshop/agent-tools/approvals', undefined, tok)
  check(9, 'GET /agent-tools/approvals 返回 {approvals:[…]}', Array.isArray(ap.data?.approvals), JSON.stringify(ap.data ?? {}).slice(0, 80))
}

// ── 第 10 步:产线授权 ────────────────────────────────────────────────────────
console.log(`\n── ${step(10)} 产线授权`)
let extraUserId
let extraTok
{
  const email = `doc-verify-${sfx}@example.com`
  const reg = await api('POST', '/api/users/register', { name: `自助注册-${sfx}`, email, password: `Probe!${sfx}Aa1` })
  check(10, '自助注册默认关闭 → 403 REGISTRATION_CLOSED', reg.status === 403 && reg.code === 'REGISTRATION_CLOSED', `${reg.status} ${reg.code}`)
  const created = await api('POST', '/api/users', { name: `docverify-${sfx}`, email, password: `Probe!${sfx}Aa1`, role: 'user', status: 'active' }, tok)
  extraUserId = created.data?.id
  check(10, '管理员创建普通用户', Boolean(extraUserId), created.message)
  const lg = await api('POST', '/api/users/login', { email, password: `Probe!${sfx}Aa1` })
  extraTok = lg.data?.token
  check(10, '普通用户可登录', Boolean(extraTok), lg.message)
  if (extraTok) {
    const w = await api('POST', `/api/workshop/dcw/${dcw[usable[0].id]}/write`, { value: 1 }, extraTok)
    check(10, '无授权写设定值 → 403 LINE_FORBIDDEN', w.status === 403 && w.code === 'LINE_FORBIDDEN', `${w.status} ${w.code}`)
    const mk = await api('POST', '/api/workshop/dcw/lines', { name: `普通用户建线-${sfx}`, simulated: true }, extraTok)
    check(10, '普通用户建产线 → 403 FORBIDDEN_ROLE', mk.status === 403 && mk.code === 'FORBIDDEN_ROLE', `${mk.status} ${mk.code}`)
    const ch = await api('POST', '/api/workshop/channels', { name: `普通用户频道-${sfx}` }, extraTok)
    if (ch.data?.channelId) channels.push(ch.data.channelId)
    const chLine = await api('POST', '/api/workshop/channels', { name: `普通用户绑线频道-${sfx}`, channelMode: 'production_line_integrated', lineId }, extraTok)
    check(10, '普通用户可建不绑线的频道,但绑线要 403 LINE_FORBIDDEN', Boolean(ch.data?.channelId) && chLine.status === 403 && chLine.code === 'LINE_FORBIDDEN', `${ch.code} / ${chLine.status} ${chLine.code}`)
    const grant = await api('PUT', '/api/workshop/permissions', { userId: extraUserId, grants: [{ lineId, mode: 'operate' }] }, tok)
    check(10, '授予 operate', grant.data?.grants?.some(g => g.lineId === lineId && g.mode === 'operate'), grant.message)
    const w2 = await api('POST', `/api/workshop/dcw/${dcw[usable[0].id]}/write`, { value: 1 }, extraTok)
    check(10, '授权后不再被 403 拒绝(越界值由量程层接手 → 400)', w2.status !== 403, `${w2.status} ${w2.code}`)
    const revoke = await api('PUT', '/api/workshop/permissions', { userId: extraUserId, grants: [{ lineId, mode: null }] }, tok)
    check(10, 'mode:null 撤销授权', Array.isArray(revoke.data?.grants) && revoke.data.grants.length === 0, JSON.stringify(revoke.data?.grants))
  }
}

// ── 第 11 步:停线与拆除 ──────────────────────────────────────────────────────
console.log(`\n── ${step(11)} 停线与拆除`)
{
  const stop = await api('POST', `/api/workshop/dcw/lines/${lineId}/stop`, {}, tok)
  check(11, '停线后 data.line.active=false', stop.code === 0 && stop.data?.line?.active === false, stop.message)
  for (const id of bindings) await api('DELETE', `/api/workshop/agent-tools/bindings/${id}`, undefined, tok)
  for (const id of channels.filter(Boolean)) await api('DELETE', `/api/workshop/channels/${id}`, undefined, tok)
  if (recipeId) await api('DELETE', `/api/workshop/dcw/recipes/${recipeId}`, undefined, tok)
  for (const id of Object.values(dcw).filter(Boolean)) await api('DELETE', `/api/workshop/dcw/${id}`, undefined, tok)
  for (const id of Object.values(daq).filter(Boolean)) await api('DELETE', `/api/workshop/daq/${id}`, undefined, tok)
  if (productId) await api('DELETE', `/api/workshop/dcw/products/${productId}`, undefined, tok)
  if (lineId) await api('DELETE', `/api/workshop/dcw/lines/${lineId}`, undefined, tok)
  if (extraUserId) await api('DELETE', `/api/users/${extraUserId}`, undefined, tok)
  const lines = await api('GET', '/api/workshop/dcw/lines', undefined, tok)
  const agg = await api('GET', '/api/workshop/dcw', undefined, tok)
  const dl = await api('GET', '/api/workshop/daq', undefined, tok)
  const gone = !(lines.data?.lines ?? []).some(l => l.id === lineId)
    && !(agg.data?.nodes ?? []).some(n => Object.values(dcw).includes(n.id))
    && !(dl.data?.nodes ?? []).some(n => Object.values(daq).includes(n.id))
  check(11, '按依赖顺序拆除后:产线/写控/数采节点均已不在列表', gone, '仍有残留')
}

summary('协议文档校验(connection-protocol.md 11 步)')
