/**
 * GET /api/health —— 存活探测(公开,无需认证;供运维/脚本探活)。
 * 返回版本 + 进程 uptime + workshop manager 装配概要 + 内存水位(P0-4)。
 * 存活语义:进程可响应即 200;manager 未就绪(启动早期)降级标记 workshop='not_ready',
 * 不抛错——就绪探针可按该字段判断,而探活端点本身不被组件状态拖垮。
 */
import v8 from 'node:v8'
import { createHmac } from 'node:crypto'
import { getRequestHeader, setResponseHeader } from 'h3'
import { useServerConfig } from '../utils/config'
import { defineApiHandler } from '../utils/response'
import { getWorkshopManager } from '../plugins/workshop'
import { daqInfraStatus } from '../services/workshop/daq/infra'
import { readEventLoopLagMs } from '../utils/event-loop-lag'

export default defineApiHandler(async (event) => {
  const challenge = getRequestHeader(event, 'x-aw-desktop-challenge') ?? ''
  const instance = process.env.AW_DESKTOP_INSTANCE ?? ''
  const desktopProof = /^[a-f0-9]{64}$/.test(instance) && /^[a-f0-9]{32}$/.test(challenge)
    ? createHmac('sha256', instance).update(challenge).digest('hex')
    : undefined
  setResponseHeader(event, 'Cache-Control', 'no-store')
  const cfg = useServerConfig()
  let workshop: 'ready' | 'not_ready' = 'ready'
  let summary: { wiredAgents: number, activeChannels: number } | null = null
  try {
    const status = getWorkshopManager().runtimeStatus()
    summary = { wiredAgents: status.wiredAgents.length, activeChannels: status.activeChannels.length }
  }
  catch {
    workshop = 'not_ready'
  }
  // 数采后端健康(模式及在线状态,不含地址/凭据):运行期写入失败会置 degraded 并触发自动重连,
  // 运维探针必须能看到"进程活着但数采在丢样",而不是只看 200 就认为一切正常。
  let daq: Pick<ReturnType<typeof daqInfraStatus>, 'mode' | 'fallbackReason' | 'degraded' | 'mqttOnline' | 'tsdbOnline' | 'objectStoreOnline'> | null
  try {
    const s = daqInfraStatus()
    daq = {
      mode: s.mode, fallbackReason: s.fallbackReason, degraded: s.degraded,
      mqttOnline: s.mqttOnline, tsdbOnline: s.tsdbOnline, objectStoreOnline: s.objectStoreOnline,
    }
  }
  catch { daq = null }
  // P0-4 内存水位(heapUsed 相对 --max-old-space-size;exit 134 = 堆耗尽,与其同源)
  const mu = process.memoryUsage()
  const heapLimit = v8.getHeapStatistics().heap_size_limit
  return {
    status: 'ok',
    app: cfg.app.name,
    version: cfg.app.version,
    mode: import.meta.dev ? 'dev' : 'prod',
    uptimeMs: Math.round(process.uptime() * 1000),
    timestamp: new Date().toISOString(),
    workshop,
    // 事件循环阻塞观测(ms):健康探活若持续 > 0 说明后端被同步任务卡住,监控可据此提前告警
    lagMs: readEventLoopLagMs(),
    ...summary,
    ...(desktopProof ? { desktopProof } : {}),
    daq,
    memory: {
      heapUsedMb: Math.round(mu.heapUsed / 1048576),
      heapLimitMb: Math.round(heapLimit / 1048576),
      rssMb: Math.round(mu.rss / 1048576),
      externalMb: Math.round(mu.external / 1048576),
      heapRatio: heapLimit > 0 ? Number((mu.heapUsed / heapLimit).toFixed(4)) : 0,
    },
  }
})
