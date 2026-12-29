/**
 * DAQ 基础设施编排 —— 配置驱动的真实 MQTT/Timescale 生命周期。
 *
 * 启动策略(config.yml daq.startInfrastructure):
 *   auto   = 本机由 Docker 规划并拉起。全默认 auto 首启无 Docker 时使用内置后端。
 *   always = 仅经 Docker 拉起(每次启动都对账一次容器);
 *   never  = 只按配置直连。
 *
 * 端口与身份规划(2026-12-08,见 shared/daq/infra-plan.mjs):三个依赖都在本机回环且 Docker
 * 可用时,拉起之前先逐个判定端口 —— 被别的服务或容器占用就改到空闲端口;容器名已被别的
 * compose 项目占用、同名栈凭据对不上时,按数据目录派生独立身份。后端连规划后的端口,
 * 不再出现"端口通就连到别人的库上"。
 *
 * 降级语义:任一后端不可达 → 该后端回退 mock 对应物(进程内队列 / SQLite 时序仿真),
 * 控制器停采(在线数采停用),meta 携带 warning,前端横幅 + 一键重连;
 * 后台每 30s 自动重试,恢复后自动重启采集并切回真实后端。
 */
import { createLogger } from '../logger'
import { existsSync, writeFileSync } from 'node:fs'
import { request } from 'node:http'
import { request as httpsRequest } from 'node:https'
import { createRequire } from 'node:module'
import { createConnection } from 'node:net'
import { dirname, join } from 'node:path'
import type { Client as PgClient } from 'pg'
import { coerceValue, loadDescriptors, readSettings } from '@/shared/config/engine.mjs'
import { dataDirFor, ensureDataDir, resolveRunMode } from '@/shared/config/home.mjs'
import {
  DAQ_DEPENDENCIES,
  LEGACY_STACK,
  applyPlanToConfig,
  classifyComposeError,
  composeUpArgs,
  createDockerCli,
  deriveStackId,
  embeddedFallbackPath,
  failedComposeService,
  hasEmbeddedFallback,
  isLoopbackHost,
  OPTIONAL_SERVICES,
  planDaqInfrastructure,
  runCompose,
  startComposeDetached,
  type DepKey,
  type DockerCli,
  type InfraPlan,
} from '@/shared/daq/infra-plan.mjs'
import { composeEnvFor, credentialsEnvFilePath, credentialsWereGenerated, envNameOf, loadOrCreateCredentials, operatorSetCredentialKeys } from './infra-credentials'

const log = createLogger('daq.infra')

export interface DaqInfraConfig {
  /**
   * 部署模式:
   *  - embedded = 内置后端(SQLite 时序库 + 进程内队列 + 磁盘对象存储),零外部依赖,
   *               不探测端口、不拉起 Docker、不算降级,采集可直接运行(桌面端默认);
   *  - external = 必须使用外部 MQTT/Timescale(原行为);
   *  - auto     = 自动编排。仅默认本机配置且没有已规划的外部栈时允许回退内置。
   * 设置了 DAQ_TSDB_URL / DAQ_MQTT_URL 环境变量时强制 external(bench/托管场景)。
   */
  mode?: 'auto' | 'embedded' | 'external'
  startInfrastructure: 'auto' | 'always' | 'never'
  mqtt: { host: string, port: number, username?: string, password?: string, secure?: boolean, caFile?: string }
  timescale: { host: string, port: number, user: string, password: string, database: string }
  /** 对象存储(v2:图像帧;不可达 → 本地磁盘降级,不阻断采集) */
  objectstore?: { host: string, port: number, accessKey: string, secretKey: string, bucket: string }
}

export interface DaqInfraStatus {
  /**
   * 当前部署模式(embedded 时后端为内置实现)
   */
  mode?: 'auto' | 'embedded' | 'external'
  /** 仅自动模式回退时设置,与用户主动选择内置模式区分 */
  fallbackReason?: 'docker-unavailable' | 'compose-missing' | 'previous-fallback'
  /** 真实 MQTT 是否在线(离线 → 进程内队列降级) */
  mqttOnline: boolean
  /** Timescale 是否在线(离线 → SQLite 时序仿真降级) */
  tsdbOnline: boolean
  /** 对象存储是否在线(离线 → 本地磁盘降级;不计入 degraded,采集不中断) */
  objectStoreOnline: boolean
  /** 任一降级 → 在线采集停用,前端横幅警告 */
  degraded: boolean
  warning: string
  /** 基础设施拉起方式:docker / direct / embedded / none */
  startedBy: 'docker' | 'direct' | 'embedded' | 'none'
  lastCheckAt: string
  lastError?: string
  /** 端口规划生效时的实际连接端点(host:port) */
  endpoints?: { mqtt: string, timescale: string, objectstore: string }
  /** 默认端口被占用后自动改用的端口 */
  relocated?: { dependency: string, label: string, from: number | null, to: number, reason: string }[]
  /** 容器栈身份:awshop(默认,容器 awshop-daq-*)或按数据目录派生的独立身份 */
  stack?: string
  /** 依赖容器正在后台拉起(首次启动需下载镜像);就绪后自动恢复采集 */
  bringingUp?: boolean
  /** 对象存储这次没有拉起的原因(镜像拉取失败等);图像帧此时落本地磁盘 */
  objectStoreNote?: string
}

interface PortsReady {
  mqtt: boolean
  tsdb: boolean
  os: boolean
}

type BringUp = { ok: true, detached?: true } | { ok: false, error: string }

const g = globalThis as typeof globalThis & {
  __daqInfra?: {
    /** 规划生效后的端点:后端连接用 */
    cfg: DaqInfraConfig
    /** 原始配置:重连时重新规划的依据(规划后的端口不能反过来当配置基线) */
    src: DaqInfraConfig
    status: DaqInfraStatus
    retryTimer?: NodeJS.Timeout
    docker?: DockerCli
    externalConnected?: boolean
    /** 后台 compose 进行中 */
    bringingUp?: { startedAt: string }
  }
}

function state() {
  return g.__daqInfra ??= {
    cfg: { startInfrastructure: 'auto', mqtt: { host: '127.0.0.1', port: 1883 }, timescale: { host: '127.0.0.1', port: 5432, user: 'postgres', password: 'awshop', database: 'awshop' } },
    src: { startInfrastructure: 'auto', mqtt: { host: '127.0.0.1', port: 1883 }, timescale: { host: '127.0.0.1', port: 5432, user: 'postgres', password: 'awshop', database: 'awshop' } },
    status: { mqttOnline: false, tsdbOnline: false, objectStoreOnline: false, degraded: true, warning: '', startedBy: 'none', lastCheckAt: new Date().toISOString() },
  }
}

/** TCP 端口探测(2s 超时;Docker 端口映射即代表服务可连 —— 但不代表服务已可用,见下方就绪探测) */
function probePort(host: string, port: number, timeoutMs = 2000): Promise<boolean> {
  return new Promise((resolve) => {
    const sock = createConnection({ host: host.replace(/^\[|\]$/g, ''), port })
    const done = (ok: boolean): void => {
      clearTimeout(timer)
      sock.destroy()
      resolve(ok)
    }
    const timer = setTimeout(() => done(false), timeoutMs)
    sock.once('connect', () => done(true))
    sock.once('error', () => done(false))
  })
}

/** 就绪等待的时间预算:Docker 的端口代理在服务真正可用前就接受 TCP,要把"端口通"等到"服务可用" */
export const READINESS_BUDGET_MS = 60_000
const READY_POLL_MS = 1500
/** 这些错误不是"还没好":口令错、库不存在 —— 等下去也不会好 */
const PG_FATAL_CODES = new Set(['28P01', '28000', '28401', '3D000'])
const requirePg = createRequire(import.meta.url)

/**
 * Timescale 真就绪探测:真的建一次连接并执行 SELECT 1。
 * TCP 通不代表数据库可用 —— Docker 的端口代理在容器初始化完成前就会接受连接
 * (2026-12-08 实测:端口"通"比数据库就绪早 4 秒),此时装配后端只会得到一串初始化失败、
 * 再靠 30s 自动重连才切回真实实现。口令错、库不存在这类错误不等待,立即返回原因。
 */
export async function waitTimescaleReady(url: string, budgetMs = READINESS_BUDGET_MS): Promise<{ ready: boolean, reason?: string }> {
  const deadline = Date.now() + budgetMs
  // 每次失败的原因(走到循环末尾前必然经过 catch,一定已被赋值)
  let last: string
  for (;;) {
    let client: PgClient | undefined
    try {
      const mod = requirePg('pg') as typeof import('pg')
      client = new mod.Client({
        connectionString: url,
        connectionTimeoutMillis: Math.max(1, Math.min(3000, deadline - Date.now())),
        statement_timeout: 3000,
        query_timeout: 3000,
      })
      client.on('error', () => { /* query / connect 会报告断开,防止空闲期 error 终止进程 */ })
      await client.connect()
      await client.query('SELECT 1')
      return { ready: true }
    }
    catch (err) {
      const e = err as { code?: string, message?: string }
      last = `${e.code ?? ''} ${e.message ?? ''}`.trim()
      if (PG_FATAL_CODES.has(e.code ?? '')) return { ready: false, reason: last }
    }
    finally {
      void client?.end().catch(() => {})
    }
    const remaining = deadline - Date.now()
    if (remaining <= 0) return { ready: false, reason: last }
    await new Promise(r => setTimeout(r, Math.min(remaining, READY_POLL_MS)))
    if (Date.now() >= deadline) return { ready: false, reason: last }
  }
}

function httpResponds(target: URL, timeout: number): Promise<boolean> {
  return new Promise((resolve) => {
    const get = target.protocol === 'https:' ? httpsRequest : request
    const req = get(target, { method: 'GET' }, (res) => {
      res.destroy()
      resolve(res.statusCode === 200)
    })
    const timer = setTimeout(() => {
      req.destroy()
      resolve(false)
    }, timeout)
    req.once('close', () => clearTimeout(timer))
    req.once('error', () => resolve(false))
    req.end()
  })
}

/**
 * MinIO 真就绪探测:存活接口(不需要凭据)有响应才算可用。地址解析不了就不在这里拦,交给后端装配。
 */
export async function waitMinioReady(url: string, budgetMs = READINESS_BUDGET_MS): Promise<boolean> {
  let live: URL
  try {
    const u = new URL(url)
    live = new URL('/minio/health/live', `${u.protocol}//${u.hostname}:${u.port || (u.protocol === 'https:' ? 443 : 80)}`)
  }
  catch {
    return true
  }
  const deadline = Date.now() + budgetMs
  for (;;) {
    if (await httpResponds(live, Math.max(1, Math.min(2500, deadline - Date.now())))) return true
    if (Date.now() >= deadline) return false
    await new Promise(r => setTimeout(r, Math.min(READY_POLL_MS, deadline - Date.now())))
    if (Date.now() >= deadline) return false
  }
}

type ReadinessProbes = { timescale: typeof waitTimescaleReady, minio: typeof waitMinioReady }

/** 就绪探测器。单测注入假的(不要求假依赖真的会讲 PostgreSQL / HTTP),测完还原 */
let readinessProbes: ReadinessProbes | null = null

export function setDaqReadinessProbesForTests(probes: Partial<ReadinessProbes> | null): void {
  readinessProbes = probes ? { timescale: waitTimescaleReady, minio: waitMinioReady, ...probes } : null
}

/** 三个端口并行探测,仅容器拉起时轮询。显式直连只检查一次。 */
async function waitPorts(cfg: DaqInfraConfig, waitMs: number, { skipObjectStore = false } = {}): Promise<PortsReady> {
  const deadline = Date.now() + waitMs
  let mqtt = false
  let tsdb = false
  let os = skipObjectStore
  do {
    const timeout = Math.min(1200, Math.max(1, deadline - Date.now()))
    ;[mqtt, tsdb, os] = await Promise.all([
      mqtt || probePort(cfg.mqtt.host, cfg.mqtt.port, timeout),
      tsdb || probePort(cfg.timescale.host, cfg.timescale.port, timeout),
      os || probePort(cfg.objectstore?.host ?? '127.0.0.1', cfg.objectstore?.port ?? 9000, timeout),
    ])
    if ((mqtt && tsdb && os) || deadline - Date.now() <= READY_POLL_MS) break
    await new Promise(r => setTimeout(r, READY_POLL_MS))
  } while (Date.now() < deadline)
  return { mqtt, tsdb, os: !skipObjectStore && os }
}

/** 前台拉起的时间预算:镜像都在本机时几秒到十几秒;超过多半是在下载镜像,转后台 */
const BRING_UP_FOREGROUND_MS = 45_000

/**
 * 拉起执行器与后台分离器。单测注入假的 compose(不真的调 docker、不建容器),测完还原。
 */
let composeRunner: typeof runCompose = runCompose
let composeDetacher: typeof startComposeDetached = startComposeDetached

export function setDaqComposeRunnerForTests(runner: typeof runCompose | null, detacher: typeof startComposeDetached | null = null): void {
  composeRunner = runner ?? runCompose
  composeDetacher = detacher ?? startComposeDetached
}

function safeCredentials() {
  try {
    return loadOrCreateCredentials({ adopt: false })
  }
  catch {
    return null
  }
}

/** 后台分离执行 compose:服务进程不跟着等,也不打断镜像下载 */
function detachBringUp(st: NonNullable<typeof g.__daqInfra>, o: { args: string[], cwd: string, env: NodeJS.ProcessEnv }): void {
  const logFile = join(dataDirFor(), 'daq-infra-bringup.log')
  const child = composeDetacher({ ...o, logFile })
  st.bringingUp = { startedAt: new Date().toISOString() }
  const clear = (): void => {
    st.bringingUp = undefined
  }
  child.once('exit', (code) => {
    clear()
    log.info(`[daq-infra] 后台 compose 已结束(exit=${code})`)
  })
  // docker 命令本身起不来:不能让"拉起中"永远挂着
  child.once('error', clear)
  log.warn(`[daq-infra] docker compose ${BRING_UP_FOREGROUND_MS / 1000} 秒内未结束(多半在下载镜像),已转后台继续,输出见 ${logFile};就绪后自动恢复采集`)
}

const NO_PORTS: PortsReady = { mqtt: false, tsdb: false, os: false }

/**
 * 规划 + 拉起。规划失败(不满足规划条件)时原样返回,由调用方走只直连的老路。
 * 拉起报容器名冲突 → 换独立身份重试;报端口绑定失败 → 换一批端口重试;其余如实失败。
 */
type PlanOutcome = InfraPlan & { bringUp: BringUp, objectStoreNote: string | null }

async function planAndBringUp(st: NonNullable<typeof g.__daqInfra>, cfg: DaqInfraConfig, projectRoot: string): Promise<PlanOutcome> {
  const dataDir = dataDirFor()
  st.docker ??= createDockerCli()
  const creds = safeCredentials()
  const owned = operatorSetCredentialKeys()
  const input = {
    cwd: projectRoot,
    cfg,
    policy: cfg.startInfrastructure,
    dataDir,
    docker: st.docker,
    creds: creds ? { ...creds, fresh: credentialsWereGenerated() } : null,
    operatorOwned: {
      mqtt: Boolean(cfg.mqtt.username || cfg.mqtt.password || cfg.mqtt.secure),
      timescale: owned.has('tsSecret'),
      objectstore: owned.has('osAccessId') || owned.has('osSecret'),
    },
    // 应用自己的监听端口不能被依赖选走
    avoid: [process.env.PORT, process.env.NITRO_PORT].map(Number).filter(n => Number.isInteger(n) && n > 0),
    credentialEnvFiles: [credentialsEnvFilePath()],
  }
  const NO_BRING_UP: BringUp = { ok: true }
  const DETACHED: BringUp = { ok: true, detached: true }
  let forced: { stack?: string, rejectPorts?: number[] } = {}
  // 对象存储是可选依赖:镜像拉不下来时先不拉起它(见循环内的处理)
  let objectStoreDropped: { reason: string } | null = null
  let plan = await planDaqInfrastructure({ ...input, forced })
  if (!plan.managed || !plan.needsUp || !plan.compose) return { ...plan, bringUp: NO_BRING_UP, objectStoreNote: null }
  // 上一次转后台的 compose 还在跑:不再起第二个,只等端口
  if (st.bringingUp) return { ...plan, bringUp: DETACHED, objectStoreNote: null }

  for (let attempt = 0; ; attempt++) {
    const envFile = credentialsEnvFilePath()
    const services = objectStoreDropped ? plan.upServices.filter(s => !OPTIONAL_SERVICES.includes(s)) : plan.upServices
    const args = composeUpArgs({
      composeFile: plan.compose.composeFile,
      overrideFile: plan.compose.overrideFile,
      project: plan.compose.project,
      envFiles: [envFile, plan.compose.planEnvFile].filter(existsSync),
      services,
    })
    const composeEnv = { ...composeEnvFor(), ...plan.compose.env }
    const composeCwd = dirname(plan.compose.composeFile)
    const res = await composeRunner({ args, cwd: composeCwd, env: composeEnv, timeoutMs: BRING_UP_FOREGROUND_MS })
    if (res.ok) {
      log.info(`[daq-infra] docker compose 拉起完成:${services.join(' ')}`)
      return { ...plan, bringUp: NO_BRING_UP, objectStoreNote: objectStoreDropped ? objectStoreDropped.reason : null }
    }
    if (res.timedOut) {
      detachBringUp(st, { args, cwd: composeCwd, env: composeEnv })
      return { ...plan, bringUp: DETACHED, objectStoreNote: objectStoreDropped?.reason ?? null }
    }
    const error = res.error ?? ''
    const kind = classifyComposeError(error)
    // 可选的对象存储镜像拉不下来:不拖垮必需的 MQTT 与 Timescale —— 同一份规划,只拉起必需的两个
    if (kind === 'image-pull' && !objectStoreDropped && plan.upServices.some(s => OPTIONAL_SERVICES.includes(s))) {
      const failed = failedComposeService(error)
      if (!failed || OPTIONAL_SERVICES.includes(failed)) {
        const reason = firstLineOf(error)
        log.warn(`[daq-infra] 对象存储镜像拉取失败,只拉起 MQTT 与 Timescale;图像帧降级本地磁盘,采集不中断:${reason}`)
        objectStoreDropped = { reason }
        continue
      }
    }
    if (attempt >= 2) return { ...plan, bringUp: { ok: false, error }, objectStoreNote: null }
    if (kind === 'name-conflict' && !plan.stack) {
      log.warn('[daq-infra] docker compose 报容器名冲突:改用独立容器身份重试')
      forced = { ...forced, stack: deriveStackId(dataDir) }
    }
    else if (kind === 'port-bind') {
      log.warn('[daq-infra] docker compose 报端口绑定失败:换一批端口重试')
      const tried = plan.upServices.map(service => plan.ports[DAQ_DEPENDENCIES.find(d => d.service === service)!.key])
      forced = { ...forced, rejectPorts: [...new Set([...(forced.rejectPorts ?? []), ...tried])] }
    }
    else {
      return { ...plan, bringUp: { ok: false, error }, objectStoreNote: null }
    }
    plan = await planDaqInfrastructure({ ...input, forced })
    if (!plan.needsUp || !plan.compose) return { ...plan, bringUp: NO_BRING_UP, objectStoreNote: null }
  }
}

/** compose 报错里的第一行要因(截短,给状态与日志用) */
function firstLineOf(text: string): string {
  const line = text.split(/\r?\n/).map(s => s.trim()).find(s => s && !/^\s*[\w.-]+\s+Pulling\s*$/i.test(s)) ?? ''
  return line.replace(/\s+/g, ' ').slice(0, 200)
}

function endpointsOf(cfg: DaqInfraConfig): NonNullable<DaqInfraStatus['endpoints']> {
  return {
    mqtt: `${cfg.mqtt.host}:${cfg.mqtt.port}`,
    timescale: `${cfg.timescale.host}:${cfg.timescale.port}`,
    objectstore: `${cfg.objectstore?.host ?? '127.0.0.1'}:${cfg.objectstore?.port ?? 9000}`,
  }
}

export function daqInfraStatus(): DaqInfraStatus {
  return { ...state().status }
}

/**
 * 后端装配失败(S10):端口探测通过但 TSDB/队列/对象存储 init 失败时,
 * 必须把状态显式置为 degraded —— 否则 30s 自动重连永不触发,采样会写进占位后端。
 */
export function markDaqInfraFailure(err: unknown, backend?: 'mqttOnline' | 'tsdbOnline' | 'objectStoreOnline'): void {
  const s = state().status
  if (backend) s[backend] = false
  s.degraded = true
  s.lastCheckAt = new Date().toISOString()
  s.lastError = err instanceof Error ? err.message : String(err)
  s.warning = `数采后端初始化失败,已降级并停采:${s.lastError}`
  log.error('[daq-infra]', s.warning)
}

/** MinIO 不可用但磁盘已真正初始化成功。该降级不影响 MQTT 和时序采集。 */
export function markObjectStoreFallback(): void {
  const s = state().status
  s.objectStoreOnline = false
  s.objectStoreNote = 'MinIO 初始化失败,图像帧已切换到本地磁盘'
  s.warning = [s.warning, s.objectStoreNote].filter(Boolean).join('。')
}

/** 运行期 MQTT 客户端自己重连,保留离线缓冲。只有重新订阅成功才恢复在线标识。 */
export function markMqttConnection(online: boolean): void {
  const s = state().status
  if (s.mode === 'embedded') return
  const warning = 'MQTT 已断开,样本暂存于有限离线缓冲,正在重连。'
  s.mqttOnline = online
  s.lastCheckAt = new Date().toISOString()
  s.warning = (online ? '' : warning) + s.warning.replace(warning, '')
}

/** 运行期写入失败的日志节流窗口(30s;连接池坏死时每批都失败,不能每批刷日志) */
const RUNTIME_FAILURE_LOG_MS = 30_000
let lastRuntimeFailureLogAt = 0

/**
 * 运行期后端失联(时序库写入重试耗尽):标记 degraded 以触发 30s 自动重连。
 *
 * 与启动期 markDaqInfraFailure 区分:这里不停止采集、不清空缓冲 —— 失败批次已由
 * 调用方计数丢弃,后续样本继续攒批;重连成功后 rebuildTsdb 换新连接池自动恢复。
 * 若只计数不置降级,连接池坏死时状态会一直显示在线,丢样永远不会自愈。
 *
 * @param scope 区分样本/帧写入(告警文案用)
 */
export function markDaqRuntimeFailure(err: unknown, scope = '写入'): void {
  const s = state().status
  s.degraded = true
  s.lastCheckAt = new Date().toISOString()
  s.lastError = err instanceof Error ? err.message : String(err)
  s.warning = `数采后端运行期${scope}失败(自动重连中):${s.lastError}`
  const now = Date.now()
  if (now - lastRuntimeFailureLogAt >= RUNTIME_FAILURE_LOG_MS) {
    lastRuntimeFailureLogAt = now
    log.error('[daq-infra]', s.warning)
  }
}

/** 运行配置快照(规划生效时端口是规划后的;启动插件装配时写入) */
export function daqInfraConfig(): DaqInfraConfig {
  return state().cfg
}

/** 原始配置(未经端口规划):手动重连、周期重连都从它出发重新规划 */
export function daqInfraSourceConfig(): DaqInfraConfig {
  const st = state()
  return st.src ?? st.cfg
}

/** 配置 → 连接 URL(env 显式覆盖优先,便于外部托管 broker/db/对象存储;S1:支持凭据/TLS) */
export function daqUrls(cfg = state().cfg): { mqttUrl: string | null, tsdbUrl: string | null, objectStoreUrl: string | null } {
  // S1:凭据/TLS 优先 env(DAQ_MQTT_URL 整串覆盖),否则由 config.mqtt 拼(含 user:pass@ 与 mqtts://)
  let mqttUrl: string
  if (process.env.DAQ_MQTT_URL) {
    mqttUrl = process.env.DAQ_MQTT_URL
  }
  else {
    const scheme = cfg.mqtt.secure ? 'mqtts' : 'mqtt'
    const cred = cfg.mqtt.username
      ? `${encodeURIComponent(cfg.mqtt.username)}:${encodeURIComponent(cfg.mqtt.password ?? '')}@`
      : ''
    mqttUrl = `${scheme}://${cred}${cfg.mqtt.host}:${cfg.mqtt.port}`
  }
  // 配置里的凭据留空 = 用本机生成/采纳的基础设施凭据(与 docker compose 同一份;
  // 见 infra-credentials.ts)。runtimeConfig 的装配早于配置服务 init,不能只依赖它。
  const local = (() => {
    try {
      return loadOrCreateCredentials({ adopt: false })
    }
    catch {
      return null
    }
  })()
  const { user, password, database, host, port } = cfg.timescale
  // 优先级:显式环境变量(外部托管) > config.yml > 本机凭据文件(compose 同一份)
  const tsPassword = process.env.AW_DAQ_TIMESCALE_PASSWORD || password || local?.tsSecret || ''
  const tsdbUrl = process.env.DAQ_TSDB_URL || `postgres://${encodeURIComponent(user)}:${encodeURIComponent(tsPassword)}@${host}:${port}/${database}`
  // 对象存储(v2):DAQ_OS_URL 覆盖;未配置 objectstore 段 → null(磁盘降级)
  const osCfg = cfg.objectstore
  const osAccess = process.env.AW_DAQ_OBJECTSTORE_ACCESSKEY || osCfg?.accessKey || local?.osAccessId || ''
  const osSecret = process.env.AW_DAQ_OBJECTSTORE_SECRETKEY || osCfg?.secretKey || local?.osSecret || ''
  const objectStoreUrl = process.env.DAQ_OS_URL
    || (osCfg
      ? `http://${encodeURIComponent(osAccess)}:${encodeURIComponent(osSecret)}@${osCfg.host}:${osCfg.port}/${osCfg.bucket}`
      : null)
  return { mqttUrl, tsdbUrl, objectStoreUrl }
}

/**
 * `aw config set …` / 设置页写进 <配置根>/runtime-settings.json 的运行时覆盖。
 * 命令行预检与 aw doctor 走配置引擎,本来就认它;服务端此前只认环境变量和启动时的
 * runtimeConfig 快照(取自 config.yml),于是出现"aw config set daq.mode auto 之后命令行报
 * docker 模式、服务端照旧内置"(2026-12-08 安装包实测)。
 */
export function daqSettingOverrides(): Record<string, unknown> {
  try {
    const rm = resolveRunMode({ cwd: process.cwd(), packageRoot: process.env.AW_PACKAGE_ROOT ?? process.cwd(), env: process.env })
    return rm.settingsPath ? readSettings(rm.settingsPath) : {}
  }
  catch {
    return {}
  }
}

const DAQ_MODES = ['auto', 'embedded', 'external'] as const
const DAQ_POLICIES = ['auto', 'always', 'never'] as const
const oneOf = <T extends string>(value: unknown, allowed: readonly T[]): T | undefined =>
  allowed.find(v => v === String(value ?? '').trim().toLowerCase())
const hostOf = (value: unknown, fallback: string) => (typeof value === 'string' && value.trim() ? value.trim() : fallback)
const portOf = (value: unknown, fallback: number) => {
  const n = Number(value)
  return Number.isInteger(n) && n > 0 && n < 65536 ? n : fallback
}

/** 把运行时覆盖叠加到启动时的配置快照上(只认编排相关的键;非法值忽略) */
export function applyDaqSettingOverrides(cfg: DaqInfraConfig): DaqInfraConfig {
  const ov = daqSettingOverrides()
  for (const key of ['daq.startInfrastructure', 'daq.mqtt.host', 'daq.mqtt.port', 'daq.mqtt.username', 'daq.mqtt.password', 'daq.mqtt.caFile', 'daq.mqtt.secure', 'daq.timescale.host', 'daq.timescale.port', 'daq.objectstore.host', 'daq.objectstore.port', 'daq.objectstore.bucket']) {
    const value = process.env[envNameOf(key)]
    if (value !== undefined) ov[key] = value
  }
  if (Object.keys(ov).length === 0) return cfg
  let secure = cfg.mqtt.secure
  if (ov['daq.mqtt.secure'] !== undefined && !process.env.DAQ_MQTT_URL) {
    const desc = loadDescriptors().find(d => d.key === 'daq.mqtt.secure')
    const value = desc && coerceValue(desc, ov['daq.mqtt.secure'])
    if (typeof value !== 'boolean') throw new Error('daq.mqtt.secure 无效,应为 true 或 false')
    secure = value
  }
  return {
    ...cfg,
    mode: oneOf(ov['daq.mode'], DAQ_MODES) ?? cfg.mode,
    startInfrastructure: oneOf(ov['daq.startInfrastructure'], DAQ_POLICIES) ?? cfg.startInfrastructure,
    mqtt: {
      ...cfg.mqtt,
      secure,
      host: hostOf(ov['daq.mqtt.host'], cfg.mqtt.host),
      port: portOf(ov['daq.mqtt.port'], cfg.mqtt.port),
      username: String(ov['daq.mqtt.username'] ?? cfg.mqtt.username ?? '') || undefined,
      password: String(ov['daq.mqtt.password'] ?? cfg.mqtt.password ?? '') || undefined,
      caFile: String(ov['daq.mqtt.caFile'] ?? cfg.mqtt.caFile ?? '') || undefined,
    },
    timescale: { ...cfg.timescale, host: hostOf(ov['daq.timescale.host'], cfg.timescale.host), port: portOf(ov['daq.timescale.port'], cfg.timescale.port) },
    objectstore: cfg.objectstore
      ? {
          ...cfg.objectstore,
          host: hostOf(ov['daq.objectstore.host'], cfg.objectstore.host),
          port: portOf(ov['daq.objectstore.port'], cfg.objectstore.port),
          bucket: hostOf(ov['daq.objectstore.bucket'], cfg.objectstore.bucket),
        }
      : cfg.objectstore,
  }
}

/** 探测地址必须与实际客户端一致。错误和状态均不得带出 URL 里的凭据。 */
function urlEndpoint(key: string, raw: string, defaults: Record<string, number>) {
  try {
    const url = new URL(raw)
    const port = Number(url.port) || defaults[url.protocol]
    if (url.hostname && defaults[url.protocol] && port && url.port !== '0') return { host: url.hostname, port }
  }
  catch { /* 报错只含配置键 */ }
  throw new Error(`${key} 地址或协议无效`)
}

function externalEndpoints(cfg: DaqInfraConfig): DaqInfraConfig {
  const { DAQ_TSDB_URL: tsdb, DAQ_MQTT_URL: mqtt, DAQ_OS_URL: os } = process.env
  return {
    ...cfg,
    timescale: tsdb ? { ...cfg.timescale, ...urlEndpoint('DAQ_TSDB_URL', tsdb, { 'postgres:': 5432, 'postgresql:': 5432 }) } : cfg.timescale,
    mqtt: mqtt ? { ...cfg.mqtt, ...urlEndpoint('DAQ_MQTT_URL', mqtt, { 'mqtt:': 1883, 'mqtts:': 8883, 'ws:': 80, 'wss:': 443 }) } : cfg.mqtt,
    objectstore: os ? { accessKey: '', secretKey: '', bucket: 'daq', ...cfg.objectstore, ...urlEndpoint('DAQ_OS_URL', os, { 'http:': 80, 'https:': 443 }) } : cfg.objectstore,
  }
}

/** 自动回退只针对未接入外部数据的默认本机栈。不能把配置错误或历史库失联解释成首次启动。 */
function isDefaultStack(cfg: DaqInfraConfig): boolean {
  return !process.env.AW_DAQ_STACK && !operatorSetCredentialKeys().size
    && !cfg.mqtt.username && !cfg.mqtt.password && !cfg.mqtt.secure && !cfg.mqtt.caFile
    && !process.env.DAQ_MQTT_USERNAME && !process.env.DAQ_MQTT_PASSWORD && !process.env.DAQ_MQTT_CA_FILE
    && cfg.timescale.user === 'postgres' && cfg.timescale.database === 'awshop' && !cfg.timescale.password
    && !cfg.objectstore?.accessKey && !cfg.objectstore?.secretKey && (cfg.objectstore?.bucket ?? 'daq') === 'daq'
    && DAQ_DEPENDENCIES.every(d => (cfg[d.key]?.port ?? d.defaultPort) === d.defaultPort)
}

/**
 * 探测/规划/拉起/降级判定主流程(幂等;启动插件与重连端点共用)。
 * 返回最终状态;真实后端在线时由调用方(插件)按 daqInfraConfig() 的端点重建 queue/tsdb 单例并恢复采集。
 */
export async function ensureDaqInfrastructure(bootCfg: DaqInfraConfig, projectRoot: string): Promise<DaqInfraStatus> {
  // 启动时的 runtimeConfig 快照 + 运行时覆盖 = 与命令行/aw doctor 同一条有效配置链
  let cfg = applyDaqSettingOverrides(bootCfg)
  const st = state()
  st.cfg = cfg
  st.src = bootCfg
  const s = st.status
  s.lastCheckAt = new Date().toISOString()
  s.lastError = undefined
  s.endpoints = undefined
  s.relocated = undefined
  s.stack = undefined
  s.bringingUp = undefined
  s.objectStoreNote = undefined
  s.fallbackReason = undefined

  // 0) 部署模式判定(env > 运行时覆盖 > config.yml;显式外部 URL = 强制 external,bench/托管不受影响)
  const envExternal = Boolean(process.env.DAQ_TSDB_URL || process.env.DAQ_MQTT_URL)
  const mode = envExternal ? 'external' : oneOf(process.env.AW_DAQ_MODE?.trim() || (cfg.mode ?? 'embedded'), DAQ_MODES)
  if (!mode) throw new Error('daq.mode 无效,应为 embedded、auto 或 external')
  s.mode = mode
  if (mode !== 'embedded') {
    if (!oneOf(process.env.AW_DAQ_STARTINFRASTRUCTURE?.trim() || cfg.startInfrastructure, DAQ_POLICIES)) throw new Error('daq.startInfrastructure 无效,应为 auto、always 或 never')
    cfg = externalEndpoints(cfg)
    st.cfg = cfg
    s.endpoints = endpointsOf(cfg)
  }

  const local = DAQ_DEPENDENCIES.every(d => isLoopbackHost(cfg[d.key]?.host ?? '127.0.0.1'))
  const canPlan = mode !== 'embedded' && !envExternal && !process.env.DAQ_OS_URL && cfg.startInfrastructure !== 'never' && local
  const canFallback = canPlan && mode === 'auto' && cfg.startInfrastructure === 'auto' && !st.externalConnected && isDefaultStack(cfg)
  const pinned = canFallback && hasEmbeddedFallback(dataDirFor())
  const planned = canPlan && !pinned
    ? await planAndBringUp(st, cfg, projectRoot)
    : undefined
  const previousStack = planned && (st.externalConnected || existsSync(planned.planFile))
  if (pinned) {
    s.mode = 'embedded'
    s.fallbackReason = 'previous-fallback'
  }
  else if (canFallback && planned && !planned.managed && !previousStack) {
    s.fallbackReason = planned.composeFile ? 'docker-unavailable' : 'compose-missing'
    // 先持久化选择,再启用采集。下次重启即使 Docker 恢复也不能静默切换数据库。
    writeFileSync(embeddedFallbackPath(ensureDataDir()), JSON.stringify({ reason: s.fallbackReason, at: s.lastCheckAt }), { flag: 'wx' })
    s.mode = 'embedded'
  }
  if (s.mode === 'embedded') {
    s.endpoints = undefined
    // 内置后端:不探测、不拉 Docker、不算降级。SQLite/进程内队列/磁盘对象存储由装配层按
    // status.mode==='embedded' 直接选中(见 plugins/daq.ts applyInfra)。
    s.mqttOnline = true
    s.tsdbOnline = true
    // 内置磁盘对象存储可用 = online。此前为 false 会让面板把“内置后端”误读成对象存储离线,
    // 与 degraded=false 自相矛盾;实际后端类型由 warning/startedBy=embedded 表达。
    s.objectStoreOnline = true
    s.degraded = false
    s.startedBy = 'embedded'
    s.warning = '内置后端:SQLite 时序库 + 进程内队列 + 磁盘对象存储(零外部依赖,数据落 data/daq-timeseries.sqlite)'
    if (pinned) s.warning = `保留上次自动回退的数据,如需切换请显式选择 external。当前使用${s.warning}`
    else if (s.fallbackReason) s.warning = `${planned?.reason},自动使用${s.warning}`
    log.info('[daq-infra]', s.warning)
    return daqInfraStatus()
  }

  let probe: PortsReady
  const unavailable: Partial<Record<DepKey, string | null>> = {}
  // 对象存储镜像没拉下来:如实告诉运维为什么图像帧落在本地磁盘
  if (planned?.managed && planned.objectStoreNote) s.objectStoreNote = planned.objectStoreNote
  if (planned?.managed) {
    st.cfg = applyPlanToConfig(cfg, planned)
    s.stack = planned.stack ?? LEGACY_STACK
    s.endpoints = endpointsOf(st.cfg)
    s.relocated = planned.relocated
    s.startedBy = planned.startedBy
    s.bringingUp = planned.bringUp.ok && planned.bringUp.detached ? true : undefined
    for (const key of ['mqtt', 'timescale', 'objectstore'] as DepKey[]) {
      if (planned.deps[key]?.state === 'unavailable') unavailable[key] = planned.deps[key]?.reason ?? null
    }
    if (planned.identityReason) log.info(`[daq-infra] 容器身份 ${s.stack}:${planned.identityReason}`)
    if (planned.relocated.length) {
      log.info(`[daq-infra] 默认端口被占用,已改用空闲端口:${planned.relocated.map(r => `${r.label} ${r.from}→${r.to}(${r.reason})`).join(';')};规划见 ${planned.planFile}`)
    }
    if (planned.persistError) log.warn(`[daq-infra] 端口规划落盘失败(本次仍按规划连接):${planned.persistError}`)
    if (!planned.bringUp.ok) {
      s.lastError = `docker compose 拉起失败: ${planned.bringUp.error.slice(0, 300)}`
      log.error('[daq-infra]', s.lastError)
      probe = NO_PORTS
    }
    else if (planned.bringUp.detached) {
      probe = await waitPorts(st.cfg, 3000)
    }
    else {
      probe = await waitPorts(st.cfg, planned.needsUp ? 60_000 : 3000, { skipObjectStore: Boolean(planned.objectStoreNote) })
    }
    // 端口通 ≠ 服务可用:平台自己的依赖等到数据库真能查询、对象存储存活接口真有响应,再去装配后端
    // (运维指名的外部服务不在这里等,照旧直连)
    if (planned.bringUp.ok) {
      const probes = readinessProbes ?? { timescale: waitTimescaleReady, minio: waitMinioReady }
      const urls = daqUrls(st.cfg)
      if (probe.tsdb && planned.deps.timescale?.state !== 'external' && urls.tsdbUrl) {
        const t0 = Date.now()
        const ready = await probes.timescale(urls.tsdbUrl)
        probe = { ...probe, tsdb: ready.ready }
        if (ready.reason) s.lastError = `Timescale 未就绪:${ready.reason}`
        else if (Date.now() - t0 >= READY_POLL_MS) log.info(`[daq-infra] 等到 Timescale 可用:${((Date.now() - t0) / 1000).toFixed(1)}s`)
      }
      if (probe.os && planned.deps.objectstore?.state !== 'external' && urls.objectStoreUrl) {
        const t0 = Date.now()
        probe = { ...probe, os: await probes.minio(urls.objectStoreUrl) }
        if (probe.os && Date.now() - t0 >= READY_POLL_MS) log.info(`[daq-infra] 等到对象存储可用:${((Date.now() - t0) / 1000).toFixed(1)}s`)
      }
    }
    // 找不到空闲端口的依赖不连:那个端口上是别人的服务
    if (unavailable.mqtt) probe = { ...probe, mqtt: false }
    if (unavailable.timescale) probe = { ...probe, tsdb: false }
    if (unavailable.objectstore) probe = { ...probe, os: false }
    for (const [key, reason] of Object.entries(unavailable)) {
      if (reason) s.lastError = `${key === 'mqtt' ? 'MQTT' : key === 'timescale' ? 'Timescale' : 'MinIO'}:${reason}`
    }
  }
  else if (planned && (previousStack || cfg.startInfrastructure === 'always')) {
    // 无法确认容器身份时禁止绕过端口规划,避免误连其他进程的数据库。
    s.startedBy = 'none'
    s.lastError = planned.reason
    probe = NO_PORTS
  }
  else {
    // 显式直连不调用 Docker。规划未通过时也绝不再执行未规划的 compose up。
    probe = await waitPorts(cfg, 1200, { skipObjectStore: !cfg.objectstore })
    s.startedBy = probe.mqtt && probe.tsdb ? 'direct' : 'none'
    if (s.startedBy === 'none') s.lastError = planned?.reason
  }

  // 直连的数据库也可能是只接受 TCP 的端口代理,快速校验协议和凭据,避免反复装配阻塞启动。
  if (probe.tsdb && (!planned?.managed || planned.deps.timescale?.state === 'external')) {
    const url = daqUrls(st.cfg).tsdbUrl
    if (url) {
      const result = await (readinessProbes?.timescale ?? waitTimescaleReady)(url, 3000)
      if (!result.ready) {
        probe = { ...probe, tsdb: false }
        s.lastError = `Timescale 未就绪:${result.reason ?? '连接超时'}`
      }
    }
  }
  if (probe.tsdb || probe.mqtt) st.externalConnected = true
  if (s.startedBy === 'direct' && !probe.tsdb) s.startedBy = 'none'
  s.mqttOnline = probe.mqtt
  s.tsdbOnline = probe.tsdb
  s.objectStoreOnline = probe.os

  if (s.bringingUp && !(probe.mqtt && probe.tsdb)) {
    s.degraded = true
    s.warning = '数采依赖容器正在后台拉起(首次启动需下载镜像,可能需要几分钟)…就绪后自动恢复采集'
    log.warn(`[daq-infra] ${s.warning}`)
    return daqInfraStatus()
  }

  s.degraded = !(probe.mqtt && probe.tsdb)

  if (s.degraded) {
    const missing: string[] = []
    if (!probe.mqtt) missing.push(`MQTT ${st.cfg.mqtt.host}:${st.cfg.mqtt.port}`)
    if (!probe.tsdb) missing.push(`Timescale ${st.cfg.timescale.host}:${st.cfg.timescale.port}`)
    s.warning = `数采基础设施不可达:${missing.join('、')}${s.lastError ? `(${s.lastError})` : ''}。已降级:队列→进程内 / 时序库→SQLite 仿真,在线采集已停用;修复后可重连。`
    log.warn(`[daq-infra] 降级运行 — ${s.warning}`)
  }
  else {
    s.warning = probe.os
      ? ''
      : `对象存储(MinIO)不可达:图像帧已降级本地磁盘(data/daq-objects/),采集不中断。${s.objectStoreNote ? `(${s.objectStoreNote};恢复后可点「重连」)` : ''}`
    log.info(`[daq-infra] 真实链路就绪(mqtt=${st.cfg.mqtt.host}:${st.cfg.mqtt.port}, timescale=${st.cfg.timescale.host}:${st.cfg.timescale.port}, objectstore=${probe.os ? `${st.cfg.objectstore?.host}:${st.cfg.objectstore?.port}` : 'disk-degraded'}, 来源=${s.startedBy})`)
  }
  return daqInfraStatus()
}

/** 后台自动重连(降级期间每 30s 重试;恢复后 rebuild + 恢复采集) */
export function scheduleAutoReconnect(reconnect: () => void | Promise<void>): void {
  const st = state()
  if (st.retryTimer) return
  st.retryTimer = setInterval(() => {
    // 重连回调与手动重连共享一次规划和装配,此处不再额外规划或拉起容器。
    if (st.status.degraded) void Promise.resolve().then(reconnect).catch(markDaqInfraFailure)
  }, 30_000)
  st.retryTimer.unref?.()
}
