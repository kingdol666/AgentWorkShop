/**
 * BOPET-1 工艺调控实验 v2（带同步截图的真实运行，非回放）。
 *
 *   B 基线   300 m/min / 熔体泵 245 rpm / ADC 控制带 0.8 µm
 *   D 扰动   本地 HMI 把线速提到 320 m/min（产线侧写入，不经平台）→ 膜厚按质量守恒下跌
 *   C 纠正   平台审批路由：recipe_propose（熔体泵 245 → 261 rpm）→ 审批卡 → 批准 → 整批下发 → 设备证实
 *   P 恢复   膜厚回到 25 µm
 *   T 收紧   平台操作员治理写：ADC 控制带 0.8 → 0.7 → 0.6 → 0.5 µm（每步间隔 ≥ 60 s）
 *
 * 采样：产线快照 + 平台 DAQ 每 0.5 s 一次，全程连续；截图与采样并发，每张截图记录时间、当时的产线读数和
 * 若干界面元素的包围盒（CSS 像素）。审批决定由本脚本以代理身份通过 API 作出（不是人工审阅），附言如实注明。
 *
 * 孪生界面每个视图截两张：原始中文（证据）与界面文字译成英文的版本（论文配图用，见 lib/translate.mjs；
 * 只替换文字，数值不动）。平台界面只截原始中文，作为证据。
 *
 * 浏览器只用一个页面按需切换（同时开多个 AgentWorkShop 标签页时，后开的页面会停在加载骨架上不水合）。
 *
 * 输出（<out-dir>）：run-<id>.jsonl、run-<id>.json、captures.json、shots/*.png（1920×1080 @3x）
 * 用法：node tools/run-capture.mjs <out-dir>
 *   CAPTURE_DRYRUN=1    只截基线，不做任何写入
 *   CAPTURE_STATIC=1    只截当前状态（不做任何写入），用来核对截图与译文
 */
import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { AW, TWIN, awLoginCookies, blockRealtimePush, launch, sleep } from './lib/browser.mjs'
import { cjkLeft, installTranslator, setUiEnglish } from './lib/translate.mjs'

const OUT = process.argv[2]
if (!OUT) throw new Error('用法: node tools/run-capture.mjs <out-dir>')
const RUN = new Date().toISOString().replace(/[:.]/g, '-')
const SHOTS = join(OUT, 'shots')
mkdirSync(SHOTS, { recursive: true })
const JSONL = join(OUT, `run-${RUN}.jsonl`)
const EMAIL = process.env.AW_EMAIL ?? 'admin@awshop.local'
const PASS = process.env.AW_PASS ?? 'admin123'
const DRY = !!process.env.CAPTURE_DRYRUN
const STATIC = !!process.env.CAPTURE_STATIC
const DPR = Number(process.env.CAPTURE_DPR ?? 3)

const LINE = 'ln-f6cbf6fc'
const RECIPE = 'rc-6d439338'
const PUMP = 'dw-45b69165'
const BAND = 'dw-81bdc688'
const DAQ = { thickness: 'dn-9da1179e', sigma: 'dn-508b5726', pump: 'dn-ae376304', line: 'dn-8b61087b', throughput: 'dn-79e6706f' }
const PUMP_TO = 261
const BAND_STEPS = [0.7, 0.6, 0.5]
const nowIso = () => new Date().toISOString()

// ---------- 记录 ----------
const samples = []
const events = []
const writes = []
const captures = []
let phaseLabel = 'pre'
function record(kind, data) {
  const row = { kind, wall: Date.now(), iso: nowIso(), ...data }
  appendFileSync(JSONL, `${JSON.stringify(row)}\n`, 'utf8')
  if (kind === 'sample') samples.push(row)
  else if (kind === 'event') events.push(row)
  else if (kind === 'write') writes.push(row)
}

// ---------- 平台 API ----------
// API 用 token（不带 x-aw-browser 头），页面用 cookie（带该头）；两者各登一次
const { token } = await awLoginCookies(AW, EMAIL, PASS, false)
const { cookies } = await awLoginCookies(AW, EMAIL, PASS, true)
if (!token || !cookies.length) throw new Error('AgentWorkShop 登录失败')
const auth = { 'content-type': 'application/json', authorization: `Bearer ${token}` }
const awJson = async (method, path, body) => {
  const r = await fetch(`${AW}${path}`, { method, headers: auth, body: body === undefined ? undefined : JSON.stringify(body) })
  return await r.json()
}
const awWrite = (id, value) => awJson('POST', `/api/workshop/dcw/${id}/write`, { value })

// ---------- 采样 ----------
async function plantSample() {
  const r = await fetch(`${TWIN}/api/snapshot`)
  if (!r.ok) throw new Error(`产线快照 HTTP ${r.status}`)
  const s = await r.json()
  const tag = (node, id) => {
    const t = s.nodes?.[node]?.tags?.[id]
    return t && typeof t.v === 'number' ? t.v : null
  }
  return {
    simS: s.sim?.elapsedS, state: s.sim?.state,
    lineSpeedSp: s.line?.lineSpeedSp, lineSpeedPv: s.line?.lineSpeedPv,
    pumpSp: tag('PLC02', 'EXT_SP_PumpSpeed'), pumpPv: tag('PLC02', 'EXT_PV_PumpSpeed'),
    thicknessSp: s.line?.quality?.target, thicknessPv: s.line?.quality?.mean,
    sigma2: s.line?.quality?.sigma2pct, min: s.line?.quality?.min, max: s.line?.quality?.max,
    usl: s.line?.quality?.usl, lsl: s.line?.quality?.lsl,
    band: tag('QCS07', 'QCS_SP_ControlBand'),
    throughput: s.line?.throughputKgH, power: s.line?.totalPowerKw, specific: s.line?.specificKwhT,
    activeAlarms: s.line?.activeAlarms, breakCount: s.line?.breakCount,
    profile: s.line?.quality?.profile,
    alarms: (s.alarms ?? []).filter(a => a.active).map(a => ({ id: a.id, text: a.text, severity: a.severity, value: a.value, limit: a.limit })),
  }
}
async function awSample() {
  const d = await awJson('GET', '/api/workshop/daq')
  const find = id => d.data?.nodes?.find(n => n.id === id)
  const val = id => find(id)?.value ?? null
  return { thickness: val(DAQ.thickness), sigma: val(DAQ.sigma), pump: val(DAQ.pump), line: val(DAQ.line), throughput: val(DAQ.throughput), thicknessStatus: find(DAQ.thickness)?.status ?? null }
}
let sampling = true
const sampler = (async () => {
  while (sampling) {
    try {
      const [p, a] = await Promise.all([plantSample(), awSample()])
      record('sample', { phase: phaseLabel, plant: p, aw: a })
    } catch (err) {
      record('event', { phase: 'sampler-error', message: String(err.message) })
    }
    await sleep(500)
  }
})()

// ---------- 浏览器（单页） ----------
const browser = await launch({ dpr: DPR })
const page = await browser.newPage()
await page.setCookie(...cookies)
// 整个实验期间都拦掉平台网页端的实时推送通道（原因见 lib/browser.mjs 的 blockRealtimePush）
await blockRealtimePush(page)
await installTranslator(page)
page.on('dialog', d => d.dismiss().catch(() => {}))

async function waitText(texts, timeout = 30000) {
  const list = [].concat(texts)
  const t0 = Date.now()
  while (Date.now() - t0 < timeout) {
    const ok = await page.evaluate(t => t.some(x => (document.body?.innerText ?? '').includes(x)), list).catch(() => false)
    if (ok) return true
    await sleep(150)
  }
  throw new Error(`页面未出现文本「${list.join('|')}」：${page.url()}`)
}
async function open(url, texts) {
  await page.bringToFront()
  // 同一地址再 goto 只是一次同文档导航（页面不会重新加载，新文档脚本也不会再跑），所以地址相同时必须 reload
  if (page.url() === url) await page.reload({ waitUntil: 'domcontentloaded', timeout: 45000 })
  else await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 45000 })
  if (texts) await waitText(texts)
}
/** 把包含指定文本的最小元素滚到视口中间（长页面截图前用）。 */
async function focusSmallest(spec) {
  return page.evaluate(({ selector, text }) => {
    let els = [...document.querySelectorAll(selector)]
    if (text) els = els.filter(el => (el.innerText || '').includes(text))
    if (!els.length) return false
    let best = els[0]
    for (const el of els) {
      const a = el.getBoundingClientRect(), b = best.getBoundingClientRect()
      if (a.width * a.height < b.width * b.height) best = el
    }
    best.scrollIntoView({ block: 'center', inline: 'nearest' })
    return true
  }, spec)
}

/**
 * 取一组元素的包围盒（CSS 像素，相对视口左上角；截图是 DPR 倍图，裁切时乘 DPR）。
 * spec: { label, selector, text?, all?, tight? }
 *   text  只取 innerText 含该文本（任一）的元素；多个命中时取最小的
 *   all   记录全部命中元素（数组）
 *   tight 内容包围盒：元素内所有文字行与叶子图形的并集（去掉单元格里留白的部分）
 */
async function boxesOf(specs) {
  return page.evaluate((specs) => {
    const CJK = /[\u3400-\u9fff]/
    const LEAF = 'path,rect,circle,ellipse,line,polyline,polygon,text,image,use,canvas'
    const union = (a, r) => {
      if (!a) return { x1: r.left, y1: r.top, x2: r.right, y2: r.bottom }
      return { x1: Math.min(a.x1, r.left), y1: Math.min(a.y1, r.top), x2: Math.max(a.x2, r.right), y2: Math.max(a.y2, r.bottom) }
    }
    const rectOf = (el, spec) => {
      const tight = spec?.tight
      const r0 = el.getBoundingClientRect()
      // svgBBox：取 SVG 实际绘制的content包围盒（用户坐标经 CTM 换算到 CSS 像素），去掉画布留白
      if (spec?.svgBBox && typeof el.getBBox === 'function') {
        const bb = el.getBBox()
        const m = el.getScreenCTM()
        if (m) {
          const p1 = new DOMPoint(bb.x, bb.y).matrixTransform(m)
          const p2 = new DOMPoint(bb.x + bb.width, bb.y + bb.height).matrixTransform(m)
          return { x: p1.x, y: p1.y, width: p2.x - p1.x, height: p2.y - p1.y, text: '', cjk: false }
        }
      }
      let u = null
      if (tight) {
        const tw = document.createTreeWalker(el, NodeFilter.SHOW_TEXT)
        for (let n = tw.nextNode(); n; n = tw.nextNode()) {
          if (!n.nodeValue.trim() || n.parentElement?.closest('script,style')) continue
          const rg = document.createRange()
          rg.selectNodeContents(n)
          for (const r of rg.getClientRects()) if (r.width || r.height) u = union(u, r)
        }
        for (const leaf of el.querySelectorAll(LEAF)) {
          const r = leaf.getBoundingClientRect()
          if ((r.width || r.height) && r.width * r.height < el.getBoundingClientRect().width * el.getBoundingClientRect().height) u = union(u, r)
        }
      }
      if (!u) u = { x1: r0.left, y1: r0.top, x2: r0.right, y2: r0.bottom }
      const text = (el.innerText || el.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 120)
      return { x: u.x1, y: u.y1, width: u.x2 - u.x1, height: u.y2 - u.y1, text, cjk: CJK.test(text) }
    }
    const out = {}
    for (const s of specs) {
      let els = [...document.querySelectorAll(s.selector)]
      if (s.text) {
        const ts = [].concat(s.text)
        els = els.filter(el => ts.some(t => (el.innerText || el.textContent || '').includes(t)))
      }
      if (s.all) out[s.label] = els.map(el => rectOf(el, s))
      else if (els.length) {
        let best = els[0]
        if (s.index !== undefined) best = els[s.index] ?? best
        else {
          for (const el of els) {
            const a = el.getBoundingClientRect(), b = best.getBoundingClientRect()
            if (a.width * a.height < b.width * b.height) best = el
          }
        }
        out[s.label] = rectOf(best, s)
      }
      else out[s.label] = null
    }
    return out
  }, specs)
}

const pickPlant = p => ({
  simS: p.simS, lineSpeedSp: p.lineSpeedSp, lineSpeedPv: p.lineSpeedPv, pumpSp: p.pumpSp, pumpPv: p.pumpPv,
  thickness: p.thicknessPv, sigma2: p.sigma2, band: p.band, throughput: p.throughput, specific: p.specific,
  activeAlarms: p.activeAlarms, alarms: p.alarms,
})

/** 整视口截图，并记录目标元素的包围盒与当时的产线读数。en= true 时界面文字按词典显示英文。 */
async function shot(name, opts = {}) {
  const t0 = Date.now()
  try {
    await setUiEnglish(page, !!opts.en)
    await open(opts.url, opts.wait)
    await sleep(900)
    if (opts.clickSelector) {
      await page.click(opts.clickSelector).catch(() => {})
      await sleep(900)
    }
    if (opts.focus) {
      const ok = await focusSmallest(opts.focus)
      if (!ok) throw new Error(`focus 未命中 ${JSON.stringify(opts.focus)}`)
      await sleep(600)
    }
    await sleep(opts.settle ?? 400)
    const boxes = await boxesOf(opts.boxes ?? [])
    const plant = await plantSample()
    const file = join(SHOTS, `${name}.png`)
    await page.screenshot({ path: file })
    const left = opts.en ? await cjkLeft(page) : null
    const row = {
      name, phase: phaseLabel, file: `shots/${name}.png`, en: !!opts.en, atStart: new Date(t0).toISOString(), at: nowIso(), url: page.url(),
      dpr: DPR, boxes, cjkLeft: left, plant: pickPlant(plant),
    }
    captures.push(row)
    record('capture', row)
    console.log(JSON.stringify({ capture: name, ms: Date.now() - t0, thickness: plant.thicknessPv, pump: plant.pumpSp, band: plant.band, alarms: plant.activeAlarms, cjkLeft: left ? left.length : null }))
    return row
  } catch (err) {
    const row = { name, phase: phaseLabel, error: String(err.message).slice(0, 300), at: nowIso(), url: page.url() }
    captures.push(row)
    record('capture-error', row)
    console.log(JSON.stringify({ capture: name, error: row.error }))
    return row
  }
}

// ---------- 孪生视图 ----------
const STAT_ALL = [{ label: 'stats', selector: '.eq-reads .stat', all: true, tight: true }, { label: 'zoneStrip', selector: '.zone-strip' }]
const WRITES_ALL = [{ label: 'writes', selector: '.si-write', all: true }, { label: 'info', selector: '.seg-info' }]
// 设备示意图：eqSvg 是 <svg> 画布，eqTight 是实际绘制的 content 包围盒（getBBox，去掉画布留白）
const SVG_SEL = '.eq-wrap.eq-big > .eq > svg.eq-svg'
const EQ_DRAWING = [{ label: 'eqWrap', selector: '.seg-diag .eq-wrap.eq-big' }, { label: 'eqSvg', selector: SVG_SEL, index: 0 }, { label: 'eqTight', selector: SVG_SEL, index: 0, svgBBox: true }]
const TW = {
  overview: {
    url: `${TWIN}/#/overview`, wait: ['辅机温控', 'Utilities ×6'],
    boxes: [{ label: 'kpis', selector: '.kpis' }, { label: 'tiles', selector: '.kpi', all: true }, { label: 'flow', selector: '.ov-row.ov-flow' },
      { label: 's2', selector: '.ov-panel.p-s2' }, { label: 's5', selector: '.ov-panel.p-s5' }, { label: 's7', selector: '.ov-panel.p-s7' }],
  },
  // 挤出铸片：设备示意图（料斗 → 七区机筒 → 熔体泵 → 模头 → 铸片辊）+ 读数（含熔体泵转速）+ 节点最近写入
  s2: {
    url: `${TWIN}/#/segment/S2`, wait: ['回路面板', 'Loop panel'],
    boxes: [...EQ_DRAWING, { label: 'eqItem', selector: '.seg-diag-item' }, ...STAT_ALL, ...WRITES_ALL],
  },
  // 测厚：薄膜幅面 + 往复测量头（图内带均值/2σ）+ 读数（含 ADC 控制带）
  s5: {
    url: `${TWIN}/#/segment/S5`, wait: ['回路面板', 'Loop panel'],
    boxes: [{ label: 'eqItem', selector: '.seg-diag-item', index: 0 }, { label: 'eqSvg', selector: SVG_SEL, index: 0 }, { label: 'eqTight', selector: SVG_SEL, index: 0, svgBBox: true }, ...STAT_ALL, ...WRITES_ALL],
  },
}
/** 孪生视图各截一张原始中文与一张英文译文。 */
async function twinShot(name, view, { raw = true, en = true } = {}) {
  const v = TW[view]
  const rows = {}
  if (raw) rows.raw = await shot(`${name}-${view}`, { url: v.url, wait: v.wait, en: false, boxes: v.boxes })
  if (en) rows.en = await shot(`${name}-${view}-en`, { url: v.url, wait: v.wait, en: true, boxes: v.boxes })
  return rows
}

const AWLINE = `${AW}/dcw/${LINE}`
const REGION_OPS = { x: 250, y: 312, width: 1650, height: 345 }
const pumpCard = { selector: '.node-card', text: '熔体泵转速设定' }
const bandCard = { selector: '.node-card', text: 'ADC 控制带设定' }

async function main() {
  record('event', { phase: 'start', note: '实验开始', twin: TWIN, aw: AW })
  const base = await plantSample()
  if (base.state !== 3) throw new Error(`产线不在运行状态（state=${base.state}）`)
  if (STATIC) {
    phaseLabel = 'static'
    await twinShot('X', 'overview')
    await twinShot('X', 's2')
    await twinShot('X', 's5')
    writeFileSync(join(OUT, 'captures.json'), JSON.stringify(captures, null, 1), 'utf8')
    return
  }
  if (Math.abs(base.lineSpeedSp - 300) > 0.1 || Math.abs(base.pumpSp - 245) > 0.1 || Math.abs(base.band - 0.8) > 0.01) {
    throw new Error(`基线不是 300/245/0.8（当前 ${base.lineSpeedSp}/${base.pumpSp}/${base.band}）`)
  }
  phaseLabel = 'baseline'
  record('event', { phase: 'baseline', snapshot: base })
  await twinShot('B', 'overview')
  await twinShot('B', 's2')
  await twinShot('B', 's5')
  if (DRY) {
    console.log(JSON.stringify({ dryRun: true, captures: captures.map(c => ({ name: c.name, error: c.error })) }, null, 1))
    return
  }

  // ---------- D 扰动：本地 HMI 提线速 ----------
  phaseLabel = 'disturbance'
  const hmi = await (await fetch(`${TWIN}/api/hmi/write`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ nodeId: 'LCS08', tagId: 'LCS_SP_LineSpeed', value: 320 }),
  })).json()
  record('write', { phase: 'disturbance', side: 'plant-hmi', node: 'LCS08', tag: 'LCS_SP_LineSpeed', from: base.lineSpeedSp, to: 320, ok: hmi.ok, message: hmi.message, entry: hmi.entry ?? null })
  if (!hmi.ok) throw new Error(`线速扰动被拒：${hmi.message}`)
  const tDist = Date.now()
  await sleep(Math.max(0, tDist + 17000 - Date.now()))
  await twinShot('D', 's2')
  await twinShot('D', 's5')
  await twinShot('D', 'overview')
  const disturbed = await plantSample()
  record('event', { phase: 'disturbance-settled', snapshot: disturbed })

  // ---------- C 纠正：审批路由 ----------
  phaseLabel = 'correction'
  const bs = await awJson('GET', '/api/workshop/agent-tools/bindings')
  const workerId = (bs.data?.bindings ?? []).find(b => b.kind === 'recipe' && b.nodeId === RECIPE)?.agentId
  if (!workerId) throw new Error('未找到持有配方绑定的 Agent')
  const known = new Set((await awJson('GET', '/api/workshop/hitl/pending')).data?.items?.map(x => x.id) ?? [])
  const marker = `RG-提产纠正(${RUN.slice(11, 19).replace(/-/g, '')})`
  const pkg = {
    name: marker,
    rationale: `线速 300→320 m/min 后平均膜厚 ${disturbed.thicknessPv?.toFixed(2)} µm 低于下限 ${disturbed.lsl}；按质量守恒把熔体泵同比例上调`,
    params: [{
      node_id: PUMP, to: PUMP_TO,
      basis: '质量守恒：泵速按线速同比例上调（320/300≈1.067），恢复 25 µm',
      exp_ref: 'drill/experiment 2026-11-28 运行：泵 261 rpm 时膜厚回 25.00 µm',
    }],
  }
  const propP = fetch(`${AW}/api/workshop/agent-tools/invoke`, {
    method: 'POST', headers: auth,
    body: JSON.stringify({ agentId: workerId, tool: 'recipe_propose', args: { recipe_id: RECIPE, packages: [pkg] } }),
  }).then(r => r.json()).catch(err => ({ error: String(err.message) }))
  let card = null
  for (let i = 0; i < 60 && !card; i++) {
    await sleep(1000)
    const items = (await awJson('GET', '/api/workshop/hitl/pending')).data?.items ?? []
    card = items.find(x => !known.has(x.id) && x.kind === 'dcw-approval' && /^recipe-propose:/.test(String(x.nodeId ?? '')) && String(x.detail ?? '').includes(marker)) ?? null
  }
  if (!card) {
    const r = await propP
    throw new Error(`未出现本次提案的审批卡：${JSON.stringify(r).slice(0, 500)}`)
  }
  record('event', { phase: 'card-pending', card })
  let cardShot = null
  for (let attempt = 1; attempt <= 3 && !cardShot; attempt++) {
    const row = await shot('C1-aw-approval-pending', {
      url: AWLINE, wait: marker, settle: 1200,
      // 点选第 1 套方案页签（操作员读卡后的动作）：参数对照表只对选中的方案显示
      clickSelector: '.rp-card .rp-tab',
      boxes: [{ label: 'card', selector: '.rp-card' }, { label: 'head', selector: '.aw-tile', text: '产线运行中' }],
    })
    if (!row.error) cardShot = row
    else { console.log(JSON.stringify({ retry: attempt, error: row.error })); await sleep(1500) }
  }
  if (!cardShot) {
    // 审批卡没截到就不往下代批：先把卡拒掉（不留悬而未决的待办），本轮作废
    await awJson('POST', '/api/workshop/agent-tools/approvals/:id/decide'.replace(':id', card.id), { approved: false, comment: '实验脚本：审批卡截图失败，本轮作废', choice: 0 }).catch(() => null)
    throw new Error('审批卡截图失败，本轮作废（未代批、未下发）')
  }
  const resp = await awJson('POST', '/api/workshop/hitl/respond', { kind: 'dcw-approval', id: card.id, confirmed: true, comment: '实验脚本代批（代理裁决，非人工审阅）', choice: 0 })
  const prop = await propP
  const propText = String(prop?.data?.result?.text ?? prop?.text ?? JSON.stringify(prop))
  record('write', {
    phase: 'correction', side: 'agentworkshop-recipe', route: 'recipe_propose → approval card → batch dispatch',
    nodeId: PUMP, name: 'PLC02·熔体泵转速设定', from: disturbed.pumpSp, to: PUMP_TO, cardId: card.id, respond: resp, result: prop, resultText: propText,
  })
  console.log(propText)
  const tPump = Date.now()

  // ---------- P 恢复 ----------
  // 下发后先截执行机构所在的工段（泵速即时到位），厚度类画面等回到目标附近再截
  phaseLabel = 'recovery'
  await twinShot('P', 's2')
  await shot('C2-aw-pump-card', { url: AWLINE, wait: '熔体泵转速设定', focus: pumpCard, boxes: [{ label: 'pumpCard', ...pumpCard }] })
  await shot('C3-aw-operations', { url: `${AW}/operations`, wait: '整包', regions: REGION_OPS })
  await sleep(Math.max(0, tPump + 21000 - Date.now()))
  await twinShot('P', 's5')
  await twinShot('P', 'overview')
  const corrected = await plantSample()
  record('event', { phase: 'pump-settled', snapshot: corrected })

  // ---------- T 收紧：操作员治理写 ----------
  phaseLabel = 'band'
  let bandFrom = 0.8
  for (const target of BAND_STEPS) {
    const w = await awWrite(BAND, target)
    record('write', {
      phase: 'band', side: 'agentworkshop-operator', nodeId: BAND, name: 'QCS07·ADC 控制带设定', from: bandFrom, to: target,
      code: w.code, ack: w.data?.outcome?.ack ?? null, readback: w.data?.outcome?.readback ?? null, message: w.message ?? null, outcome: w.data?.outcome ?? null,
    })
    if (w.code !== 0) throw new Error(`控制带写入 ${target} 被拒：${w.code} ${w.message ?? ''}`)
    bandFrom = target
    await sleep(target === BAND_STEPS.at(-1) ? 16000 : 61500)
  }
  phaseLabel = 'final'
  await shot('T1-aw-band-card', { url: AWLINE, wait: 'ADC 控制带设定', focus: bandCard, boxes: [{ label: 'bandCard', ...bandCard }] })
  await shot('T2-aw-operations', { url: `${AW}/operations`, wait: '产线操作', regions: REGION_OPS })
  await twinShot('T', 's5')
  await twinShot('T', 'overview')
  const final = await plantSample()
  record('event', { phase: 'final', snapshot: final })

  // ---------- 收尾证据 ----------
  const plantJournal = await (await fetch(`${TWIN}/api/journal?limit=2000`)).json()
  const plantAlarms = await (await fetch(`${TWIN}/api/alarms`)).json()
  const awJournal = await awJson('GET', '/api/workshop/dcw/journal?limit=1000')
  const awHitl = await awJson('GET', '/api/workshop/hitl/history?limit=50')
  const awDcw = await awJson('GET', '/api/workshop/dcw')
  const summary = {
    run: RUN, startedAt: samples[0]?.iso, endedAt: nowIso(),
    baselines: { first: base, disturbed, corrected, final },
    samples: samples.length, events, writes, captures,
    plantJournal: plantJournal.entries ?? plantJournal, plantAlarms,
    awJournal: awJournal.data ?? awJournal, awHitl: awHitl.data ?? awHitl,
    awNodes: (awDcw.data?.nodes ?? []).filter(n => [PUMP, BAND].includes(n.id)),
    awRecipe: (awDcw.data?.recipes ?? []).find(r => r.id === RECIPE) ?? null,
    awRuns: (awDcw.data?.runs ?? []).slice(0, 6),
  }
  writeFileSync(join(OUT, `run-${RUN}.json`), JSON.stringify(summary, null, 1), 'utf8')
  const brief = s => ({ mean: s.thicknessPv, sigma2: s.sigma2, throughput: s.throughput, specific: s.specific, band: s.band, alarms: s.alarms })
  console.log(JSON.stringify({
    run: RUN, samples: samples.length,
    writes: writes.map(w => ({ side: w.side, node: w.node ?? w.name, from: w.from, to: w.to, ok: w.ok ?? (w.code === 0), ack: w.ack })),
    baseline: brief(base), disturbed: brief(disturbed), corrected: brief(corrected), final: brief(final),
    captureErrors: captures.filter(c => c.error).map(c => `${c.name}: ${c.error}`),
  }, null, 1))
}

try {
  await main()
} finally {
  sampling = false
  await sampler.catch(() => {})
  await browser.close().catch(() => {})
  writeFileSync(join(OUT, 'captures.json'), JSON.stringify(captures, null, 1), 'utf8')
}
