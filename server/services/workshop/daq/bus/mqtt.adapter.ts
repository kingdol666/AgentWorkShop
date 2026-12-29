/**
 * MqttQueueAdapter —— 标准 MQTT broker 实现(DAQ_MQTT_URL=mqtt://host:1883)。
 *
 * - 生产者:publish 到 per-node 主题 aw/daq/<nodeId>/sample(QoS0,工业采集常用
 *   至多一次;QoS 需求可通过 DAQ_MQTT_QOS 提到 1);
 * - 消费者:通配订阅 aw/daq/+/sample,JSON 解析回 envelope;
 * - 重连由 mqtt.js 客户端内建;发布在断连期间的样本按丢弃计数(仪表可见)。
 */
import { createLogger } from '../../logger'
import { createRequire } from 'node:module'
import type { MqttClient } from 'mqtt'
import { daqRuntimeSettings } from '../../settings'

import type { DaqConsumer, DaqQueuePort, DaqSampleEnvelope } from './queue-port'

const log = createLogger('daq.mqtt')

/** createRequire 加载:nitro Windows 下动态 import external 会产生 'd:' scheme 错误 */
const requireMqtt = createRequire(import.meta.url)

const TOPIC_ROOT = 'aw/daq'
const TOPIC_SAMPLE = (nodeId: string) => `${TOPIC_ROOT}/${nodeId}/sample`
const TOPIC_WILDCARD = `${TOPIC_ROOT}/+/sample`

/** 断连离线缓冲上限(满丢最旧;补发帧按消费侧乱序防御自然去重) */
const OFFLINE_CAP = 2000

/** MQTT QoS 协议取值(0/1/2;shared/config/schema.json 的 daq.mqtt.qos 声明 min 0 / max 2)。
 *  settings 面(settings.ts)把该配置读成 number,这里按协议收窄 —— 运行时原值透传,不做钳制/兜底。 */
type MqttQos = 0 | 1 | 2

export class MqttQueueAdapter implements DaqQueuePort {
  readonly backend = 'mqtt' as const
  private client: MqttClient | null = null
  private subscribed = false
  private consumers = new Set<DaqConsumer>()
  published = 0
  received = 0
  /** topic 与 payload.nodeId 不一致而丢弃的帧数(S13 身份校验) */
  identityMismatch = 0
  /** 断连窗口未发布计数(仪表可见的队列层丢弃) */
  lostCount = 0
  /** 断连离线缓冲(重连后按原序补发;带上限防内存无限涨) */
  private offline: DaqSampleEnvelope[] = []

  constructor(private readonly url: string, private readonly onConnection?: (online: boolean) => void) {}

  get lost(): number {
    return this.lostCount
  }

  async init(): Promise<void> {
    if (this.client) return
    // mqtt 包动态导入:未安装时不影响其余链路(工厂已兜底 inproc)
    const mod = requireMqtt('mqtt') as unknown as { connect: (url: string, opts?: Record<string, unknown>) => MqttClient }
    // 凭据/QoS/TLS 配置驱动(daq.mqtt.*;legacy DAQ_MQTT_* env 别名兼容,DAQ_MQTT_URL 整串覆盖仍最高优先)
    const mqttCfg = daqRuntimeSettings().mqtt
    const qos = mqttCfg.qos as MqttQos
    const opts: Record<string, unknown> = {
      clientId: `aw-daq-${process.pid}-${Math.random().toString(36).slice(2, 6)}`,
      reconnectPeriod: 2000,
      connectTimeout: 6000,
      resubscribe: false, // 每次连接都等 SUBACK 后再补发离线数据
      keepalive: 20,
    }
    if (mqttCfg.username) opts.username = mqttCfg.username
    if (mqttCfg.password) opts.password = mqttCfg.password
    if (mqttCfg.caFile) {
      const fs = requireMqtt('node:fs') as typeof import('node:fs')
      opts.ca = [fs.readFileSync(mqttCfg.caFile)]
    }
    if (!mqttCfg.rejectUnauthorized) opts.rejectUnauthorized = false
    if (this.url.startsWith('mqtts://') && !mqttCfg.username && process.env.NODE_ENV === 'production') {
      log.warn('[daq-mqtt] WARN:生产环境 MQTT 连接未配置凭据(mqtts 仅加密传输,建议同时启用 username/password)')
    }
    const client = this.client = mod.connect(this.url, opts)
    let subscriptionTimer: NodeJS.Timeout | undefined
    client.on('close', () => {
      clearTimeout(subscriptionTimer)
      this.subscribed = false
      if (this.client === client) this.onConnection?.(false)
    })
    client.on('error', err => log.error('[daq-mqtt]', err.message))
    client.on('message', (topic, payload) => {
      try {
        const env = JSON.parse(payload.toString()) as DaqSampleEnvelope
        // 2026-10-28(S13):topic 的 nodeId 与 payload.nodeId 必须一致 ——
        // 否则任何能发布到 broker 的进程都能冒充任意节点注入样本。
        const topicNode = String(topic ?? '').split('/')[2] ?? ''
        if (topicNode && env.nodeId && topicNode !== env.nodeId) {
          this.identityMismatch++
          if (this.identityMismatch <= 5 || this.identityMismatch % 100 === 0) {
            log.warn(`[daq-mqtt] 丢弃身份不一致帧:topic=${topic} payload.nodeId=${env.nodeId}(累计 ${this.identityMismatch})`)
          }
          return
        }
        this.received++
        for (const fn of this.consumers) fn(env)
      }
      catch (err) {
        log.error('[daq-mqtt] 坏帧:', topic, err instanceof Error ? err.message : err)
      }
    })
    // TCP 接通不能证明 broker 鉴权成功、或允许订阅。首次握手失败交给基础设施重连。
    let timer: NodeJS.Timeout | undefined
    try {
      await new Promise<void>((resolve, reject) => {
        timer = setTimeout(() => reject(new Error('MQTT 连接或订阅超时')), 5000)
        client.once('error', reject)
        client.on('connect', () => {
          // 断线后重新握手也可能永远收不到 SUBACK。销毁本次流让 mqtt.js 再试。
          const stream = client.stream
          subscriptionTimer = setTimeout(() => stream.destroy(), 5000)
          subscriptionTimer.unref?.()
          client.subscribe(TOPIC_WILDCARD, { qos }, (err, grants) => {
            if (this.client !== client || !client.connected || client.stream !== stream) return
            clearTimeout(subscriptionTimer)
            if (err || !grants?.length || grants.some(g => g.qos === 128)) {
              const failure = err ?? new Error('MQTT 订阅被拒绝')
              log.error('[daq-mqtt]', failure.message)
              this.onConnection?.(false)
              reject(failure)
              stream.destroy()
              return
            }
            this.subscribed = true
            this.onConnection?.(true)
            log.info('[daq-mqtt] 已订阅', TOPIC_WILDCARD)
            for (const env of this.offline.splice(0)) this.publish(env)
            resolve()
          })
        })
      })
    }
    catch (err) {
      await this.close()
      throw err
    }
    finally {
      clearTimeout(timer)
    }
  }

  publish(env: DaqSampleEnvelope): void {
    if (!this.client) throw new Error('MQTT 队列已关闭')
    if (!this.client.connected || !this.subscribed) {
      // 断连窗口:入离线缓冲(满丢最旧),lost 只计溢出部分
      if (this.offline.length >= OFFLINE_CAP) {
        this.offline.shift()
        this.lostCount++
      }
      this.offline.push(env)
      return
    }
    this.published++
    this.client.publish(TOPIC_SAMPLE(env.nodeId), JSON.stringify(env), { qos: daqRuntimeSettings().mqtt.qos as MqttQos })
  }

  consume(fn: DaqConsumer): () => void {
    this.consumers.add(fn)
    return () => {
      this.consumers.delete(fn)
    }
  }

  /** 断开 MQTT 连接并清理订阅(rebuild 换装前调用,防 socket/keepalive 泄漏) */
  async close(): Promise<void> {
    this.consumers.clear()
    this.lostCount += this.offline.length
    this.offline.length = 0
    const c = this.client
    this.client = null
    if (c) {
      try {
        await new Promise<void>((resolve) => {
          const timer = setTimeout(() => {
            c.stream?.destroy()
            resolve()
          }, 1000)
          c.end(!c.connected, () => {
            clearTimeout(timer)
            resolve()
          })
        })
      }
      catch { /* 已断连等场景:尽力而为 */ }
      finally {
        // 保留 mqtt.js 内部 close 监听清理 connackTimer,以及迟到 error 的处理器。
        c.removeAllListeners('connect')
        c.removeAllListeners('message')
      }
    }
  }
}
