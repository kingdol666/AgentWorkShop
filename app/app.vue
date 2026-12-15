<script setup lang="ts">
import { ConfigProvider, message, theme } from 'ant-design-vue'
import zhCN from 'ant-design-vue/es/locale/zh_CN'
import enUS from 'ant-design-vue/es/locale/en_US'
import BackendConnectionBanner from '~/components/backend/BackendConnectionBanner.vue'

const { locale, readingDensity } = useUiPreferences()
const store = useAppStore()
const config = useRuntimeConfig().public
const runtimeCfg = useRuntimeConfigStore()

// SSR 首帧 antd token 跟随服务端 theme.mode:store 默认深色,若服务端配置为浅色而客户端
// 挂载后才翻转,cssinjs 的 hash 相同样式不会重新注入,浅色下组件会缺 padding/格线等基础样式。
const site = useSiteConfig()
// 主题首帧一致性:用户偏好以 localStorage 为准,但服务端读不到 localStorage ——
// 用一枚一年期 cookie 做只读镜像(theme.client 写入),让 SSR 与客户端算出同一个算法。
// 否则服务端按 config.yml 渲浅色、客户端首帧翻深色,antd cssinjs 不会为同 hash 重注入,
// 深色下 a-radio-group / a-select 等会掉回默认样式(实测:模板库筛选器塌成竖排单选框)。
const themeCookie = useCookie<'dark' | 'light' | undefined>('aw-theme', {
  maxAge: 60 * 60 * 24 * 365,
  sameSite: 'lax',
  path: '/',
})
if (import.meta.server) {
  store.isDark = themeCookie.value ? themeCookie.value === 'dark' : (site.themeMode ?? 'dark') !== 'light'
}

const antdLocale = computed(() => (locale.value.startsWith('en') ? enUS : zhCN))

// 全局消息落点:antd 默认 top:8px 会压在 56px 页头上,遮住当前页名与右侧操作簇。
// 下移到页头之下,并限量 3 条,避免连续操作时叠成一片盖住整个画布。
if (import.meta.client) {
  message.config({ top: '70px', maxCount: 3 })
}

/** 将 hex 向白混合(lighten),供暗色模式强调色提亮 */
function mixWhite(hex: string, ratio: number): string {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex.trim())
  if (!m) return hex
  const n = Number.parseInt(m[1]!, 16)
  const r = Math.round(((n >> 16) & 255) * (1 - ratio) + 255 * ratio)
  const g = Math.round(((n >> 8) & 255) * (1 - ratio) + 255 * ratio)
  const b = Math.round((n & 255) * (1 - ratio) + 255 * ratio)
  return `#${((r << 16) | (g << 8) | b).toString(16).padStart(6, '0')}`
}

/** 将 hex 向黑混合(darken),供亮模式把品牌绿压深到实按钮可达对比 */
function mixBlack(hex: string, ratio: number): string {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex.trim())
  if (!m) return hex
  const n = Number.parseInt(m[1]!, 16)
  const f = 1 - ratio
  const r = Math.round(((n >> 16) & 255) * f)
  const g = Math.round(((n >> 8) & 255) * f)
  const b = Math.round((n & 255) * f)
  return `#${((r << 16) | (g << 8) | b).toString(16).padStart(6, '0')}`
}

/**
 * Agent Harness · Quiet Harness 主题(2026-11-29):
 *  - 默认不再用高饱和品牌色做全局主交互 —— 主操作 = 墨色(亮)/墨白(暗),
 *    与 Claude Desktop / Codex 这类 harness 的"安静外壳"一致;
 *  - 只有用户在设置页显式选择主题色(store.accent)时才回落到品牌色推导;
 *  - antd token 与 main.css 的暖纸/石墨令牌同源,避免两套灰阶并存。
 */
const accentBase = computed(() => store.accent ?? String(runtimeCfg.effective['theme.primaryColor'] ?? config.primaryColor))
/** 是否用户显式选色(否则走中性墨色主交互) */
const hasCustomAccent = computed(() => Boolean(store.accent))

const themeConfig = computed(() => {
  const dark = store.isDark
  // 自定义品牌色:亮压深/暗提亮保证对比;默认中性:亮墨色/暗墨白。
  const accent = hasCustomAccent.value
    ? (dark ? mixWhite(accentBase.value, 0.16) : mixBlack(accentBase.value, 0.46))
    : (dark ? '#e7e4dc' : '#1f1d1a')
  const paper = dark ? '#121211' : '#f7f6f3' // colorBgLayout(canvas)
  const raised = dark ? '#1b1b19' : '#ffffff' // colorBgContainer(surface card)
  const elevated = dark ? '#1e1e1c' : '#ffffff' // 弹层
  const inkText = dark ? '#eceae5' : '#171614'
  const inkSoft = dark ? '#b9b5ac' : '#55524b'
  const borderLine = dark ? '#3d3d39' : '#d3cec4'
  const borderSoft = dark ? '#2d2d2a' : '#e6e2da'
  const fillDeep = dark ? '#0e0e0d' : '#f1efeb'
  const fillFaint = dark ? 'rgba(236, 234, 229, 0.045)' : 'rgba(23, 22, 20, 0.04)'

  return {
    algorithm: dark ? theme.darkAlgorithm : theme.defaultAlgorithm,
    token: {
      colorPrimary: accent,
      colorInfo: dark ? '#7fa8ce' : '#3e5c7e',
      colorError: dark ? '#e8897c' : '#a83f34',
      colorLink: accent,
      borderRadius: 8,
      // 与 main.css --font-body 同源:Geist Variable(实际加载的字体;中文回退系统栈)
      fontFamily: `'Geist Variable', -apple-system, 'PingFang SC', 'Microsoft YaHei', 'Segoe UI', sans-serif`,
      colorBgLayout: paper,
      colorBgContainer: raised,
      colorBgElevated: elevated,
      colorText: inkText,
      colorTextSecondary: inkSoft,
      colorTextPlaceholder: dark ? 'rgba(148, 143, 133, 0.7)' : 'rgba(111, 107, 98, 0.7)',
      colorBorder: borderLine,
      colorBorderSecondary: borderSoft,
      colorFillQuaternary: fillFaint,
      colorSplit: borderSoft,
      // 实心主按钮文字色:亮=墨底白字;暗=墨白底墨字
      colorTextLightSolid: dark ? '#131312' : '#ffffff',
      controlOutline: dark ? 'rgba(236, 234, 229, 0.22)' : 'rgba(31, 29, 26, 0.16)',
      lineWidth: 1,
    },
    components: {
      Card: {
        headerBg: 'transparent',
        headerFontSize: 15,
      },
      Button: {
        primaryShadow: 'none',
        defaultShadow: 'none',
        dangerShadow: 'none',
        fontWeight: 500,
      },
      Table: {
        headerBg: fillDeep,
        headerColor: inkText,
        headerSplitColor: 'transparent',
        rowHoverBg: dark ? 'rgba(232, 238, 248, 0.035)' : 'rgba(12, 10, 9, 0.03)',
      },
      Descriptions: {
        labelBg: fillFaint,
      },
      Modal: {
        titleFontSize: 18,
      },
    },
  }
})

// 静态弹窗（Modal.confirm / message）挂在页面树之外，读不到模板里的 <a-config-provider>，
// 会退回 antd 默认主题和「取 消」自动空格。4.2.6 的 ConfigProvider.config 类型只声明了
// theme，但实现把传入项原样作为 Provider props 使用，所以这里同步同一份配置。
watchEffect(() => {
  if (import.meta.client) {
    ConfigProvider.config({
      theme: themeConfig.value,
      locale: antdLocale.value,
      autoInsertSpaceInButton: false,
    } as Parameters<typeof ConfigProvider.config>[0])
  }
})

// 强调色注入为 CSS 变量,供自定义样式消费(实时响应设置页换色)。
// 默认(未显式选色)注入中性墨色,与 main.css 的 --accent/--accent-strong 同值,
// 不再让 config.yml 的品牌色覆盖全局主交互。
const accentStrong = computed(() =>
  hasCustomAccent.value
    ? (store.isDark ? mixWhite(accentBase.value, 0.3) : mixBlack(accentBase.value, 0.58))
    : (store.isDark ? '#ffffff' : '#0b0b0a'),
)

useHead({
  htmlAttrs: {
    'lang': locale,
    'data-reading-density': readingDensity,
    'class': computed(() => store.isDark ? 'dark' : ''),
    'style': computed(() => [
      `--color-primary: ${hasCustomAccent.value ? accentBase.value : (store.isDark ? '#e7e4dc' : '#1f1d1a')}`,
      `--accent: ${hasCustomAccent.value ? (store.isDark ? mixWhite(accentBase.value, 0.16) : mixBlack(accentBase.value, 0.46)) : (store.isDark ? '#e7e4dc' : '#1f1d1a')}`,
      `--accent-strong: ${accentStrong.value}`,
      `--on-accent: ${store.isDark ? '#131312' : '#ffffff'}`,
    ]),
  },
})
</script>

<template>
  <a-config-provider
    :locale="antdLocale"
    :theme="themeConfig"
    :auto-insert-space-in-button="false"
  >
    <NuxtLayout>
      <NuxtPage />
    </NuxtLayout>
    <BackendConnectionBanner />
  </a-config-provider>
</template>
