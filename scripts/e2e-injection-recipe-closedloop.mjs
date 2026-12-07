#!/usr/bin/env node
/**
 * 注塑真实场景闭环(2026-10-18):recipe_trial 多轮保压寻优 → HITL → 65s 工艺响应
 * → DAQ 复测 → 达标 recipe_update 固化(v2);不达标恢复基线。
 *
 * 前置:已运行的隔离平台 + PLC 模拟器注塑产线(scripts/_provision-injection-line.mjs),
 *       频道内存在启用的「工艺优化」worker;env: AW_BASE / AW_TOKEN。
 * 运行:npm run test:e2e-injection
 */
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const BASE = process.env.AW_BASE ?? 'http://127.0.0.1:3000'
const TOKEN = process.env.AW_TOKEN
if (!TOKEN) throw new Error('AW_TOKEN required')
const H = { 'authorization': `Bearer ${TOKEN}`, 'content-type': 'application/json' }
process.env.NO_PROXY = '127.0.0.1,localhost'
const sleep = ms => new Promise(r => setTimeout(r, ms))
const results = []
const ok = (id, name, cond, detail = '') => {
  results.push({ id, name, pass: Boolean(cond), detail: String(detail).slice(0, 500) })
  console.log(`${cond ? '✔' : '✖'} [${id}] ${name}${cond ? '' : ` — ${String(detail).slice(0, 500)}`}`)
}
const api = async (method, path, body, timeoutMs = 180_000) => {
  const r = await fetch(BASE + path, { method, headers: H, body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(timeoutMs) })
  return { status: r.status, ...(await r.json().catch(() => ({}))) }
}
const unwrap = r => r?.data ?? null
const invText = r => String(r?.data?.result?.text ?? r?.result?.text ?? r?.data?.text ?? '')
const invErr = r => Boolean(r?.data?.result?.isError ?? r?.result?.isError ?? r?.data?.isError)
const invoke = (agentId, tool, args, timeoutMs = 240_000) => api('POST', '/api/workshop/agent-tools/invoke', { agentId, tool, args }, timeoutMs)
const pendingIds = async () => new Set((unwrap(await api('GET', '/api/workshop/hitl/pending'))?.items ?? []).map(x => x.id))
const approve = card => api('POST', '/api/workshop/hitl/respond', { kind: 'dcw-approval', id: card.id, confirmed: true, choice: 0, comment: '注塑真实闭环 E2E 批准' })
async function invokeApproved(agentId, tool, args, label) {
  const known = await pendingIds()
  const p = invoke(agentId, tool, args)
  let card = null
  for (let i = 0; i < 90 && !card; i++) {
    await sleep(1000)
    const items = unwrap(await api('GET', '/api/workshop/hitl/pending'))?.items ?? []
    card = items.find(x => !known.has(x.id) && String(x.nodeId ?? '').startsWith('recipe:')) ?? null
  }
  if (card) await approve(card)
  const r = await p
  console.log(`  [${label}] hitl=${card?.id ?? '(无)'} isError=${invErr(r)} ${invText(r).slice(0, 260)}`)
  return { r, card }
}
const qualityOf = (d) => {
  const idOf = id => (id ? d?.nodes?.find(n => n.id === id) : undefined)
  const w = idOf(partWeight)
  const f = idOf(flashRate)
  const s = idOf(sinkMark)
  const m = idOf(meltTemp)
  const nodes = [w, f, s, m].filter(Boolean)
  const times = nodes.map(n => Date.parse(String(n?.lastAt ?? ''))).filter(Number.isFinite)
  return {
    weight: Number(w?.value),
    flash: Number(f?.value),
    sink: Number(s?.value),
    melt: m ? Number(m.value) : NaN,
    lastAt: times.length > 0 ? Math.max(...times) : 0,
    offline: nodes.length === 0 || nodes.some(n => n.state === 'offline' || n.state === 'error'),
  }
}
const qualityOk = (q) => {
  const meltOk = !Number.isFinite(q.melt) || (q.melt >= 235 && q.melt <= 262)
  return Number.isFinite(q.weight) && q.weight >= 32.15 && q.weight <= 32.85 && q.flash <= 0.4 && q.sink <= 1.5 && meltOk
}
const qText = q => `weight=${q.weight}g flash=${q.flash}% sink=${q.sink}% melt=${Number.isFinite(q.melt) ? q.melt : '-'}℃`

const dcw = unwrap(await api('GET', '/api/workshop/dcw'))
const daq = unwrap(await api('GET', '/api/workshop/daq'))
const line = dcw.lines.find(l => /注塑/.test(l.name)) ?? dcw.lines.find(l => /injection/i.test(l.name))
const dcwOf = re => dcw.nodes.find(n => n.lineId === line.id && re.test(`${n.name} ${n.id}`))
const daqOf = re => daq.nodes.find(n => n.lineId === line.id && re.test(`${n.name} ${n.id}`))
const holdPressure = dcwOf(/hold-pressure|保压压力/i)
const holdTime = dcwOf(/hold-time|保压时间/i)
const partWeight = daqOf(/part-weight|制品克重|克重/i)?.id
const flashRate = daqOf(/flash-rate|飞边率|飞边/i)?.id
const sinkMark = daqOf(/sink-mark|缩痕/i)?.id
const meltTemp = daqOf(/melt-temp|熔体温度|熔温/i)?.id
const recipes = unwrap(await api('GET', '/api/workshop/dcw/recipes'))
const recipe = recipes.recipes.find(r => r.lineId === line.id && r.params.some(p => p.nodeId === holdTime.id))
const channels = unwrap(await api('GET', '/api/workshop/channels'))
const channelList = channels.channels ?? channels
let channel = null
let optimizer = null
for (const c of channelList.filter(x => /注塑/.test(x.name))) {
  const ag = unwrap(await api('GET', `/api/workshop/channels/${c.id}/agents`))
  const cand = (ag.agents ?? ag).find(a => a.role === 'worker' && /工艺优化/.test(a.name) && a.enabled)
  if (cand) {
    channel = c
    optimizer = cand
    break
  }
}
if (!channel || !optimizer) throw new Error('未找到含启用「工艺优化」worker 的注塑频道;请先运行注塑场景供给/真实闭环准备')
if (!line || !holdPressure || !holdTime || !partWeight || !flashRate || !sinkMark || !recipe || !optimizer) throw new Error('scenario assets missing')
const basePressure = Number(recipe.params.find(p => p.nodeId === holdPressure.id)?.value)
const baseTime = Number(recipe.params.find(p => p.nodeId === holdTime.id)?.value)
const pressMax = Number(holdPressure.max)
await api('POST', '/api/workshop/agent-tools/bindings', { agentId: optimizer.id, nodeId: recipe.id, kind: 'recipe', mode: 'manual' })

// 夹具陈旧修正(2026-12-08):c4697373(2026-10-31)起,Agent 发起的 recipe_trial 下发统一
// 以 source='agent' 落账(recipes.ts「trial 曾是唯一入口,导致 recipe_apply 的非 trial 写入
// 被记成 recipe(治理旁路)」),因此 trial 写入与直写一样受写咽喉的节点单步上限卡控
// (write.ts agent/manual 分支 assertStepLimit;节点缺省 stepLimit=(max-min)*2%,本节点 1.8bar,
// 见 dcw-node.ts fallbackStep)。本脚本旧版硬编码 +5bar/步、整段回退,均会 409 STEP_LIMIT_EXCEEDED
// ——这是治理收紧后的正确拒绝,不是缺陷;夹具改为读取节点生效单步上限并在限内分级推进。
// 治理面(HITL 批准/60s 写间隔/试验节拍/量程)全部原样生效,断言语义未放宽。
const nodeStepLimit = async (nodeId) => {
  const r = await api('GET', `/api/workshop/dcw/${encodeURIComponent(nodeId)}`)
  const lim = Number(r?.data?.node?.stepLimit)
  return Number.isFinite(lim) && lim > 0 ? lim : null
}
const pressLimit = await nodeStepLimit(holdPressure.id)
const timeLimit = await nodeStepLimit(holdTime.id)
// 单步推进量:生效上限×0.95 并按节点分辨率取整(与写咽喉同一限值语义);无配置限值时退回旧设计步幅
const pressStep = pressLimit != null ? Number((pressLimit * 0.95).toFixed(pressureOfDecimals())) : 5
const timeStep = timeLimit != null ? Number((timeLimit * 0.95).toFixed(1)) : 1
function pressureOfDecimals() {
  return Number.isFinite(Number(holdPressure.decimals)) ? Number(holdPressure.decimals) : 1
}
// 分级路径:from→to 按 step 拆成多步(每步都过完整 trial+HITL+65s 复测),收尾精确到 to
const gradedTargets = (from, to, step) => {
  const out = []
  if (to > from) for (let v = Number((from + step).toFixed(1)); v < to; v = Number((v + step).toFixed(1))) out.push(Number(v.toFixed(1)))
  else for (let v = Number((from - step).toFixed(1)); v > to; v = Number((v - step).toFixed(1))) out.push(Number(v.toFixed(1)))
  out.push(Number(to.toFixed(1)))
  return out
}

async function readState() {
  const d = unwrap(await api('GET', '/api/workshop/dcw'))
  const p = Number(d.nodes.find(n => n.id === holdPressure.id)?.value)
  const t = Number(d.nodes.find(n => n.id === holdTime.id)?.value)
  const q = qualityOf(unwrap(await api('GET', '/api/workshop/daq')))
  return { p, t, q }
}
async function trial(params, hypothesis, label) {
  const startedAt = Date.now()
  const { r, card } = await invokeApproved(optimizer.id, 'recipe_trial', { recipe_id: recipe.id, params, hypothesis, emergency: true }, label)
  await sleep(65_000)
  const st = await readState()
  return { r, card, startedAt, ...st }
}
const freshEnough = (q, sinceMs) => !q.offline && q.lastAt >= sinceMs - 5000

let st = await readState()
ok('P1', '场景/配方/worker 就绪', Boolean(line.id && recipe.id && optimizer.id) && st.q.weight > 0, `line=${line.id} recipe=${recipe.id} optimizer=${optimizer.id} ${qText(st.q)}`)

// 回到配方基线,保证本次闭环从确定工况开始(Agent 试验写入受单步上限卡控 → 跨多步恢复分级推进)
if (st.p !== basePressure || st.t !== baseTime) {
  let okRestore = true
  let cardSeen = false
  let startedAt = Date.now()
  for (const target of gradedTargets(st.p, basePressure, pressStep)) {
    const r = await trial([{ node_id: holdPressure.id, value: target }, { node_id: holdTime.id, value: st.t }], `真实闭环 P2:恢复配方基线,保压 ${st.p}→${target}bar(分级,单步上限内);65s 后 DAQ 复测。`, 'restore baseline')
    okRestore = okRestore && !invErr(r.r)
    cardSeen = cardSeen || Boolean(r.card)
    startedAt = r.startedAt
    st = { p: r.p, t: r.t, q: r.q }
  }
  for (const target of gradedTargets(st.t, baseTime, timeStep)) {
    const r = await trial([{ node_id: holdPressure.id, value: st.p }, { node_id: holdTime.id, value: target }], `真实闭环 P2:恢复配方基线,保压时间 ${st.t}→${target}s(分级,单步上限内);65s 后 DAQ 复测。`, 'restore baseline')
    okRestore = okRestore && !invErr(r.r)
    cardSeen = cardSeen || Boolean(r.card)
    startedAt = r.startedAt
    st = { p: r.p, t: r.t, q: r.q }
  }
  ok('P2', '恢复基线并完成 65s 复测', okRestore && st.p === basePressure && st.t === baseTime && cardSeen && freshEnough(st.q, startedAt), `${qText(st.q)} p=${st.p} t=${st.t} lastAt=${new Date(st.q.lastAt).toISOString()}`)
}
else {
  ok('P2', '当前已在配方基线', true, `${qText(st.q)} p=${st.p} t=${st.t}`)
}
const baseline = { ...st }

// 保压按节点单步上限逐级推进,最多 16 轮(每轮 HITL + 65s 复测;入窗即停)
let best = { p: st.p, q: st.q }
let final = null
for (let i = 1; i <= 16; i++) {
  const target = Number(Math.min(pressMax, baseline.p + pressStep * i).toFixed(1))
  if (target <= baseline.p) break
  const prevBest = { ...best }
  const r = await trial([{ node_id: holdPressure.id, value: target }], `真实闭环 P3-${i}:克重 ${st.q.weight}g、缩痕 ${st.q.sink}%,保压 ${st.p}→${target}bar(单变量,单步上限内);65s 后 DAQ 复测。`, `pressure step #${i}`)
  ok(`P3-${i}`, `保压 ${target}bar 试验经 HITL 并设备证实`, !invErr(r.r) && r.p === target && Boolean(r.card) && freshEnough(r.q, r.startedAt), `${qText(r.q)} p=${r.p} lastAt=${new Date(r.q.lastAt).toISOString()} ${invText(r.r).slice(0, 160)}`)
  if (r.p !== target) break
  st = { p: r.p, t: r.t, q: r.q }
  if (qualityOk(r.q)) {
    final = { ...r, target }
    break
  }
  if (r.q.weight > 32.85) {
    // 过冲:退回上一轮压力
    const back = await trial([{ node_id: holdPressure.id, value: prevBest.p }], `真实闭环 P3-${i} 纠偏:克重 ${r.q.weight}g 越过上限 32.85,退回 ${prevBest.p}bar。`, `pressure overshoot back`)
    st = { p: back.p, t: back.t, q: back.q }
    final = back
    break
  }
  best = { p: r.p, q: r.q }
}

// 若保压仍不足,分级补偿保压时间至基线 +1s(每步在单步上限内,过完整 HITL+复测)
if (!final || !qualityOk(final.q ?? st.q)) {
  if (!(final?.q && qualityOk(final.q))) {
    const targetT = Number((baseTime + 1).toFixed(1))
    let okP4 = true
    let cardP4 = false
    let startedP4 = Date.now()
    for (const tt of gradedTargets(st.t, targetT, timeStep)) {
      const r = await trial([{ node_id: holdPressure.id, value: st.p }, { node_id: holdTime.id, value: tt }], `真实闭环 P4:保压寻优后 ${qText(st.q)} 仍未全窗,分级补偿保压时间 ${st.t}→${tt}s(单步上限内);65s 后 DAQ 复测。`, 'hold-time compensate')
      okP4 = okP4 && !invErr(r.r)
      cardP4 = cardP4 || Boolean(r.card)
      startedP4 = r.startedAt
      st = { p: r.p, t: r.t, q: r.q }
    }
    final = { p: st.p, t: st.t, q: st.q }
    ok('P4', '保压时间补偿试验经 HITL 并复测', okP4 && st.t === targetT && cardP4 && freshEnough(st.q, startedP4), `${qText(st.q)} t=${st.t} lastAt=${new Date(st.q.lastAt).toISOString()}`)
  }
}

const finalQ = final?.q ?? st.q
const finalOk = qualityOk(finalQ)
ok('P5', '最终质量入窗(克重/飞边/缩痕/熔温,DAQ 新鲜)', finalOk && freshEnough(finalQ, Date.now() - 120_000), `${qText(finalQ)} lastAt=${new Date(finalQ.lastAt).toISOString()} offline=${finalQ.offline}`)

let update = null
if (finalOk) {
  const cur = await readState()
  update = await invokeApproved(optimizer.id, 'recipe_update', {
    recipe_id: recipe.id,
    params: [{ node_id: holdPressure.id, value: cur.p }, { node_id: holdTime.id, value: cur.t }],
    reason: `真实闭环复测达标(${qText(cur.q)}),固化保压 ${cur.p}bar/保压时间 ${cur.t}s;依据多轮 HITL 批准的 recipe_trial 与 65s DAQ 复测。`,
  }, 'recipe_update keep')
  const rec = (unwrap(await api('GET', '/api/workshop/dcw/recipes'))?.recipes ?? []).find(r => r.id === recipe.id)
  const persisted = Boolean(rec) && Number(rec.version ?? 1) >= 2
    && Number(rec.params.find(p => p.nodeId === holdPressure.id)?.value) === cur.p
    && Number(rec.params.find(p => p.nodeId === holdTime.id)?.value) === cur.t
  ok('P6', '达标配方固化(v2 且参数独立回读)', !invErr(update.r) && Boolean(update.card) && persisted, `v=${rec?.version} p=${rec?.params?.find(p => p.nodeId === holdPressure.id)?.value} t=${rec?.params?.find(p => p.nodeId === holdTime.id)?.value} ${invText(update.r).slice(0, 200)}`)
}
else {
  // 分级恢复基线(单步上限内逐级,每步完整 HITL+复测),保护现场
  let okBack = true
  let cardBack = false
  let startedBack = Date.now()
  for (const target of gradedTargets(st.p, basePressure, pressStep)) {
    const back = await trial([{ node_id: holdPressure.id, value: target }, { node_id: holdTime.id, value: st.t }], `真实闭环 P6:最终 ${qText(finalQ)} 未入窗,分级恢复基线保压 ${st.p}→${target}bar(单步上限内)保护现场;65s 后复测。`, 'corrective restore')
    okBack = okBack && !invErr(back.r)
    cardBack = cardBack || Boolean(back.card)
    startedBack = back.startedAt
    st = { p: back.p, t: back.t, q: back.q }
  }
  for (const target of gradedTargets(st.t, baseTime, timeStep)) {
    const back = await trial([{ node_id: holdPressure.id, value: st.p }, { node_id: holdTime.id, value: target }], `真实闭环 P6:恢复基线保压时间 ${st.t}→${target}s(单步上限内);65s 后复测。`, 'corrective restore')
    okBack = okBack && !invErr(back.r)
    cardBack = cardBack || Boolean(back.card)
    startedBack = back.startedAt
    st = { p: back.p, t: back.t, q: back.q }
  }
  ok('P6', '未达标时恢复基线并复测', okBack && st.p === basePressure && st.t === baseTime && cardBack && freshEnough(st.q, startedBack), `${qText(st.q)} p=${st.p} t=${st.t}`)
}

const jr = await invoke(optimizer.id, 'dcw_journal', { recipe_id: recipe.id, limit: 30 })
const rl = await invoke(optimizer.id, 'recipe_log', { recipe_id: recipe.id, minutes: 60, limit: 30 })
const jrTxt = invText(jr)
const rlTxt = invText(rl)
ok('P7', '写控/配方日志可追溯', !invErr(jr) && !invErr(rl) && jrTxt.trim().length > 10 && /配方|下发|试验|优化|变更/.test(rlTxt), `${jrTxt.slice(0, 160)} | ${rlTxt.slice(0, 160)}`)

const outDir = join('bench', 'results', `injection-pressure-loop-${new Date().toISOString().replace(/[:.]/g, '-')}`)
mkdirSync(outDir, { recursive: true })
writeFileSync(join(outDir, 'summary.json'), JSON.stringify({ at: new Date().toISOString(), base: BASE, line: line.id, recipe: recipe.id, optimizer: optimizer.id, baseline, final: finalQ, finalOk, update: update ? invText(update.r) : null, journal: invText(jr), recipeLog: invText(rl), results }, null, 2))
console.log(`\n═══ 结论:${results.every(r => r.pass) ? 'PASS' : 'FAIL'}(${results.filter(r => r.pass).length}/${results.length}) out=${outDir} ═══`)
process.exit(results.every(r => r.pass) ? 0 : 1)
