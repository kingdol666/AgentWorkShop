<script setup lang="ts">
import { theme } from 'ant-design-vue'
import { useUserStore } from '~/stores/workshop/user'
import { useAuthUiStore } from '~/stores/workshop/auth-ui'
// 登录对话框(AppHeaderLoginModal)走 Nuxt 组件自动导入:app-header/ 目录前缀名,
// 模板里勿写相对 import —— 显式 import 会被组件变换覆盖为 resolveComponent('LoginModal'),
// 注册表无此名 → 静默渲染为空(实测坑)。

// 响应式 token:随 ConfigProvider 算法(亮/暗)自动切换,注入 CSS 变量供布局子组件消费
const { token } = theme.useToken()
const site = useSiteConfig()
const userStore = useUserStore()
const authUi = useAuthUiStore()
const { t } = useI18n()

// 注:模板里的 <a-layout> 显式带 has-sider。antd 默认靠运行时探测子 Sider 来加
// .ant-layout-has-sider,而服务端没有 mount 阶段 → SSR 输出不含该类、客户端水合后才补上,
// 既是 hydration mismatch,也是首帧到水合之间的布局跳变(该类决定 flex-direction)。
// 显式声明后两侧类名一致,警告与跳变同时消失。
</script>

<template>
  <a-layout
    class="app-layout"
    has-sider
  >
    <a
      class="app-skip-link"
      href="#main-content"
    >跳到主要内容</a>
    <AppSidebar />

    <a-layout
      class="app-main"
      :style="{
        'background': 'transparent',
        '--app-bg-container': token?.colorBgContainer,
        '--app-bg-layout': token?.colorBgLayout,
        '--app-text': token?.colorText,
        '--app-text-secondary': token?.colorTextSecondary,
        '--app-border': token?.colorBorderSecondary,
        '--app-fill': token?.colorFillQuaternary,
        '--app-header-h': '56px',
        '--app-footer-h': '46px',
      }"
    >
      <AppHeader />

      <!-- 访客横幅(F2 修复):匿名可浏览(数据隔离为 0),但给出进门通道 -->
      <ClientOnly>
        <div
          v-if="!userStore.isLoggedIn && !authUi.open"
          class="guest-banner"
        >
          <span>{{ t('header.guestBanner') }}</span>
          <a-button
            size="small"
            type="primary"
            @click="authUi.openLogin('anonymous')"
          >
            {{ t('header.login') }}
          </a-button>
        </div>
      </ClientOnly>

      <a-layout-content
        id="main-content"
        class="app-content"
        tabindex="-1"
      >
        <slot />
      </a-layout-content>

      <a-layout-footer
        class="app-footer"
        :style="{ color: token?.colorTextSecondary }"
      >
        <span class="footer-title aw-serif-accent">{{ site.title }}</span>
        <span class="sep">/</span>
        <span>mode={{ site.mode }}</span>
        <!-- 右下角:版本 + 开源地址 + 文档(弱化铭牌,hover 才现交互态) -->
        <span class="footer-corner">
          <span>v{{ site.version }}</span>
          <span class="sep">·</span>
          <a
            class="footer-link"
            href="https://github.com/kingdol666/AgentWorkShop"
            target="_blank"
            rel="noopener"
          >GitHub</a>
          <span class="sep">·</span>
          <a
            class="footer-link"
            href="https://kingdol666.github.io/AgentWorkShop/"
            target="_blank"
            rel="noopener"
          >Docs</a>
        </span>
      </a-layout-footer>
    </a-layout>

    <!-- 全局噪点:抵消数字平面冷感(固定覆盖,不挡交互) -->
    <span
      class="aw-noise"
      aria-hidden="true"
    />

    <!-- 全局登录对话框(F2 修复):主壳任何页面均可原地登录 -->
    <AppHeaderLoginModal />
  </a-layout>
</template>

<style scoped>
/* 跳至主内容:键盘首个焦点,平时移出视口,聚焦即现 */
.app-skip-link {
  position: fixed;
  top: 8px;
  left: 8px;
  z-index: 1000;
  padding: 8px 12px;
  font-size: 13px;
  color: var(--on-accent);
  background: var(--accent);
  border-radius: 8px;
  transform: translateY(-160%);
  transition: transform var(--transition-fast);
}

.app-skip-link:focus-visible {
  transform: translateY(0);
  outline: 2px solid var(--focus-ring);
  outline-offset: 2px;
}

.guest-banner {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 12px;
  padding: 6px 16px;
  font-size: 12.5px;
  color: var(--app-text-secondary, inherit);
  border-bottom: 1px solid var(--app-border, transparent);
  background: var(--app-fill, transparent);
}

/* ⚠️ 布局骨架**自持**:不依赖 antd cssinjs 的注入时机。
 * 实测复现:某些进入路径下 .app-layout 拿不到 .ant-layout 的 `display:flex`
 * (计算值 display:block),于是 aside(position:sticky; height:100vh)与 .app-main
 * 变成块级上下堆叠 —— 内容被推到 y=1050(整整一个视口之下),整页"掉到折叠线以下"。
 * 这与项目已记录的"主题不一致导致 cssinjs 不重注入"是同一类问题。
 * 骨架的 display/flex-direction 是**结构性**的,不该由运行时样式注入决定成败;
 * 在这里显式声明后,即使 antd 样式迟到/缺失,页面结构也始终正确。
 * (特异度 .app-layout[data-v-*] = 0,2,0 > .ant-layout = 0,1,0,稳定胜出) */
.app-layout {
  display: flex;
  flex-direction: row;
  min-height: 100vh;
  background: transparent;
}

.app-main {
  position: relative;
  display: flex;
  flex-direction: column;
  flex: 1 1 auto;
  min-width: 0;
  min-height: 100vh;
}

.app-content {
  flex: 1;
  margin: 16px 20px 0;
  padding: 4px;
}

/* 页脚:mono 铭牌行(固定高度,供 harness 页计算视口高度);壳层玻璃收边 */
.app-footer {
  position: relative;
  background: var(--mat-chrome-bg);
  backdrop-filter: var(--vibrancy-chrome);
  border-top: 1px solid var(--line);
  display: flex;
  gap: 10px;
  align-items: center;
  justify-content: center;
  height: var(--app-footer-h);
  padding: 0 50px;
  font-family: var(--font-mono);
  font-size: 11px;
  letter-spacing: 0.08em;
  text-align: center;
}

.app-footer .sep {
  color: var(--ink-faint);
}

.footer-title {
  font-size: 13px;
}

/* 右下角铭牌:版本/开源地址/文档 —— 与中央铭牌同色系弱化,hover 才亮起,不抢视觉 */
.footer-corner {
  position: absolute;
  right: 24px;
  bottom: 0;
  display: inline-flex;
  gap: 8px;
  align-items: center;
  height: 100%;
  color: var(--ink-faint);
  font-size: 11px;
  letter-spacing: 0.06em;
}

.footer-corner .footer-link {
  color: inherit;
  text-decoration: none;
  border-bottom: 1px solid transparent;
  transition: color 0.15s ease, border-color 0.15s ease;
}

.footer-corner .footer-link:hover {
  color: inherit;
  opacity: 0.85;
  border-bottom-color: currentColor;
}

/* 手持命中区:页脚是 46px 高,链接补到 40px 命中高度 */
@media (pointer: coarse) {
  .footer-corner .footer-link {
    display: inline-flex;
    align-items: center;
    min-height: 40px;
  }
}

/* v6 page frame: keep every business page on the same readable canvas. */
.app-content {
  position: relative;
  isolation: isolate;
}

.app-content::before {
  position: absolute;
  top: -16px;
  right: 0;
  left: 0;
  z-index: -1;
  height: 1px;
  pointer-events: none;
  content: '';
  background: linear-gradient(90deg, transparent, color-mix(in srgb, var(--line) 78%, transparent), transparent);
}

.guest-banner {
  min-height: 40px;
  background: color-mix(in srgb, var(--paper-raised) 72%, transparent);
  box-shadow: inset 0 -1px 0 color-mix(in srgb, var(--line) 75%, transparent);
}

@media (max-width: 639px) {
  .app-content::before { top: -10px; }
}

/* 手机(≤640):页脚只留中央品牌铭牌。右侧版本/GitHub/Docs 与中央铭牌
   在 390px 下会相互叠字(实测),这些入口在设置页与侧栏仍可达。 */
@media (max-width: 640px) {
  .footer-corner {
    display: none;
  }

  .app-footer {
    padding: 0 12px;
    font-size: 11px;
  }

  .footer-title {
    font-size: 12px;
  }
}
</style>
