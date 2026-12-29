/**
 * GET /api/metrics —— 运维指标端点(R4,production-readiness-plan)。
 *
 * text/plain 简易指标格式(键值行,Prometheus 可用 textfile/自定义采集器接入)。
 * 鉴权:任意有效用户 token(Bearer)——聚合计数与时间戳不含业务数据,
 * 但公网部署下不向匿名暴露运行面信息;采集器配 Token 头即可接入。
 * 只读 globalThis 单例(不主动实例化),服务未装配时输出 0 —— 首次抓取即合法。
 */
import { setResponseHeader } from 'h3'
import { getOps } from '../services/workshop/ops/ops'
import { resolveUser } from './workshop/caller'
import { defineRawApiHandler } from '../utils/response'

interface MetricLine { name: string, help: string, value: number | string }

function fmt(lines: MetricLine[]): string {
  return lines.map(l => `# HELP ${l.name} ${l.help}\n# TYPE ${l.name} gauge\n${l.name} ${l.value}`).join('\n') + '\n'
}

export default defineRawApiHandler(async (event) => {
  resolveUser(event)
  const g = globalThis as typeof globalThis & {
    __daqController?: { controllerState(): Record<string, number | boolean>, running?: boolean }
    __daqQueue?: { lost?: number }
    __daqQueueBackend?: string
    __toolApprovals?: { listPending(agentId?: string): unknown[] }
    __wsDbFlushFails?: number
    __awEngineActivateFailures?: number
    __awBackupLastAt?: string
  }

  const lines: MetricLine[] = []

  // ---- DAQ 数据链路(未运行/未装配时 controllerState 仍可读,计数为 0) ----
  const ctrl = g.__daqController
  if (ctrl) {
    const s = ctrl.controllerState()
    const num = (v: unknown): number => (typeof v === 'number' ? v : 0)
    lines.push(
      { name: 'awshop_daq_running', help: 'DAQ controller running(1=运行中)', value: s.running ? 1 : 0 },
      { name: 'awshop_daq_nodes_total', help: 'DAQ nodes registered', value: num(s.nodesTotal) },
      { name: 'awshop_daq_nodes_online', help: 'DAQ nodes with live readings on active lines', value: num(s.nodesOnline) },
      { name: 'awshop_daq_produced_total', help: 'Samples produced by runtimes', value: num(s.produced) },
      { name: 'awshop_daq_consumed_total', help: 'Samples consumed from queue', value: num(s.consumed) },
      { name: 'awshop_daq_dropped_total', help: 'Samples lost in transport or rejected on receipt', value: num(s.dropped) },
      { name: 'awshop_daq_samples_stored_total', help: 'Samples persisted to tsdb', value: num(s.samplesStored) },
      { name: 'awshop_daq_tsdb_dropped_total', help: 'Samples dropped by tsdb writer', value: num(s.tsdbDropped) },
      { name: 'awshop_daq_alarms_raised_total', help: 'Alarms raised(edge-trigger, idempotent)', value: num(s.alarmsRaised) },
    )
  }
  else {
    lines.push(
      { name: 'awshop_daq_running', help: 'DAQ controller running(1=运行中)', value: 0 },
      { name: 'awshop_daq_produced_total', help: 'Samples produced by runtimes', value: 0 },
      { name: 'awshop_daq_samples_stored_total', help: 'Samples persisted to tsdb', value: 0 },
      { name: 'awshop_daq_alarms_raised_total', help: 'Alarms raised(edge-trigger, idempotent)', value: 0 },
    )
  }
  lines.push(
    { name: 'awshop_daq_queue_lost_total', help: 'Frames lost at queue adapter(mqtt断连/inproc拥塞)', value: g.__daqQueue?.lost ?? 0 },
    { name: 'awshop_daq_queue_backend_info', help: 'Queue backend(inproc=0 / mqtt=1)', value: (g.__daqQueueBackend ?? 'inproc') === 'mqtt' ? 1 : 0 },
  )

  // ---- WS 实时通道(落库失败静默重试,只能靠计数观测) ----
  lines.push({ name: 'awshop_ws_db_flush_fails_total', help: 'Channel event batch DB-insert failures', value: g.__wsDbFlushFails ?? 0 })

  // ---- P0-4 进程内存水位(exit 134 = 堆耗尽,heapUsed 与其同源;limit 来自 --max-old-space-size) ----
  {
    const { getHeapStatistics } = await import('node:v8')
    const mu = process.memoryUsage()
    lines.push(
      { name: 'awshop_process_heap_used_bytes', help: 'Process V8 heap used bytes', value: mu.heapUsed },
      { name: 'awshop_process_heap_limit_bytes', help: 'Process V8 heap limit bytes(--max-old-space-size)', value: getHeapStatistics().heap_size_limit },
      { name: 'awshop_process_rss_bytes', help: 'Process resident set size bytes', value: mu.rss },
    )
  }

  // ---- HITL:工具审批 + 高危操作复核待办 ----
  const toolPending = g.__toolApprovals?.listPending().length ?? 0
  const opsPending = getOps()?.approvalRequests.listPending().length ?? 0
  lines.push(
    { name: 'awshop_tool_approvals_pending', help: 'Pending agent tool approvals(HITL)', value: toolPending },
    { name: 'awshop_operation_approvals_pending', help: 'Pending dangerous-operation approval requests(maker-checker)', value: opsPending },
  )

  // ---- 引擎装配(P1 生产审计:6/14 引擎构造崩溃曾潜伏 8 天,崩了没有任何信号) ----
  lines.push({ name: 'awshop_engine_activate_failures_total', help: 'Channel/engine activate failures or timeouts(since process start)', value: g.__awEngineActivateFailures ?? 0 })

  // ---- 备份(S6):Prometheus 需要数值 epoch 秒(ISO 字符串不是合法样本值) ----
  const backupAtMs = g.__awBackupLastAt ? Date.parse(g.__awBackupLastAt) : NaN
  lines.push({
    name: 'awshop_backup_last_success_timestamp',
    help: 'Last successful backup unix timestamp seconds(0=从未)',
    value: Number.isFinite(backupAtMs) ? Math.floor(backupAtMs / 1000) : 0,
  })

  setResponseHeader(event, 'content-type', 'text/plain; charset=utf-8')
  return fmt(lines)
})
