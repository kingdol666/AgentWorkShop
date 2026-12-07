/**
 * bench/lib/biax.mjs —— 双拉薄膜产线(BOPET 类)评测段:探测补建 → 多节点建线 → AgentTeam 多节点闭环。
 *
 * 设计要点(与用户诉求一一对应):
 *  1)「PIPELINE 识别 PLC 模拟器是否建出了对应节点,没有则创建」——ensureBiaxLine():
 *     以模拟器预设蓝图(GET /api/presets/biax-line,dry-run,不动现场)为工程清单,
 *     对现场节点做按 id + 信号集 + 协议端口的差分;缺→POST /api/nodes(固定 id 补建),
 *     漂移→PATCH 修复,停机→start;再 PUT /api/plant/config 热态装载双拉物理引擎。
 *     全程不整包 applyPreset——现场已有设备(如 cast-film 线)不被破坏。
 *  2)「系统按真实协议连接节点」——provisionBiaxLine():每设备 /export 的 driverConfig
 *     (Modbus TCP/RTU、OPC UA、MQTT、HTTP 五协议真实链路)建平台 DAQ/DCW 节点;
 *     模拟器信号上的工艺描述(description)原样进平台 semantics → Agent 语义卡。
 *  3)「AgentTeam 对多节点操控闭环优化」——runBiaxMission():任务板下达目标(厚度 25.0±0.7μm),
 *     worker 经 daq_query 读数 → 在 ≥3 个不同执行节点(铸速/纵拉快辊/出口轨宽)上轮流
 *     dcw_control 受治理下发 → 物理随动 → dcw_judge 收口 → 达标判定 + 任务收口。
 */
import { sleep } from './util.mjs'
import { simApi, simNodes, simExport, plantReset } from './sim.mjs'

const SCALAR_TEMPLATE_DAQ = 'daq-temp-tc'
const SCALAR_TEMPLATE_DCW = 'dcw-temp-sp'

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v))
const isSp = s => /-sp$/.test(s.id)
const isScalar = s => (s.format ?? 'scalar') === 'scalar'
/** 平台要求节点单位非空(无单位信号显式填 "-");蓝图里的比例类信号不带 unit */
const unitOf = s => (s.unit && String(s.unit).trim()) || '-'

/** 厚度三执行器(旋钮轮换;shares 偏保守 → 需要 3~4 轮才收敛,保证多节点参与) */
const KNOBS = [
  { sig: 'cast-spd-sp', share: 0.5 },
  { sig: 'fast-roll-sp', share: 0.35 },
  { sig: 'rail-out-sp', share: 0.3 },
]
const THICKNESS_TARGET = 25.0
const THICKNESS_TOL = 0.7

// ─────────────────────────────────────────────────────────────
// (1) 探测 → 补建(不动现场其它设备)
// ─────────────────────────────────────────────────────────────

/** 拉预设蓝图(dry-run 工程清单:期望节点 + 物理模型配置) */
export async function biaxBlueprint() {
  const r = await simApi('GET', '/api/presets/biax-line')
  if (r.status >= 400 || !r.data?.nodes) throw new Error(`蓝图拉取失败: ${r.status} ${r.message}`)
  return r.data
}

/**
 * 幂等建线:识别缺失/漂移并补建/修复,最后热态装载 biax 物理引擎。
 * @returns {{report:object, verified:object}} report = {missing,drifted,repaired,started,untouched} + verified 计数
 */
export async function ensureBiaxLine() {
  const bp = await biaxBlueprint()
  const before = await simNodes()
  const byId = new Map(before.map(n => [n.id, n]))
  const portOf = n => n.config?.port ?? n.config?.brokerUrl ?? null
  const report = { missing: [], drifted: [], created: [], repaired: [], started: [], untouched: [] }

  for (const dev of bp.nodes) {
    const cur = byId.get(dev.id)
    if (!cur) {
      report.missing.push(dev.id)
      const r = await simApi('POST', '/api/nodes', dev)
      if (r.status >= 400) throw new Error(`补建设备 ${dev.id} 失败: ${r.message}`)
      report.created.push(dev.id)
      continue
    }
    const have = new Set((cur.signals ?? []).map(s => s.id))
    const lack = dev.signals.filter(s => !have.has(s.id)).map(s => s.id)
    const drift = cur.protocol !== dev.protocol || portOf(cur) !== portOf(dev) || lack.length > 0
    if (drift) {
      report.drifted.push({ id: dev.id, lack })
      const r = await simApi('PATCH', `/api/nodes/${dev.id}`, { signals: dev.signals, config: dev.config, enabled: true })
      if (r.status >= 400) throw new Error(`修复设备 ${dev.id} 失败: ${r.message}`)
      report.repaired.push(dev.id)
    }
    if (!cur.runtime?.running) {
      await simApi('POST', `/api/nodes/${dev.id}/start`)
      report.started.push(dev.id)
    }
    if (!drift && cur.runtime?.running) report.untouched.push(dev.id)
  }

  // 端点就绪等待:POST /nodes 的 boot 对 OPC UA 这类重栈可能先于监听返回——
  // 有界轮询(≤12s)等全部期望设备 runtime.running,消除下游 driver 实测的 boot 竞态。
  {
    const want = new Set(bp.nodes.map(d => d.id))
    const t0 = Date.now()
    for (;;) {
      const now = await simNodes()
      const notRunning = [...want].filter(id => !now.find(n => n.id === id)?.runtime?.running)
      if (notRunning.length === 0 || Date.now() - t0 > 12_000) break
      await sleep(1500)
    }
  }

  // 物理引擎热态装载(绑定指向上面确保存在的节点;warm=true → 标称工况直起,免冷态预热)
  const pc = await simApi('PUT', '/api/plant/config', { plantModel: bp.plantModel, warm: true })
  if (pc.status >= 400) throw new Error(`biax 物理引擎装载失败: ${pc.message}`)
  // 确定性根修:cast-film 预设的 feedDriftPerMin(0.15,gauss 随机游走)会被引擎继承,
  // 运行时长越长越把 1 区温度随机走出高弹态窗口→破膜(P10 成败交替的根因)。
  // 双拉基准窗口内显式清零随机漂移,保留标称倍率 heaterDecay=1。
  await simApi('POST', '/api/plant/reset', { warm: true, disturbances: { heaterDecay: 1, feedDriftPerMin: 0 } })
  await sleep(1500) // 首拍覆写绑定信号

  // 终验:节点/信号/SP/描述齐备,plant 运行且厚度有限
  const after = await simNodes()
  const biax = after.filter(n => bp.nodes.some(d => d.id === n.id))
  const sigs = biax.flatMap(n => n.signals ?? [])
  const verified = {
    devices: biax.length,
    expectDevices: bp.nodes.length,
    signals: sigs.length,
    sp: sigs.filter(isSp).length,
    pv: sigs.filter(s => !isSp(s) && isScalar(s)).length,
    descMissing: sigs.filter(s => !s.description).length,
    protocols: [...new Set(biax.map(n => n.protocol))],
    plant: pc.data ?? null,
  }
  return { report, verified, blueprint: bp }
}

// ─────────────────────────────────────────────────────────────
// (2) 平台多节点建线(真实协议 driverConfig + 描述 → semantics)
// ─────────────────────────────────────────────────────────────

/** DAQ 监控窗口(配方级,越限报警):按物理量名匹配 */
const DAQ_WINDOWS = {
  biaxThick: [24, 26],
  biaxDefect: [0, 1.5],
  熔体温度: [268, 300],
  实际收卷张力: [55, 120],
  切片残水: [0, 30],
  biaxHaze: [0, 2.5],
  biaxSigma: [0, 1.0],
}

/**
 * 在平台上把双拉全线建成**一条**产线:每设备 /export → 每个 SP 一个 DCW 节点 + 每个
 * 标量 PV 一个 DAQ 节点(全真实协议链路),一个配方纳管全部参数并开跑。
 * @returns {{ids:object, dcw:object, daq:object, driverTests:array, errors:array}}
 */
export async function provisionBiaxLine(api, { sfx }) {
  const devices = (await simNodes()).filter(n => n.id.startsWith('biax-') && n.enabled)
  const errors = []
  const rec = { devices: [], dcw: {}, daq: {}, driverTests: [], errors, lineName: '' }

  const line = await api.call('POST', '/api/workshop/dcw/lines', { name: `双拉薄膜产线 biax-${sfx}`, description: 'BOPET 双向拉伸全线数字孪生:干燥→挤出铸片→MDO 纵拉→TDO 横拉→测厚→电晕→收卷' })
  const lineId = line.data?.line?.id
  rec.lineName = line.data?.line?.name ?? ''
  if (!lineId) { rec.errors.push(`建线失败: ${line.message}`); return rec }
  const product = await api.call('POST', '/api/workshop/dcw/products', { lineId, name: `BOPET-25μm biax-${sfx}` })
  const productId = product.data?.product?.id

  const recipeParams = []
  const daqWindows = []

  for (const dev of devices) {
    const exp = await simExport(dev.id)
    const items = exp?.items ?? []
    const byName = new Map(items.map(i => [i.signal, i]))
    // 每设备取一个代表项做 test-driver 实测(真实协议连通证据)。
    // 节点刚补建/修复后协议端点(尤其 OPC UA 服务端)可能仍在 boot——有界重试 3 次×2s,
    // 终局仍失败才记 ✘(判定口径不变:全部 ok 才 pass)。
    const probe = items.find(i => i.format !== 'vector' && i.format !== 'image')
    if (probe) {
      let t = null
      for (let a = 0; a < 3; a++) {
        t = await api.call('POST', '/api/workshop/daq/test-driver', { driver: probe.driver, driverConfig: probe.driverConfig })
        if (t.data?.test?.ok !== false) break
        await sleep(2000)
      }
      rec.driverTests.push({ device: dev.id, signal: probe.signal, ok: t.data?.test?.ok !== false, message: t.data?.test?.message ?? '' })
    }
    for (const sig of dev.signals ?? []) {
      const item = byName.get(sig.name)
      if (!item?.driverConfig) { if (isSp(sig) || isScalar(sig)) errors.push(`${dev.id}/${sig.id} 无导出项`); continue }
      if (isSp(sig)) {
        const d = await api.call('POST', '/api/workshop/dcw', {
          name: `${sig.name}·${sfx}`, templateRef: SCALAR_TEMPLATE_DCW,
          driver: dev.protocol, driverConfig: item.driverConfig,
          // 比例类信号(如 mdo-ratio-pv)蓝图不给单位;平台要求无单位显式填 "-"(空串会被 400 拒绝)
          unit: unitOf(sig), min: sig.min ?? 0, max: sig.max ?? 100, decimals: sig.decimals ?? 2,
          lineId, holdIntervalMs: 0,
          // 验收夹具：同一旋钮会在多轮闭环内被再次合法写;生产默认 60s 写锁
          // 会把后续轮次判成“不可写”,掩盖 stepLimit/闭环本身。仅夹具关闭。
          writeLockSeconds: 0,
          semantics: `${dev.description ?? dev.name}｜${sig.description ?? sig.name}(可写 SP,真实 ${dev.protocol} 链路)`,
        })
        const id = d.data?.node?.id
        if (id) {
          rec.dcw[sig.id] = id
          rec.dcwStep ??= {}
          rec.dcwStep[sig.id] = Number(d.data?.node?.stepLimit ?? 0) || null
          const v = Number(sig.value ?? sig.strategy?.value ?? ((sig.min + sig.max) / 2))
          recipeParams.push({ nodeId: id, value: Number(v.toFixed(sig.decimals ?? 2)), min: sig.min, max: sig.max })
        }
        else errors.push(`建 DCW ${sig.id} 失败: ${d.message}`)
      }
      else if (isScalar(sig)) {
        const q = await api.call('POST', '/api/workshop/daq', {
          name: `${sig.name}·${sfx}`, templateRef: SCALAR_TEMPLATE_DAQ,
          driver: dev.protocol, driverConfig: item.driverConfig,
          unit: unitOf(sig), min: sig.min ?? 0, max: sig.max ?? 100,
          lineId, intervalMs: 1000, publishIntervalMs: 0,
          semantics: `${sig.description ?? sig.name}(采集,真实 ${dev.protocol} 链路)`,
        })
        const id = q.data?.node?.id
        if (id) {
          rec.daq[sig.id] = id
          const win = DAQ_WINDOWS[sig.name]
          if (win) daqWindows.push({ nodeId: id, min: win[0], max: win[1] })
        }
        else errors.push(`建 DAQ ${sig.id} 失败: ${q.message}`)
      }
    }
    rec.devices.push({ id: dev.id, protocol: dev.protocol, dcw: Object.keys(rec.dcw).length })
  }

  if (!productId || recipeParams.length === 0) { rec.errors.push(...errors); return rec }
  const recipe = await api.call('POST', '/api/workshop/dcw/recipes', {
    productId, name: `BOPET-25μm 标准工艺 biax-${sfx}`,
    description: '双拉全线标准工况(30 参数全窗纳管;厚度规格 25.0±0.8μm)',
    params: recipeParams, daqWindows,
    opIntervalMs: 0, // 确定性基准:显式关闭配方级下发间隔(四层限界/运行门仍生效)
  })
  const recipeId = recipe.data?.recipe?.id
  if (!recipeId) errors.push('建配方失败: ' + JSON.stringify(recipe).slice(0, 200))
  const st = recipeId ? await api.call('POST', `/api/workshop/dcw/lines/${lineId}/start`, { recipeId }) : null
  rec.ids = { lineId, productId, recipeId, started: st?.status === 200 }
  rec.errors.push(...errors)
  return rec
}

/** 等某个 DAQ 节点出首个样本(有界),返回样本数 */
export async function waitBiaxSamples(api, nodeId, capMs = 30_000) {
  const t0 = Date.now()
  for (;;) {
    const s = await api.call('GET', `/api/workshop/daq/${nodeId}/samples?bucketMs=1000&limit=10`)
    const pts = s.data?.points ?? []
    if (pts.length > 0) return pts.length
    if (Date.now() - t0 > capMs) return 0
    await sleep(2000)
  }
}

// ─────────────────────────────────────────────────────────────
// (3) AgentTeam 多节点闭环(目标驱动;策略确定性,路径与 LLM 完全同一)
// ─────────────────────────────────────────────────────────────

const parseLastFloats = (text, n = 3) => {
  const nums = (String(text).match(/[-+]?\d+\.\d+/g) ?? []).map(Number).filter(Number.isFinite)
  return nums.slice(-n)
}

/** 经平台 REST 读 DAQ 样本均值(权威读数,绕开文本解析歧义;取最近 N 个采样)。
 *  点形状:桶化 = {at, avg, min, max, cnt}(ORDER BY at DESC);非桶化 = {at, value, state}。 */
async function readPvMean(api, nodeId, limit = 5) {
  if (!nodeId) return null
  const to = Date.now()
  const from = to - Math.max(60_000, limit * 5000)
  const s = await api.call('GET', `/api/workshop/daq/${nodeId}/samples?bucketMs=1000&from=${from}&to=${to}&limit=${limit}`)
  const pts = [...(s.data?.points ?? [])].sort((a, b) => Number(a.at) - Number(b.at)).slice(-limit)
  const vs = pts.map(p => Number(p.avg ?? p.value)).filter(Number.isFinite)
  return vs.length ? vs.reduce((a, b) => a + b, 0) / vs.length : null
}

/**
 * 断膜统一恢复(起跑健康门与使命中途卫兵共用,2026-09-20 稳定性根修):
 * warm 复位(零随机漂移;引擎 warm 路径会把运输线预填稳态 h0,读数应在一个运输拍内回升)
 * + 配方基线重下 + 每 5s 一拍等膜重成形(至多 60s,读数回 ≥15μm 即成功),至多 attempts 次。
 * 返回恢复后的读数;次数用尽仍 <15μm 由调用方如实终止。
 * 历史 bug 备忘:中途卫兵曾只做配方重下且仅等 15s(破膜后 h0≈0 填满运输线,15s 必读 0.00,
 * 误判「恢复失败」),起跑门则误用 line.ids.recipe(undefined,静默 404)——已统一至此。
 */
async function recoverFilmBreak(api, line, thickDaq, ev, label, attempts = 2) {
  for (let k = 1; k <= attempts; k++) {
    const rs = await plantReset({ warm: true, disturbances: { heaterDecay: 1, feedDriftPerMin: 0 } })
    const rid = line.ids?.recipeId ?? line.ids?.recipe
    const ra = rid ? await api.call('POST', `/api/workshop/dcw/recipes/${rid}/apply`, {}).catch(() => null) : null
    ev.push(`${label}#${k}: warm 复位(${rs.status != null && rs.status < 400 ? '✔' : `✘ ${rs.message ?? ''}`}) + 配方基线重下(${ra && ra.status === 200 ? '✔' : '✘'})`)
    // 复位后必须等「双读稳定」:单拍 ≥15μm 可能是复位预填的第一拍瞬态,
    // 运输线尚未排空前读数会继续漂移,拿它当纠偏基线会系统性过冲(2026-09-21 实测)。
    let prev = null
    for (let w = 0; w < 14; w++) { // 运输滞后:每 5s 一拍,至多 70s 等膜重新成形并稳定
      await sleep(5000)
      const t = await readPvMean(api, thickDaq)
      if (t != null && t >= 15 && prev != null && Math.abs(t - prev) <= 0.5) {
        ev.push(`${label}#${k}: 基线回至 ${t.toFixed(2)}μm(双读稳定,${(w + 1) * 5}s)`)
        return t
      }
      prev = t
    }
  }
  return await readPvMean(api, thickDaq)
}

/**
 * AgentTeam 优化任务:任务板下达厚度目标 → worker 经工具面在多个执行节点上受治理写 →
 * 物理随动 → 达标收口。返回全轨迹与判定原料。
 */
export async function runBiaxMission(api, { instId, line, simDevices, sfx, maxRounds = 6 }) {
  const ev = []
  const thickDaq = line.daq['biax-thickness']
  const meltDaq = line.daq['melt-temp']
  const out = { writes: 0, distinctNodes: new Set(), records: [], judgedOk: 0, attained: false, thickness: null, parentState: '', boardOk: false, readOk: false, journalOk: false, traj: [] }

  // (1) 任务板:专用 mission channel(mock lead+worker 剧本派发——P4m 同款可靠范式)
  const mch = await api.call('POST', '/api/workshop/channels', { name: `biax-mission-${sfx}`, leadAgent: { name: `blead-${sfx}`, harness: 'mock', config: { delayMs: 40 } } })
  const mchId = mch.data?.channelId ?? mch.data?.channel?.id ?? mch.data?.id
  const mw = await api.call('POST', '/api/workshop/agents', { name: `bworker-${sfx}`, harness: 'mock', config: { delayMs: 60 } })
  await api.call('POST', `/api/workshop/channels/${mchId}/agents`, { agentId: mw.data?.id, role: 'worker' })
  const knobDesc = KNOBS.map(k => `${line.dcw[k.sig]}(${k.sig})`).join(' / ')
  const parent = await api.call('POST', `/api/workshop/channels/${mchId}/tasks`, {
    title: `biax-opt-${sfx}`,
    description: `Biax line mission: bring finished thickness to ${THICKNESS_TARGET}±${THICKNESS_TOL} μm by governing ≥3 actuators (${KNOBS.map(k => k.sig).join(', ')}), ≤${maxRounds} writes, observe via daq_query first.`,
    parts: [{ text: `双拉产线优化任务:把成品厚度收敛到 ${THICKNESS_TARGET}±${THICKNESS_TOL}μm。先 daq_query 读测厚仪,再在 ${knobDesc} 间轮流受治理下发(每次写后等待工艺响应并 dcw_judge),至多 ${maxRounds} 次。` }],
  })
  const parentTask = parent.data?.task?.id ?? parent.data?.id
  let childOfLead = null
  const t0 = Date.now()
  while (Date.now() - t0 < 30_000) {
    const t = (await api.call('GET', `/api/workshop/channels/${mchId}/tasks`)).data ?? []
    childOfLead = t.find(x => x.parentId === parentTask && x.id !== parentTask) ?? null
    if (childOfLead) break
    await sleep(2000)
  }
  out.boardOk = Boolean(parentTask && childOfLead)
  ev.push(`1. task board: channel=${mchId} parent=${parentTask} leadChild=${childOfLead?.id ?? '—'}`)

  // (2) 时段读数(经 worker 工具面;含熔温安全判读)
  const toMs = Date.now(), fromMs = toMs - 5 * 60_000
  const q = await api.call('POST', '/api/workshop/agent-tools/invoke', { agentId: instId, tool: 'daq_query', args: { node_id: thickDaq, from_ms: fromMs, to_ms: toMs, bucket_ms: 1000, limit: 60 } })
  out.readOk = q.data?.result?.isError !== true
  ev.push(`2. daq_query(测厚仪, from/to/bucket): isError=${q.data?.result?.isError === true} · tail=${JSON.stringify(parseLastFloats(String(q.data?.result?.text ?? ''), 3))}`)

  // (3) 读数 → 多节点轮流受治理写 → 物理随动 → 判定
  const sigInfo = new Map()
  for (const dev of simDevices) for (const s of dev.signals ?? []) if (isSp(s)) sigInfo.set(s.id, s)
  let thickness = await readPvMean(api, thickDaq)
  out.thickness = thickness
  out.traj.push({ iter: 0, knob: null, node: null, from: null, to: null, record: null, thickness })
  ev.push(`3. initial thickness=${thickness != null ? thickness.toFixed(2) : '?'} μm(目标 ${THICKNESS_TARGET}±${THICKNESS_TOL})`)
  // (2.5) 起跑健康门:post-provision 瞬态或残留扰动可能压破薄膜(读数 <10μm = 断膜量级)。
  // 偏离目标(如蓝图稳态 28μm)是任务的合法起点,交给闭环写收敛;只有「断膜」才恢复
  // (统一走 recoverFilmBreak:warm 复位+配方重下+等膜重成形,至多 2 次)。
  let rebases = 0
  while (thickness != null && thickness < 10 && rebases < 2) {
    rebases++
    thickness = await recoverFilmBreak(api, line, thickDaq, ev, '2.5 断膜恢复', 1)
    out.thickness = thickness
    out.traj.push({ iter: 0, knob: null, node: null, from: null, to: null, record: null, thickness, note: `post-rebase#${rebases}` })
    ev.push(`2.5 恢复后基线: ${thickness != null ? thickness.toFixed(2) : '?'} μm`)
  }
  // 任务书明写「governing ≥3 actuators」:达标即停会在 2 笔就收工,导致多节点覆盖不足
  // (检查 biax-mission-multinode 要求 ≥3 个执行节点,实测因此约半数 run 落 warn)。
  // 因此把「≥3 个不同执行节点」并入循环条件:先覆盖 3 个旋钮,再在带内收口。
  const inBand = () => thickness != null && Math.abs(thickness - THICKNESS_TARGET) <= THICKNESS_TOL
  for (let i = 0; i < maxRounds && (out.distinctNodes.size < 3 || !inBand()); i++) {
    const knob = KNOBS[i % KNOBS.length]
    const nodeId = line.dcw[knob.sig]
    const sig = sigInfo.get(knob.sig)
    if (!nodeId || !sig) { ev.push(`iter${i + 1}: 旋钮 ${knob.sig} 缺平台节点`); continue }
    if (thickness == null) { ev.push(`iter${i + 1}: 测厚读数缺失,跳过`); continue }
    const err = (thickness - THICKNESS_TARGET) / thickness // >0 = 偏厚
    const rd = await api.call('POST', `/api/workshop/dcw/${nodeId}/read`, {})
    let cur = Number(rd.data?.read?.value ?? rd.data?.value)
    if (!Number.isFinite(cur)) { // 瞬态读失败重试一次(网关节拍/回环抖动),避免无谓跳过旋钮
      await sleep(1500)
      const rd2 = await api.call('POST', `/api/workshop/dcw/${nodeId}/read`, {})
      cur = Number(rd2.data?.read?.value ?? rd2.data?.value)
    }
    if (!Number.isFinite(cur)) { ev.push(`iter${i + 1}: ${knob.sig} 当前值读取失败(重试后)`); continue }
    const dec = sig.decimals ?? 2
    let next = Number(clamp(cur * (1 + err * knob.share), sig.min, sig.max).toFixed(dec))
    // 受治理写必须先尊重节点单步上限(stepLimit):否则优化方向正确也会被 409 拒绝,
    // 这是系统正确行为,不应在验收里当成 Agent 失败。按上限 95% 收敛本次探索步。
    const stepLimit = Number(line.dcwStep?.[knob.sig])
    if (Number.isFinite(stepLimit) && stepLimit > 0 && Math.abs(next - cur) > stepLimit * 0.95) {
      next = Number(clamp(cur + Math.sign(next - cur) * stepLimit * 0.95, sig.min, sig.max).toFixed(dec))
    }
    if (Math.abs(next - cur) < Math.max(10 ** -dec, (sig.max - sig.min) * 0.002)) { ev.push(`iter${i + 1}: ${knob.sig} 变更量过小(cur=${cur}),换下一旋钮`); continue }
    // v2 写面:guest 频道是 aml_optimization 档位,只认 optimization_explore。
    // 其语义是「探索步」:direction+step(settle_seconds 缺省 45s,压到 10s;
    // biax 自己在写后等运输滞后与稳定窗)。目标观测点 = 测厚仪。
    const delta = next - cur
    if (Math.abs(delta) < 1e-9) { ev.push(`iter${i + 1}: ${knob.sig} 同值跳过`); continue }
    const c = await api.call('POST', '/api/workshop/agent-tools/invoke', {
      agentId: instId,
      tool: 'optimization_explore',
      args: {
        control_node_id: nodeId,
        target_node_id: thickDaq,
        direction: delta >= 0 ? 'up' : 'down',
        step: Number(Math.abs(delta).toFixed(3)),
        settle_seconds: 10,
        hypothesis: `biax mission iter ${i + 1}: 厚度 ${thickness.toFixed(2)}μm 偏${err > 0 ? '厚' : '薄'},经 ${knob.sig} 校正 ${cur}→${next}`,
      },
    }, 120_000)
    const cText = String(c.data?.result?.text ?? '')
    if (c.data?.result?.isError === true) { ev.push(`iter${i + 1}: ${knob.sig} 试验被拒 → ${cText.slice(0, 140)}`); continue }
    out.writes++
    out.distinctNodes.add(knob.sig)
    // 回包带两个记录号:探索记录 opt-exploration-<id>(训练回流)与本次下发开的优化记录 opt-<id>
    // (dcw_judge 的入参)。优先取优化记录号;只有探索号的旧回包也能判定 —— 平台把探索号解析为
    // 其所属的 open 优化记录。2026-12-08 前平台不认探索号,这里的判定全部静默失败(轨迹里
    // 「判定=keep」后无 ✔),记录只能等 supersede/系统兜底。
    const recordId = (cText.match(/优化记录[:：]\s*(opt-[a-z0-9]+)/) ?? [])[1] ?? (cText.match(/opt-exploration-[a-z0-9-]+/) ?? [])[0] ?? null
    if (recordId) out.records.push(recordId)
    // 物理随动:运输滞后(铸片→测厚 ≈8s 实际)+ 一阶收敛;至少等 20s 越过滞后,再看相邻
    // 两拍是否回稳(有界 60s)。旧判据拿写前厚度做基准:有响应时永远不满足,只能等满
    // 60s;无响应时 12s 即退出,读到的仍是旧水平。
    const thickness0 = thickness
    const tw = Date.now()
    let h = thickness, prevH = null
    for (;;) {
      await sleep(4000)
      h = await readPvMean(api, thickDaq)
      const waited = Date.now() - tw
      if (h != null && prevH != null && waited >= 20_000 && Math.abs(h - prevH) < 0.05) break
      if (waited > 60_000) break
      prevH = h
    }
    thickness = h ?? thickness
    out.thickness = thickness
    // 探索步必须落判定。平台对无人判读的 open 记录有 240s 兜底:by=system、verdict=rollback,
    // 自动回退并恢复基线(生产安全设计,P8b 专门断言它)。此前判定调用全部失败(见上,取号取错),
    // 前几步在后续轮次里被系统逐个回退(实测 12g4:铸速 33→32、快辊 122.4→118),厚度随回退
    // 漂回,达标只能靠运气。读数朝目标移动即 keep,否则 rollback(与兜底同向)。
    let verdict = null, judgedOk = false
    if (recordId) {
      verdict = h != null && thickness0 != null && Math.abs(h - THICKNESS_TARGET) < Math.abs(thickness0 - THICKNESS_TARGET) ? 'keep' : 'rollback'
      const j = await api.call('POST', '/api/workshop/agent-tools/invoke', {
        agentId: instId,
        tool: 'dcw_judge',
        args: { record_id: recordId, verdict, reason: `biax mission iter ${i + 1}: 厚度 ${thickness0?.toFixed(2)}→${h?.toFixed(2)}μm(目标 ${THICKNESS_TARGET}±${THICKNESS_TOL})` },
      }, 60_000)
      judgedOk = j.data?.result?.isError !== true
      out.judgedOk = (out.judgedOk ?? 0) + (judgedOk ? 1 : 0)
      if (!judgedOk) ev.push(`iter${i + 1}: 判定失败 → ${String(j.data?.result?.text ?? j.message ?? '').slice(0, 160)}`)
    }
    // 断膜卫兵:BOPET 目标 25μm,读数跌破 20% 目标 = 流量/拉伸已在植物侧塌落
    //   (多协议写簇下的模拟器竞态,2026-09-18 P10 实测:泵压→0、速比→1、厚度→0±噪声;
    //   平台侧全部写入均回读一致)。死基线上继续纠偏只会把旋钮推向下限——
    //   统一走 recoverFilmBreak(warm 复位+配方重下+等膜重成形,每次至多 2 拍×60s),
    //   全使命至多 2 个恢复事件;额度用尽仍断膜则如实终止。
    if (thickness != null && thickness < THICKNESS_TARGET * 0.2) {
      if ((out.rebased ?? 0) >= 2) {
        ev.push(`iter${i + 1}: 恢复额度用尽仍断膜(${thickness.toFixed(2)}μm),如实终止(植物侧流量/拉伸异常,非治理写路径或任务数学缺陷)`)
        break
      }
      out.rebased = (out.rebased ?? 0) + 1
      ev.push(`iter${i + 1}: 检出断膜量级读数(${thickness.toFixed(2)}μm << 目标 ${THICKNESS_TARGET}μm)——暂停纠偏,warm 复位+配方基线恢复`)
      thickness = await recoverFilmBreak(api, line, thickDaq, ev, `iter${i + 1}.rebase`, 2)
      out.thickness = thickness
      out.traj.push({ iter: `${i + 1}.rebase`, knob: 'warm-reset+recipe-apply', node: line.ids?.recipeId ?? '', from: null, to: null, record: null, thickness })
      ev.push(`iter${i + 1}.rebase: 恢复后读数 ${thickness?.toFixed(2) ?? '?'}μm`)
      if (thickness != null && Math.abs(thickness - THICKNESS_TARGET) <= THICKNESS_TOL) break
      if (thickness == null || thickness < THICKNESS_TARGET * 0.2) {
        ev.push(`iter${i + 1}: 基线恢复失败,如实终止(植物侧流量/拉伸异常,非治理写路径或任务数学缺陷)`)
        break
      }
      continue
    }
    let meltNow = null
    if (meltDaq) meltNow = await readPvMean(api, meltDaq, 4)
    out.traj.push({ iter: i + 1, knob: knob.sig, node: nodeId, from: cur, to: next, record: recordId, thickness, meltTemp: meltNow })
    ev.push(`iter${i + 1}: ${knob.sig} ${cur}→${next} ✔ record=${recordId ?? '—'} 判定=${verdict ?? '—'}${judgedOk ? '✔' : ''} · thickness→${thickness?.toFixed(2)}μm`)
    if (meltNow != null) ev.push(`        meltTemp=${meltNow.toFixed(1)}℃(安全窗 268~300)`)
  }
  out.attained = out.thickness != null && Math.abs(out.thickness - THICKNESS_TARGET) <= THICKNESS_TOL

  // (4) 账本归因(多节点抽查:铸速)
  const jn = await api.call('POST', '/api/workshop/agent-tools/invoke', { agentId: instId, tool: 'dcw_journal', args: { node_id: line.dcw['cast-spd-sp'], limit: 10 } })
  out.journalOk = jn.data?.result?.isError !== true && /Agent|agent/.test(String(jn.data?.result?.text ?? ''))
  ev.push(`4. journal(铸速节点)归因 Agent: ${out.journalOk ? '✔' : '✘'} · ${String(jn.data?.result?.text ?? '').slice(0, 120)}`)
  ev.push(`5. outcome: writes=${out.writes} judged=${out.judgedOk ?? 0} distinctKnobs=${out.distinctNodes.size} final=${out.thickness?.toFixed(2) ?? '?'}μm attained=${out.attained}`)

  // (5) 任务收口(mock 剧本)
  {
    const dl = Date.now() + 90_000
    while (parentTask && Date.now() < dl) {
      await sleep(3000)
      const t = (await api.call('GET', `/api/workshop/tasks/${parentTask}`)).data ?? {}
      out.parentState = t.state ?? t.task?.state ?? ''
      if (['COMPLETED', 'FAILED', 'CANCELED'].includes(out.parentState)) break
    }
  }
  ev.push(`6. task terminal=${out.parentState || '(timeout)'}`)
  out.ev = ev
  out.distinctCount = out.distinctNodes.size
  return out
}
