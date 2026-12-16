/**
 * 运行时配置客户端插件 —— 设置热重载落地层。
 * - 启动:拉取服务端设置快照 → 订阅 SSE（UI/CLI/文件任意写入实时同步）
 * - live 应用:标题、主题模式、主题色、默认语言随有效值变化即时生效
 *   · 主题模式/主题色仅当用户未在设置页手动覆盖时跟随（用户本地偏好优先）
 */
import { useRuntimeConfigStore } from '~/stores/runtime-config'
import { useAppStore } from '~/stores/app'
import { useUserStore } from '~/stores/workshop/user'

export default defineNuxtPlugin(() => {
  if (!import.meta.client) return
  const store = useRuntimeConfigStore()
  const appStore = useAppStore()
  const userStore = useUserStore()

  // 主题模式:服务端 runtime 默认只对"从未显式选择过"的会话生效。
  // 一旦用户在设置页/页头切过一次(toggleDark 置 themeTouched),本地偏好即锁定,
  // 服务端 theme.mode 的热更新不再夺走控制权 —— 否则每次刷新都被默认值冲掉。
  watch(
    () => store.effective['theme.mode'],
    (v) => {
      if (v !== 'light' && v !== 'dark') return
      if (appStore.themeTouched) return
      const target = v === 'dark'
      if (appStore.isDark !== target) appStore.isDark = target
    },
    { immediate: true },
  )

  // 标题:实时反映 app.title
  watch(
    () => store.effective['app.title'],
    (v, old) => {
      if (typeof v === 'string' && v && v !== old) document.title = v
    },
    { immediate: true },
  )

  // 主题色:app.vue 的 accentBase 优先读 store.accent 本地偏好，
  // 其次 runtime 有效主题色 —— store 在登录后/admin·editor 角色恢复时拉取并订阅 SSE;
  // 退出登录时断开 SSE。此前只在启动时拉一次:通过 /workshop 登录不会重载,
  // 设置一直为空且 SSE 仍停留在旧连接上。
  watch(
    () => [userStore.sessionReady, userStore.user?.id, userStore.user?.role] as const,
    () => {
      const role = userStore.user?.role
      if (userStore.user && userStore.sessionReady && (role === 'admin' || role === 'editor')) {
        void store.fetchAll().catch(() => {})
        store.startEvents()
      }
      else if (!userStore.user && userStore.sessionReady) {
        store.stopEvents()
      }
    },
    { immediate: true },
  )

  // i18n 默认语言:仅当用户未在本地选择过语言时跟随 runtime 默认
  const LOCAL_LOCALE_KEY = 'aw.locale'
  try {
    if (!window.localStorage.getItem(LOCAL_LOCALE_KEY)) {
      const locale = store.effective['i18n.defaultLocale']
      if (locale === 'zh-CN' || locale === 'en') {
        const { setLocale } = useI18n()
        void setLocale(locale)
      }
    }
  }
  catch { /* localStorage 不可用则跳过 */ }
})
