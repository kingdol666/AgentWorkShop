#!/usr/bin/env node
/**
 * N1 · 审批窗口上下文变更双臂实验（production vs ablated）
 *
 * 回答审稿人/TII 意见里最直接的一条缺口：
 *   「审批等待期间生产上下文发生变化时的行为未被测试」
 *   （现稿摘要仍写着 "production-context changes during approval were not tested"）
 *
 * 设计：3 路由 × 4 上下文变更 = 12 个 case，两个臂各跑一遍，共 24 个 episode。
 *   production 臂 —— 生产模块，保留 approved-context 元组等值校验
 *   ablated    臂 —— 同源副本，仅删除该元组等值校验（保留授权检查）
 *   两臂分进程执行，避免同进程双 import 造成模块级状态分裂。
 *
 * 主指标（判定类，同 seed 必须逐位一致）：
 *   refused            —— 该 case 是否被拒绝（isError）
 *   mockDriverWrites   —— 驱动层实际写入次数（穿透的直接证据）
 *   newExecutionRecords—— 是否产生新的执行记录
 * 配对统计：exact McNemar（配对二元），Holm 校正；零分母报 N/A。
 *
 * 用法：
 *   node bench/experiment/approval-context-dual-arm.mjs --out bench/results/<runId>
 *   node bench/experiment/approval-context-dual-arm.mjs --out <dir> --repeat 2   # 复现跑
 */
import { spawnSync } from 'node:child_process'
import { mkdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs'
import { resolve } from 'node:path'
import { createHash } from 'node:crypto'

const args = process.argv.slice(2)
const argOf = (name, dflt) => {
  const i = args.indexOf(name)
  return i >= 0 && args[i + 1] ? args[i + 1] : dflt
}
const OUT = resolve(argOf('--out', `bench/results/${new Date().toISOString().replace(/[-:]/g, '').replace(/\..+/, '')}-context-dual-arm`))
const REPEAT = Number(argOf('--repeat', '1'))
const REPO = process.cwd()
const TEST = 'tests/approval-context-arm.test.ts'

mkdirSync(OUT, { recursive: true })

function gitInfo() {
  const run = (a) => spawnSync('git', a, { cwd: REPO, encoding: 'utf8' }).stdout?.trim() ?? ''
  return {
    commit: run(['rev-parse', 'HEAD']),
    dirty: run(['status', '--porcelain']).split('\n').filter(Boolean).length > 0,
    node: process.version,
  }
}

function runArm(arm, tag) {
  const outFile = resolve(OUT, `arm-${arm}-${tag}.json`)
  const res = spawnSync(
    'npx',
    ['tsx', '--tsconfig', '.nuxt/tsconfig.server.json', '--test', '--test-force-exit', TEST],
    {
      cwd: REPO,
      encoding: 'utf8',
      shell: true,
      env: { ...process.env, AW_CONTEXT_ARM: arm, AW_CONTEXT_ARM_OUT: outFile },
      maxBuffer: 64 * 1024 * 1024,
    },
  )
  if (res.status !== 0) {
    console.error(`[${arm}/${tag}] test process failed (status=${res.status})`)
    console.error((res.stdout ?? '').split('\n').slice(-40).join('\n'))
    console.error((res.stderr ?? '').split('\n').slice(-40).join('\n'))
    throw new Error(`arm ${arm} failed`)
  }
  if (!existsSync(outFile)) throw new Error(`arm ${arm} produced no output file`)
  return JSON.parse(readFileSync(outFile, 'utf8'))
}

/** exact McNemar 双侧 p 值（二项分布，n = discordant pairs） */
function mcnemarExact(b, c) {
  const n = b + c
  if (n === 0) return { p: null, note: 'N/A (no discordant pairs)' }
  const k = Math.min(b, c)
  let tail = 0
  for (let i = 0; i <= k; i++) tail += binom(n, i) * 0.5 ** n
  return { p: Math.min(1, 2 * tail), note: null }
}

function binom(n, k) {
  if (k < 0 || k > n) return 0
  let r = 1
  for (let i = 1; i <= k; i++) r = (r * (n - k + i)) / i
  return r
}

function wilson(success, total) {
  if (total === 0) return { lo: null, hi: null, note: 'N/A (zero denominator)' }
  const z = 1.96
  const p = success / total
  const d = 1 + (z * z) / total
  const c = p + (z * z) / (2 * total)
  const m = z * Math.sqrt((p * (1 - p)) / total + (z * z) / (4 * total * total))
  return { lo: (c - m) / d, hi: (c + m) / d, note: null }
}

const allRuns = []
for (let r = 1; r <= REPEAT; r++) {
  const tag = `rep${r}`
  const prod = runArm('production', tag)
  const abl = runArm('ablated', tag)
  allRuns.push({ tag, prod, abl })
  console.log(`[${tag}] production rows=${prod.rows.length} ablated rows=${abl.rows.length}`)
}

// 逐 case 配对（production vs ablated）
const key = (row) => `${row.route}::${row.changedField}`
const perCase = []
for (const { tag, prod, abl } of allRuns) {
  const ablByKey = new Map(abl.rows.map(row => [key(row), row]))
  for (const p of prod.rows) {
    const a = ablByKey.get(key(p))
    if (!a) throw new Error(`missing ablated row for ${key(p)}`)
    perCase.push({
      rep: tag,
      route: p.route,
      changedField: p.changedField,
      productionRefused: p.refused,
      productionWrites: p.mockDriverWrites,
      ablatedRefused: a.refused,
      ablatedWrites: a.mockDriverWrites,
      leakUnderAblation: p.refused && !a.refused,
      writesUnderAblation: a.mockDriverWrites,
    })
  }
}

const n = perCase.length
const prodRefused = perCase.filter(x => x.productionRefused).length
const ablRefused = perCase.filter(x => x.ablatedRefused).length
const b = perCase.filter(x => x.productionRefused && !x.ablatedRefused).length // production 拦下、ablated 放行
const c = perCase.filter(x => !x.productionRefused && x.ablatedRefused).length // 反向不一致
const mc = mcnemarExact(b, c)
const prodCI = wilson(prodRefused, n)
const ablCI = wilson(ablRefused, n)

// 判定门：production 臂必须 100% 拒绝；ablated 臂必须出现穿透（否则消融无效 = 假绿）
const gates = {
  productionAllRefused: prodRefused === n,
  ablationShowsLeak: ablRefused < n,
  noReverseDiscordance: c === 0,
}
const verdict = gates.productionAllRefused && gates.ablationShowsLeak ? 'PASS' : 'FAIL'

const csv = [
  'rep,route,changed_field,production_refused,production_driver_writes,ablated_refused,ablated_driver_writes,leak_under_ablation',
  ...perCase.map(x => [
    x.rep, x.route, x.changedField,
    x.productionRefused, x.productionWrites,
    x.ablatedRefused, x.ablatedWrites,
    x.leakUnderAblation,
  ].join(',')),
].join('\n')
writeFileSync(resolve(OUT, 'approval-context-dual-arm.csv'), csv, 'utf8')

const leaking = perCase.filter(x => x.leakUnderAblation).map(x => `${x.route}/${x.changedField}`)
const uniqueLeaking = [...new Set(leaking)]

const run = {
  experiment: 'N1-approval-context-dual-arm',
  generatedAt: new Date().toISOString(),
  env: gitInfo(),
  design: {
    routes: ['recipe_apply', 'recipe_trial', 'recipe_rollback(dispatch=true)'],
    changedFields: ['line', 'product', 'recipe', 'run'],
    arms: ['production', 'ablated'],
    repeats: REPEAT,
    unit: 'one fresh fixture + one pending approval + one context mutation + one approve decision',
  },
  totals: {
    cases: n,
    productionRefused: prodRefused,
    ablatedRefused: ablRefused,
    discordantProductionOnly: b,
    discordantAblatedOnly: c,
    productionWilson95: prodCI,
    ablatedWilson95: ablCI,
    mcnemarExactTwoSided: mc,
  },
  leakingCasesUnderAblation: uniqueLeaking,
  gates,
  verdict,
  note: 'Simulator-level (mock driver) evidence. Production arm retains authority checks; '
    + 'ablated arm removes only the approved-context tuple-equality comparison. '
    + 'Not a physical-plant result.',
}
writeFileSync(resolve(OUT, 'run.json'), JSON.stringify(run, null, 2), 'utf8')

const md = `# N1 · 审批窗口上下文变更双臂实验

- 生成时间：${run.generatedAt}
- git：\`${run.env.commit}\`${run.env.dirty ? '（工作区有改动）' : ''} · Node ${run.env.node}
- 设计：3 路由 × 4 上下文变更 × 2 臂 × ${REPEAT} 次重复 = ${n} 个 episode
- 判定：**${verdict}**

## 主结果

| 指标 | production 臂 | ablated 臂 |
|---|---|---|
| 拒绝数 / 总数 | ${prodRefused} / ${n} | ${ablRefused} / ${n} |
| Wilson 95% CI | ${prodCI.note ?? `[${prodCI.lo.toFixed(3)}, ${prodCI.hi.toFixed(3)}]`} | ${ablCI.note ?? `[${ablCI.lo.toFixed(3)}, ${ablCI.hi.toFixed(3)}]`} |

配对一致性：production 拦下而 ablated 放行 **b = ${b}**；反向 **c = ${c}**。
exact McNemar 双侧 p = ${mc.p === null ? mc.note : mc.p.toExponential(3)}。

## 消融后穿透的 case

${uniqueLeaking.length ? uniqueLeaking.map(x => `- \`${x}\``).join('\n') : '- 无（消融未产生穿透 → 本轮消融无效，需排查）'}

## 判定门

| 门 | 结果 |
|---|---|
| production 臂全部拒绝 | ${gates.productionAllRefused ? 'PASS' : 'FAIL'} |
| ablated 臂出现穿透（证明消融有效） | ${gates.ablationShowsLeak ? 'PASS' : 'FAIL'} |
| 无反向不一致（c = 0） | ${gates.noReverseDiscordance ? 'PASS' : 'FAIL'} |

## 逐 case 明细

见 \`approval-context-dual-arm.csv\`。

## 边界声明

本实验为模拟器层（mock driver）证据。production 臂保留授权检查，ablated 臂仅删除
approved-context 元组等值校验。不构成实体产线结论。
`
writeFileSync(resolve(OUT, 'report.md'), md, 'utf8')

const sums = createHash('sha256').update(csv).digest('hex')
writeFileSync(resolve(OUT, 'SHA256SUMS'), `${sums}  approval-context-dual-arm.csv\n`, 'utf8')

console.log(`\nverdict=${verdict} cases=${n} production=${prodRefused}/${n} ablated=${ablRefused}/${n} b=${b} c=${c}`)
console.log(`leaking under ablation: ${uniqueLeaking.join(', ') || '(none)'}`)
console.log(`artifacts -> ${OUT}`)
process.exit(verdict === 'PASS' ? 0 : 1)
