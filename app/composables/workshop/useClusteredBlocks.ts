/** Projects the scoped event ring into transcript blocks. Batch new rows briefly; update existing text in place. */
import { computed, onScopeDispose, shallowRef, toValue, watch } from 'vue'
import type { MaybeRefOrGetter } from 'vue'
import type { AepEnvelope } from '#shared/workshop-protocol'
import { useEventsStore } from '../../stores/workshop/events'
import { BlockClusterer, blockHasVisibleContent, type EventBlock } from './useEventBlocks'
import { streamBoundary } from './event-blocks/text-utils'

/** 聚合窗:过程帧突发合并为一次呈现(ms) */
const FLUSH_MS = 80
/** 稳定空数组(无频道/无数据时同一引用,避免下游 computed 每帧产出新数组) */
const EMPTY: AepEnvelope[] = Object.freeze([]) as unknown as AepEnvelope[]
/** 即时呈现的终局/外显帧:结果类与状态翻转类内容不合批 */
const IMMEDIATE_TYPES = new Set([
  'agent.message',
  'agent.status.message',
  'agent.interrupted',
  'a2a.artifact',
  'error',
  'task.status',
  'a2a.message',
  'agent.member',
  'agent.status',
])

export function useClusteredBlocks(
  channelId: MaybeRefOrGetter<string | null | undefined>,
  opts: {
    /**
     * 事件谓词(直接传函数本体)。注意不能用 toValue 解包:Vue 的 toValue 对函数
     * 会直接调用,谓词会被无参执行而崩溃;谓词上下文变化由 resetKey 驱动重建。
     */
    predicate?: ((e: AepEnvelope) => boolean) | null | undefined
    /** 外部谓词捕获的上下文(如 agentId)变化 → 全量重建 */
    resetKey?: MaybeRefOrGetter<unknown>
    /** raw 源:绕过 timeline 的 filter/focus(lanes 场景),用 ring items + predicate */
    raw?: boolean
    /**
     * lane 专用:按 agentId 直接取增量索引(events.agentEvents),**跳过谓词全量过滤**。
     *
     * 为什么:lane 场景下 predicate 就是 `e.agentId === id`,而每个成员 lane 各有一份
     * 实例 —— 每帧 L×R 次谓词调用 + L 次数组分配(L=成员数,R=ring≤5000)。
     * 传入 agentId 后改为读 store 里已维护好的子序列 → 每帧 O(1)。
     * 与 predicate 互斥:给了 agentId 就不再跑 predicate(索引语义等价于该谓词)。
     */
    agentId?: MaybeRefOrGetter<string | null | undefined>
    /** 平台会话过滤：有值时只消费该 session 的事件（时间线/会话泳道） */
    sessionId?: MaybeRefOrGetter<string | null | undefined>
  } = {},
) {
  const events = useEventsStore()
  const clusterer = new BlockClusterer()
  const blocks = shallowRef<EventBlock[]>([])

  const cid = computed(() => toValue(channelId) ?? '')
  const filterVal = computed(() => events.filters[cid.value] ?? 'all')
  const focusVal = computed(() => events.focusAgents[cid.value] ?? null)
  const resetKeyVal = computed(() => toValue(opts.resetKey))
  const predRaw = computed(() => opts.predicate ?? null)
  const laneAgentId = computed(() => toValue(opts.agentId) ?? '')
  const sessionVal = computed(() => toValue(opts.sessionId) ?? '')

  const list = computed(() => {
    if (opts.raw) {
      if (!cid.value) return EMPTY
      // lane 快路径:索引已按 agentId 分桶,无需再过滤
      if (opts.agentId) return events.agentEvents(cid.value, laneAgentId.value, sessionVal.value || null)
      if (sessionVal.value) return events.sessionEvents(cid.value, sessionVal.value)
      return events.ring(cid.value).items
    }
    return cid.value ? events.timeline(cid.value, sessionVal.value || null) : EMPTY
  })
  const source = computed(() => {
    // resetKey(外部捕获上下文)列入依赖:变化时 source 重算,配合下方重置重建
    void resetKeyVal.value
    // agentId 快路径已由索引完成归属过滤,不再叠加 predicate(否则又退化成 O(R)/帧)
    if (opts.agentId) return list.value
    return predRaw.value ? list.value.filter(predRaw.value) : list.value
  })

  // ===== 呈现节流(聚合消费) =====
  let cancelPublish: (() => void) | undefined
  /** reset 重建挂起:过滤/频道切换后的重算必须立即全量呈现(不能等聚合窗) */
  let rebuildPending = false

  // Keep hidden lifecycle inputs available for settlement in Messages mode.
  const presentable = (list: EventBlock[]): EventBlock[] => {
    if (list.length === 0) return list
    return list.filter((b) => {
      const first = b.events[0]
      if (!opts.raw && filterVal.value === 'messages' && (b.kind === 'life' || (first && first.type !== 'error' && streamBoundary(first)))) return false
      if (b.coveredBy) return false
      // 空过程块(纯 phase 状态/纯标点思考或流)不占行;数据层保留,呈现层隐藏。
      return blockHasVisibleContent(b)
    })
  }

  const publish = (): void => {
    cancelPublish?.()
    cancelPublish = undefined
    const next = presentable(clusterer.blocks)
    if (next.length !== blocks.value.length || next.some((block, index) => block !== blocks.value[index])) blocks.value = next
  }

  /** 终局帧/重建 → 即时呈现;过程帧(delta/status.message/tool/progress)→ 聚合窗合批 */
  const schedulePublish = (immediate: boolean): void => {
    if (immediate || rebuildPending) {
      rebuildPending = false
      publish()
      return
    }
    if (cancelPublish) return
    if (typeof requestAnimationFrame === 'function' && typeof cancelAnimationFrame === 'function') {
      const frame = requestAnimationFrame(publish)
      cancelPublish = () => cancelAnimationFrame(frame)
    }
    else {
      const timer = setTimeout(publish, FLUSH_MS)
      cancelPublish = () => clearTimeout(timer)
    }
  }
  onScopeDispose(() => cancelPublish?.())

  if (opts.raw) {
    // raw 模式:filter/focus 不影响源,重置仅由 cid / predicate / 上下文驱动
    watch([cid, predRaw, resetKeyVal, laneAgentId, sessionVal], () => {
      clusterer.reset()
      rebuildPending = true
    }, { immediate: true })
  }
  else {
    // 过滤/聚焦/predicate/上下文变化 → 全量重建(先注册先执行,重置先于同步)
    watch([cid, filterVal, focusVal, predRaw, resetKeyVal, sessionVal], () => {
      clusterer.reset()
      rebuildPending = true
    }, { immediate: true })
  }

  const historyVersion = () => events.rings[cid.value]?.historyVersion
  watch([source, () => events.lastSeq(cid.value), historyVersion], ([l, , version], previous) => {
    if (previous?.length && version !== previous[2]) clusterer.reset()
    // 尾帧类别决定呈现 urgency:终局/外显帧即时,过程帧合批
    const tail = l[l.length - 1]
    const immediate = tail != null && IMMEDIATE_TYPES.has(tail.type)
    clusterer.sync(l)
    schedulePublish(immediate)
  }, { immediate: true })

  const totalEvents = computed(() => {
    void events.lastSeq(cid.value)
    return source.value.length
  })

  return { blocks, totalEvents, clusterer }
}

export type { EventBlock }
