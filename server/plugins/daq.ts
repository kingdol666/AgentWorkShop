/**
 * DAQ 启动插件 —— 数采基础设施编排入口(config.yml daq → runtimeConfig)。
 *
 * 启动时:探测配置地址(MQTT/Timescale)→ 不通且策略允许则 docker compose 自动拉起
 * → 依判定结果装配真实/降级后端 → 降级则停采并警告;后台 30s 自动重连,
 * 恢复后重建真实后端 + 重挂消费者 + 恢复采集。
 *
 * 2026-10-28(S10):启动屏障 —— 后端装配完成前不 resolve `__daqInfraReady`,
 * workshop 插件的 resumeAll 必须等待它,避免采样先落到占位 SQLite/进程内队列;
 * 后端初始化失败时显式置 degraded 并停采(不再"端口通=健康")。
 */
import { useRuntimeConfig } from '#imports'
import { daqInfraConfig, daqInfraSourceConfig, daqInfraStatus, daqUrls, ensureDaqInfrastructure, markDaqInfraFailure, markObjectStoreFallback, scheduleAutoReconnect, type DaqInfraConfig } from '../services/workshop/daq/infra'
import { rebuildTsdb, tsdbRunRollup, tsdbSweepAll } from '../services/workshop/daq/storage'
import { getObjectStore, rebuildObjectStore } from '../services/workshop/daq/objectstore'
import { startDaqObjectGc } from '../services/workshop/daq/objectstore/gc'
import { getDaqQueue, rebuildDaqQueue } from '../services/workshop/daq/bus'
import { getDaqController } from '../services/workshop/daq/daq-controller'
import { daqRuntimeSettings } from '../services/workshop/settings'

interface DaqBootState {
  __daqInfraReady?: Promise<void>
  __daqInfraStatus?: () => ReturnType<typeof daqInfraStatus>
}

/**
 * 按最新 infra 状态装配后端 + 控制器(启动/重连共用)。
 * @param bootCfg 仅启动插件首次调用时传入;之后的重连从 daqInfraSourceConfig() 取原始配置
 */
async function applyInfra(bootCfg?: DaqInfraConfig): Promise<void> {
  let backend: 'tsdbOnline' | 'objectStoreOnline' | 'mqttOnline' | undefined
  try {
    const status = await ensureDaqInfrastructure(bootCfg ?? daqInfraSourceConfig(), process.cwd())
    const embedded = status.mode === 'embedded'
    // 内置不触发凭据生成。外置故障时先停采,避免换装期间把采样写入占位库。
    const urls = embedded ? undefined : daqUrls(daqInfraConfig())
    const ctrl = getDaqController()
    if (!bootCfg || status.degraded) {
      ;(await getDaqQueue()).drain?.()
      ctrl.stopAll()
      await ctrl.flushBeforeBackendSwap()
    }
    backend = 'tsdbOnline'
    await rebuildTsdb(!embedded && status.tsdbOnline, urls?.tsdbUrl, { embedded })
    backend = 'objectStoreOnline'
    await rebuildObjectStore(!embedded && status.objectStoreOnline, urls?.objectStoreUrl, { embedded })
    if (!embedded && status.objectStoreOnline && getObjectStore().backend !== 'minio') markObjectStoreFallback()
    backend = 'mqttOnline'
    await rebuildDaqQueue(!embedded && status.mqttOnline, urls?.mqttUrl, { embedded })
    await ctrl.reattachQueue()
    backend = undefined
    if (!daqInfraStatus().degraded) ctrl.startAll()
  }
  catch (err) {
    // 端口可达 ≠ 后端可用(密码错/库缺失/扩展未装)。装配失败显式降级并停采。
    markDaqInfraFailure(err, backend)
    try {
      getDaqController().stopAll()
    }
    catch { /* 控制器未就绪 */ }
  }
}

// defineNitroPlugin 为恒等包装:default 直接导出 async 函数(与 workshop.ts 同风格)。
// useRuntimeConfig 静态取自 #imports(与 utils/config.ts 同源模式)。
export default async function daqPlugin() {
  const raw = useRuntimeConfig().daq as DaqInfraConfig
  const cfg: DaqInfraConfig = {
    // 部署模式:env > config.yml daq.mode > embedded;
    // aw config set / 设置页的运行时覆盖在 ensureDaqInfrastructure 里叠加(此处取的是启动时的快照)
    mode: raw?.mode ?? 'embedded',
    startInfrastructure: raw?.startInfrastructure ?? 'auto',
    mqtt: {
      host: raw?.mqtt?.host ?? '127.0.0.1',
      port: Number(raw?.mqtt?.port ?? 1883),
      // S1:生产 broker 鉴权/TLS 可选项(缺省 = dev 零配置 no-auth,行为不变)
      username: raw?.mqtt?.username || undefined,
      password: raw?.mqtt?.password || undefined,
      secure: raw?.mqtt?.secure === true,
      caFile: raw?.mqtt?.caFile || undefined,
    },
    timescale: {
      host: raw?.timescale?.host ?? '127.0.0.1',
      port: Number(raw?.timescale?.port ?? 5432),
      user: raw?.timescale?.user ?? 'postgres',
      password: raw?.timescale?.password ?? '',
      database: raw?.timescale?.database ?? 'awshop',
    },
    objectstore: raw?.objectstore
      ? {
          host: raw.objectstore.host ?? '127.0.0.1',
          port: raw.objectstore.port ?? 9000,
          accessKey: raw.objectstore.accessKey ?? '',
          secretKey: raw.objectstore.secretKey ?? '',
          bucket: raw.objectstore.bucket ?? 'daq',
        }
      : undefined,
  }
  // 启动屏障:先挂 promise,再执行装配;失败也 resolve(状态里 degraded=true),由消费方决定是否停采
  const g = globalThis as unknown as DaqBootState
  let resolveReady!: () => void
  g.__daqInfraReady = new Promise<void>((resolve) => {
    resolveReady = resolve
  })
  g.__daqInfraStatus = daqInfraStatus
  try {
    await applyInfra(cfg)
  }
  finally {
    resolveReady()
  }
  // 自动与手动重连共享正在执行的装配,防止同一组端口和连接池被并发替换。
  let pending: Promise<void> | undefined
  const reconnect = () => pending ??= applyInfra().finally(() => {
    pending = undefined
  })
  scheduleAutoReconnect(reconnect)
  // 分层保留:增量聚合调度(1m/1h;只处理已闭合窗口)。与采集解耦 —— 失败只告警,
  // 不阻断数采;积压会在下一轮继续追平(水位落库)。
  startRollupScheduler()
  // P0-2 对象存储 GC:帧行出清后像素文件孤儿回收(90s 首轮 + 24h 周期;disk 后端)
  startDaqObjectGc()
  // 重连端点复用同一装配函数
  ;(globalThis as unknown as { __daqApplyInfra?: () => Promise<void> }).__daqApplyInfra = reconnect
}

/** 增量聚合 + 保留期清理调度(幂等:全局各挂一个定时器;配置变更需重启生效) */
function startRollupScheduler(): void {
  const g = globalThis as { __daqRollupTimer?: NodeJS.Timeout, __daqSweepTimer?: NodeJS.Timeout }
  if (g.__daqSweepTimer) return
  let s: ReturnType<typeof daqRuntimeSettings>
  try {
    s = daqRuntimeSettings()
  }
  catch {
    return
  }
  const tick = (): void => {
    void tsdbRunRollup()
      .then((r) => {
        if (r && (r.minuteRows > 0 || r.hourRows > 0)) {
          console.info(`[daq-rollup] 聚合完成:1m=${r.minuteRows} 行,1h=${r.hourRows} 行,产线 ${r.lines}`)
        }
      })
      .catch(err => console.warn('[daq-rollup] 聚合失败(下轮重试):', err instanceof Error ? err.message : err))
  }
  // 保留期清理与聚合分离:聚合 10min 一轮,清理 30min 一轮(逐线删除/聚合裁剪)
  const sweep = (): void => {
    void tsdbSweepAll().catch(err => console.warn('[daq-retention] 清理失败(下轮重试):', err instanceof Error ? err.message : err))
  }
  setTimeout(sweep, 60_000).unref?.()
  const sweepTimer = setInterval(sweep, 30 * 60_000)
  sweepTimer.unref?.()
  g.__daqSweepTimer = sweepTimer
  if (!s.rollup.enabled) return
  setTimeout(tick, 15_000).unref?.()
  const timer = setInterval(tick, Math.max(60_000, Number(s.rollup.intervalMs)))
  timer.unref?.()
  g.__daqRollupTimer = timer
}
