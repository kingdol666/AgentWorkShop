<script setup lang="ts">
import { ConfigProvider, message, theme } from 'ant-design-vue'
import zhCN from 'ant-design-vue/es/locale/zh_CN'
import enUS from 'ant-design-vue/es/locale/en_US'
import { useUserStore } from '~/stores/workshop/user'
import BackendConnectionBanner from '~/components/backend/BackendConnectionBanner.vue'

const { locale, readingDensity } = useUiPreferences()
const store = useAppStore()
// DAQ/DCW and task stores are shared for the lifetime of the tab. Never paint
// the previous user's cached views while a different account is signing in.
const identity = useUserStore()
const switchingAccount = ref(false)
const reloadAccount = () => window.location.reload()
if (import.meta.client) {
  let owner: string | undefined
  watch(() => identity.user?.id, (id) => {
    if (!id || switchingAccount.value) return
    if (owner && owner !== id) {
      switchingAccount.value = true
      reloadAccount()
    }
    owner = id
  }, { immediate: true, flush: 'sync' })
}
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

// Keep Ant Design, the app shell and the session renderer in sync, including custom colors.
const accentBase = computed(() => store.accent ?? String(runtimeCfg.effective['theme.primaryColor'] ?? config.primaryColor))
const primary = computed(() => {
  if (!store.accent) return store.isDark ? '#6dd8ca' : '#08766e'
  return store.isDark ? mixWhite(accentBase.value, 0.16) : mixBlack(accentBase.value, 0.46)
})

const themeConfig = computed(() => {
  const dark = store.isDark
  const accent = primary.value
  const paper = dark ? '#141a20' : '#f5f8fa' // colorBgLayout(canvas)
  const raised = dark ? '#1c252d' : '#ffffff' // colorBgContainer(surface card)
  const elevated = dark ? '#23303a' : '#ffffff' // 弹层
  const inkText = dark ? '#eef3f6' : '#192b36'
  const inkSoft = dark ? '#c2cfd9' : '#405767'
  const borderLine = dark ? '#50616e' : '#c3d0d9'
  const borderSoft = dark ? '#35444f' : '#dee6eb'
  const fillDeep = dark ? '#10171e' : '#ecf2f5'
  const fillFaint = dark ? 'rgba(225, 237, 245, 0.045)' : 'rgba(25, 43, 54, 0.04)'

  return {
    algorithm: dark ? theme.darkAlgorithm : theme.defaultAlgorithm,
    token: {
      colorPrimary: accent,
      colorInfo: dark ? '#9ec9ff' : '#2c639f',
      colorError: dark ? '#ffa398' : '#ad3d33',
      colorLink: accent,
      borderRadius: 8,
      // 与 main.css --font-body 同源:Geist Variable(实际加载的字体;中文回退系统栈)
      fontFamily: `'Geist Variable', -apple-system, 'PingFang SC', 'Microsoft YaHei', 'Segoe UI', sans-serif`,
      colorBgLayout: paper,
      colorBgContainer: raised,
      colorBgElevated: elevated,
      colorText: inkText,
      colorTextSecondary: inkSoft,
      colorTextPlaceholder: dark ? '#9ab1c0' : '#607584',
      colorBorder: borderLine,
      colorBorderSecondary: borderSoft,
      colorFillQuaternary: fillFaint,
      colorSplit: borderSoft,
      // 实心主按钮文字色:深色按钮配浅字，浅色按钮配深字
      colorTextLightSolid: dark ? '#12262b' : '#ffffff',
      controlOutline: dark ? 'rgba(225, 237, 245, 0.22)' : 'rgba(8, 118, 110, 0.16)',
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

useHead({
  htmlAttrs: {
    'lang': locale,
    'data-reading-density': readingDensity,
    'class': computed(() => store.isDark ? 'dark' : ''),
    'style': computed(() => store.accent
      ? {
          '--color-primary': accentBase.value,
          '--accent': primary.value,
          '--accent-strong': store.isDark ? mixWhite(accentBase.value, 0.3) : mixBlack(accentBase.value, 0.58),
          '--accent-soft': 'color-mix(in srgb, var(--accent) 10%, var(--paper-raised))',
        }
      : undefined),
  },
})
</script>

<template>
  <a-config-provider
    :locale="antdLocale"
    :theme="themeConfig"
    :auto-insert-space-in-button="false"
  >
    <NuxtLayout v-if="!switchingAccount">
      <NuxtPage />
    </NuxtLayout>
    <main
      v-else
      class="account-reload"
    >
      <a-button
        type="primary"
        @click="reloadAccount"
      >
        {{ $t('common.reloadAccount') }}
      </a-button>
    </main>
    <BackendConnectionBanner />
  </a-config-provider>
</template>

<style scoped>
.account-reload { display: grid; min-height: 100dvh; place-items: center; }
</style>
