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
//   4. 内置模式跳过 Docker。外置服务不可用时提示数据边界和可选的内置模式
// 真正的端口规划、容器编排与降级重连在服务进程内(server/plugins/daq.ts →
// ensureDaqInfrastructure);本模块失败不阻断服务启动(平台降级可用)。
// ============================================================
import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { connect } from 'node:net'
import { join } from 'node:path'
import { DAQ_DEPENDENCIES, hasEmbeddedFallback, isLoopbackHost, plannedConfig } from '../shared/daq/infra-plan.mjs'
import { color } from './core/logger.mjs'

/** 本机 Docker 可用性(docker -v) */
export function detectDocker() {
  const r = spawnSync('docker', ['-v'], { encoding: 'utf8', timeout: 1500, windowsHide: true, killSignal: 'SIGKILL' })
  if (r.status === 0) return { ok: true, version: (r.stdout ?? '').trim().replace(/^Docker version\s*/i, '') }
  return { ok: false, version: null }
}

/** TCP 端口连通探测(毫秒级超时;resolve('online'|'offline')) */
export function probeTcp(port, host = '127.0.0.1', timeoutMs = 1200) {
  if (!Number.isInteger(Number(port)) || Number(port) < 1 || Number(port) > 65535) return Promise.resolve('offline')
  return new Promise((resolveState) => {
    const sock = connect({ port: Number(port), host })
    const done = (state) => {
      clearTimeout(timer)
      sock.destroy()
      resolveState(state)
    }
    const timer = setTimeout(() => done('offline'), timeoutMs)
    sock.once('connect', () => done('online'))
    sock.once('error', () => done('offline'))
  })
}

// Only extract host and port. URL userinfo must never appear in diagnostics.
function endpoint(raw, defaults) {
  try {
    const url = new URL(raw)
    const port = defaults[url.protocol]
    if (port && url.hostname) {
      return { host: url.hostname.replace(/^\[|\]$/g, ''), port: Number(url.port || port) }
    }
  }
  catch { /* report an invalid endpoint without echoing the URL */ }
  return { host: 'invalid', port: 0 }
}

/**
 * 数采基础设施前置检查。
 * @param {{ daq: any, configRoot: string, dataDir?: string|null, env?: Record<string,string|undefined> }} opts ctx.config 片段、配置根与数据目录
 */
export async function daqPreflight({ daq, configRoot, dataDir, env = process.env }) {
  const cfg = Object.fromEntries(DAQ_DEPENDENCIES.map(d => [d.key, {
    host: String(daq?.[`daq.${d.key}.host`] ?? '127.0.0.1'),
    port: Number(daq?.[`daq.${d.key}.port`] ?? d.defaultPort),
  }]))
  const policy = String(env.AW_DAQ_STARTINFRASTRUCTURE?.trim() || daq?.['daq.startInfrastructure'] || 'auto').toLowerCase()
  // embedded = 内置后端:不探端口、不查 Docker、不拉 compose(桌面/单机零依赖形态)。
  // 显式外部 URL 环境变量优先(托管/bench 场景仍走真实探测)。
  const mode = (env.AW_DAQ_MODE?.trim() || String(daq?.['daq.mode'] || 'embedded')).toLowerCase()
  const envExternal = Boolean(env.DAQ_TSDB_URL || env.DAQ_MQTT_URL)
  const pinned = mode === 'auto' && policy === 'auto' && dataDir && !env.DAQ_OS_URL && !env.AW_DAQ_STACK
    && DAQ_DEPENDENCIES.every(d => isLoopbackHost(cfg[d.key].host) && cfg[d.key].port === d.defaultPort)
    && ['mqtt.username', 'mqtt.password', 'mqtt.caFile', 'timescale.password', 'objectstore.accessKey', 'objectstore.secretKey'].every((key) => {
      const field = 'daq.' + key
      return !daq?.[field] && !env['AW_' + field.toUpperCase().replaceAll('.', '_')]
    })
    && ['false', '0', ''].includes(String(env.AW_DAQ_MQTT_SECURE ?? daq?.['daq.mqtt.secure'] ?? '').trim().toLowerCase())
    && (daq?.['daq.timescale.user'] ?? 'postgres') === 'postgres'
    && (daq?.['daq.timescale.database'] ?? 'awshop') === 'awshop'
    && (daq?.['daq.objectstore.bucket'] ?? 'daq') === 'daq'
    && hasEmbeddedFallback(dataDir)
  if (!envExternal && (mode === 'embedded' || pinned)) {
    return {
      ok: true, embedded: true, deferred: false, pulled: false, mqtt: cfg.mqtt, timescale: cfg.timescale, docker: { ok: false, version: null }, policy, composeDir: null,
    }
  }

  if (env.DAQ_MQTT_URL) cfg.mqtt = endpoint(env.DAQ_MQTT_URL, { 'mqtt:': 1883, 'mqtts:': 8883, 'ws:': 80, 'wss:': 443 })
  if (env.DAQ_TSDB_URL) cfg.timescale = endpoint(env.DAQ_TSDB_URL, { 'postgres:': 5432, 'postgresql:': 5432 })
  const managed = !envExternal && !env.DAQ_OS_URL && policy !== 'never' && DAQ_DEPENDENCIES.every(d => isLoopbackHost(cfg[d.key].host))
  const { cfg: effective, plan } = managed ? plannedConfig(cfg, dataDir) : { cfg, plan: null }
  const persisted = Boolean(plan)
  const planned = persisted && DAQ_DEPENDENCIES.some(d => plan.ports[d.key] !== cfg[d.key].port)

  const [mqtt, timescale] = await Promise.all(['mqtt', 'timescale'].map(async (key) => {
    const { host, port } = effective[key]
    return { host, port, configuredPort: cfg[key].port, online: await probeTcp(port, host) === 'online' }
  }))
  const allOnline = mqtt.online && timescale.online
  const composeDir = managed && configRoot && existsSync(join(configRoot, 'docker-compose.yml')) ? configRoot : null
  const docker = composeDir && !allOnline ? detectDocker() : { ok: false, version: null }

  // persisted:端口来自落盘的规划;没有规划时端口通只是 TCP 可达(本机自己的 PostgreSQL、别的项目的
  // 容器都算通),归属由服务启动时核对,预检不据此报"就绪"
  // R43: always expose explicit booleans so callers/tests do not rely on undefined
  // meaning "not deferred"/"not pulled" (environment without Docker previously left them absent).
  const result = { ok: allOnline, mode: envExternal ? 'external' : mode, managed, mqtt, timescale, docker, policy, composeDir, planned, persisted, deferred: false, pulled: false }
  if (allOnline) return result

  // 未全连通:本机有 Docker 且策略允许 → 服务端启动时规划空闲端口并拉起
  if (docker.ok && policy !== 'never') {
    result.deferred = true
    return result
  }

  return result
}

export function printInfraGuidance({ mqtt, timescale, mode, managed, policy, persisted }) {
  console.log(color.yellow('数采外部依赖未就绪，平台将继续启动。'))
  for (const [name, service] of [['MQTT', mqtt], ['TimescaleDB', timescale]]) {
    if (!service.online) console.log(color.dim(`  ${name} ${service.host}:${service.port} 不可达`))
  }
  if (mode === 'auto' && managed && policy === 'auto' && !persisted) {
    console.log('  服务端将检查是否可安全回退到内置存储。请在数采中心确认实际后端。')
  }
  console.log('  单机运行可使用 aw config set daq.mode embedded 后重启。请先核对外部连接环境变量，切换后不会迁移历史数据。')
}
