/**
 * DaqNodeRuntime —— 单节点边缘运行时(每个数采节点独立实例化,元数据驱动)。
 *
 * 概念模型:节点 = 边缘计算节点,控制器(DaqController)= 总体网关。
 * 运行时持有该节点全部私有节拍状态(采样时点/下发时点/乱序游标/故障节流/在飞互斥),
 * 由节点元数据驱动:
 *   - intervalMs        采集入库节拍(null = 跟随网关缺省;每个采样必入库)
 *   - publishIntervalMs WS 实时下发节拍(null = 跟随网关缺省;0 = 每帧随采样)
 * 节拍状态独立 → 单节点慢驱动/停用/重配不波及邻居;网关只做统一调度与管线汇聚。
 */

import { randomUUID } from 'node:crypto'
import { applyTransform } from '../../../../shared/daq-protocol'
import { classifyCommError, isDaqSampleBackpressure, type DaqFrameSample } from './drivers'
import { ingestFutureSkewMs } from './ingest-policy'
import type { DaqNode } from './daq-node'
import type { DaqSampleEnvelope, DaqSampleScope } from './bus/queue-port'

/** 驱动故障广播节流(ms;每运行时独立计时) */
const ERR_THROTTLE_MS = 30_000

/** WS 下发间隔上限(与采样周期同界,防误配) */
export const PUBLISH_INTERVAL_MAX = 60_000

/** 网关注入的服务面(运行时只依赖此接口;管线汇聚在网关侧) */
export interface DaqRuntimeHost {
  /** 网关全局缺省(节点元数据为 null 时回退);minIntervalMs = 采样节拍下限(daq.sampling 配置) */
  defaults(): { intervalMs: number, publishIntervalMs: number, minIntervalMs?: number }
  /** 网关提供活动批次；独立运行时可不装配产线。 */
  activeRunId?(node: DaqNode): string | null
  /** 生产面:驱动采样一次(网关实现协议解析与模板域;多形态模板返回帧信封 ——
   *  驱动原生形态或 controller 生产侧处理形态[图像已落对象存储]) */
  sample(node: DaqNode, now: number, scope?: DaqSampleScope): Promise<number | DaqFrameSample | { frame: NonNullable<DaqSampleEnvelope['frame']> } | null> | number | DaqFrameSample | { frame: NonNullable<DaqSampleEnvelope['frame']> } | null
  /** 生产面:样本帧入队 */
  publishSample(env: DaqSampleEnvelope): void
  /**
   * 消费面:样本入网关管线(状态派生已完成)。
   * allowPublish = 本帧通过该节点的 WS 下发节拍门控(入库/回写不受门控,每帧必达)。
   */
  ingest(node: DaqNode, env: DaqSampleEnvelope, allowPublish: boolean): void
  /** 驱动故障告警(网关节流广播) */
  broadcastError(node: DaqNode, message: string): void
  /** S5:越限进入 alarm(带触发量与越限方向) */
  onAlarm?(node: DaqNode, value: number, rule: 'lt-min' | 'gt-max', threshold: number): void
  /** S5:alarm 恢复(回到限内;报警仍待人工 ack) */
  onAlarmRecover?(node: DaqNode, value: number): void
  /** 活动配方对该节点的数采监控窗口(null = 无活动批次/未设窗口;越窗视同 alarm) */
  recipeWindowFor?(node: DaqNode): { min: number | null, max: number | null } | null
}

/** onSample 结果(网关据此计指标) */
export type ConsumeVerdict = 'late' | 'future' | 'ok' | 'unknown-node' | 'invalid'

export class DaqNodeRuntime {
  /** 采样时点(epoch ms;-Inf = 立即到期) */
  private lastSampleAt = Number.NEGATIVE_INFINITY
  /** 仅显式快速标量节点的成功读数使用起点计时。完成时间仍用于公平排序。 */
  private lastFastStart?: number
  /** WS 下发时点(0 = 立即可发) */
  private lastPublishAt = 0
  /** 已消费样本时间轴(乱序防御游标) */
  private lastIngestAt = 0
  /** 上次故障广播时刻 */
  private errAt = 0
  /** 采样在飞互斥(本节点串行;慢驱动不叠采也不阻塞邻居) */
  private sampling = false
  private generation = randomUUID()

  constructor(
    /** 绑定的领域节点(元数据权威:enabled/intervalMs/publishIntervalMs/decimals 等) */
    public readonly node: DaqNode,
    private readonly host: DaqRuntimeHost,
  ) {}

  /** 供网关在到期节点间排序。真实采样完成（含通信故障）才推进，背压跳过保留原时点。 */
  get lastSampleCompletedAt(): number {
    return this.lastSampleAt
  }

  /** 元数据变更/网关重配后重置节拍(变化即刻生效,不等旧周期到期) */
  rearm(): void {
    this.generation = randomUUID()
    this.errAt = 0
    this.lastSampleAt = Number.NEGATIVE_INFINITY
    this.lastFastStart = undefined
    this.lastPublishAt = 0
    this.lastIngestAt = 0
  }

  captureScope(): DaqSampleScope | undefined {
    const runId = this.host.activeRunId?.(this.node)
    if (runId) return { lineId: this.node.lineId, runId, generation: this.generation }
  }

  accepts(scope: DaqSampleScope): boolean {
    return this.node.enabled && this.generation === scope.generation
      && this.node.lineId === scope.lineId && this.host.activeRunId?.(this.node) === scope.runId
  }

  /**
   * 是否已到采样时点(网关调度用)。
   * 网关每拍派发额度有限,先判到期再占用额度:未到期的节点零成本跳过,
   * 否则表头节点会每拍吃满额度,把表尾节点永久挤在队列外(实测 282 节点时
   * 只有最先入表的 5 个节点在采)。
   */
  isDue(now: number, defaults: { intervalMs: number, minIntervalMs?: number }): boolean {
    if (this.sampling || !this.node.enabled) return false
    const interval = this.node.effectiveInterval(defaults.intervalMs, defaults.minIntervalMs)
    // 250ms 扫描下,若从完成计时,250ms 节点即使只耗时 1ms 也会错过下一拍。
    // 慢驱动耗时超过一周期则仍从完成计时,不补采、不追赶。
    const fast = this.lastFastStart != null && interval < 1000 && this.lastSampleAt - this.lastFastStart < interval
    return now >= (fast ? this.lastFastStart! : this.lastSampleAt) + interval
  }

  /**
   * 生产面 tick(网关 250ms 扫描驱动):到期判定 → 驱动采样 → 样本入队。
   * 到期/互斥/启停判定基于本运行时私有状态;lastSampleAt 取采样完成时刻(慢驱动周期顺延)。
   */
  async tick(now: number): Promise<void> {
    const node = this.node
    if (!this.isDue(now, this.host.defaults())) return
    const scope = this.captureScope()
    if (this.host.activeRunId && !scope) return
    this.sampling = true
    try {
      // 生产面可能返回三种形态:标量 / 驱动原生帧(DaqFrameSample)/ 生产侧已剥离 blob 的帧信封
      // (与 DaqRuntimeHost.sample 的返回面一致 —— 后者不能丢,否则帧信封分支拿不到 kind/points)
      const v = await this.host.sample(node, now, scope)
      // 慢驱动返回时批次或配置可能已改变。旧结果（包括空读数）不得覆盖新节点状态。
      if (scope && !this.accepts(scope)) return
      this.lastSampleAt = Date.now()
      this.lastFastStart = undefined
      // 多形态帧(v2):驱动已产出帧信封(vector 点列 / image 已落对象存储的引用);
      // 值语义 = avg 派生指标(无则 0),状态由网关按指标阈值告警链路派生
      if (v != null && typeof v === 'object' && 'frame' in v) {
        const f = v.frame
        const metrics = f.metrics ?? {}
        this.host.publishSample({
          scope,
          nodeId: node.id,
          templateRef: node.templateRef,
          value: Number((metrics.avg ?? 0).toFixed(node.decimals)),
          state: 'ok',
          at: new Date(now).toISOString(),
          frame: f.kind === 'vector'
            ? { kind: 'vector', points: (f.points ?? []).slice(0, 4096), metrics }
            // P0-2:sha256/size 随信封透传(生产侧已算,此处不得丢 —— 丢则 daq_frames.meta 无完整性指纹)
            : { kind: 'image', objectKey: f.objectKey, thumbKey: f.thumbKey, mime: f.mime, width: f.width, height: f.height, sha256: f.sha256, size: f.size, metrics },
        })
        return
      }
      if (v == null || !Number.isFinite(v)) {
        // R27-RES-1:驱动本轮拿不到读数(跳帧/不可用/非数值)时,不得保留旧 good 快照冒充新鲜值。
        // 与抛错路径同口径降级:state=offline、staleSince 入账、lastError 记录;旧缓存值保留展示但带
        // 降级质量,lastAt 不续新、不产新样本(视图/快照/TSDB 口径一致)。链路恢复由下一次新鲜读数自愈。
        node.state = 'offline'
        node.quality = v == null ? 'stale' : 'uncertain'
        node.staleSince = node.staleSince ?? new Date(now).toISOString()
        const msg = v == null ? '本轮采样无读数(链路不可用或驱动跳帧)' : '本轮采样为非数值'
        node.lastError = msg
        if (now - this.errAt > ERR_THROTTLE_MS) {
          this.errAt = now
          this.host.broadcastError(node, msg)
        }
        return
      }
      // 数据语义标定钩子(decoder):PLC 采集值 → 真实物理参数。
      // 状态派生/入库/WS 下发全部使用物理值(节点元数据 transform 驱动)。
      const phys = applyTransform(v, node.transform)
      if (node.intervalMs != null && node.intervalMs < 1000) this.lastFastStart = now
      this.host.publishSample({
        scope,
        nodeId: node.id,
        templateRef: node.templateRef,
        value: Number(phys.toFixed(node.decimals)),
        state: 'ok', // 健康态由消费端按量程派生(生产者只负责读数)
        at: new Date(now).toISOString(),
      })
    }
    catch (err) {
      // 共享链路背压或旧批次的迟到故障不影响当前质量，也不延后下一拍。
      if (isDaqSampleBackpressure(err) || (scope && !this.accepts(scope))) return
      this.lastSampleAt = Date.now()
      this.lastFastStart = undefined
      // 驱动故障(mock 不应发生;PLC 未接入走这里):置 offline + 分类错误落节点(lastError)
      // + 独立节流广播 —— API/前端/Agent 均可读到失败原因与处理提示
      node.state = 'offline'
      node.quality = 'bad'
      node.staleSince = node.staleSince ?? new Date(now).toISOString()
      const msg = classifyCommError(err)
      node.lastError = msg
      if (now - this.errAt > ERR_THROTTLE_MS) {
        this.errAt = now
        this.host.broadcastError(node, msg)
      }
    }
    finally {
      this.sampling = false // 互斥复位(成功/失败都要,否则节点采样一次即停)
    }
  }

  /**
   * 消费面:队列样本 → 乱序防御 → 状态派生 → WS 下发节拍门控 → 交网关管线。
   * 入库与遥测回写不受门控(每帧必达);仅实时展示按 publishIntervalMs 限频。
   */
  onSample(env: DaqSampleEnvelope, fieldIssue?: string | null): ConsumeVerdict {
    // 队列可能延迟投递，校验必须先于乱序游标、质量变更、告警和所有回写。
    if (env.scope && !this.accepts(env.scope)) return 'late'
    const node = this.node
    const tsMs = Date.parse(env.at)
    // 2026-10-28(S12):未来时间戳必须拒绝且**不推进游标** —— 否则一条未来样本会把
    // lastIngestAt 推到未来,之后所有实时样本被判 late 静默丢弃。
    if (tsMs && tsMs > Date.now() + ingestFutureSkewMs()) return 'future'
    // 乱序防御(broker 多投递者场景):迟到帧直接丢弃
    if (tsMs && tsMs <= this.lastIngestAt) return 'late'
    this.lastIngestAt = tsMs

    // PLC 仍可能正常返回冻结值。只推进乱序游标，保留最后有效值和时点，
    // 不触发告警恢复、遥测回写、批次计数或入库。
    if (fieldIssue) {
      node.state = 'offline'
      node.quality = 'bad'
      node.staleSince ??= new Date().toISOString()
      node.lastError = fieldIssue
      return 'invalid'
    }

    // 多形态帧(v2):不走标量量程状态派生(向量/图像无单点值语义);
    // 指标阈值告警在网关 ingestFrame 按模板 metrics 规则边沿判定,这里只做
    // 节点活跃度/展示值更新 + WS 下发节拍门控。
    if (env.frame) {
      // 2026-10-28 审查 A-P1-1:帧只负责"活性"(offline→ok)。指标阈值告警是跨帧持续态,
      // 旧代码每帧无条件置 ok,会把 ingestFrame 刚判出的 alarm 立即抹掉,告警面板
      // (metricStates)与节点态直接矛盾。warn/alarm 的进入与恢复由网关
      // evaluateMetricAlarms 的边沿语义独占,此处不得改写。
      if (node.state === 'offline') node.state = 'ok'
      node.quality = 'good'
      node.staleSince = null
      // P3(2026-11-03):成功解析的帧 = 链路已恢复 —— 清掉陈旧 lastError(如一次
      // "向量帧点列非法"解析失败)。标量路径 applyReading 有同样自愈语义;帧路径此前缺失,
      // 导致节点带着已失效的错误长期显示异常(FL-7 实测)。state(warn/alarm)不在此处改写 ——
      // 那是模板警告带/指标规则的正确判定,不是错误残留。
      if (node.lastError) node.lastError = null
      node.touchReading(env.value, env.at)
      const pubMs = Math.max(0, Math.min(PUBLISH_INTERVAL_MAX, node.publishIntervalMs ?? this.host.defaults().publishIntervalMs))
      const now = Date.now()
      const allowPublish = pubMs <= 0 || now - this.lastPublishAt >= pubMs
      if (allowPublish) this.lastPublishAt = now
      this.host.ingest(node, env, allowPublish)
      return 'ok'
    }

    // S5:alarm 进入/恢复沿(边沿触发,非每帧;恢复不自动 ack,仍待人工确认)
    // 配方监控窗口(活动批次)在派生后叠加:越窗视同 alarm,沿语义与量程告警一致
    const prevState = node.state
    node.applyReading(env.value, env.at)
    const rw = this.host.recipeWindowFor?.(node) ?? null
    if (rw && node.state !== 'alarm') {
      if ((rw.min != null && env.value < rw.min) || (rw.max != null && env.value > rw.max))
        node.state = 'alarm'
    }
    if (node.state === 'alarm' && prevState !== 'alarm') {
      let rule: 'lt-min' | 'gt-max' = 'gt-max'
      let threshold = node.max
      if (rw && rw.max != null && env.value > rw.max) {
        rule = 'gt-max'
        threshold = rw.max
      }
      else if (rw && rw.min != null && env.value < rw.min) {
        rule = 'lt-min'
        threshold = rw.min
      }
      else if (env.value < node.min) {
        rule = 'lt-min'
        threshold = node.min
      }
      this.host.onAlarm?.(node, env.value, rule, threshold)
    }
    else if (node.state !== 'alarm' && prevState === 'alarm') {
      this.host.onAlarmRecover?.(node, env.value)
    }
    const pubMs = Math.max(0, Math.min(PUBLISH_INTERVAL_MAX, node.publishIntervalMs ?? this.host.defaults().publishIntervalMs))
    const now = Date.now()
    const allowPublish = pubMs <= 0 || now - this.lastPublishAt >= pubMs
    if (allowPublish) this.lastPublishAt = now
    this.host.ingest(node, env, allowPublish)
    return 'ok'
  }
}
