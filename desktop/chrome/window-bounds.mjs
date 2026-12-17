/**
 * 桌面壳主窗口几何：纯函数，Electron-free，便于单测。
 *
 * 目标：
 *  - 首次启动默认窗口不超过当前显示器工作区（旧实现固定 1440×950，
 *    在小屏/高缩放下底部按钮会被任务栏裁掉）；
 *  - 之后记住用户上次的大小/位置/最大化状态，跨重启沿用；
 *  - 历史/异常值一律归一化并夹回可见工作区，避免窗口出现在屏幕外。
 */

export const MIN_WINDOW_WIDTH = 640
export const MIN_WINDOW_HEIGHT = 480
export const DEFAULT_WINDOW_WIDTH = 1440
export const DEFAULT_WINDOW_HEIGHT = 950
/** 默认窗口相对工作区四周的留白（不贴边、不遮任务栏） */
export const DEFAULT_WINDOW_MARGIN = 48
const MAX_WINDOW_SIDE = 10_000

function toInt(value) {
  const n = Number(value)
  return Number.isFinite(n) ? Math.round(n) : null
}

/** 校验并归一化持久化的窗口几何；无法使用时返回 null（回退默认居中）。 */
export function normalizeWindowState(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const x = toInt(raw.x)
  const y = toInt(raw.y)
  const width = toInt(raw.width)
  const height = toInt(raw.height)
  if ([x, y, width, height].some(v => v === null)) return null
  if (width < MIN_WINDOW_WIDTH || height < MIN_WINDOW_HEIGHT) return null
  if (width > MAX_WINDOW_SIDE || height > MAX_WINDOW_SIDE) return null
  return { x, y, width, height, maximized: raw.maximized === true }
}

/**
 * 解析本次启动应使用的窗口几何（x/y/width/height + maximized）。
 *  - 有合法保存值：夹进工作区（保留最大化状态）；宽高不超过工作区。
 *  - 无保存值：取 min(默认尺寸, 工作区-留白) 并在工作区居中。
 */
export function resolveWindowBounds({ saved = null, workArea } = {}) {
  const rawArea = workArea && typeof workArea === 'object' ? workArea : {}
  const area = {
    x: toInt(rawArea.x) ?? 0,
    y: toInt(rawArea.y) ?? 0,
    width: Math.max(1, toInt(rawArea.width) ?? DEFAULT_WINDOW_WIDTH),
    height: Math.max(1, toInt(rawArea.height) ?? DEFAULT_WINDOW_HEIGHT),
  }
  const state = normalizeWindowState(saved)
  if (state) {
    const width = Math.min(state.width, area.width)
    const height = Math.min(state.height, area.height)
    const maxX = Math.max(area.x, area.x + area.width - width)
    const maxY = Math.max(area.y, area.y + area.height - height)
    return {
      x: Math.min(Math.max(state.x, area.x), maxX),
      y: Math.min(Math.max(state.y, area.y), maxY),
      width,
      height,
      maximized: state.maximized,
    }
  }
  const width = Math.min(DEFAULT_WINDOW_WIDTH, Math.max(MIN_WINDOW_WIDTH, area.width - DEFAULT_WINDOW_MARGIN), area.width)
  const height = Math.min(DEFAULT_WINDOW_HEIGHT, Math.max(MIN_WINDOW_HEIGHT, area.height - DEFAULT_WINDOW_MARGIN), area.height)
  return {
    x: area.x + Math.max(0, Math.floor((area.width - width) / 2)),
    y: area.y + Math.max(0, Math.floor((area.height - height) / 2)),
    width,
    height,
    maximized: false,
  }
}
