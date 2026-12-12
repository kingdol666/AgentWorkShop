import { onBeforeUnmount, onMounted } from 'vue'

/** 命令面板(带遮罩的模态浮层)打开时在 window 上广播;页内其它受控浮层据此收起。 */
export const PALETTE_OPEN_EVENT = 'aw:palette-open'

/**
 * 让一个受控浮层(下拉 / 气泡)在「命令面板打开」与「窗口尺寸变化」时收起。
 *
 * 命令面板是带遮罩的模态浮层:遮罩下面不该留着旧菜单,否则面板关闭后它会原样冒出来。
 * 视口变窄后,按桌面坐标定位且仍打开的菜单会停到屏幕外(浏览器验收实测),
 * 所以尺寸变化时同样收起 —— 宁可让用户再点一次,也不留一个看不见的打开态。
 */
export function useCollapseOnOverlayAndResize(collapse: () => void): void {
  onMounted(() => {
    window.addEventListener('resize', collapse)
    window.addEventListener(PALETTE_OPEN_EVENT, collapse)
  })
  onBeforeUnmount(() => {
    window.removeEventListener('resize', collapse)
    window.removeEventListener(PALETTE_OPEN_EVENT, collapse)
  })
}
