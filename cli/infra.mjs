// ============================================================
// AgentWorkShop CLI — 数采基础设施前置检查(Docker 编排)
// ------------------------------------------------------------
// aw start 启动服务前的引导层(只探测、不拉起):
//   1. 按有效配置的 host/port 探测 MQTT / TimescaleDB 连通;上次做过端口规划的,
//      探的是规划后的端口(默认端口被占用时依赖实际在别的端口上)
//   2. 已连通且端口来自落盘的规划 → 依赖就绪;没有规划时只报"地址可连通",
//      归属留给服务启动时核对(端口通不等于是我方依赖)
//   3. 未连通且本机 Docker 可用且策略允许 → 交给服务端:它启动时会规划空闲端口、
//      按本机凭据拉起容器。这里没有凭据也没有规划,抢先 compose up 只会跟服务端打架
//   4. 无 Docker → 打印回退引导:安装 Docker,或在 config.yml 按需配置外部依赖地址
// 真正的端口规划、容器编排与降级重连在服务进程内(server/plugins/daq.ts →
// ensureDaqInfrastructure);本模块失败不阻断服务启动(平台降级可用)。
// ============================================================
import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { connect } from 'node:net'
import { join } from 'node:path'
import { DAQ_DEPENDENCIES, plannedConfig } from '../shared/daq/infra-plan.mjs'
import { color } from './core/logger.mjs'

/** 本机 Docker 可用性(docker -v) */
export function detectDocker() {
  const r = spawnSync('docker', ['-v'], { encoding: 'utf8' })
  if (r.status === 0) return { ok: true, version: (r.stdout ?? '').trim().replace(/^Docker version\s*/i, '') }
  return { ok: false, version: null }
}

/** TCP 端口连通探测(毫秒级超时;resolve('online'|'offline')) */
export function probeTcp(port, host = '127.0.0.1', timeoutMs = 1200) {
  return new Promise((resolveState) => {
    const sock = connect({ port: Number(port), host })
    const done = (state) => {
      sock.destroy()
      resolveState(state)
    }
    sock.setTimeout(timeoutMs)
    sock.on('connect', () => done('online'))
    sock.on('timeout', () => done('offline'))
    sock.on('error', () => done('offline'))
  })
}

/**
 * 数采基础设施前置检查。
 * @param {{ daq: any, configRoot: string, dataDir?: string }} opts ctx.config 片段、配置根与数据目录
 * @returns {{ ok: boolean, mqtt: object, timescale: object, docker: object }}
 */
export async function daqPreflight({ daq, configRoot, dataDir }) {
  const cfg = Object.fromEntries(DAQ_DEPENDENCIES.map(d => [d.key, {
    host: String(daq?.[`daq.${d.key}.host`] ?? '127.0.0.1'),
    port: Number(daq?.[`daq.${d.key}.port`] ?? d.defaultPort),
  }]))
  const policy = String(daq?.['daq.startInfrastructure'] ?? 'auto')
  // embedded = 内置后端:不探端口、不查 Docker、不拉 compose(桌面/单机零依赖形态)。
  // 显式外部 URL 环境变量优先(托管/bench 场景仍走真实探测)。
  const mode = String(process.env.AW_DAQ_MODE ?? daq?.['daq.mode'] ?? 'auto').toLowerCase()
  const envExternal = Boolean(process.env.DAQ_TSDB_URL || process.env.DAQ_MQTT_URL)
  if (!envExternal && mode === 'embedded') {
    return {
      ok: true, embedded: true, mqtt: cfg.mqtt, timescale: cfg.timescale, docker: { ok: false, version: null }, policy, composeDir: null,
    }
  }

  // 上次做过端口规划且配置没变:依赖实际在规划后的端口上(那时端口是我方规划出来的,可报"就绪")
  const { cfg: effective, plan } = plannedConfig(cfg, dataDir)
  const persisted = Boolean(plan)
  const planned = persisted && DAQ_DEPENDENCIES.some(d => plan.ports[d.key] !== cfg[d.key].port)

  const docker = detectDocker()
  const mqtt = { host: effective.mqtt.host, port: effective.mqtt.port, configuredPort: cfg.mqtt.port, online: (await probeTcp(effective.mqtt.port, effective.mqtt.host)) === 'online' }
  const timescale = { host: effective.timescale.host, port: effective.timescale.port, configuredPort: cfg.timescale.port, online: (await probeTcp(effective.timescale.port, effective.timescale.host)) === 'online' }
  const allOnline = mqtt.online && timescale.online
  const composeDir = existsSync(join(configRoot, 'docker-compose.yml')) ? configRoot : null

  // persisted:端口来自落盘的规划;没有规划时端口通只是 TCP 可达(本机自己的 PostgreSQL、别的项目的
  // 容器都算通),归属由服务启动时核对,预检不据此报"就绪"
  // R43: always expose explicit booleans so callers/tests do not rely on undefined
  // meaning "not deferred"/"not pulled" (environment without Docker previously left them absent).
  const result = { ok: allOnline, mqtt, timescale, docker, policy, composeDir, planned, persisted, deferred: false, pulled: false }
  if (allOnline) return result

  // 未全连通:本机有 Docker 且策略允许 → 服务端启动时规划空闲端口并拉起
  if (docker.ok && policy !== 'never') {
    result.deferred = true
    return result
  }

  return result
}

/** 打印回退引导(无 Docker 且依赖不可达时) */
export function printInfraGuidance({ mqtt, timescale, docker }) {
  console.log('')
  console.log(color.yellow('⚠ 数采基础设施不可达(MQTT/TimescaleDB)——服务将继续启动,数采功能降级并每 30s 自动重连。'))
  console.log(color.dim('  解决方式(二选一):'))
  console.log(`  ${color.cyan('1.')} 安装 Docker Desktop 后重启本命令,依赖容器将自动拉起(端口被占时自动改用空闲端口)`)
  console.log(`  ${color.cyan('2.')} 在 config.yml 的 daq 段按需配置外部依赖:`)
  console.log(color.dim(`       daq.mqtt.host/port       (当前 ${mqtt.host}:${mqtt.port} ✗)`))
  console.log(color.dim(`       daq.timescale.host/port  (当前 ${timescale.host}:${timescale.port} ✗)`))
  if (!docker.ok) console.log(color.dim('       (本机未检测到 Docker)'))
  console.log('')
}
