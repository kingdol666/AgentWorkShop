import { computed, onBeforeUnmount, onMounted } from 'vue'
import { useRoute } from 'vue-router'
import { useDcwStream } from '@/app/composables/workshop/useDcwStream'
import { useDaqStream } from '@/app/composables/workshop/useDaqStream'
import { useDeviceTwins } from '@/app/composables/workshop/useDeviceTwins'
import { useVisibleInterval } from '@/app/composables/workshop/useVisibleInterval'
import { useWorkshopWs } from '@/app/composables/workshop/useWorkshopWs'
import { useDaqPresentation } from './useDaqPresentation'
import { daqKeyFromRef } from '#shared/daq-protocol'

/**
 * 单节点控制台(/daq/[id])的路由身份层 —— 路由 id、节点实体、模板语义与展示标签。
 * 三个 store 都是模块级单例:本 composable 只持有一份派生视图,不复制任何响应式源。
 * WS 喂帧与首屏加载的时序与原页面逐字一致(连接层即注册 scene peer)。
 */
export function useDaqDetailNode() {
  const { rowStateOf } = useDaqPresentation()
  const ws = useWorkshopWs()

  const route = useRoute()
  const nodeId = computed(() => String(route.params.id ?? ''))
  const daq = useDaqStream()
  const dcw = useDcwStream()
  const deviceTwins = useDeviceTwins()

  const node = computed(() => daq.nodeById(nodeId.value) ?? null)
  // server 模板目录为唯一事实源:模板被删除时降级显示 key 原文,不再回退到
  // 打包内置常量(那会渲染过期语义)
  const tpl = computed(() => {
    const key = node.value ? daqKeyFromRef(node.value.templateRef) : ''
    return daq.templates.find(t => t.key === key) ?? null
  })
  const signalKind = computed(() => tpl.value?.signalKind ?? 'scalar')
  const isFrameNode = computed(() => signalKind.value !== 'scalar')
  const effectiveState = computed(() => node.value ? rowStateOf(node.value) : 'unknown')
  /** 驱动是否为预留协议(meta status=planned) */
  function driverPlanned(kind: string): boolean {
    return daq.meta.drivers.find(d => d.kind === kind)?.status === 'planned'
  }

  let unsub: (() => void) | null = null
  onMounted(() => {
    ws.ensureConnected()
    unsub = daq.ensureWsFeed()
    void dcw.load()
    useVisibleInterval(() => {
      void dcw.load()
      void daq.load()
    }, 15000, { bgMs: null })
    void daq.load()
    void deviceTwins.load()
  })
  onBeforeUnmount(() => unsub?.())

  return { daq, dcw, deviceTwins, nodeId, node, tpl, signalKind, isFrameNode, effectiveState, driverPlanned }
}
