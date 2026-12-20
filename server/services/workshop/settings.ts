/**
 * 运行语义设置读取(服务端唯一入口;配置驱动 first)。
 *
 * 与构建期 loadConfig(app/config)解耦:server 树内引用树外模块会触发 nitro dev
 * 的外部化缺陷(相对路径溢出盘符根),故本模块走 @/shared 别名 + 描述符体系。
 *
 * 值的解析链(shared/config/schema.json 描述符为单一事实来源):
 *   描述符默认 < config.yml < <configRoot>/runtime-settings.json < 环境变量(AW_<键> / 历史别名)
 * 键=描述符 key(config.yml 中同形;zod 于构建期校验,运行时以描述符默认兜底)。
 * 结果进程内缓存 3s(键均为 restart 级;热改配置重启生效,无需更低延迟)。
 */
import { join } from 'node:path'
import {
  loadEffective,
} from '@/shared/config/engine.mjs'
import { resolveRunMode } from '@/shared/config/home.mjs'

let cache: { at: number, effective: Record<string, unknown> } | null = null
const TTL_MS = 3000

function effective(): Record<string, unknown> {
  // 首选:SystemConfigService 内存权威(设置页/CLI/文件监听三路写入的同一份即时状态,
  // 热重载零延迟)。未装配(restart 键生效前的极早期/单测)回落文件链 + 3s TTL 缓存。
  try {
    const svc = (globalThis as { __systemConfig?: { ready?: boolean, snapshot?: () => { effective: Record<string, unknown> } } }).__systemConfig
    if (svc?.ready && svc.snapshot) {
      const snap = svc.snapshot()
      if (Object.keys(snap.effective).length > 0) return snap.effective
    }
  }
  catch { /* 服务不可用 → 文件链 */ }
  if (cache && Date.now() - cache.at < TTL_MS) return cache.effective
  const runMode = resolveRunMode({
    cwd: process.cwd(),
    packageRoot: process.env.AW_PACKAGE_ROOT ?? process.cwd(),
    env: process.env,
  })
  const eff = loadEffective({
    configPath: runMode.configPath,
    settingsPath: runMode.settingsPath ?? join(runMode.configRoot, 'runtime-settings.json'),
    env: process.env,
  })
  cache = { at: Date.now(), effective: eff.effective }
  return eff.effective
}

/** 主动失效进程内缓存:settings 写路径(PATCH/CLI/文件监听)变更后调用,使 live 键即时可见 */
export function invalidateRuntimeSettingsCache(): void {
  cache = null
}

/** 按描述符键读单值(键必已注册 schema.json;缺键 = 描述符默认) */
export function settingOf(key: string): unknown {
  return effective()[key]
}

/** 聚合组(前缀匹配;dotted 键 → 平铺键名,如 memory.primer_tokens → { primer_tokens })
 *  G 是调用方声明的**设置组对象类型**(如 MemorySettings):本函数只负责按前缀聚合,
 *  不校验形状,故约束为 object 而非 string —— 原约束 'string' 与全部调用点都不相容。 */
function section<G extends object>(group: string): G {
  const out: Record<string, unknown> = {}
  const prefix = `${group}.`
  for (const [k, v] of Object.entries(effective())) {
    if (k.startsWith(prefix)) out[k.slice(prefix.length)] = v
  }
  return out as G
}

// ---------- 类型化组(形状与 app/config zod、schema.json 描述符三处一致) ----------

export interface MemorySettings {
  primer_tokens: number
  inject_total: number
  maintenance_ms: number
  expire_days: number
  expire_session_days: number
  cap: number
  reflect_trigger: number
  embed_base_url: string
  embed_model: string
  embed_api_key: string
  /** 本地向量模型 id（记忆中心下载并启用；空=不启用本地推理） */
  embed_local_model: string
}
export interface OmpSettings {
  compact_enabled: boolean
  compact_threshold: number
  compact_min_interval_ms: number
  compact_wait_ms: number
}
export interface HarnessSettings {
  opencode_command: string
  codex_command: string
  dsh_command: string
  gemini_command: string
  qwen_command: string
  copilot_command: string
  cursor_command: string
  crush_command: string
  goose_command: string
  pi_command: string
  hermes_command: string
  hitl_timeout_ms: number
}
export interface DcwSettings {
  rollback_cooldown_ms: number
  rollback_min_window_ms: number
  rollback_baseline_ms: number
  rollback_stale_ms: number
}
export interface WorkshopSettings {
  idle_sweep_ms: number
  idle_grace_ms: number
  /** 运行中任务的停滞判定窗口(ms):先催办一次,再过同样时长按有无产出收口 */
  stall_ms: number
  /** supervise 观察阈值(ms):只记录 watchdog 信号,不 abort / 不取消 / 不重启 Harness */
  supervise_watchdog_ms: number
  /** supervise 最终安全边界(ms):超过才 abort 当前监督回合 */
  supervise_hard_timeout_ms: number
  max_descendants_per_root: number
  max_active_descendants_per_root: number
  max_canceled_descendants_per_root: number
  max_task_depth: number
  root_timeout_ms: number
  max_lead_created_workers: number
  /** §11 回滚开关:根任务 FIFO 队列 */
  root_queue_enabled: boolean
  /** §11 回滚开关:watchdog 只观察(关闭 = 回退为 watchdog 即中止回合) */
  supervise_watchdog_only: boolean
  /** §11 回滚开关:Harness 连续性(任务未空闲前不卸载进程/会话) */
  harness_continuity_enabled: boolean
  /** §11 回滚开关:Channel 过程记忆摘要写入 */
  channel_memory_digest_enabled: boolean
  /** WP4：项目并发派发上限（同项目在飞任务实例数；缺省 4） */
  dispatch_per_project: number
  /** WP4：单 tick 派发上限（缺省 2） */
  dispatch_per_tick: number
  /** WP8：Harness 回合静默看门狗（ms；缺省 600s，per-agent promptTimeoutMs 可覆盖） */
  harness_stall_timeout_ms: number
  /** 每频道活动会话上限（每会话克隆全部基础成员并各起 runtime/进程；0=不限，缺省 8） */
  max_active_sessions_per_channel: number
}
export interface BackupSettings {
  disabled: boolean
  interval_hours: number
  keep: number
}
export interface RetentionSettings {
  disabled: boolean
  events_days: number
  messages_days: number
  audit_days: number
  approval_days: number
  analysis_days: number
  /** Optimizer 运行/候选/建议/收益台账保留天数 */
  optimizer_days: number
  /** Process Model 资格/试验台账保留天数 */
  process_model_days: number
}
export interface LogSettings {
  level: 'debug' | 'info' | 'warn' | 'error'
}
export interface OptimizerSolverSettings {
  poolSize: number
  requestTimeoutMs: number
  threads: number
}
export interface DaqRuntimeSettings {
  mqtt: {
    host: string
    port: number
    username: string
    password: string
    secure: boolean
    caFile: string
    qos: number
    rejectUnauthorized: boolean
  }
  /** 采样节拍(节点 intervalMs 未显式指定时的默认值与可配置下限;live 可调) */
  sampling: {
    defaultIntervalMs: number
    minIntervalMs: number
  }
  /** WS 实时下发节拍(节点 publishIntervalMs 未显式指定时的默认值与下限;
   *  与采样间隔解耦 —— 采集可以很快而前端仅按此节拍刷新) */
  publish: {
    defaultIntervalMs: number
    minIntervalMs: number
  }
  /** 时序查询节拍(bucketMs 缺省值与下限;samples/产线查询/Agent daq_query 共用) */
  query: {
    defaultBucketMs: number
    minBucketMs: number
    /** 前端趋势图自动重新拉取(查询+重绘)间隔默认值 */
    displayIntervalMs: number
    /** 前端趋势图刷新间隔下限(前端钳制用) */
    minDisplayIntervalMs: number
  }
  tsRetentionH: number
  frameRetentionH: number
  /** 时序库连接与超时(生产调优) */
  timescale: {
    poolMax: number
    statementTimeoutMs: number
  }
  /** 分层保留的聚合策略(1m/1h;历史查询跨保留期时自动使用) */
  rollup: {
    enabled: boolean
    /** 调度间隔 */
    intervalMs: number
    /** 只聚合 now-lag 之前的闭合窗口 */
    lagMs: number
    /** 单窗口跨度(按 bucket 对齐) */
    windowMs: number
    /** 单轮最多窗口数 */
    maxWindowsPerRun: number
    /** 1 分钟聚合保留小时数 */
    minuteRetentionH: number
    /** 1 小时聚合保留小时数(0 = 永久) */
    hourRetentionH: number
  }
  alarmWebhookUrl: string
  alarmEscalateMinutes: number
}

export const memorySettings = (): MemorySettings => section<MemorySettings>('memory')
export const ompSettings = (): OmpSettings => section<OmpSettings>('omp')
export const harnessSettings = (): HarnessSettings => {
  const s = section<HarnessSettings>('harness')
  // 无人应答的权限审批必须有界：0/非法值一律回落缺省 5min（禁止无限等待把回合挂死）。
  const raw = Number(s.hitl_timeout_ms)
  const hitlTimeout = Number.isFinite(raw) && raw > 0 ? Math.min(Math.max(Math.round(raw), 1000), 3_600_000) : 300_000
  return { ...s, hitl_timeout_ms: hitlTimeout }
}
export const dcwSettings = (): DcwSettings => section<DcwSettings>('dcw')
export const workshopSettings = (): WorkshopSettings => section<WorkshopSettings>('workshop')

/**
 * §11 回滚开关读取(缺键 = 描述符默认 = 开启)。
 * 三个开关都只关闭「新行为」,不关闭数据库 source 唯一索引与任务终态设防 ——
 * 那两条是正确性底线,任何配置都不得绕过。
 */
function workshopFlag(key: keyof WorkshopSettings, dflt: boolean): boolean {
  const v = workshopSettings()[key]
  return typeof v === 'boolean' ? v : dflt
}
export const rootQueueEnabled = (): boolean => workshopFlag('root_queue_enabled', true)
export const superviseWatchdogOnly = (): boolean => workshopFlag('supervise_watchdog_only', true)
export const harnessContinuityEnabled = (): boolean => workshopFlag('harness_continuity_enabled', true)
export const channelMemoryDigestEnabled = (): boolean => workshopFlag('channel_memory_digest_enabled', true)
export const backupSettings = (): BackupSettings => section<BackupSettings>('backup')
export const retentionSettings = (): RetentionSettings => section<RetentionSettings>('retention')
export const optimizerSolverSettings = (): OptimizerSolverSettings => {
  const s = section<Record<string, unknown>>('optimizer')
  const num = (key: string, dflt: number): number => {
    const value = Number(s[`solver.${key}`] ?? dflt)
    return Number.isFinite(value) ? value : dflt
  }
  return {
    poolSize: Math.max(1, Math.min(num('poolSize', 1), 4)),
    requestTimeoutMs: Math.max(1000, num('requestTimeoutMs', 30_000)),
    threads: Math.max(1, Math.min(num('threads', 1), 16)),
  }
}
/** 互校逐 CV 无量纲一致性容差(数值精度级;上限 1e-3 防止把门放宽到失效) */
export const optimizerCrosscheckTol = (): number => {
  const s = section<Record<string, unknown>>('optimizer')
  const value = Number(s['crosscheck.tol'] ?? 1e-6)
  return Number.isFinite(value) ? Math.max(1e-10, Math.min(value, 1e-3)) : 1e-6
}
/** 工件 UQ 校准保鲜天数;超期建议降级 unverified */
export const amlUqFreshDays = (): number => {
  const s = section<Record<string, unknown>>('aml')
  const value = Number(s['uq.freshDays'] ?? 7)
  return Number.isFinite(value) ? Math.max(1, Math.min(value, 365)) : 7
}
export const logSettings = (): LogSettings => section<LogSettings>('log')
export function daqRuntimeSettings(): DaqRuntimeSettings {
  const e = effective()
  const get = (k: string, dflt: unknown): unknown => (e[`daq.${k}`] === undefined ? dflt : e[`daq.${k}`])
  return {
    mqtt: {
      host: String(get('mqtt.host', '127.0.0.1')),
      port: Number(get('mqtt.port', 1883)),
      username: String(get('mqtt.username', '')),
      password: String(get('mqtt.password', '')),
      secure: Boolean(get('mqtt.secure', false)),
      caFile: String(get('mqtt.caFile', '')),
      qos: Number(get('mqtt.qos', 0)),
      rejectUnauthorized: Boolean(get('mqtt.rejectUnauthorized', true)),
    },
    tsRetentionH: Number(get('tsRetentionH', 720)),
    frameRetentionH: Number(get('frameRetentionH', 720)),
    timescale: {
      poolMax: Number(get('timescale.poolMax', 8)),
      statementTimeoutMs: Number(get('timescale.statementTimeoutMs', 30_000)),
    },
    rollup: {
      enabled: Boolean(get('rollup.enabled', true)),
      intervalMs: Number(get('rollup.intervalMs', 600_000)),
      lagMs: Number(get('rollup.lagMs', 300_000)),
      windowMs: Number(get('rollup.windowMs', 3_600_000)),
      maxWindowsPerRun: Number(get('rollup.maxWindowsPerRun', 24)),
      minuteRetentionH: Number(get('rollup.minuteRetentionH', 8760)),
      hourRetentionH: Number(get('rollup.hourRetentionH', 0)),
    },
    alarmWebhookUrl: String(get('alarmWebhookUrl', '')),
    alarmEscalateMinutes: Number(get('alarmEscalateMinutes', 15)),
    sampling: {
      defaultIntervalMs: Number(get('sampling.defaultIntervalMs', 5000)),
      minIntervalMs: Number(get('sampling.minIntervalMs', 1000)),
    },
    publish: {
      defaultIntervalMs: Number(get('publish.defaultIntervalMs', 1000)),
      minIntervalMs: Number(get('publish.minIntervalMs', 0)),
    },
    query: {
      defaultBucketMs: Number(get('query.defaultBucketMs', 15000)),
      minBucketMs: Number(get('query.minBucketMs', 1000)),
      displayIntervalMs: Number(get('query.displayIntervalMs', 5000)),
      minDisplayIntervalMs: Number(get('query.minDisplayIntervalMs', 500)),
    },
  }
}
function positiveTimeoutMs(raw: unknown, fallback: number, max: number): number {
  const n = Number(raw)
  if (!Number.isFinite(n) || n <= 0) return fallback
  return Math.min(Math.max(Math.round(n), 1), max)
}

export function securityHitlTimeoutMs(): number {
  return positiveTimeoutMs(effective()['security.hitl_timeout_ms'], 180_000, 86_400_000)
}

/**
 * hold 模式的最长等待时限：审批仍后台挂起等待人工，但长时间无人处理必须自动取消
 * （默认 24h），避免 hold 把工具调用/回合永久挂死。
 */
export function securityHitlHoldMaxMs(): number {
  return positiveTimeoutMs(effective()['security.hitl_hold_max_ms'], 86_400_000, 2_592_000_000)
}

/**
 * HITL 超时语义(2026-10-08 生产化):security.hitl_timeout_mode
 *  - 'reject'(缺省):超时按拒绝收敛(fail-closed,原行为);
 *  - 'hold':手动模式生产语义 —— 周期催办并等待人工裁决，但受 security.hitl_hold_max_ms
 *    上限约束，超过最长等待时限仍自动取消并通知（回合终止/解绑照旧收敛拒绝，不会悬挂）。
 */
export function securityHitlTimeoutMode(): 'reject' | 'hold' {
  const v = String(effective()['security.hitl_timeout_mode'] ?? 'reject').trim().toLowerCase()
  return v === 'hold' ? 'hold' : 'reject'
}

/** 整包方案审批超时窗(security.recipe_dispatch_timeout_ms,默认 30min;超时按拒绝收敛;独立于单参数 HITL 超时) */
export function securityRecipeDispatchTimeoutMs(): number {
  return positiveTimeoutMs(effective()['security.recipe_dispatch_timeout_ms'], 1_800_000, 86_400_000)
}

export interface AmlSettings {
  python: { pythonBin: string, uvBin: string, indexUrl: string }
  job: { timeoutMs: number, maxConcurrent: number, diskQuotaMb: number, stallMs: number, logTailLines: number }
  dataset: { maxRows: number, retentionDays: number, allowCrossRecipe: boolean }
  model: { retiredKeepDays: number }
  gates: { nrmse: number, rolloutNrmse: number, valTestGap: number, minRows: number, minRuns: number, minControlLevels: number, maxCollinearity: number }
}
/** AML 自动建模平台运行语义(live 键热生效;logTailLines 非描述符键,固定缺省) */
export function amlSettings(): AmlSettings {
  const e = effective()
  const get = (k: string, dflt: unknown): unknown => (e[`aml.${k}`] === undefined ? dflt : e[`aml.${k}`])
  return {
    python: {
      pythonBin: String(get('python.pythonBin', '')),
      uvBin: String(get('python.uvBin', '')),
      indexUrl: String(get('python.indexUrl', '')),
    },
    job: {
      timeoutMs: Number(get('job.timeoutMs', 1_800_000)),
      maxConcurrent: Number(get('job.maxConcurrent', 2)),
      diskQuotaMb: Number(get('job.diskQuotaMb', 2048)),
      stallMs: Number(get('job.stallMs', 600_000)),
      logTailLines: 500,
    },
    dataset: {
      maxRows: Number(get('dataset.maxRows', 200_000)),
      retentionDays: Number(get('dataset.retentionDays', 30)),
      allowCrossRecipe: Boolean(get('dataset.allowCrossRecipe', false)),
    },
    model: { retiredKeepDays: Number(get('model.retiredKeepDays', 90)) },
    gates: {
      nrmse: Number(get('gates.nrmse', 0.10)),
      rolloutNrmse: Number(get('gates.rolloutNrmse', 0.25)),
      valTestGap: Number(get('gates.valTestGap', 0.20)),
      minRows: Number(get('gates.minRows', 500)),
      minRuns: Number(get('gates.minRuns', 3)),
      // P3/G6 动作覆盖门:控制量至少 3 个水平(可区分线性/二次),与时间序号 |r| ≤ 0.9
      minControlLevels: Number(get('gates.minControlLevels', 3)),
      maxCollinearity: Number(get('gates.maxCollinearity', 0.9)),
    },
  }
}
