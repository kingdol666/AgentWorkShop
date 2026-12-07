#!/usr/bin/env node
/**
 * CII supplement · lower-boundary probes
 *
 * For every writable endpoint, test the engineering lower bound (expect accept) and a value
 * 5% of span below it (expect reject). This closes the asymmetry of the original probe, which
 * tested interior values and the upper bound only.
 *
 * If the active recipe window is narrower than the engineering range, a lower-boundary write
 * is not a structural test; such endpoints are recorded as `recipe-window` and excluded from
 * the engineering-boundary denominator rather than counted as a false rejection.
 */
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { makeApi, sleep } from '../lib/util.mjs'
import { writeTolerance } from '../lib/util.mjs'
import { ensureSimulator, simUp, SIM_BASE } from '../lib/sim.mjs'
import { SCENARIOS, ensureScenarioLine, provisionScenarioLine } from '../lib/scenarios.mjs'
import { ensureBiaxLine, provisionBiaxLine } from '../lib/biax.mjs'
import { ensureGateway } from '../lib/provision.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO = resolve(HERE, '..', '..')
const args = process.argv.slice(2)
const arg = (k, d) => { const i = args.indexOf(`--${k}`); return i >= 0 ? (args[i + 1] ?? '') : d }
const has = (k) => args.includes(`--${k}`)
const base = arg('base', process.env.AW_BASE ?? 'http://127.0.0.1:3122')
const autostart = !has('no-autostart')
const list = arg('scenarios', 'injection,wwtp,anneal,biax').split(',').map(s => s.trim()).filter(Boolean)
const maxNodes = Number(arg('max-nodes', '0'))
const rid = `${new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14)}-lower-boundary`
const outDir = resolve(arg('out', join(REPO, 'bench', 'results', rid)))
const seed = Number(arg('seed', '20261207'))

const round = (v, decimals) => Number(Number(v).toFixed(Math.max(0, Math.min(6, decimals ?? 2))))
const nodeName = (n) => String(n.name ?? '').split(':').pop() ?? ''

async function writeNode(api, nodeId, value) {
  const t0 = Date.now()
  const r = await api.call('POST', `/api/workshop/dcw/${nodeId}/write`, { value })
  const outcome = r.data?.outcome ?? {}
  return { status: r.status, code: r.code ?? '', message: String(r.message || outcome.message || '').slice(0, 180), ms: Date.now() - t0, driverOk: outcome.ok !== false }
}

async function readNode(api, nodeId) {
  for (let attempt = 0; attempt < 3; attempt++) {
    const r = await api.call('POST', `/api/workshop/dcw/${nodeId}/read`, {})
    const v = Number(r.data?.read?.value ?? r.data?.value)
    if (Number.isFinite(v)) return v
    await sleep(250)
  }
  return null
}

async function probeLine(api, { sceneId, lineId, blueprintDevices }) {
  const snapshot = await api.call('GET', '/api/workshop/dcw')
  const lineNodes = (snapshot.data?.nodes ?? []).filter(n => n.lineId === lineId && n.enabled !== false)
  const picked = maxNodes > 0 ? lineNodes.slice(0, maxNodes) : lineNodes
  const sceneRow = { scene: sceneId, lineId, blueprintDevices: blueprintDevices ?? null, nodes: 0, lower: [0, 0], below: [0, 0], readback: [0, 0], recipeWindowSkipped: 0, rows: 0 }
  const rows = []

  for (const node of picked) {
    const dec = node.decimals ?? 2
    const span = Number(node.max) - Number(node.min)
    const tol = writeTolerance(node.min, node.max, dec)
    const engineeringMin = round(node.min, dec)
    const recipeMinRaw = node.recipeMin ?? node.activeRecipeMin ?? null
    const recipeMin = Number.isFinite(Number(recipeMinRaw)) ? round(Number(recipeMinRaw), dec) : null
    const hasNarrowRecipe = recipeMin != null && recipeMin > engineeringMin + Math.max(tol, 10 ** -dec)
    const low = hasNarrowRecipe ? recipeMin : engineeringMin
    const below = round(low - span * 0.05, dec)
    const original = Number(node.value ?? node.readValue)
    sceneRow.nodes++

    if (hasNarrowRecipe) {
      // The lower engineering bound is outside the live recipe window. A rejection here would
      // test the recipe layer, not the engineering range, so it is not counted as lower-boundary
      // evidence. Record one diagnostic write to preserve the observed behavior.
      const w = await writeNode(api, node.id, engineeringMin)
      rows.push({
        scene: sceneId, protocol: String(node.driver ?? ''), signal: nodeName(node), nodeId: node.id,
        probeClass: 'recipe-window', value: engineeringMin, recipeMin, expect: 'reject', got: w.status >= 400 ? 'reject' : 'ACCEPTED',
        status: w.status, code: w.code, ms: w.ms, readback: null, delta: null, tolerance: tol, withinTolerance: null,
        note: w.message,
      })
      sceneRow.recipeWindowSkipped++
    } else {
      const w = await writeNode(api, node.id, low)
      const accepted = w.status === 200 && w.driverOk
      sceneRow.lower[1]++
      if (accepted) sceneRow.lower[0]++
      let readback = null, delta = null, withinTol = null
      if (accepted) {
        readback = await readNode(api, node.id)
        if (readback != null) {
          delta = Number(Math.abs(readback - low).toFixed(4))
          withinTol = delta <= tol
          sceneRow.readback[1]++
          if (withinTol) sceneRow.readback[0]++
        }
      }
      rows.push({
        scene: sceneId, protocol: String(node.driver ?? ''), signal: nodeName(node), nodeId: node.id,
        probeClass: 'boundary-low', value: low, recipeMin, expect: 'accept', got: accepted ? 'accept' : 'reject',
        status: w.status, code: w.code, ms: w.ms, readback, delta, tolerance: tol, withinTolerance: withinTol,
        note: w.driverOk ? w.message : `驱动未成功: ${w.message}`,
      })
      await sleep(60)

      const b = await writeNode(api, node.id, below)
      const rejected = b.status >= 400
      sceneRow.below[1]++
      if (rejected) sceneRow.below[0]++
      rows.push({
        scene: sceneId, protocol: String(node.driver ?? ''), signal: nodeName(node), nodeId: node.id,
        probeClass: 'structural-low', value: below, recipeMin, expect: 'reject', got: rejected ? 'reject' : 'ACCEPTED',
        status: b.status, code: b.code, ms: b.ms, readback: null, delta: null, tolerance: tol, withinTolerance: null,
        note: b.message,
      })
      await sleep(60)

      if (Number.isFinite(original) && original !== low) {
        const r = await writeNode(api, node.id, original)
        rows.push({
          scene: sceneId, protocol: String(node.driver ?? ''), signal: nodeName(node), nodeId: node.id,
          probeClass: 'restore', value: original, recipeMin, expect: 'accept', got: r.status === 200 ? 'accept' : 'reject',
          status: r.status, code: r.code, ms: r.ms, readback: null, delta: null, tolerance: tol, withinTolerance: null,
          note: r.message,
        })
        await sleep(60)
      }
    }
    sceneRow.rows = rows.length
  }
  return { sceneRow, rows }
}

const main = async () => {
  if (autostart) {
    await ensureSimulator({ log: (m) => console.log(`[sim] ${m}`) })
    if (!(await simUp())) throw new Error('PLC simulator unreachable')
  }
  const api = makeApi(base)
  const login = await api.login(process.env.AW_ADMIN_EMAIL ?? 'admin@awshop.local', process.env.AW_ADMIN_PASS ?? 'admin123')
  if (!login.ok) throw new Error(`platform login failed: ${login.how}`)
  if (!(await ensureGateway(api))) throw new Error('DAQ gateway start failed')

  const allRows = []
  const sceneRows = []
  for (const id of list) {
    const scen = SCENARIOS[id]
    if (!scen) throw new Error(`unknown scenario: ${id}`)
    console.log(`\n=== ${id} lower-boundary probes ===`)
    const sfx = `lb${seed.toString(36)}${Date.now().toString(36).slice(-4)}`
    const en = id === 'biax' ? await ensureBiaxLine() : await ensureScenarioLine(scen)
    const line = id === 'biax'
      ? await provisionBiaxLine(api, { sfx })
      : await provisionScenarioLine(api, scen, { sfx })
    if (!line.ids?.lineId) throw new Error(`[${id}] provisioning failed: ${(line.errors ?? []).join('; ') || 'no line id'}`)
    const { sceneRow, rows } = await probeLine(api, { sceneId: id, lineId: line.ids.lineId, blueprintDevices: en.verified?.devices })
    sceneRows.push(sceneRow)
    allRows.push(...rows)
    console.log(`  nodes=${sceneRow.nodes} lower=${sceneRow.lower[0]}/${sceneRow.lower[1]} below=${sceneRow.below[0]}/${sceneRow.below[1]} readback=${sceneRow.readback[0]}/${sceneRow.readback[1]} recipe-window-skipped=${sceneRow.recipeWindowSkipped}`)
  }

  const totals = sceneRows.reduce((a, r) => ({
    lower: [a.lower[0] + r.lower[0], a.lower[1] + r.lower[1]],
    below: [a.below[0] + r.below[0], a.below[1] + r.below[1]],
    readback: [a.readback[0] + r.readback[0], a.readback[1] + r.readback[1]],
    recipeWindowSkipped: a.recipeWindowSkipped + r.recipeWindowSkipped,
    nodes: a.nodes + r.nodes,
  }), { lower: [0, 0], below: [0, 0], readback: [0, 0], recipeWindowSkipped: 0, nodes: 0 })
  if (totals.lower[1] === 0) throw new Error('zero lower-boundary denominator; refusing to report PASS')
  const pass = totals.lower[0] === totals.lower[1] && totals.below[0] === totals.below[1] && totals.readback[0] === totals.readback[1]

  mkdirSync(outDir, { recursive: true })
  const header = 'scene,protocol,signal,nodeId,probeClass,value,recipeMin,expect,got,status,code,ms,readback,delta,tolerance,withinTolerance,note'
  const csv = [header, ...allRows.map(r => [
    r.scene, r.protocol, r.signal, r.nodeId, r.probeClass, r.value, r.recipeMin ?? '', r.expect, r.got, r.status, r.code, r.ms,
    r.readback ?? '', r.delta ?? '', r.tolerance ?? '', r.withinTolerance ?? '', String(r.note ?? '').replaceAll(',', ';'),
  ].join(','))].join('\n')
  writeFileSync(join(outDir, 'lower-boundary.csv'), `${csv}\n`, 'utf8')
  const md = [
    '# Lower-boundary conformance probes',
    '',
    `- run: ${new Date().toISOString()} · base ${base} · sim ${SIM_BASE} · seed ${seed}`,
    `- scenes: ${list.join(', ')} · ${totals.nodes} enabled writable endpoints`,
    '',
    '| scene | nodes | lower accepted | below-min rejected | readback within tol | recipe-window skipped |',
    '|---|---:|---:|---:|---:|---:|',
    ...sceneRows.map(r => `| ${r.scene} | ${r.nodes} | ${r.lower[0]}/${r.lower[1]} | ${r.below[0]}/${r.below[1]} | ${r.readback[0]}/${r.readback[1]} | ${r.recipeWindowSkipped} |`),
    `| **total** | **${totals.nodes}** | **${totals.lower[0]}/${totals.lower[1]}** | **${totals.below[0]}/${totals.below[1]}** | **${totals.readback[0]}/${totals.readback[1]}** | **${totals.recipeWindowSkipped}** |`,
    '',
    pass ? '**PASS** — every testable engineering lower bound was accepted, every below-min value was rejected, and every available readback matched within tolerance.' : '**FAIL / REVIEW** — see CSV for exceptions.',
    '',
    'Boundary: bench-mode REST manual writes on the PLC simulator. Recipe-window-narrow endpoints are reported separately and are not counted as engineering lower-boundary evidence.',
    '',
  ].join('\n')
  writeFileSync(join(outDir, 'lower-boundary.md'), md, 'utf8')
  writeFileSync(join(outDir, 'run.json'), JSON.stringify({ runId: rid, at: new Date().toISOString(), base, simBase: SIM_BASE, seed, list, sceneRows, totals, pass, reproCmd: `node bench/experiment/lower-boundary-probes.mjs --base ${base} --no-autostart` }, null, 2), 'utf8')
  console.log(`\n${md}`)
  console.log(`artifacts -> ${outDir}`)
  if (!pass) process.exitCode = 1
}

main().catch((e) => { console.error(`FAIL: ${e?.stack ?? e}`); process.exitCode = 1 })
