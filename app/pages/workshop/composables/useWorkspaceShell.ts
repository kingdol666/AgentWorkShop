import { computed, onBeforeUnmount, onMounted, ref, watch, type ComputedRef } from 'vue'
import { useStorage } from '@vueuse/core'
import { useRoute } from 'vue-router'

/** 中部视图(P1 三视图 + P2 多通道同屏 + P5 RPG 小镇 + v17 人类群聊 + IDE) */
export type CenterView = 'ide' | 'timeline' | 'chat' | 'lanes' | 'board' | 'split' | 'town' | 'inspector'

/** 数字快捷键 1-7 直切视图(非输入焦点时;控制台型键盘操作与 ⌘K 面板同一取向) */
const VIEW_KEYS: Record<string, CenterView> = {
  1: 'timeline',
  2: 'chat',
  3: 'lanes',
  4: 'board',
  5: 'split',
  6: 'town',
  7: 'ide',
}
/**
 * 深链白名单:?view=ide/chat/lanes/board/split/town 直达指定视图(可分享/收藏;通知跳转即用 view=chat)
 * inspector 只在窄屏出现(桌面它是右侧常驻栏),故不进深链白名单
 * 旧 ?view=sessions 已并入对话页,初始化时映射到 chat(不 404)。
 */
const VIEW_VALUES = new Set(['ide', 'timeline', 'chat', 'lanes', 'board', 'split', 'town'])

/**
 * 控制台外壳层:视口档位(窄屏形态)/ 侧栏折叠与宽度拖拽 / 中部视图切换(含数字快捷键)。
 *
 * 这三件事合成一个 composable 而非再拆,是因为它们之间有真实耦合,拆开只会退化成一串
 * 互穿的回调:
 *  - applyTier 回到桌面档时要把窄屏第 4 区(inspector)复位成中部自己的区;
 *  - 数字快捷键的 Esc 分支要收起窄屏抽屉(leftOpen)。
 *
 * 依赖由页面注入(isDesktop:唯一判据;channelId:聚焦频道),本层**不重复**调用
 * useResponsive / useWorkspaceChannels —— 档位监听与 WS 订阅因此各自只有一份。
 */
export function useWorkspaceShell(
  isDesktop: ComputedRef<boolean>,
  channelId: ComputedRef<string | undefined>,
  canSwitchView: () => boolean,
) {
  const { t } = useI18n()
  const route = useRoute()

  // 视口档位(唯一判据;SSR 期返回桌面档)——
  // 窄屏(≤1023)三栏仪表台只剩 ~460px 画布,必须换成「单通道示波器」形态
  // (isDesktop 由页面注入:判据仍只有 useResponsive 那一份)

  // 侧栏折叠(现代 harness 布局:左会话栏 / 右检查器可按需收起)
  // 形态差异只在挂载后生效:SSR/首帧一律按桌面结构渲染,客户端接管后才翻档,
  // 否则服务端 5 项切换条 vs 客户端 6 项会触发水合告警
  const mounted = ref(false)
  onMounted(() => {
    mounted.value = true
  })
  const narrowUI = computed(() => mounted.value && !isDesktop.value)

  const leftOpen = ref(true)
  const rightOpen = ref(false)
  const explicitView = typeof route.query.view === 'string' && (VIEW_VALUES.has(route.query.view) || route.query.view === 'sessions')
  /** 窄屏:左右侧栏都不再占位(收成覆盖式抽屉 / 并入切换条) */
  const applyTier = (desktop: boolean): void => {
    leftOpen.value = desktop
    // IDE 是桌面默认视图：文件树/编辑器 + Agent dock 同屏；其他视图保留安静阅读列。
    if (!desktop && !explicitView && view.value === 'ide') view.value = 'chat'
    rightOpen.value = desktop && view.value === 'ide'
    // 检查器只是窄屏的第 4 区:回桌面后它回到右栏,中部得有自己的区(否则中部空白)
    // 视图改写与 onViewKey 同一守卫:页面注入的 canSwitchView 会校验草稿守卫
    if (desktop && view.value === 'inspector' && canSwitchView()) view.value = 'timeline'
  }
  onMounted(() => {
    if (!isDesktop.value) applyTier(false)
  })
  watch(isDesktop, d => applyTier(d))
  // 抽屉里选中频道后自动收起(窄屏少一次手动关闭)
  watch(channelId, (next, prev) => {
    if (prev !== undefined && next !== prev && narrowUI.value) leftOpen.value = false
  })

  // 侧栏宽度拖拽调节(PaneSplitter;localStorage 持久化,双击复位到默认值)
  const LEFT_W_DEFAULT = 248
  const RIGHT_W_DEFAULT = 300
  const IDE_CHAT_W_DEFAULT = 380
  const leftWidth = useStorage('aw.harness.leftW', LEFT_W_DEFAULT)
  const rightWidth = useStorage('aw.harness.rightW', RIGHT_W_DEFAULT)
  const ideChatWidth = useStorage('aw.harness.ideChatW', IDE_CHAT_W_DEFAULT)
  const resizeLeft = (d: number): void => {
    leftWidth.value = Math.min(460, Math.max(220, leftWidth.value + d))
  }
  const resizeRight = (d: number): void => {
    rightWidth.value = Math.min(560, Math.max(240, rightWidth.value - d))
  }
  const resizeIdeChat = (d: number): void => {
    ideChatWidth.value = Math.min(620, Math.max(300, ideChatWidth.value - d))
  }
  // 初始化消毒:陈旧持久化值(超出合法范围/异常类型)夹取回默认邻域,防布局被历史脏数据撑坏
  resizeLeft(0)
  resizeRight(0)
  resizeIdeChat(0)

  // 视图切换(见文件头 CenterView):深链初始值 + 切换条选项 + 数字快捷键
  const initView = route.query.view
  // 兼容旧书签/通知:多会话页面已并入 chat，不再渲染独立 sessions 视图。
  const view = ref<CenterView>(
    initView === 'sessions'
      ? 'chat'
      : typeof initView === 'string' && VIEW_VALUES.has(initView)
        ? initView as CenterView
        : isDesktop.value ? 'ide' : 'chat',
  )
  if (isDesktop.value && view.value === 'ide') rightOpen.value = true
  watch(view, (next, previous) => {
    if (narrowUI.value) return
    if (next === 'ide') rightOpen.value = true
    else if (previous === 'ide') rightOpen.value = false
  })
  const viewOptions = computed(() => {
    const base = [
      { value: 'timeline', label: t('wsView.k3otu32010') },
      { value: 'chat', label: t('wsView.chat') },
      { value: 'ide', label: t('wsView.ide') },
      { value: 'lanes', label: t('wsView.lanes') },
      { value: 'board', label: t('wsView.k3ko7a8011') },
      { value: 'split', label: t('wsView.k3xbmo012') },
      { value: 'town', label: t('wsView.k1cz0pbw013') },
    ]
    // 窄屏「一次一区」:检查器不占侧栏,并入切换条(四区都由同一条承载)
    return narrowUI.value ? [...base, { value: 'inspector', label: t('wsView.inspector') }] : base
  })
  const onViewKey = (ev: KeyboardEvent): void => {
    if (ev.defaultPrevented) return
    // 窄屏抽屉:Esc 收起(与全站侧栏抽屉一致)
    if (ev.key === 'Escape' && narrowUI.value && leftOpen.value) {
      leftOpen.value = false
      return
    }
    if (ev.metaKey || ev.ctrlKey || ev.altKey) return
    // IME 组合中的按键不是视图切换意图
    if (ev.isComposing) return
    const t = ev.target as HTMLElement | null
    if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable)) return
    // 焦点仍在输入面时也不要切视图：提交后焦点短暂落在 body、或 IME 把 keydown
    // 派发到 body 时，数字会被误当快捷键（会话内提交任务后按 "1" 跳时间线的实测缺陷）。
    const active = document.activeElement as HTMLElement | null
    if (active && active !== document.body
      && (active.tagName === 'INPUT' || active.tagName === 'TEXTAREA' || active.isContentEditable)) return
    const next = VIEW_KEYS[ev.key]
    if (!next || !channelId.value) return
    ev.preventDefault()
    if (next !== view.value && canSwitchView()) view.value = next
  }
  onMounted(() => window.addEventListener('keydown', onViewKey))
  onBeforeUnmount(() => window.removeEventListener('keydown', onViewKey))

  return {
    mounted,
    narrowUI,
    leftOpen,
    rightOpen,
    leftWidth,
    rightWidth,
    ideChatWidth,
    resizeLeft,
    resizeRight,
    resizeIdeChat,
    LEFT_W_DEFAULT,
    RIGHT_W_DEFAULT,
    IDE_CHAT_W_DEFAULT,
    view,
    viewOptions,
    onViewKey,
  }
}
