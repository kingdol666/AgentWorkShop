/**
 * DaqQueuePort 工厂 —— 配置驱动(DAQ_MQTT_URL 由 infra 提供),缺省进程内 mock 队列。
 * 单例 globalThis;rebuildDaqQueue() 支持重连时切回真实 MQTT。
 */
import { createLogger } from '../../logger'
import { markMqttConnection } from '../infra'
import { InProcQueueAdapter } from './inproc.adapter'
import { MqttQueueAdapter } from './mqtt.adapter'
import type { DaqQueuePort } from './queue-port'

const log = createLogger('daq.queue')

const g = globalThis as typeof globalThis & { __daqQueue?: DaqQueuePort }

export async function getDaqQueue(): Promise<DaqQueuePort> {
  if (!g.__daqQueue) {
    g.__daqQueue = new InProcQueueAdapter()
    await g.__daqQueue.init()
    log.info('[daq-queue] 进程内 mock 队列就绪(启动插件将按 infra 状态装配 MQTT)')
  }
  return g.__daqQueue
}

/** 先安装已就绪的新队列再关闭旧队列,保留本次会话累计丢弃数及未能补发的离线帧。 */
async function installQueue(next: InProcQueueAdapter | MqttQueueAdapter): Promise<void> {
  await next.init()
  const old = g.__daqQueue
  g.__daqQueue = next
  await old?.close?.()
  if (next.backend === 'inproc') next.dropped += old?.lost ?? 0
  else next.lostCount += old?.lost ?? 0
}

/** 重连/初始装配:按 infra 判定结果(重新)构建 MQTT 或进程内队列 */
export async function rebuildDaqQueue(online: boolean, url?: string | null, opts: { embedded?: boolean } = {}): Promise<DaqQueuePort> {
  if (!online || !url) {
    // Reuse an in-process adapter without closing it. close() clears consumers and
    // stops its pump; getDaqQueue() will not initialize an existing instance again.
    if (g.__daqQueue?.backend === 'inproc') {
      await g.__daqQueue.init()
      return g.__daqQueue
    }
    // When falling back from MQTT, install a fresh adapter; the controller reattaches
    // its consumer after this replacement.
    const queue = new InProcQueueAdapter()
    await installQueue(queue)
    if (opts.embedded) log.info('[daq-queue] 内置进程内队列就绪(embedded)')
    else log.warn('[daq-queue] 降级进程内队列')
    return queue
  }
  try {
    const adapter = new MqttQueueAdapter(url, (online) => {
      if (g.__daqQueue === adapter) markMqttConnection(online)
    })
    await installQueue(adapter)
    markMqttConnection(true)
    log.info('[daq-queue] MQTT 队列就绪')
    return adapter
  }
  catch (err) {
    log.error('[daq-queue] MQTT 初始化失败,回退进程内队列:', err instanceof Error ? err.message : err)
    await installQueue(new InProcQueueAdapter())
    throw err
  }
}
