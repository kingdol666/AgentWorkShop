/**
 * DHS-1 统一接入配置生成器(两阶段):
 *   A. 幂等创建语义模板(daq 信号模板 ×8 / dcw 工艺参数模板 ×2;按名复用)
 *   B. 蓝图(节点元数据) × 模拟器 export(driverConfig) × 模板键 → onboard 统一配置
 * 纪律:driverConfig 一律取模拟器 export(永不手抄);量程/stepLimit 来自工况文档(蓝图)。
 * 用法:node dhs1-build-config.mjs   (env AW_BASE/AW_TOKEN 可覆盖)
 */
import { readFileSync, writeFileSync } from 'node:fs'

const BASE = process.env.AW_BASE ?? 'http://127.0.0.1:4401'
const TOKEN = process.env.AW_TOKEN ?? readFileSync('D:/tmp/aw-awpi-dhs-20261201/run/token', 'utf8').trim()
const SIM = 'http://127.0.0.1:4040'
const DIR = new URL('.', import.meta.url).pathname.replace(/^\/([A-Za-z]):/, '$1:')
const bp = JSON.parse(readFileSync(`${DIR}/dhs1-blueprint.json`, 'utf8'))
const dev = bp.devices[0]

async function api(method, path, body) {
  const res = await fetch(`${BASE}${path}`, {
    method,
    headers: { 'content-type': 'application/json', 'authorization': `Bearer ${TOKEN}` },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  return res.json().catch(() => ({}))
}

// ---------- 阶段 A:语义模板(幂等) ----------
const DAQ_TEMPLATES = [
  { name: 'DHS 温度PV', unit: '°C', min: -10, max: 130, decimals: 1, semantics: '换热站温度类观测量:二次网供水/回水温度为被控变量(供水温度随阀开度升、随泵频率降),一次网供/回水温度为热源侧状态' },
  { name: 'DHS 频率PV', unit: 'Hz', min: 0, max: 60, decimals: 1, semantics: '二次网循环泵变频器输出频率反馈' },
  { name: 'DHS 电流PV', unit: 'A', min: 0, max: 150, decimals: 1, semantics: '循环泵电机电流(随频率上升)' },
  { name: 'DHS 流量PV', unit: 't/h', min: 0, max: 250, decimals: 1, semantics: '一次网流量(随阀开度上升)' },
  { name: 'DHS 功率PV', unit: 'kW', min: 0, max: 7000, decimals: 0, semantics: '换热功率(随阀开度上升)' },
  { name: 'DHS 压力PV', unit: 'MPa', min: 0, max: 1, decimals: 2, semantics: '二次网系统定压压力(现场自控维持≈0.45)' },
  { name: 'DHS 百分比PV', unit: '%', min: 0, max: 100, decimals: 1, semantics: '百分比类观测量:阀位反馈/定压罐液位' },
  { name: 'DHS 开关态PV', unit: 'on/off', min: 0, max: 1, decimals: 0, semantics: '设备运行状态/报警位(0/1)' },
]
const DCW_TEMPLATES = [
  { name: 'DHS 阀位SP', unit: '%', min: 0, max: 100, decimals: 1, semantics: '一次网电动调节阀开度设定:主调节量(升→二次网供水温度升);单步≤5%,运行约束≤85%(防饱和)' },
  { name: 'DHS 频率SP', unit: 'Hz', min: 20, max: 50, decimals: 1, semantics: '二次网循环泵频率设定:辅助调节量(升→二次网流量升→供水温度降);单步≤2Hz,运行区间25-45Hz' },
]

const POINT_TEMPLATE = {
  阀开度反馈: ['daq', 'DHS 百分比PV'],
  阀位转矩报警: ['daq', 'DHS 开关态PV'],
  泵频率反馈: ['daq', 'DHS 频率PV'],
  电机电流: ['daq', 'DHS 电流PV'],
  泵运行状态: ['daq', 'DHS 开关态PV'],
  一次网供水温度: ['daq', 'DHS 温度PV'],
  一次网回水温度: ['daq', 'DHS 温度PV'],
  二次网供水温度: ['daq', 'DHS 温度PV'],
  二次网回水温度: ['daq', 'DHS 温度PV'],
  一次网流量: ['daq', 'DHS 流量PV'],
  换热功率: ['daq', 'DHS 功率PV'],
  系统压力: ['daq', 'DHS 压力PV'],
  定压罐液位: ['daq', 'DHS 百分比PV'],
  补水泵运行: ['daq', 'DHS 开关态PV'],
  阀开度SP: ['dcw', 'DHS 阀位SP'],
  泵频率SP: ['dcw', 'DHS 频率SP'],
}

async function ensureTemplates() {
  const refOf = {}
  const daqList = await api('GET', '/api/workshop/daq?limit=1')
  const daqExisting = new Map((daqList.data?.templates ?? []).map(t => [t.name, t.key]))
  for (const t of DAQ_TEMPLATES) {
    let key = daqExisting.get(t.name)
    if (!key) {
      const r = await api('POST', '/api/workshop/daq/templates', t)
      key = r.data?.template?.key
      if (!key) throw new Error(`daq 模板创建失败 ${t.name}: ${JSON.stringify(r).slice(0, 200)}`)
      console.log(`  + daq 模板 ${t.name} → ${key}`)
    }
    else console.log(`  = daq 模板 ${t.name} 复用 ${key}`)
    refOf[`daq:${t.name}`] = `daq-${key}`
  }
  const dcwList = await api('GET', '/api/workshop/dcw?limit=1')
  const dcwExisting = new Map((dcwList.data?.templates ?? []).map(t => [t.name, t.key]))
  for (const t of DCW_TEMPLATES) {
    let key = dcwExisting.get(t.name)
    if (!key) {
      const r = await api('POST', '/api/workshop/dcw/templates', t)
      key = r.data?.template?.key
      if (!key) throw new Error(`dcw 模板创建失败 ${t.name}: ${JSON.stringify(r).slice(0, 200)}`)
      console.log(`  + dcw 模板 ${t.name} → ${key}`)
    }
    else console.log(`  = dcw 模板 ${t.name} 复用 ${key}`)
    refOf[`dcw:${t.name}`] = key
  }
  return refOf
}

// ---------- 阶段 B:配置合成 ----------
const refOf = await ensureTemplates()

const exp = await fetch(`${SIM}/api/nodes/${dev.id}/export`).then(r => r.json())
if (exp?.code !== 0) throw new Error(`export 失败: ${JSON.stringify(exp).slice(0, 200)}`)
const bySignal = new Map(exp.data.items.map(it => [it.signal, it]))

const STEP_LIMIT = { 阀开度SP: 5, 泵频率SP: 2 }
const nodes = []
for (const sig of dev.signals) {
  const ex = bySignal.get(sig.name)
  if (!ex) throw new Error(`export 缺信号: ${sig.name}`)
  const [kind, tplName] = POINT_TEMPLATE[sig.name]
  const templateRef = refOf[`${kind}:${tplName}`]
  if (!templateRef) throw new Error(`模板引用缺失: ${sig.name} → ${tplName}`)
  const common = { name: sig.name, driver: ex.driver, driverConfig: ex.driverConfig, templateRef, unit: sig.unit || '-', min: sig.min, max: sig.max, decimals: sig.decimals }
  nodes.push(sig.kind === 'sp'
    ? { kind: 'dcw', ...common, stepLimit: STEP_LIMIT[sig.name], holdIntervalMs: 120000, description: `DHS-1 ${sig.name}(SP,可写)` }
    : { kind: 'daq', ...common, intervalMs: 2000, description: `DHS-1 ${sig.name}(PV,只读)` })
}

const daqNames = dev.signals.filter(s => s.kind === 'pv').map(s => s.name)
const spNames = dev.signals.filter(s => s.kind === 'sp').map(s => s.name)
const engineerReads = ['二次网供水温度', '二次网回水温度', '阀开度反馈', '泵频率反馈', '电机电流', '换热功率']

const cfg = {
  line: { name: 'DHS-1 城市热网换热站', description: 'DHS-1 换热机组(模拟孪生,标准连接协议见 dhs1-scenario.md)', simulated: true },
  nodes,
  recipe: {
    name: 'DHS-1 供热基线配方',
    params: spNames.map(n => ({ node: n, value: n === '阀开度SP' ? 45 : 35 })),
    opIntervalMs: 60000,
  },
  startLine: true,
  connectivity: { tests: nodes.map(n => ({ label: `${n.name}(${n.driver})`, driver: n.driver, driverConfig: n.driverConfig })) },
  channel: {
    scenario: 'optimize',
    name: 'DHS-1 供热闭环优化频道',
    plugins: { 'idd-closedloop-bridge': true, 'rag-bridge': true },
    bindings: [
      ...daqNames.map(n => ({ agentRole: 'worker:0', kind: 'daq', nodeId: `$DAQ:${n}`, mode: 'auto' })),
      { agentRole: 'worker:2', kind: 'recipe', nodeId: '$RECIPE', mode: 'manual' },
      ...engineerReads.map(n => ({ agentRole: 'worker:2', kind: 'daq', nodeId: `$DAQ:${n}`, mode: 'auto' })),
    ],
    scene: {
      工况: 'DHS-1 城市热网换热站:一次网(≈108°C)经板换 HX-201 加热二次网;二次网供水温度由一次网电动调节阀开度(正向)与二次网循环泵频率(负向)联合决定。',
      被控变量: '二次网供水温度(daq 节点,°C)',
      调节手段: '阀开度SP(dcw,0-100%,单步≤5)与泵频率SP(dcw,20-50Hz,单步≤2)',
      控制目标: '二次网供水温度从初值≈52°C 调节至 58°C 目标带并稳定保持',
      达标判据: '连续 3 个评估窗(每窗≥3 个样本、窗间隔≥30s)均值全部落在 57.5-58.5°C',
      运行约束: '阀开度SP≤85%;泵频率SP∈[25,45]Hz;单步写入≤stepLimit;每步调整后等待≥90s 再评估;越限立即回退并报告',
      治理要求: '所有 SP 写入走配方治理(manual 档,HITL 审批 + 回读证实);观察量只读;配方下发频控 60s(审批时刻起算)',
    },
    seedTask: {
      title: 'DHS-1 供热调优:二次网供水温度 52→58°C 治理达标作业',
      description: [
        '作业目标:把 DHS-1 换热站的二次网供水温度(读 daq「二次网供水温度」)从当前≈52°C 提升至 58°C 目标带并稳定保持。',
        '达标判据:连续 3 个评估窗(每窗≥3 个样本、窗间隔≥30s)均值全部落在 57.5-58.5°C。',
        '调节手段:工艺工程师经配方治理链写「阀开度SP」(0-100%,单步≤5)与「泵频率SP」(20-50Hz,单步≤2);物理因果:阀开度 +0.36°C/%、泵频率 −0.28°C/Hz(τ≈22s)。',
        '运行约束:阀开度SP≤85%(防饱和);泵频率SP∈[25,45]Hz;每步调整后等待≥90s(热惯性)再读数评估;任何越限立即回退并在频道说明。',
        '治理要求:写入一律走配方 manual 档 → HITL 审批卡 → 人工批准 → 回读证实;观察量只读;频控 60s。',
        '作业流程建议:先 daq 读基线(所有 PV)→ 建模估算所需步数(如阀开度 45→62)→ 逐步 propose 并等审批与回读 → 每 90s 评估窗核达标 → 全程在频道记录每步读数。',
      ].join('\n'),
      budget_minutes: 90,
    },
  },
  verify: { plugins: ['idd-closedloop-bridge', 'rag-bridge'] },
}

writeFileSync(`${DIR}/dhs1-onboard-config.json`, JSON.stringify(cfg, null, 1))
console.log(`配置生成完毕:nodes=${nodes.length}(dcw=${nodes.filter(n => n.kind === 'dcw').length}, daq=${nodes.filter(n => n.kind === 'daq').length}), bindings=${cfg.channel.bindings.length}`)
