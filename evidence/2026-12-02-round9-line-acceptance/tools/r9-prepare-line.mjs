/**
 * R9 line preflight (external-environment repairs, scripted):
 *  1) ensure the twin simulator is online (spawn shadow on :4053 if ports are down)
 *  2) ensure the DAQ collector is running
 *  3) reconcile a write node whose device readback drifted from the platform setpoint
 *     (simulator cold boot resets SP; platform pauses auto-hold on mismatch)
 *
 * Usage: node r9-prepare-line.mjs
 */
import { spawnSync } from 'node:child_process'

const BASE = 'http://127.0.0.1:49711'
const EMAIL = 'r9demo@aw.local'
const PASS = 'R9Demo-2026-Accept'
const LINE = 'ln-3e7bb633'

const sleep = ms => new Promise(r => setTimeout(r, ms))
async function login() {
  const r = await fetch(BASE + '/api/users/login', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email: EMAIL, password: PASS }),
  })
  const j = await r.json()
  if (j.code !== 0 || !j.data?.token) throw new Error('login failed: ' + JSON.stringify(j).slice(0, 200))
  return j.data.token
}
const api = async (tok, method, path, body) => (await fetch(BASE + path, {
  method, headers: { 'content-type': 'application/json', 'authorization': 'Bearer ' + tok },
  body: body === undefined ? undefined : JSON.stringify(body),
})).json()

function portUp(port) {
  const ps = spawnSync('powershell', ['-NoProfile', '-Command',
    `Get-NetTCPConnection -LocalPort ${port} -State Listen -ErrorAction SilentlyContinue | Select-Object -First 1 -ExpandProperty OwningProcess`], { encoding: 'utf8' })
  return Number(ps.stdout.trim()) > 0
}

async function ensureSim() {
  if (portUp(4053) && portUp(37542) && portUp(37544)) {
    console.log('[sim] already online')
    return
  }
  console.log('[sim] offline → spawn twin from blueprint')
  const r = spawnSync(process.execPath, ['scripts/onboarding/sim-twin.mjs', '--spawn',
    '--blueprint', 'D:/tmp/aw-round9-run/blueprint.json', '--sim-port', '4053'],
  { cwd: 'D:/codes/ABO/AgentWorkShop', encoding: 'utf8', timeout: 300000 })
  if (r.status !== 0) throw new Error('sim-twin failed: ' + (r.stdout || r.stderr || '').slice(-400))
  console.log('[sim] twin ready')
}

async function main() {
  await ensureSim()
  const tok = await login()

  // DAQ collector
  let ctl = await api(tok, 'POST', '/api/workshop/daq/controller', { action: 'start' })
  console.log('[daq] start:', ctl.code === 0 ? 'ok' : JSON.stringify(ctl).slice(0, 160))
  await sleep(5000)

  const daq = await api(tok, 'GET', '/api/workshop/daq')
  console.log('[daq] nodes:', (daq.data?.nodes ?? []).map(n => `${n.name}=${n.lastValue ?? n.value}(${n.state})`).join(' '))

  const dcw = await api(tok, 'GET', '/api/workshop/dcw')
  const nodes = dcw.data?.nodes ?? []
  console.log('[dcw]', nodes.map(n => `${n.name}=${n.value ?? n.setpoint}(${n.state})`).join(' '))

  // Reconcile every write node whose device readback drifted (simulator cold boot resets SP).
  for (const node of nodes) {
    const platformValue = Number(node.value ?? node.setpoint)
    if (!Number.isFinite(platformValue)) continue
    if (node.state === 'ok' || node.state === 'running' || node.state === 'idle') continue
    console.log(`[dcw] ${node.name} state=${node.state} → manual write ${platformValue}`)
    const w = await api(tok, 'POST', `/api/workshop/dcw/${node.id}/write`, { value: platformValue })
    console.log('[dcw] write:', JSON.stringify(w.data?.outcome ?? w).slice(0, 260))
  }
  await sleep(2500)
  const after = await api(tok, 'GET', '/api/workshop/dcw')
  console.log('[dcw] after:', (after.data?.nodes ?? []).map(n => `${n.name}=${n.value ?? n.setpoint}(${n.state})`).join(' '))

  const line = await api(tok, 'GET', '/api/workshop/dcw/lines')
  const l = (line.data?.lines ?? []).find(x => x.id === LINE)
  console.log('[line]', l ? `running=${l.running} batch=${l.activeBatchId ?? ''}` : 'not found')
}

main().catch((e) => {
  console.error('[fatal]', e.message)
  process.exit(1)
})
