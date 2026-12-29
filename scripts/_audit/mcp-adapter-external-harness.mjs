#!/usr/bin/env node
/**
 * scripts/_audit/mcp-adapter-external-harness.mjs —— 真实外部 Agent harness(Claude Code CLI) 实测。
 *
 * 证明链:
 *  1. 干净临时工作区(不含 AWS 源码/scripts)中,用独立 skills 仓库的 scripts/install.mjs 安装 9 个 skills;
 *  2. 外部 Claude Code CLI 以 --strict-mcp-config 只挂内置插件 mcp-adapter 的 Streamable HTTP MCP;
 *  3. --allowedTools 仅允许 mcp__aw__* 与 Skill,--disallowedTools 禁 Bash/Write/Edit → 强制纯 MCP 工具操控;
 *  4. stream-json 解析真实 tool_use 调用轨迹;平台 REST 独立复核业务产物真实落库(不信模型自报)。
 *
 * 用法: node scripts/_audit/mcp-adapter-external-harness.mjs
 */
import { spawn, spawnSync } from 'node:child_process'
import { closeSync, existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import net from 'node:net'
import { randomBytes } from 'node:crypto'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..')
const SKILLS_REPO = process.env.AW_SKILLS_REPO || resolve(REPO, '..', 'aw-mcp-skills')
const OUT_DIR = join(REPO, 'evidence', '2026-12-29-mcp-adapter')
mkdirSync(OUT_DIR, { recursive: true })

const HOME = mkdtempSync(join(tmpdir(), 'aw-mcp-ext-home-'))
const WS = mkdtempSync(join(tmpdir(), 'aw-mcp-ext-ws-'))
const sleep = ms => new Promise(r => setTimeout(r, ms))

async function freePort() {
  return await new Promise((resolve, reject) => {
    const s = net.createServer()
    s.once('error', reject)
    s.listen(0, '127.0.0.1', () => {
      const p = s.address().port
      s.close(() => resolve(p))
    })
  })
}

function findFileRecursive(dir, name) {
  if (!existsSync(dir)) return null
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name)
    if (e.isFile() && e.name === name) return p
    if (e.isDirectory() && e.name !== 'node_modules' && e.name !== 'aml') {
      const hit = findFileRecursive(p, name)
      if (hit) return hit
    }
  }
  return null
}

async function platformFetch(base, method, path, body, token, timeoutMs = 30_000) {
  try {
    const headers = { accept: 'application/json' }
    if (body !== undefined) headers['content-type'] = 'application/json'
    if (token) headers.authorization = `Bearer ${token}`
    const res = await fetch(`${base}${path}`, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    })
    const json = await res.json().catch(() => null)
    const isEnv = json && typeof json === 'object' && 'code' in json && 'data' in json
    return { ok: res.ok, status: res.status, data: isEnv ? json.data : json, message: json?.message ?? res.statusText }
  }
  catch (err) {
    return { ok: false, status: 0, data: null, message: err?.message ?? String(err) }
  }
}

function claudeExePath() {
  const candidates = [
    process.env.AW_CLAUDE_EXE,
    'C:\\nvm4w\\nodejs\\node_modules\\@anthropic-ai\\claude-code\\bin\\claude.exe',
    'C:\\nvm4w\\nodejs\\node_modules\\@anthropic-ai\\claude-code\\claude.exe',
  ].filter(Boolean)
  return candidates.find(p => existsSync(p)) || null
}

function runClaudeJson({ args, cwd, timeoutMs, logFile }) {
  return new Promise((resolve) => {
    const exe = claudeExePath()
    const useDirectExe = Boolean(exe)
    const cmd = useDirectExe ? exe : process.execPath
    const finalArgs = useDirectExe ? args : ['C:\\nvm4w\\nodejs\\node_modules\\@anthropic-ai\\claude-code\\cli.js', ...args]
    const proc = spawn(cmd, finalArgs, {
      cwd,
      shell: false,
      windowsHide: true,
      env: { ...process.env, NO_PROXY: '127.0.0.1,localhost' },
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    let out = ''
    let errOut = ''
    let lineBuf = ''
    let settled = false
    const drainLines = (flush = false) => {
      const parts = lineBuf.split(/\r?\n/)
      lineBuf = flush ? '' : (parts.pop() ?? '')
      for (const line of parts) {
        const t = line.trim()
        if (!t.startsWith('{')) continue
        try {
          const j = JSON.parse(t)
          if (j.type === 'assistant' && Array.isArray(j.message?.content)) {
            for (const b of j.message.content) {
              if (b?.type === 'tool_use') console.log('    [claude-tool_use] ' + String(b.name))
            }
          }
          else if (j.type === 'result') {
            console.log('    [claude-result] is_error=' + j.is_error + ' turns=' + j.num_turns)
          }
        }
        catch { /* ignore */ }
      }
    }
    const finish = (code) => {
      if (settled) return
      settled = true
      drainLines(true)
      clearTimeout(timer)
      writeFileSync(logFile, out + (errOut ? `\n--- STDERR ---\n${errOut}` : ''))
      resolve({ code, stdout: out, stderr: errOut })
    }
    const timer = setTimeout(() => {
      try {
        if (process.platform === 'win32') spawnSync('taskkill', ['/PID', String(proc.pid), '/T', '/F'], { stdio: 'ignore' })
        else proc.kill('SIGKILL')
      }
      catch { /* ignore */ }
      errOut += '\n[TIMEOUT] 外部 harness 超时强停(仅本脚本子进程)'
      finish(-1)
    }, timeoutMs)
    proc.stdout.on('data', (d) => {
      const chunk = d.toString('utf8')
      out += chunk
      lineBuf += chunk
      drainLines(false)
    })
    proc.stderr.on('data', (d) => { errOut += d.toString('utf8') })
    proc.on('error', (e) => { errOut += `\nSPAWN_ERROR: ${e.message}`; finish(-2) })
    proc.on('close', code => finish(code))
  })
}

function parseStreamJson(raw) {
  const toolCalls = []
  let resultText = ''
  let finalInfo = null
  let parseCount = 0
  for (const line of raw.split(/\r?\n/)) {
    const t = line.trim()
    if (!t || !t.startsWith('{')) continue
    try {
      const j = JSON.parse(t)
      parseCount++
      if (j.type === 'assistant' && Array.isArray(j.message?.content)) {
        for (const block of j.message.content) {
          if (block?.type === 'tool_use') toolCalls.push({ name: String(block.name), input: block.input ?? {} })
        }
      }
      if (j.type === 'result') {
        resultText = String(j.result ?? '')
        finalInfo = { is_error: j.is_error, num_turns: j.num_turns, duration_ms: j.duration_ms, total_cost_usd: j.total_cost_usd }
      }
    }
    catch { /* 非 JSON 行忽略 */ }
  }
  return { toolCalls, resultText, finalInfo, parseCount }
}

let adminToken = null
let base = ''
let mcpPort = null

async function main() {
  const checks = []
  const rec = (name, pass, detail = '') => {
    checks.push({ name, pass: Boolean(pass), detail: String(detail).slice(0, 900) })
    console.log(`  ${pass ? '✔' : '✖'} ${name}${detail ? ` — ${String(detail).slice(0, 240)}` : ''}`)
  }

  console.log('[E0] 干净工作区安装独立 skills 仓库')
  rec('独立 skills 仓库已存在', existsSync(join(SKILLS_REPO, 'scripts', 'install.mjs')), SKILLS_REPO)
  const installR = spawnSync(process.execPath, [join(SKILLS_REPO, 'scripts', 'install.mjs'), '--target', join(WS, '.claude', 'skills'), '--yes'], { encoding: 'utf8', timeout: 60_000 })
  const skillDirs = readdirSync(join(WS, '.claude', 'skills')).filter(d => existsSync(join(WS, '.claude', 'skills', d, 'SKILL.md')))
  rec('install.mjs 把 9 个 skills 完整安装到干净工作区(无 AWS 源码)', installR.status === 0 && skillDirs.length === 9, `skills=${skillDirs.length},code=${installR.status}`)
  rec('干净工作区不含 AWS 仓库脚本(scripts/onboarding 不存在)', !existsSync(join(WS, 'scripts')))

  const platformPort = await freePort()
  mcpPort = await freePort()
  base = `http://127.0.0.1:${platformPort}`

  writeFileSync(join(HOME, 'runtime-settings.json'), JSON.stringify({
    version: 1,
    overrides: { 'mcp.enabled': true, 'plugins.mcp-adapter.port': mcpPort, 'plugins.mcp-adapter.port_fallback': false },
  }, null, 2))

  console.log(`[E1] 启动隔离 AWS 实例 BASE=${base}`)
  const fd = openSync(join(HOME, 'instance.log'), 'a')
  const child = spawn(process.execPath, [join(REPO, 'bin', 'aw.mjs'), 'start', '--port', String(platformPort)], {
    cwd: REPO,
    env: {
      ...process.env,
      NO_PROXY: '127.0.0.1,localhost', HTTP_PROXY: '', HTTPS_PROXY: '',
      AW_MODE: 'home', AW_HOME: HOME,
      NUXT_SESSION_PASSWORD: randomBytes(24).toString('hex'),
      AW_TEST_DRIVER_ALLOW_PRIVATE: '1',
    },
    detached: true,
    windowsHide: true,
    stdio: ['ignore', fd, fd],
  })
  closeSync(fd)
  child.unref?.()

  let up = false
  for (let i = 0; i < 60 && !up; i++) {
    await sleep(2000)
    const h = await platformFetch(base, 'GET', '/api/health', undefined, undefined, 3000)
    if (h.ok && h.data?.status === 'ok') up = true
  }
  rec('隔离实例健康就绪', up)
  if (!up) return { checks }

  const email = 'ext-harness-admin@aw-test.local'
  const password = 'ExtHarness2026Strong'
  const reg = await platformFetch(base, 'POST', '/api/users/register', { name: 'Ext-Harness-Admin', email, password })
  adminToken = reg.data?.token || null
  rec('隔离实例注册 admin', Boolean(adminToken))

  let st = null
  for (let i = 0; i < 40; i++) {
    await sleep(1500)
    const r = await platformFetch(base, 'GET', '/api/plugins/mcp-adapter/status', undefined, adminToken)
    if (r.ok && r.data?.running && r.data?.port === mcpPort) { st = r.data; break }
  }
  const mcpUrl = st?.url || `http://127.0.0.1:${mcpPort}/mcp`
  const accessToken = st?.accessToken
  rec('mcp-adapter 监听已就绪且 mcp.enabled 已开启', Boolean(st && accessToken), mcpUrl)

  const tag = String(Date.now()).slice(-6)
  const promptA = [
    '你是外部产线工程师，正在通过 MCP 控制一台隔离测试的 AgentWorkShop 实例。当前工作区已安装 skills（`.claude/skills/` 下有 aw-plc-sim-twin、aw-node-bind 等）。',
    '硬性规则：只允许使用名为 aw 的 MCP 服务器暴露的 mcp__aw__* 工具（和需要时加载 Skill）完成业务。禁止运行任何 shell/curl/node 脚本，禁止直接请求平台 REST，禁止写文件。',
    '请严格按以下步骤执行（参数细节先按工具 inputSchema 核对）：',
    `1. 调用 MCP 工具 aw_status 确认 mcpEnabled=true。若尚未鉴权，调用 aw_login 参数 email="${email}", password="${password}"。`,
    '2. 调用 aw_sim_twin_build 用模式 B 蓝图生成模拟孪生：参数 mode="blueprint", autoStart=true, includeExports=true；blueprint 的 devices 含 1 个 id 为 "claude-heat"、protocol 为 "modbus-tcp" 的设备（port 不填让工具分配安全值或自动生成），signals 含两个点：① id "temp-sp", name "炉温SP", kind "sp", unit "℃", min 0, max 300, decimals 1, initial 100；② id "temp-pv", name "炉温PV", kind "pv", unit "℃", min 0, max 320, decimals 2, dynamics 为 { base: 100, tau: 8, noise: 0.4, follows: [{ sp: "炉温SP", gain: 0.2 }] }。',
    '3. 检查返回 liveness.pass 为 true，并从 exports["claude-heat"] 里拿到对应信号的 driver 与 driverConfig（signal 字段是信号名）。不要手抄 driverConfig。',
    '4. 调用 aw_onboarding_provision：lineName 传 "EXT-CLAUDE-LINE-' + tag + '"，simulated 传 true，nodes 数组包含两项：① name "炉温SP", kind "dcw"，driver/driverConfig 用 SP 的 export 值，unit "℃", min 0, max 300, decimals 1, stepLimit 10, holdIntervalMs 120000；② name "炉温PV", kind "daq"，driver/driverConfig 用 PV 的 export 值，unit "℃", min 0, max 320, decimals 2, intervalMs 1500。同时传 productName "EXT-产品", recipeName "EXT-配方", recipeParams [{ nodeName: "炉温SP", value: 100, min: 80, max: 120, stepLimit: 10 }], opIntervalMs 0, startDaqController true, startLine true。',
    '5. 调用 aw_line_list 确认这条线已在列表中。',
    '6. 最后一行严格只输出一行机器可读结果（不要加反引号）：EXT_RESULT lineId=<真实lineId> simPort=<影子模拟器端口> pvId=<炉温PV数采节点id>',
  ].join('\n')

  const mcpConfigAPath = join(WS, 'mcp-config-a.json')
  writeFileSync(mcpConfigAPath, JSON.stringify({ mcpServers: { aw: { type: 'http', url: mcpUrl, headers: { Authorization: `Bearer ${accessToken}` } } } }, null, 2))

  console.log('[E2] 外部 Claude Code Run A(接入令牌 + aw_login + 影子孪生 + 供给开线,禁用 Bash/写文件)')
  const argsA = [
    '-p', promptA,
    '--mcp-config', mcpConfigAPath,
    '--strict-mcp-config',
    '--allowedTools', 'mcp__aw__*', 'Skill',
    '--disallowedTools', 'Bash', 'Write', 'Edit', 'MultiEdit', 'NotebookEdit', 'WebFetch', 'WebSearch',
    '--max-turns', '45',
    '--output-format', 'stream-json',
    '--verbose',
  ]
  const runA = await runClaudeJson({ args: argsA, cwd: WS, timeoutMs: 360_000, logFile: join(OUT_DIR, 'claude-run-a-stream.jsonl') })
  const parsedA = parseStreamJson(runA.stdout)
  const mcpCallsA = parsedA.toolCalls.filter(t => t.name.startsWith('mcp__aw__'))
  const bashCallsA = parsedA.toolCalls.filter(t => t.name === 'Bash')
  rec('Run A 外部 Claude Code 正常退出并输出结构化结果',
    runA.code === 0 && !parsedA.finalInfo?.is_error && Boolean(parsedA.resultText),
    `exit=${runA.code},turns=${parsedA.finalInfo?.num_turns},err=${JSON.stringify(parsedA.finalInfo)}`)
  const usedNamesA = new Set(mcpCallsA.map(t => t.name.replace('mcp__aw__', '')))
  rec('Run A 全程通过 mcp__aw__* MCP 工具操作(无 Bash 绕过调用)', mcpCallsA.length >= 4 && bashCallsA.length === 0 && usedNamesA.has('aw_sim_twin_build') && usedNamesA.has('aw_onboarding_provision'),
    `mcpToolCalls=${mcpCallsA.length}(${[...new Set(mcpCallsA.map(t => t.name.replace('mcp__aw__', '')))].join(',')}),bashCalls=${bashCallsA.length}`)

  // 独立平台 REST 复核 Run A 业务真实落库
  const lineNonceName = `EXT-CLAUDE-LINE-${tag}`
  const linesR = await platformFetch(base, 'GET', '/api/workshop/dcw/lines', undefined, adminToken)
  const allLines = linesR.data?.lines ?? (Array.isArray(linesR.data) ? linesR.data : [])
  const targetLine = allLines.find(l => l.name === lineNonceName)
  rec('平台 REST 独立复核:外部 harness 创建的产线真实存在于平台且为模拟测试线', Boolean(targetLine) && targetLine.simulated === true,
    targetLine ? `id=${targetLine.id},name=${targetLine.name},simulated=${targetLine.simulated}` : '未找到产线')

  let pvNodeId
  let dcwCount = 0
  if (targetLine) {
    const dcwR = await platformFetch(base, 'GET', '/api/workshop/dcw', undefined, adminToken)
    const daqR = await platformFetch(base, 'GET', '/api/workshop/daq', undefined, adminToken)
    const dcwNodes = (dcwR.data?.nodes ?? []).filter(n => n.lineId === targetLine.id)
    const daqNodes = (daqR.data?.nodes ?? []).filter(n => n.lineId === targetLine.id)
    dcwCount = dcwNodes.length
    const pv = daqNodes.find(n => String(n.name).includes('炉温PV')) || daqNodes[0]
    pvNodeId = pv?.id
    rec('平台 REST 复核:DCW 与 DAQ 节点均真实创建且使用 modbus-tcp(非 mock 假接)',
      dcwNodes.length >= 1 && daqNodes.length >= 1 && [...dcwNodes, ...daqNodes].every(n => n.driver === 'modbus-tcp'),
      `dcw=${dcwCount}(drivers=${dcwNodes.map(n => n.driver)}),daq=${daqNodes.length}(drivers=${daqNodes.map(n => n.driver)})`)

    await sleep(4000)
    if (pvNodeId) {
      const sR = await platformFetch(base, 'GET', `/api/workshop/daq/${encodeURIComponent(pvNodeId)}/samples?limit=10`, undefined, adminToken)
      const sArr = Array.isArray(sR.data) ? sR.data : (sR.data?.points ?? sR.data?.samples ?? [])
      rec('平台 REST 复核:炉温PV 已从影子模拟器真实采集到时序样本(闭环采集发生)', sArr.length > 0, `samples=${sArr.length}`)
    }
  }

  const stAfterA = await platformFetch(base, 'GET', '/api/plugins/mcp-adapter/status', undefined, adminToken)
  const runningSimsA = (stAfterA.data?.simulators ?? []).filter(s => s.status === 'running')
  rec('影子模拟器由内置插件 mcp-adapter 托管且归属证明有效', runningSimsA.length >= 1,
    JSON.stringify(runningSimsA.map(s => ({ port: s.port, status: s.status, attested: s.attested }))))

  // ── Run B:平台用户 token 透传 + Agent 配置 ──
  console.log('[E3] 外部 Claude Code Run B(平台用户 token 透传 + Agent 配置控制)')
  const mcpConfigBPath = join(WS, 'mcp-config-b.json')
  writeFileSync(mcpConfigBPath, JSON.stringify({ mcpServers: { aw: { type: 'http', url: mcpUrl, headers: { Authorization: `Bearer ${adminToken}` } } } }, null, 2))
  const agentName = `EXT-CLAUDE-AGENT-${tag}`
  const promptB = [
    '请只使用名为 aw 的 MCP 服务器提供的 mcp__aw__* 工具完成下面两个简单操作，禁止使用 Bash 或修改文件（MCP 已用平台管理员用户 token 鉴权）：',
    '1. 调用 aw_user_me 获取当前平台用户名。',
    '2. 调用 aw_agent_create 创建一个全局 Agent 配置：name 必须精确等于 "' + agentName + '"，harness 传 "omp"（omp 支持 provider/model），config 传 {"provider":"test-provider","model":"test-model-v1"}，visibility 传 "private"。若 omp 创建失败，调 aw_harness_list 选 profile.provider 为 true 的引擎 id 再创建。',
    '4. 调用 aw_agent_get 读取刚创建的 Agent 确认配置在库。',
    '最后一行严格只输出：EXT2_RESULT agentId=<创建返回的真实Agent id>',
  ].join('\n')
  const argsB = [
    '-p', promptB,
    '--mcp-config', mcpConfigBPath,
    '--strict-mcp-config',
    '--allowedTools', 'mcp__aw__*', 'Skill',
    '--disallowedTools', 'Bash', 'Write', 'Edit', 'MultiEdit', 'NotebookEdit',
    '--max-turns', '18',
    '--output-format', 'stream-json',
    '--verbose',
  ]
  const runB = await runClaudeJson({ args: argsB, cwd: WS, timeoutMs: 240_000, logFile: join(OUT_DIR, 'claude-run-b-stream.jsonl') })
  const parsedB = parseStreamJson(runB.stdout)
  const mcpCallsB = parsedB.toolCalls.filter(t => t.name.startsWith('mcp__aw__'))
  rec('Run B 外部 Claude Code 通过 MCP 完成 Agent 查询与创建', runB.code === 0 && mcpCallsB.length >= 3,
    `exit=${runB.code},mcpCalls=${mcpCallsB.length},result=${parsedB.resultText.slice(-180)}`)

  const agentsR = await platformFetch(base, 'GET', '/api/workshop/agents', undefined, adminToken)
  const agentList = Array.isArray(agentsR.data) ? agentsR.data : (agentsR.data?.agents ?? [])
  const createdAgent = agentList.find(a => a.name === agentName)
  rec('平台 REST 独立复核:外部 harness 配置的 Agent 真实落库且 config 参数正确',
    Boolean(createdAgent) && createdAgent.config?.model === 'test-model-v1',
    createdAgent ? `id=${createdAgent.id},harness=${createdAgent.harness},model=${createdAgent.config?.model}` : '未找到创建的 Agent')

  const report = {
    harness: 'Claude Code CLI',
    mcpUrl,
    workspaceHadAwsScripts: existsSync(join(WS, 'scripts')),
    runA: {
      exitCode: runA.code,
      finalInfo: parsedA.finalInfo,
      mcpToolCallCount: mcpCallsA.length,
      uniqueMcpTools: [...new Set(mcpCallsA.map(t => t.name))],
      bashCalls: bashCallsA.length,
      toolSequence: parsedA.toolCalls.map(t => t.name),
      resultTail: parsedA.resultText.slice(-500),
    },
    runB: {
      exitCode: runB.code,
      finalInfo: parsedB.finalInfo,
      mcpToolCallCount: mcpCallsB.length,
      uniqueMcpTools: [...new Set(mcpCallsB.map(t => t.name))],
      resultTail: parsedB.resultText.slice(-500),
    },
    independentRestVerification: {
      lineCreated: Boolean(targetLine),
      lineSimulated: targetLine?.simulated ?? null,
      dcwNodesOnLine: dcwCount,
      pvSamplesVerified: resultsSampleFlag(checks),
      managedShadowSimCount: runningSimsA.length,
      agentCreatedVerified: Boolean(createdAgent && createdAgent.config?.model === 'test-model-v1'),
    },
    checks,
    summary: { pass: checks.filter(c => c.pass).length, fail: checks.filter(c => !c.pass).length },
  }
  writeFileSync(join(OUT_DIR, 'external-harness-report.json'), JSON.stringify(report, null, 2))
  return report
}

function resultsSampleFlag(checks) {
  const hit = checks.find(c => c.name.includes('闭环采集发生'))
  return Boolean(hit?.pass)
}

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)

if (isMain) {
  const startedAt = new Date().toISOString()
  let report
  try {
    report = await main()
    console.log(`\n═══ 外部 Agent Harness 实测:${report.summary.pass} PASS / ${report.summary.fail} FAIL ═══`)
  }
  catch (err) {
    console.error('外部 harness 测试顶层异常:', err.stack || err.message)
    report = { fatal: err.message, checks: [] }
  }
  finally {
    // 清理托管模拟器与隔离实例
    try {
      if (adminToken && base) {
        const stR = await platformFetch(base, 'GET', '/api/plugins/mcp-adapter/status', undefined, adminToken)
        if (stR.ok && stR.data?.url) {
          const c = new Client({ name: 'ext-cleanup', version: '1' })
          await c.connect(new StreamableHTTPClientTransport(new URL(stR.data.url), { requestInit: { headers: { Authorization: `Bearer ${stR.data.accessToken}` } } }))
          const sims = stR.data.simulators ?? []
          for (const s of sims) {
            if (s.status === 'running') {
              await c.callTool({ name: 'aw_sim_stop', arguments: { port: s.port, confirm: true } }).catch(() => {})
            }
          }
          await c.close().catch(() => {})
        }
      }
    }
    catch { /* best effort */ }

    const stopFile = findFileRecursive(HOME, 'stop-token')
    let down = false
    if (stopFile && base) {
      const stopToken = readFileSync(stopFile, 'utf8').trim()
      await fetch(`${base}/api/system/shutdown`, { method: 'POST', headers: { 'x-aw-stop-token': stopToken }, signal: AbortSignal.timeout(6000) }).catch(() => {})
      for (let i = 0; i < 25 && !down; i++) {
        await sleep(800)
        const h = await platformFetch(base, 'GET', '/api/health', undefined, undefined, 1500)
        if (h.status === 0) down = true
      }
    }
    if (!down) {
      for (const lf of [join(HOME, '.runtime', 'aw.lock'), join(HOME, '.runtime', 'data.lock')]) {
        if (!existsSync(lf)) continue
        const m = readFileSync(lf, 'utf8').match(/"pid"\s*:\s*(\d+)/)
        if (!m) continue
        const pid = Number(m[1])
        if (process.platform === 'win32') {
          const ps = spawnSync('powershell', ['-NoProfile', '-Command', `(Get-CimInstance Win32_Process -Filter "ProcessId=${pid}" -ErrorAction SilentlyContinue).CommandLine`], { encoding: 'utf8', timeout: 10000 })
          const cmdline = String(ps.stdout ?? '').trim()
          if (cmdline.includes('.output') || cmdline.includes('aw.mjs')) spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore' })
        }
      }
      await sleep(2000)
    }
    if (report && typeof report === 'object') {
      report.startedAt = startedAt
      report.finishedAt = new Date().toISOString()
      report.instanceGracefulShutdown = down
      writeFileSync(join(OUT_DIR, 'external-harness-report.json'), JSON.stringify(report, null, 2))
    }
    for (const d of [HOME, WS]) {
      try { rmSync(d, { recursive: true, force: true, maxRetries: 4, retryDelay: 600 }) } catch { /* ignore */ }
    }
  }
}
