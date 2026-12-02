/**
 * 把上一轮实验结束后的产线（320 m/min / 261 rpm / 0.5 µm）经平台写入口恢复到实验基线
 * 300 m/min / 245 rpm / 0.8 µm。属于实验前的整理动作，不是实验证据，每一步都记录在案。
 *
 *   线速 320 → 300：产线侧本地 HMI 写（LCS08，不经平台；平台缓存按产线周期回读刷新）
 *   泵 261 → 245：平台写（dw-45b69165），同时刷新平台缓存
 *   控制带 0.5 → 0.6 → 0.7 → 0.8：平台写（dw-81bdc688），平台单步上限 0.1，同一节点两次写入间隔 62 s
 * 最后等平台数采与产线都稳定在厚度 25.00 ± 0.05（连续 10 个样本）才算完成。
 *
 * 用法：node tools/restore-baseline.mjs <evidence-dir>
 */
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const OUT = process.argv[2]
if (!OUT) throw new Error('用法: node tools/restore-baseline.mjs <evidence-dir>')
mkdirSync(OUT, { recursive: true })

const TWIN = 'http://127.0.0.1:4760'
const AW = 'http://127.0.0.1:3991'
const PUMP = 'dw-45b69165'
const BAND = 'dw-81bdc688'
const DAQ_THICK = 'dn-9da1179e'
const sleep = ms => new Promise(r => setTimeout(r, ms))
const nowIso = () => new Date().toISOString()

const json = async (base, method, path, body, token) => {
  const r = await fetch(base + path, {
    method,
    headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  return { status: r.status, ...(await r.json()) }
}

const plant = async () => {
  const s = await (await fetch(`${TWIN}/api/snapshot`)).json()
  const tag = (n, i) => s.nodes?.[n]?.tags?.[i]?.v
  return {
    state: s.sim?.state, lineSpeedSp: s.line?.lineSpeedSp, lineSpeedPv: s.line?.lineSpeedPv,
    pumpSp: tag('PLC02', 'EXT_SP_PumpSpeed'), band: tag('QCS07', 'QCS_SP_ControlBand'),
    thickness: s.line?.quality?.mean, sigma2: s.line?.quality?.sigma2pct, alarms: s.line?.activeAlarms,
  }
}

const log = { startedAt: nowIso(), steps: [], settled: null }
const save = () => writeFileSync(join(OUT, 'restore-baseline.json'), JSON.stringify(log, null, 1), 'utf8')

const token = (await json(AW, 'POST', '/api/users/login', { email: 'admin@awshop.local', password: 'admin123' })).data?.token
if (!token) throw new Error('AgentWorkShop 登录失败')

const p0 = await plant()
log.twinAtStart = p0
if (p0.state !== 3) { save(); throw new Error(`产线不在运行状态：${JSON.stringify(p0)}`) }
save()

const nodes = async () => (await json(AW, 'GET', '/api/workshop/dcw', undefined, token)).data.nodes
const step = async (kind, id, name, value, why) => {
  const before = kind === 'aw' ? (await nodes()).find(n => n.id === id) : null
  const at = nowIso()
  const w = kind === 'aw'
    ? await json(AW, 'POST', `/api/workshop/dcw/${id}/write`, { value }, token)
    : await json(TWIN, 'POST', '/api/hmi/write', { nodeId: id, tagId: 'LCS_SP_LineSpeed', value })
  const p = await plant()
  const row = {
    at, route: kind, id, name, value, why, platformValueBefore: before?.value ?? null, readValueBefore: before?.readValue ?? null,
    ok: kind === 'aw' ? w.code === 0 : !!w.ok, code: w.code ?? null, message: w.message ?? '', ack: w.data?.outcome?.ack ?? null, readback: w.data?.outcome?.readback ?? null, plant: p,
  }
  log.steps.push(row)
  save()
  console.log(JSON.stringify(row))
  return row.ok
}

// 线速（产线侧本地 HMI）
if (Math.abs(p0.lineSpeedSp - 300) > 0.1 && !(await step('hmi', 'LCS08', 'line speed', 300, 'plant-side restore to the experiment baseline'))) throw new Error('线速恢复失败')
// 泵（平台写，同值或回落都经平台，缓存与产线一致）
if (!(await step('aw', PUMP, 'pump', 245, 'restore melt-pump set-point via the platform write'))) throw new Error('泵恢复失败')
// 控制带：每步 0.1，同一节点间隔 62 s
const bandNow = (await plant()).band
const ladder = []
for (let v = Math.round((bandNow + 0.1) * 10) / 10; v <= 0.8 + 1e-9; v = Math.round((v + 0.1) * 10) / 10) ladder.push(v)
if (bandNow > 0.8 + 1e-9) ladder.push(0.8)
for (const [i, v] of ladder.entries()) {
  if (i > 0) await sleep(62_000)
  if (!(await step('aw', BAND, 'band', v, 'restore ADC band via the platform write (0.1 steps)'))) throw new Error(`控制带恢复失败：${v}`)
}
// 若平台缓存与产线不一致（例如控制带已是 0.8 而缓存不是），同值写一次
const bn = (await nodes()).find(n => n.id === BAND)
if (bn && Math.abs(Number(bn.value) - 0.8) > 0.01) {
  await sleep(62_000)
  if (!(await step('aw', BAND, 'band', 0.8, 'sync platform cache to plant value (same-value write)'))) throw new Error('控制带缓存同步失败')
}

// 等平台数采与产线稳定：厚度 25.00 ± 0.05 连续 10 个样本
let streak = 0
const seen = []
for (let i = 0; i < 150 && streak < 10; i++) {
  const d = await json(AW, 'GET', '/api/workshop/daq', undefined, token)
  const n = d.data?.nodes?.find(x => x.id === DAQ_THICK)
  const v = Number(n?.value)
  const p = await plant()
  seen.push({ at: nowIso(), value: v, status: n?.status ?? null, plant: p.thickness })
  streak = Number.isFinite(v) && Math.abs(v - 25) <= 0.05 && Math.abs(p.thickness - 25) <= 0.05 ? streak + 1 : 0
  await sleep(1000)
}
const pf = await plant()
log.settled = {
  at: nowIso(), streak, last: seen.slice(-3), plant: pf,
  nodes: (await nodes()).filter(n => [PUMP, BAND].includes(n.id)).map(n => ({ id: n.id, value: n.value, readValue: n.readValue })),
}
save()
console.log(JSON.stringify({ done: true, streak, settled: log.settled }))
const ok = streak >= 10 && Math.abs(pf.lineSpeedSp - 300) < 0.1 && Math.abs(pf.pumpSp - 245) < 0.1 && Math.abs(pf.band - 0.8) < 0.01
if (!ok) throw new Error('基线未恢复到 300 / 245 / 0.8（厚度 25.00 ± 0.05）')
