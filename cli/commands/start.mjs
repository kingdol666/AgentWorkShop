// ============================================================
// 指令:start — 以配置驱动的方式启动生产服务
// ------------------------------------------------------------
// 两种模式（自动判定,见 shared/config/home.mjs）：
//   repo 模式：在项目检出内 → 与 `pnpm start` 同链路,配置/数据在项目根
//   home 模式：全局安装后任意目录 → 跑本包应用载荷,cwd=AW Home,
//              配置/数据/日志全部落在 ~/.AgentWorkShop(路径无关)
// home 模式首启若无构建产物会自动构建一次(需依赖已安装)。
// 子进程统一注入 NO_PROXY（本机代理不再劫持 localhost 回环）。
// ============================================================
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { color } from '../core/logger.mjs'
import { buildChildEnv, localBypassEnv, preloadDotEnv } from '../core/context.mjs'
import { runChild } from '../core/child-lifecycle.mjs'
import { runBootstrap } from '../../scripts/home-bootstrap.mjs'
import { daqPreflight, printInfraGuidance } from '../infra.mjs'
import { withBuildLock } from '../core/build-lock.mjs'
import { postBuildArtifacts, outputAssetsReady } from '../core/post-build.mjs'

export const meta = {
  name: 'start',
  aliases: ['s', 'prod', 'preview', 'web'],
  group: '运行',
  summary: '一键启动生产服务（配置驱动端口,项目检出内外皆可）',
  usage: 'aw start [--port <n>] [--host <h>] [--skip-infra]',
  options: [
    { name: 'skip-infra', type: 'boolean', description: '跳过数采基础设施前置检查(compose 拉起/回退引导)' },
  ],
  needsProject: false,
}

export async function run(argv, ctx) {
  const { flags } = argv
  const isRepo = Boolean(ctx.root)
  const appRoot = isRepo ? ctx.root : ctx.packageRoot
  const cwd = isRepo ? ctx.root : ctx.home
  const envExtra = {}

  // home 模式:确保 AW Home 就绪(幂等;postinstall 被跳过时兜底)
  if (!isRepo) runBootstrap({ quiet: true })

  // ---- 构建产物检查（入口 + 外置资产齐全才算可启动；缺任一则构建/补资产） ----
  const outputEntry = join(appRoot, '.output', 'server', 'index.mjs')
  if (!outputAssetsReady(appRoot)) {
    const nuxtBin = ctx.resolveNuxtBin()
    if (!nuxtBin) {
      console.log(`${color.red('✖')} 未找到生产构建且解析不到 nuxt CLI(依赖未安装?)`)
      console.log(`  › 请先执行 ${color.cyan('aw build')} 或在应用目录执行 pnpm install`)
      return 1
    }
    console.log(`${color.cyan('›')} 首次启动:正在检查/构建生产产物(约 2-5 分钟,仅一次) ...`)
    try {
      await withBuildLock(appRoot, async () => {
        // 半产物(上次构建失败残留 index.mjs)必须重建,不能直接沿用缺资产的 .output
        if (!existsSync(outputEntry)) {
          const buildCode = await runChild(process.execPath, [nuxtBin, 'build'], {
            cwd: appRoot,
            stdio: 'inherit',
            env: buildChildEnv(envExtra),
          })
          if (buildCode !== 0 || !existsSync(outputEntry)) throw new Error(`构建失败(exit=${buildCode})`)
        }
        postBuildArtifacts(appRoot)
        if (!outputAssetsReady(appRoot)) throw new Error('构建产物不完整(入口或外置资产缺失)')
      })
    }
    catch (err) {
      console.log(`${color.red('✖')} 首启构建失败: ${err?.message ?? err}`)
      return 1
    }
  }

  // ---- 端口/主机解析（配置引擎:config.yml < runtime-settings < env < CLI） ----
  const eff = ctx.config.load()
  const port = flags.port !== undefined ? Number(flags.port) : Number(eff.effective['server.prod.port'])
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    console.log(`${color.red('✖')} 无效端口: ${flags.port ?? eff.effective['server.prod.port']}`)
    return 1
  }
  const host = flags.host !== undefined ? String(flags.host) : String(eff.effective['server.host'] ?? '0.0.0.0')
  const portSource = flags.port !== undefined ? 'CLI' : eff.sources['server.prod.port']

  // ---- 密钥预载（repo: 项目 .env;home: AW Home/.env —— 引导时已生成随机密钥） ----
  preloadDotEnv(cwd)

  // home 模式:把 AW_HOME/AW_MODE 传给应用与构建子进程
  // (cwd=home 数据自然落盘;AW_MODE=home 防止包目录被误判为项目检出)
  // prompts 解析:项目 ./.AgentWorkShop/prompts 优先,否则 ~/.AgentWorkShop/prompts
  // (服务端首启自动从包内资产播种,见 loader.ts)——不再把 AW_PROMPTS_DIR 钉死在包内
  if (!isRepo) {
    envExtra.AW_HOME = ctx.home
    envExtra.AW_MODE = 'home'
  }
  // HOST 环境变量被 scripts/start.mjs 以最高优先读取(CLI 显式 --host 等效)
  if (flags.host !== undefined) envExtra.HOST = host

  // ---- 数采基础设施前置检查(只探测;拉起与端口规划在服务进程内,失败不阻断) ----
  if (flags['skip-infra'] !== true) {
    try {
      const infra = await daqPreflight({ daq: eff.effective, configRoot: ctx.paths?.configRoot ?? ctx.configRoot ?? cwd, dataDir: ctx.dataDir })
      if (infra.embedded) {
        console.log(`${color.green('✔')} 数采内置后端已启用(SQLite 时序库 + 进程内队列 + 磁盘对象存储),无需 Docker`)
      }
      else if (infra.ok && infra.persisted) {
        console.log(`${color.green('✔')} 数采依赖就绪(MQTT ${infra.mqtt.host}:${infra.mqtt.port} · Timescale ${infra.timescale.host}:${infra.timescale.port})`)
        if (infra.planned) console.log(`${color.dim(`  默认端口被占用,依赖在规划后的端口上:${infra.mqtt.configuredPort}→${infra.mqtt.port} · ${infra.timescale.configuredPort}→${infra.timescale.port}(见 ${ctx.dataDir}/daq-infra-plan.json)`)}`)
      }
      else if (infra.ok) {
        // 没有落盘的规划:端口通只是 TCP 可达(本机自己的 PostgreSQL、别的项目的容器都算通)
        console.log(`${color.cyan('›')} 数采依赖地址可连通(MQTT ${infra.mqtt.host}:${infra.mqtt.port} · Timescale ${infra.timescale.host}:${infra.timescale.port});归属由服务启动时核对——别的服务占用的端口会自动改用空闲端口并拉起容器`)
      }
      else if (infra.deferred) {
        console.log(`${color.cyan('›')} 数采依赖未就绪(MQTT ${infra.mqtt.online ? '✓' : '✗'} / Timescale ${infra.timescale.online ? '✓' : '✗'})——服务启动时自动规划空闲端口并拉起容器(首次需下载镜像)`)
      }
      else {
        printInfraGuidance(infra)
      }
    }
    catch (err) {
      console.log(`${color.dim('›')} 基础设施前置检查跳过: ${err?.message ?? err}`)
    }
  }

  console.log(`${color.cyan('›')} 生产服务(${isRepo ? 'repo' : 'home'} 模式) -> http://${host}:${port}  ${color.dim(`(端口来源: ${portSource})`)}`)
  console.log(`${color.cyan('›')} ${color.dim(`配置: ${ctx.configPath} · 数据: ${ctx.dataDir}`)}`)
  console.log(`${color.cyan('›')} 停止: Ctrl+C`)

  const launcher = join(appRoot, 'scripts', 'start.mjs')
  const args = existsSync(launcher) ? [launcher] : [outputEntry]
  if (flags.port !== undefined) args.push('--port', String(port))
  // 统一生命周期:转发 SIGINT/SIGTERM + 等待退出 + 5s 后 SIGKILL 强杀
  // + 退出码传播(Ctrl+C 时子进程 code===null → 130,不再误报 0)
  return await runChild(process.execPath, args, {
    cwd,
    stdio: 'inherit',
    env: localBypassEnv(envExtra),
    onSpawnError: err => console.log(`${color.red('✖')} start 进程启动失败: ${err.message}`),
  })
}
