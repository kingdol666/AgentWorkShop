// ============================================================
// 指令:doctor — 环境与项目健康检查
// ============================================================
import { existsSync, accessSync, constants } from 'node:fs'
import { delimiter, join } from 'node:path'
import { color } from '../core/logger.mjs'
import { findRunningServer } from '../core/context.mjs'
import { nodeRuntimeRequirement, supportsNodeRuntime } from '../core/meta.mjs'

export const meta = {
  name: 'doctor',
  aliases: ['dsk', 'check-env'],
  group: '诊断',
  summary: '环境 / 项目 / 配置健康检查',
  usage: 'aw doctor [--json]',
  needsProject: false,
}

export async function run(argv, ctx) {
  const checks = []
  const add = (name, pass, detail = '') => checks.push({ name, pass, detail })

  // ── Node / 包管理器 ──
  const nodeSupported = supportsNodeRuntime()
  add('Node.js 版本', nodeSupported, nodeSupported ? `v${process.versions.node}` : nodeRuntimeRequirement())
  const { spawnSync } = await import('node:child_process')
  // Windows 下需经 shell 才能spawn pnpm.cmd(Node ≥18.20 对无 shell 的 .cmd spawn 返回 EINVAL)
  const pmBin = 'pnpm'
  const pm = spawnSync(pmBin, ['--version'], { encoding: 'utf8', shell: process.platform === 'win32' })
  if (ctx.root) {
    add('pnpm 可用', pm.status === 0, pm.status === 0 ? `v${(pm.stdout ?? '').trim()}` : '未找到 pnpm')
  }
  else {
    add('pnpm 可用', true, pm.status === 0 ? `v${(pm.stdout ?? '').trim()}` : '可选 — npm 全局安装自带生产构建，不依赖 pnpm')
  }

  // ── AW Home（全局安装模式的配置中枢;两种模式都检查） ──
  const home = ctx.home
  add('AW Home 目录', existsSync(home), `${home}${existsSync(home) ? '' : '（aw home 可初始化）'}`)
  add('AW Home config.yml', existsSync(join(home, 'config.yml')), join(home, 'config.yml'))
  const homeEnv = join(home, '.env')
  add('AW Home .env 密钥', existsSync(homeEnv), existsSync(homeEnv) ? '已生成(含随机 session 密钥)' : '未生成(aw home 可初始化)')

  // ── Docker 与数采基础设施（MQTT/Timescale 连通性;doctor 只探测不拉起） ──
  const { detectDocker, daqPreflight } = await import('../../cli/infra.mjs')
  const dockerInfo = detectDocker()
  let daqChecked = false
  try {
    const eff = ctx.config.load().effective ?? {}
    // 探的是规划后的端口:默认端口被占用时,依赖实际在别的端口上
    const infra = await daqPreflight({ daq: eff, configRoot: ctx.configRoot, dataDir: ctx.dataDir })
    daqChecked = true
    if (infra.embedded) {
      add('数采后端', true, '内置(embedded):SQLite 时序库 + 进程内队列,不依赖 Docker / MQTT / Timescale')
    }
    else {
      const online = infra.mqtt.online && infra.timescale.online
      if (online) {
        add('Docker', true, dockerInfo.ok ? dockerInfo.version : '外部依赖已连通，无需本机 Docker')
      }
      else {
        add('Docker', dockerInfo.ok, dockerInfo.ok ? dockerInfo.version : '未安装(依赖容器编排不可用,可改配外部依赖)')
      }
      // 端口来自落盘的规划才算"我方依赖在线";否则只是 TCP 可达,归属由服务启动时核对
      const note = infra.persisted ? '' : ' — TCP 可达,归属由服务启动时核对(被占用则自动改用空闲端口)'
      add('MQTT 连通', infra.mqtt.online, `${infra.mqtt.host}:${infra.mqtt.port}${infra.mqtt.online ? note : ' — aw start 启动时自动规划端口并拉起'}`)
      add('TimescaleDB 连通', infra.timescale.online, `${infra.timescale.host}:${infra.timescale.port}${infra.timescale.online ? note : ' — aw start 启动时自动规划端口并拉起'}`)
      if (infra.planned) {
        add('数采依赖端口规划', true, `默认端口被占用,已改用 MQTT ${infra.mqtt.configuredPort}→${infra.mqtt.port} · Timescale ${infra.timescale.configuredPort}→${infra.timescale.port}`)
      }
    }
  }
  catch { /* 配置不可用(未初始化)时跳过 */ }
  if (!daqChecked) {
    add('Docker (可选)', dockerInfo.ok, dockerInfo.ok ? dockerInfo.version : '未安装 — 默认内置数采后端不需要 Docker')
  }

  // ── 项目上下文 ──
  if (ctx.root) {
    add('项目检测', true, ctx.root)
    const cfg = ctx.config.load()
    add('config.yml 可解析', Boolean(cfg.descriptors.length), `${cfg.descriptors.length} 个设置项`)
    const v = ctx.config.validate()
    add('配置校验', v.ok, v.ok ? `runtime 覆盖 ${v.overridesChecked} 项` : Object.keys(v.keys).join(', '))

    // 数据目录可写
    const dataDir = join(ctx.root, 'data')
    try {
      accessSync(dataDir, constants.W_OK)
      add('data/ 可写', true, dataDir)
    }
    catch {
      add('data/ 可写', false, dataDir)
    }

    // 端口情形
    const eff = cfg.effective
    const devPort = eff['server.dev.port']
    const prodPort = eff['server.prod.port']
    const server = await findRunningServer(ctx.config, { timeoutMs: 600 })
    add('运行中服务', Boolean(server), server ? `检测到 ${server.port} 端口 /api/system/config 响应` : '无（dev/prod 均未运行）')
    const occupied = await checkPorts([devPort, prodPort].filter((p, i, a) => a.indexOf(p) === i))
    for (const occ of occupied) {
      add(`端口 ${occ.port}`, !occ.busy, occ.busy ? '已被占用' : '空闲')
    }

    // 生产密钥
    const sess = eff.security?.sessionPassword ?? ctx.env.NUXT_SESSION_PASSWORD
    const isDefault = /change-me|awshop-dev-secret/.test(String(sess))
    // 注意:该值在构建期内联进 .output,构建后只改 config.yml 不生效 —— 运行时唯一通道是
    // NUXT_SESSION_PASSWORD;doctor 读到的是配置引擎有效值,不代表产物实际使用的值。
    add('生产 session 密钥', !isDefault, isDefault
      ? '仍是默认值（生产部署前必须更换）'
      : '已自定义（或由 env 提供）;注意:构建后改 config.yml 不生效,须设 NUXT_SESSION_PASSWORD 或重新 aw build')

    // 产物
    add('生产构建存在', existsSync(join(ctx.root, '.output', 'server', 'index.mjs')), existsSync(join(ctx.root, '.output', 'server', 'index.mjs')) ? '.output/server/index.mjs' : '尚未 aw build')
  }
  else {
    add('项目检测', true, '未在项目检出 — 使用全局安装/home 模式（无需项目 config.yml）')
    const outputEntry = join(ctx.packageRoot, '.output', 'server', 'index.mjs')
    add('生产构建存在', existsSync(outputEntry), existsSync(outputEntry) ? outputEntry : '全局安装包不完整，请重新安装发布包')
  }

  // ── 工具链 / 编译器发现（信息面；缺失不判失败，运行必需项由上面各项把关） ──
  const toolchains = discoverToolchains(ctx.root)
  add('工具链/编译器发现', true, toolchains.length > 1
    ? `已发现 ${toolchains.length} 项(${toolchains.slice(0, 4).map(t => `${t.label}=${t.path}`).join('; ')}${toolchains.length > 4 ? '; …' : ''})`
    : `仅发现 Node.js=${process.execPath}；PATH 中未发现其他编译器/工具链（不影响内置运行）`)

  // ── 指令注册表 ──
  const cmds = ctx.registry.list()
  const failed = ctx.registry.failures
  add('指令注册', failed.length === 0, `${cmds.length} 条指令${failed.length ? `，${failed.length} 个加载失败` : ''}`)
  for (const f of failed) checks.push({ name: `  加载失败: ${f.source}`, pass: false, detail: f.error })

  // ── 输出 ──
  if (ctx.json) {
    console.log(JSON.stringify({ ok: checks.every(c => c.pass), checks, toolchains }, null, 2))
    return checks.every(c => c.pass) ? 0 : 1
  }
  console.log('')
  console.log(`${color.bold('AgentWorkShop doctor')}  ${color.dim('— 环境与项目健康检查')}`)
  console.log('')
  let fail = 0
  for (const c of checks) {
    if (!c.pass) fail++
    const icon = c.pass ? color.green('✔') : color.red('✖')
    console.log(`  ${icon} ${c.name.padEnd(22)} ${color.dim(c.detail ?? '')}`)
  }
  console.log('')
  console.log(fail === 0 ? `${color.green(`全部通过 (${checks.length} 项)`)}` : `${color.red(`发现 ${fail} 项异常`)}`)
  return fail ? 1 : 0
}

/** 在 PATH(/PATHEXT) 上定位可执行文件；不执行外部命令，避免 doctor 被慢命令拖住 */
function resolveOnPath(command) {
  const dirs = String(process.env.PATH ?? '').split(delimiter).map(s => s.trim()).filter(Boolean)
  const exts = process.platform === 'win32'
    ? String(process.env.PATHEXT ?? '.EXE;.CMD;.BAT;.COM').split(';').filter(Boolean)
    : ['']
  for (const dir of dirs) {
    for (const ext of exts) {
      const candidate = join(dir, process.platform === 'win32' ? `${command}${ext}` : command)
      if (existsSync(candidate)) return candidate
    }
  }
  return null
}

/** 发现可用工具链/编译器：项目本地优先，其次 PATH 与系统固定位置；只报事实，不因可选工具缺失失败 */
function discoverToolchains(root) {
  const found = []
  const addTool = (label, path, source) => {
    if (path && !found.some(t => t.label === label && t.path === path)) found.push({ label, path, source })
  }
  addTool('Node.js', process.execPath, 'runtime')
  if (root) {
    const localCandidates = process.platform === 'win32'
      ? [join(root, 'node_modules', '.bin', 'tsc.cmd'), join(root, 'node_modules', 'typescript', 'bin', 'tsc')]
      : [join(root, 'node_modules', '.bin', 'tsc'), join(root, 'node_modules', 'typescript', 'bin', 'tsc')]
    addTool('TypeScript', localCandidates.find(existsSync) ?? null, 'project-local')
  }
  const pathTools = [
    ['TypeScript', 'tsc'], ['C 编译器', 'gcc'], ['C++ 编译器', 'g++'], ['Clang', 'clang'],
    ['MSVC', 'cl'], ['.NET', 'dotnet'], ['Java', 'javac'], ['Go', 'go'], ['Rust', 'rustc'],
    ['Python', 'python'], ['uv', 'uv'], ['Git', 'git'],
  ]
  for (const [label, command] of pathTools) addTool(label, resolveOnPath(command), 'PATH')
  if (process.platform === 'win32') {
    const windir = process.env.WINDIR || process.env.SystemRoot || 'C:\\Windows'
    const csc = [
      join(windir, 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe'),
      join(windir, 'Microsoft.NET', 'Framework', 'v4.0.30319', 'csc.exe'),
    ].find(existsSync)
    addTool('C# 编译器(csc)', csc ?? null, 'system')
  }
  return found
}

async function checkPorts(ports) {
  const { createConnection } = await import('node:net')
  return Promise.all(ports.map(port => new Promise((resolve2) => {
    const socket = createConnection({ port, host: '127.0.0.1' })
    let done = false
    const finish = (busy) => {
      if (!done) {
        done = true
        socket.destroy()
        resolve2({ port, busy })
      }
    }
    socket.once('connect', () => finish(true))
    socket.once('error', () => finish(false))
    setTimeout(() => finish(false), 700)
  })))
}
