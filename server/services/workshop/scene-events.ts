/**
 * 场景/DAQ 事件广播总线 —— 从 ws 路由模块解耦出的常驻服务。
 *
 * 职责:持有 WS 在线 peer 注册表(由 workshop-ws 路由在连接/订阅时登记),
 * 提供无频道归属事件(device.created|updated|deleted、daq.reading|
 * daq.node.changed|daq.controller 等)的全员直推。device-twins 与 daq 的 REST
 * 路由改为从本模块导入广播函数 —— 避免"路由文件被当库静态导入"引发
 * nitro 打包的循环初始化(TDZ)问题。
 */
import { emitPluginEvent } from './plugins/host.mjs'

const AEP_VERSION = 1

/** 最小 peer 接口(crossws peer 的 duck typing) */
interface WsPeer {
  send(data: string | Uint8Array): void
  close(code?: number, reason?: string): void
}

const g = globalThis as typeof globalThis & {
  __sceneEventPeers?: Set<WsPeer>
}

/** 在线 peer 注册表(ws 路由 sub 成功时登记,断开/退订移除) */
function peers(): Set<WsPeer> {
  return g.__sceneEventPeers ??= new Set()
}

/**
 * per-peer 产线可见集(鉴权后由 ws 路由写入):
 *   undefined/null = 不限(admin/editor 或无产线维度帧场景)
 *   Set<lineId>    = 仅授权产线的 scene 帧可见(数据面强制,与 REST 同口径)
 */
export function setPeerVisibleLines(peer: WsPeer, visible: Set<string> | null): void {
  (peer as WsPeer & { __awVisibleLines?: Set<string> | null }).__awVisibleLines = visible
}

/** S14:记录 peer 的用户身份,便于授权变更时就地刷新可见集(无需客户端重连) */
export function setPeerIdentity(peer: WsPeer, user: { id: string, role: string }): void {
  (peer as WsPeer & { __awPeerUser?: { id: string, role: string } }).__awPeerUser = user
}

/** S14:授权变更后重算该用户所有在线 peer 的产线可见集(撤权立即生效) */
export async function refreshPeerVisibility(userId: string): Promise<void> {
  const targets = [...peers()].filter(p => (p as WsPeer & { __awPeerUser?: { id: string } }).__awPeerUser?.id === userId)
  if (targets.length === 0) return
  try {
    const { visibleLineIds } = await import('./permissions')
    for (const peer of targets) {
      const u = (peer as WsPeer & { __awPeerUser?: { id: string, role: string } }).__awPeerUser
      if (u) setPeerVisibleLines(peer, visibleLineIds(u))
    }
  }
  catch { /* 权限服务未就绪:保留旧可见集,下次重连刷新 */ }
}

function peerSeesLine(peer: WsPeer, lineId: string): boolean {
  const visible = (peer as WsPeer & { __awVisibleLines?: Set<string> | null }).__awVisibleLines
  if (visible == null) return true
  return visible.has(lineId)
}

/** 帧产线归属:payload.lineId(daع.reading/frame、dcw.written/read 等);undefined = 线无关帧 */
function payloadLineId(payload: unknown): string | undefined {
  const lid = (payload as { lineId?: unknown } | null)?.lineId
  return typeof lid === 'string' && lid !== '' ? lid : undefined
}

/** 帧 workspace 归属:设备孪生事件带 workspaceId;''=全局;undefined=workspace 无关帧 */
function payloadWorkspaceId(payload: unknown): string | undefined {
  const wid = (payload as { workspaceId?: unknown } | null)?.workspaceId
  return typeof wid === 'string' && wid !== '' ? wid : undefined
}

/** workspace 事件只发给 admin 或该 workspace 所有者(撤权/换主即时生效)。 */
function peerSeesWorkspace(peer: WsPeer, workspaceId: string): boolean {
  const u = (peer as WsPeer & { __awPeerUser?: { id: string, role: string } }).__awPeerUser
  if (!u) return false
  if (u.role === 'admin') return true
  const manager = (globalThis as {
    __workshopManager?: {
      deps?: { repos?: { users?: { getWorkspace?: (id: string) => { ownerUserId?: string } | null } } }
    }
  }).__workshopManager
  try {
    const ws = manager?.deps?.repos?.users?.getWorkspace?.(workspaceId)
    return ws?.ownerUserId === u.id
  }
  catch {
    return false
  }
}

export function registerScenePeer(peer: WsPeer): void {
  peers().add(peer)
}

export function unregisterScenePeer(peer: WsPeer): void {
  peers().delete(peer)
}

export function sceneEventPeerCount(): number {
  return peers().size
}

/** 全员直推(channelId='' 不落库;死连接静默剔除)。
 *  信封序列化一次、全 peer 复用:dag 遥测经此出口 N 节点×P 页面/秒高频扇出,
 *  per-peer 重复 stringify 是纯浪费。
 *  鉴权扇出:带 lineId 的帧按 peer 可见集过滤(未鉴权 peer 不会注册到本表)。 */
export function broadcastSceneEvent(type: string, payload: unknown): void {
  // 插件宿主事件桥(event:<type> 钩子;宿主未装载时 no-op)——先于 peers 短路,插件不依赖在线页面
  emitPluginEvent(type, payload)
  if (peers().size === 0) return
  const lineId = payloadLineId(payload)
  const workspaceId = payloadWorkspaceId(payload)
  const frame = JSON.stringify({ v: AEP_VERSION, type, seq: 0, at: new Date().toISOString(), channelId: '', payload })
  for (const peer of peers()) {
    if (lineId !== undefined && !peerSeesLine(peer, lineId)) continue
    if (workspaceId !== undefined && !peerSeesWorkspace(peer, workspaceId)) continue
    try {
      peer.send(frame)
    }
    catch {
      peers().delete(peer)
    }
  }
}

/**
 * 全员直推(不触发插件宿主事件桥):给已有频道归属、但需要"全局主动提醒"
 * 语义的低频事件用(hitl.request/hitl.resolved —— WebUI 徽标/TUI 状态条不依赖
 * channel 订阅即达)。与 broadcastSceneEvent 的差别仅在不二次 emitPluginEvent
 * (频道流 publish 路径已各发一次,避免插件钩子重复触发)。
 */
export function broadcastPeerEvent(type: string, payload: unknown): void {
  if (peers().size === 0) return
  const frame = JSON.stringify({ v: AEP_VERSION, type, seq: 0, at: new Date().toISOString(), channelId: '', payload })
  for (const peer of peers()) {
    try {
      peer.send(frame)
    }
    catch {
      peers().delete(peer)
    }
  }
}
