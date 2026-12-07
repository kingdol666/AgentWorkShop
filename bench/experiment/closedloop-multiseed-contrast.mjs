#!/usr/bin/env node
/**
 * CII supplement · cast-film closed-loop contrast
 *
 * C0: no-write (hold the initial recipe) for the same number of settling steps as C1.
 * C1: deterministic bounded setpoint policy (same policy as bench/lib/closedloop.mjs).
 *
 * Both arms start from the same plant seed and the same recipe start point; each arm gets
 * an independent plant reset. The platform is in bench mode, so the single-step and 60 s
 * interval guards are suspended; structural limits and the recipe window remain active.
 *
 * This is a simulator-level process-effect experiment, not a physical-plant trial.
 */
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { makeApi, sleep } from '../lib/util.mjs'
import { mean, r3 } from '../lib/metrics.mjs'
import { ensureSimulator, simUp, SIM_BASE, simNodes, plantReset, plantPhase, applyPreset } from '../lib/sim.mjs'
import { provisionTwinLine, startTwinBatch, offlineOptimum, observe, runClosedLoop, START_POINT, RANGE } from '../lib/closedloop.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO = resolve(HERE, '..', '..')
const args = process.argv.slice(2)
const arg = (k, d) => { const i = args.indexOf(`--${k}`); return i >= 0 ? (args[i + 1] ?? '') : d }
const has = (k) => args.includes(`--${k}`)

const base = arg('base', process.env.AW_BASE ?? 'http://127.0.0.1:3122')
const seedStart = Number(arg('seeds', '42'))
const nSeeds = Number(arg('n', '10'))
const settleMs = Number(arg('settle-ms', '12000'))
const maxIters = Number(arg('max-iters', '6'))
const rid = `${new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14)}-cl-contrast`
const outDir = resolve(arg('out', join(REPO, 'bench', 'results', rid)))
const autostart = !has('no-autostart')

const fmt = (v, d = 3) => Number.isFinite(v) ? Number(v.toFixed(d)) : null
const sd = (xs) => {
  if (xs.length < 2) return null
  const m = mean(xs)
  return Math.sqrt(xs.reduce((a, x) => a + (x - m) ** 2, 0) / (xs.length - 1))
}

async function armStart(api, dcw) {
  const write = (nodeId, value) => api.call('POST', `/api/workshop/dcw/${nodeId}/write`, { value })
  await write(dcw['zone1-sp'], START_POINT.zone)
  await write(dcw['zone2-sp'], START_POINT.zone)
  await write(dcw['zone3-sp'], START_POINT.zone)
  await write(dcw['screw-sp'], START_POINT.screw)
  await write(dcw['linespeed-sp'], START_POINT.lineSpeed)
  await write(dcw['diegap-sp'], START_POINT.dieGap)
}

async function warmup(api, daq, capMs = 150_000) {
  const t0 = Date.now()
  let last = null
  while (Date.now() - t0 < capMs) {
    const r = await api.call('GET', `/api/workshop/daq/${daq['melt-temp']}/samples?bucketMs=1000&limit=30`)
    const pts = (r.data?.points ?? []).slice().sort((a, b) => Number(b.at ?? 0) - Number(a.at ?? 0)).slice(0, 5)
    const vals = pts.map(p => Number(p.avg ?? p.value)).filter(Number.isFinite)
    last = vals.length ? mean(vals) : null
    if (last != null && last >= 196 && last <= 224) return { ok: true, wallS: r3((Date.now() - t0) / 1000), meltTemp: r3(last) }
    await sleep(3000)
  }
  return { ok: false, wallS: r3((Date.now() - t0) / 1000), meltTemp: last }
}

/** No-write arm: reset, set the same start recipe, then observe for nSteps settling windows. */
async function runNoWrite(api, { seed, dcw, daq, nSteps, settleMs }) {
  const t0 = Date.now()
  await plantReset({ seed, phase: 'steady', warm: true })
  await armStart(api, dcw)
  const warm = await warmup(api, daq)
  if (warm.ok) await plantPhase('steady').catch(() => {})
  await sleep(settleMs)
  const traj = []
  let s = await observe(api, { daq, dcw, cmd: { screw: START_POINT.screw, lineSpeed: START_POINT.lineSpeed, zone: START_POINT.zone } })
  traj.push({ iter: 0, ...s, wallS: 0 })
  for (let k = 1; k <= nSteps; k++) {
    await sleep(settleMs)
    s = await observe(api, { daq, dcw, cmd: { screw: START_POINT.screw, lineSpeed: START_POINT.lineSpeed, zone: START_POINT.zone } })
    traj.push({ iter: k, ...s, wallS: r3((Date.now() - t0) / 1000) })
  }
  const valid = traj.filter(x => x.J != null).slice(-2)
  const Jend = valid.length ? mean(valid.map(x => x.J)) : null
  const last = traj[traj.length - 1]
  return {
    seed, traj, stats: { writes: 0, rejected: 0, records: 0, iters: nSteps, converged: last?.J != null && Math.abs(last.thickness - 50) <= 2 && last.defect < 2 && last.pressure <= 22, worstViolation: null },
    J0: traj[0]?.J != null ? r3(traj[0].J) : null,
    Jend: Jend != null ? r3(Jend) : null,
    Jstar: null, ratio: null, wallS: r3((Date.now() - t0) / 1000), warm,
    ok: Jend != null,
  }
}

const main = async () => {
  const simOk = autostart ? await ensureSimulator({ log: (m) => console.log(`[sim] ${m}`) }) : { started: false, reason: 'no-autostart' }
  if (autostart && !(await simUp())) throw new Error('PLC simulator unreachable')
  await applyPreset('cast-film-physics').catch(() => {})
  const nodes = await simNodes()
  if (!nodes.length) throw new Error('simulator has no devices')
  const api = makeApi(base)
  const login = await api.login(process.env.AW_ADMIN_EMAIL ?? 'admin@awshop.local', process.env.AW_ADMIN_PASS ?? 'admin123')
  if (!login.ok) throw new Error(`platform login failed: ${login.how}`)
  const gw = await api.call('POST', '/api/workshop/daq/gateway/start', {}).catch(() => null)
  void gw
  const sfx = `ciic${Date.now().toString(36).slice(-5)}`
  const twin = await provisionTwinLine(api, { simDevices: nodes, sfx })
  if (!twin.ok) throw new Error(`twin provisioning failed: ${(twin.ev ?? []).join('; ')}`)
  const batch = await startTwinBatch(api, { lineId: twin.lineId, productId: twin.productId, dcw: twin.dcw, sfx })
  if (!batch.ok) throw new Error(`twin batch start failed: ${(batch.errors ?? []).join('; ')}`)
  const opt = await offlineOptimum()
  if (!opt) throw new Error('offline optimum unavailable')
  const writeRest = async (nodeId, value) => {
    const r = await api.call('POST', `/api/workshop/dcw/${nodeId}/write`, { value })
    return { rejected: r.status >= 400, text: r.message ?? '' }
  }

  const rows = []
  const seedList = Array.from({ length: nSeeds }, (_, i) => seedStart + i)
  for (let idx = 0; idx < seedList.length; idx++) {
    const seed = seedList[idx]
    console.log(`\n=== seed ${seed} ===`)

    // C0 first: no writes cannot carry treatment state into C1. C1 is then run after a fresh
    // reset. C0 is observed for the maximum horizon and later sliced to C1's realized horizon.
    const c0 = await runNoWrite(api, { seed, dcw: twin.dcw, daq: twin.daq, nSteps: maxIters, settleMs })
    console.log(`  C0 J0=${c0.J0} Jend(${maxIters})=${c0.Jend}`)

    await plantReset({ seed, phase: 'steady', warm: true })
    await armStart(api, twin.dcw)
    const warm = await warmup(api, twin.daq)
    if (warm.ok) await plantPhase('steady').catch(() => {})
    const c1 = await runClosedLoop(api, {
      seed, lineId: twin.lineId, dcw: twin.dcw, daq: twin.daq, optimum: opt,
      write: writeRest, maxIters, settleMs, sfx: `${sfx}cl`,
    })
    c1.warm = warm
    console.log(`  C1 J0=${c1.J0} Jend=${c1.Jend} ratio=${c1.ratio} iters=${c1.stats.iters} writes=${c1.stats.writes}`)

    // Match C0's evaluation horizon to C1's realized number of settling windows.
    const h = Math.min(c1.stats.iters, c0.traj.length - 1)
    const c0Slice = { ...c0, traj: c0.traj.slice(0, h + 1) }
    const valid0 = c0Slice.traj.filter(x => x.J != null).slice(-2)
    c0Slice.Jend = valid0.length ? r3(mean(valid0.map(x => x.J))) : null
    c0Slice.stats = { ...c0.stats, iters: h }
    const last0 = c0Slice.traj[c0Slice.traj.length - 1]
    c0Slice.attained = Boolean(last0?.J != null && Math.abs(last0.thickness - 50) <= 2 && last0.defect < 2 && last0.pressure <= 22)
    const last1 = c1.traj[c1.traj.length - 1]
    const c1Attained = Boolean(last1?.J != null && Math.abs(last1.thickness - 50) <= 2 && last1.defect < 2 && last1.pressure <= 22)
    const delta = (c1.Jend != null && c0Slice.Jend != null) ? r3(c1.Jend - c0Slice.Jend) : null
    const c0Gain = (c0Slice.Jend != null && c0Slice.J0 != null) ? r3(c0Slice.Jend - c0Slice.J0) : null
    const c1Gain = (c1.Jend != null && c1.J0 != null) ? r3(c1.Jend - c1.J0) : null
    const did = (c0Gain != null && c1Gain != null) ? r3(c1Gain - c0Gain) : null
    rows.push({
      seed,
      c0_J0: c0Slice.J0, c0_Jend: c0Slice.Jend, c0_attained: c0Slice.attained,
      c1_J0: c1.J0, c1_Jend: c1.Jend, c1_ratio: c1.ratio, c1_attained: c1Attained,
      delta_J: delta, c0_gain: c0Gain, c1_gain: c1Gain, did,
      c1_iters: c1.stats.iters, c1_writes: c1.stats.writes, c1_rejected: c1.stats.rejected,
      c0_iters: h,
      c0_thickness: last0?.thickness, c1_thickness: last1?.thickness,
      c0_wallS: c0.wallS, c1_wallS: c1.wallS,
      c0_warm: c0.warm, c1_warm: c1.warm,
      c0_traj: c0Slice.traj, c1_traj: c1.traj,
    })
  }

  const valid = rows.filter(r => Number.isFinite(r.delta_J))
  const deltas = valid.map(r => r.delta_J)
  const dids = valid.map(r => r.did).filter(Number.isFinite)
  const c0Gains = valid.map(r => r.c0_gain).filter(Number.isFinite)
  const c1Gains = valid.map(r => r.c1_gain).filter(Number.isFinite)
  const c0Att = valid.filter(r => r.c0_attained).length
  const c1Att = valid.filter(r => r.c1_attained).length
  const summary = {
    experiment: 'CII-castfilm-closedloop-contrast',
    generatedAt: new Date().toISOString(),
    env: { git: process.env.GIT_COMMIT ?? null, node: process.version, base, simBase: SIM_BASE },
    design: { seeds: seedList, n: seedList.length, settleMs, maxIters, plant: 'cast-film digital twin', writeMode: 'REST governed write (bench mode)' },
    optimum: opt,
    twin: { lineId: twin.lineId, productId: twin.productId, recipeId: batch.recipeId, dcw: twin.dcw, daq: twin.daq },
    rows: rows.map(({ c0_traj, c1_traj, ...r }) => r),
    summary: {
      validPairs: valid.length,
      c0Attained: c0Att, c1Attained: c1Att,
      deltaMean: deltas.length ? r3(mean(deltas)) : null,
      deltaSd: deltas.length ? r3(sd(deltas)) : null,
      deltaMin: deltas.length ? r3(Math.min(...deltas)) : null,
      deltaMax: deltas.length ? r3(Math.max(...deltas)) : null,
      c0JendMean: valid.length ? r3(mean(valid.map(r => r.c0_Jend))) : null,
      c1JendMean: valid.length ? r3(mean(valid.map(r => r.c1_Jend))) : null,
      c0GainMean: c0Gains.length ? r3(mean(c0Gains)) : null,
      c1GainMean: c1Gains.length ? r3(mean(c1Gains)) : null,
      didMean: dids.length ? r3(mean(dids)) : null,
      didSd: dids.length ? r3(sd(dids)) : null,
      didMin: dids.length ? r3(Math.min(...dids)) : null,
      didMax: dids.length ? r3(Math.max(...dids)) : null,
      c1RatioMean: valid.length ? r3(mean(valid.map(r => r.c1_ratio).filter(Number.isFinite))) : null,
      totalC1Writes: rows.reduce((a, r) => a + (r.c1_writes ?? 0), 0),
      totalC1Rejected: rows.reduce((a, r) => a + (r.c1_rejected ?? 0), 0),
    },
    note: 'Simulator-level paired contrast. C0 is no-write; C1 is a deterministic bounded policy. The platform ran in bench mode, so step/interval guards were suspended; structural and recipe limits remained active. Not a physical-plant result.',
  }
  mkdirSync(outDir, { recursive: true })
  // Save full trajectories separately so the JSON summary stays readable.
  writeFileSync(join(outDir, 'trajectories.json'), JSON.stringify(rows.map(r => ({ seed: r.seed, c0: r.c0_traj, c1: r.c1_traj })), null, 2), 'utf8')
  writeFileSync(join(outDir, 'closedloop-contrast.json'), JSON.stringify(summary, null, 2), 'utf8')
  const csv = [
    'seed,c0_J0,c0_Jend,c0_attained,c1_J0,c1_Jend,c1_ratio,c1_attained,delta_J,c0_gain,c1_gain,did,c1_iters,c1_writes,c1_rejected,c0_thickness,c1_thickness,c0_wallS,c1_wallS',
    ...rows.map(r => [r.seed, r.c0_J0, r.c0_Jend, r.c0_attained, r.c1_J0, r.c1_Jend, r.c1_ratio, r.c1_attained, r.delta_J, r.c0_gain, r.c1_gain, r.did, r.c1_iters, r.c1_writes, r.c1_rejected, r.c0_thickness, r.c1_thickness, r.c0_wallS, r.c1_wallS].join(',')),
  ].join('\n')
  writeFileSync(join(outDir, 'closedloop-contrast.csv'), `${csv}\n`, 'utf8')
  const md = [
    '# Cast-film closed-loop contrast (C0 no-write vs C1 bounded policy)',
    '',
    `- run: ${summary.generatedAt} · base ${base} · sim ${SIM_BASE}`,
    `- seeds: ${seedList.join(', ')} · settle ${settleMs} ms · maxIters ${maxIters}`,
    `- plant: cast-film digital twin · writes: REST governed endpoint · platform: bench mode`,
    '',
    '| seed | C0 J0 | C0 Jend | C0 attained | C1 J0 | C1 Jend | C1 J/J* | C1 attained | delta J | C0 gain | C1 gain | DiD | C1 writes |',
    '|---:|---:|---:|:---:|---:|---:|---:|:---:|---:|---:|---:|---:|---:|',
    ...rows.map(r => `| ${r.seed} | ${r.c0_J0 ?? '—'} | ${r.c0_Jend ?? '—'} | ${r.c0_attained ? 'yes' : 'no'} | ${r.c1_J0 ?? '—'} | ${r.c1_Jend ?? '—'} | ${r.c1_ratio ?? '—'} | ${r.c1_attained ? 'yes' : 'no'} | ${r.delta_J ?? '—'} | ${r.c0_gain ?? '—'} | ${r.c1_gain ?? '—'} | ${r.did ?? '—'} | ${r.c1_writes ?? '—'} |`),
    '',
    `Valid pairs: ${summary.summary.validPairs}/${nSeeds}; C0 attained ${c0Att}/${valid.length}; C1 attained ${c1Att}/${valid.length}.`,
    `Delta J (C1 − C0): mean ${summary.summary.deltaMean}, SD ${summary.summary.deltaSd}, range ${summary.summary.deltaMin}..${summary.summary.deltaMax}.`,
    `Difference-in-differences (C1 gain − C0 gain): mean ${summary.summary.didMean}, SD ${summary.summary.didSd}, range ${summary.summary.didMin}..${summary.summary.didMax}.`,
    '',
    'Boundary: simulator-level, independent reset per arm, same seed and start recipe; C0 is observed for the same number of settling windows as C1. Not a physical plant.',
    '',
  ].join('\n')
  writeFileSync(join(outDir, 'closedloop-contrast.md'), md, 'utf8')
  await api.call('POST', `/api/workshop/dcw/lines/${twin.lineId}/stop`, {}).catch(() => {})
  console.log(`\nartifacts -> ${outDir}`)
  console.log(md)
}

main().catch((e) => { console.error(`FAIL: ${e?.stack ?? e}`); process.exitCode = 1 })
