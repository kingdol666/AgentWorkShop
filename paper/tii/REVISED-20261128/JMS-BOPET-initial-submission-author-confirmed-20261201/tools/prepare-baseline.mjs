/**
 * 截图实验前的基线准备（属于实验前的整理动作，不是实验证据）：
 *   孪生热态重启后回到 300 m/min / 245 rpm / 0.8 µm；平台侧两个写控节点的缓存值仍是上一轮
 *   实验留下的 261 rpm / 0.5 µm（平台的步长基准和审批卡的 from 值取这个缓存）。这里经平台
 *   写入口把它们写回产线现值：泵 245（产线侧同值写），控制带 0.6 → 0.7 → 0.8（平台单步上限 0.1）。
 *   同一节点两次写入间隔 62 s（平台 60 s 写入间隔）。每一步的结果写入 <evidence-dir>/prepare.json。
 * 用法：node tools/prepare-baseline.mjs <evidence-dir>
 */
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const OUT = process.argv[2]
if (!OUT) throw new Error('用法: node tools/prepare-baseline.mjs <evidence-dir>')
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
    state: s.sim?.state, lineSpeedSp: s.line?.lineSpeedSp,
    pumpSp: tag('PLC02', 'EXT_SP_PumpSpeed'), band: tag('QCS07', 'QCS_SP_ControlBand'),
    thickness: s.line?.quality?.mean, sigma2: s.line?.quality?.sigma2pct, alarms: s.line?.activeAlarms,
  }
}

const log = { startedAt: nowIso(), steps: [], settled: null }
const save = () => writeFileSync(join(OUT, 'prepare.json'), JSON.stringify(log, null, 1), 'utf8')

const token = (await json(AW, 'POST', '/api/users/login', { email: 'admin@awshop.local', password: 'admin123' })).data?.token
if (!token) throw new Error('AgentWorkShop 登录失败')

const p0 = await plant()
log.twinAtStart = p0
if (p0.state !== 3 || Math.abs(p0.lineSpeedSp - 300) > 0.1 || Math.abs(p0.pumpSp - 245) > 0.1 || Math.abs(p0.band - 0.8) > 0.01) {
  save()
  throw new Error(`孪生不在热态基线：${JSON.stringify(p0)}`)
}

const nodes = async () => (await json(AW, 'GET', '/api/workshop/dcw', undefined, token)).data.nodes

async function step(id, name, value, why) {
  const before = (await nodes()).find(n => n.id === id)
  const at = nowIso()
  const w = await json(AW, 'POST', `/api/workshop/dcw/${id}/write`, { value }, token)
  const p = await plant()
  const row = {
    at, id, name, value, why, platformValueBefore: before?.value, readValueBefore: before?.readValue,
    code: w.code, message: w.message, ack: w.data?.outcome?.ack ?? null, readback: w.data?.outcome?.readback ?? null,
    plant: p,
  }
  log.steps.push(row)
  save()
  console.log(JSON.stringify(row))
  return w.code === 0
}

// 泵：同值写（产线已是 245），只刷新平台缓存
if (!(await step(PUMP, 'pump', 245, 'sync platform cache to plant value (same-value write)'))) throw new Error('泵缓存同步失败')
// 控制带：平台缓存 0.5 → 0.8，每步 0.1
for (const [i, v] of [0.6, 0.7, 0.8].entries()) {
  if (i > 0) await sleep(62_000)
  if (!(await step(BAND, 'band', v, 'sync platform cache to plant value (0.1 steps)'))) throw new Error(`控制带缓存同步失败：${v}`)
}

// 等平台数采与产线稳定：厚度 25.00 ± 0.05 连续 10 个样本
let streak = 0
const seen = []
for (let i = 0; i < 120 && streak < 10; i++) {
  const d = await json(AW, 'GET', '/api/workshop/daq', undefined, token)
  const n = d.data?.nodes?.find(x => x.id === DAQ_THICK)
  const v = Number(n?.value)
  seen.push({ at: nowIso(), value: v, status: n?.status ?? null })
  streak = Number.isFinite(v) && Math.abs(v - 25) <= 0.05 ? streak + 1 : 0
  await sleep(1000)
}
log.settled = { at: nowIso(), streak, last: seen.slice(-3), plant: await plant(), nodes: (await nodes()).filter(n => [PUMP, BAND].includes(n.id)).map(n => ({ id: n.id, value: n.value, readValue: n.readValue, stepLimit: n.stepLimit })) }
save()
console.log(JSON.stringify({ done: true, streak, settled: log.settled }))
if (streak < 10) throw new Error('平台数采未在厚度 25.00 ± 0.05 稳定')
