<script setup lang="ts">
/**
 * 工作台页头(已登录态):kicker + 大标题 + 用户名描述 + 库链接行 + 新建 workspace 主 CTA。
 * 无状态展示件:用户名由页面传入,登出/新建只上报点击(弹窗开合由页面持有);
 * 库链接是纯导航,沿用全局 navigateTo(与拆分前同一批路径)。
 */
defineProps<{
  /** 当前登录用户名(userStore.user?.name;未登录时页面不渲染本组件) */
  userName?: string
}>()

/** 注意:必须把 defineEmits 的返回值赋给 emit —— 模板里的 `emit(...)` 才解析得到(setup 绑定) */
const emit = defineEmits<{
  logout: []
  newWorkspace: []
}>()
</script>

<template>
  <div class="aw-page-head">
    <div>
      <p class="aw-kicker">
        workshop / overview
      </p>
      <h1>Workshop {{ $t('wsHome.k3n4m5c025') }}</h1>
      <p class="sub">
        <ClientOnly>{{ userName }}</ClientOnly> {{ $t('wsHome.ke16e53026') }}
      </p>
    </div>
    <div class="head-acts">
      <nav
        class="lib-links"
        data-testid="lib-nav"
        :aria-label="$t('wsHome.libraryNav')"
      >
        <button
          type="button"
          class="lib-link"
          @click="navigateTo('/workshop/agents')"
        >
          <span
            class="i-tabler-template lib-icon"
            aria-hidden="true"
          />
          <span>{{ $t('wsHome.k3pa5h4013') }}</span>
        </button>
        <button
          type="button"
          class="lib-link"
          @click="navigateTo('/workshop/teams')"
        >
          <span
            class="i-tabler-users-group lib-icon"
            aria-hidden="true"
          />
          <span>{{ $t('wsHome.k3svl8y014') }}</span>
        </button>
        <button
          type="button"
          class="lib-link"
          @click="navigateTo('/workshop/channel-templates')"
        >
          <span
            class="i-tabler-layout-grid lib-icon"
            aria-hidden="true"
          />
          <span>Channel {{ $t('wsHome.k41ds5027') }}</span>
        </button>
        <button
          type="button"
          class="lib-link"
          @click="navigateTo('/workshop/schedules')"
        >
          <span
            class="i-tabler-clock-bolt lib-icon"
            aria-hidden="true"
          />
          <span>{{ $t('titles.schedules') }}</span>
        </button>
        <button
          type="button"
          class="lib-link"
          @click="navigateTo('/tokens')"
        >
          <span
            class="i-tabler-key lib-icon"
            aria-hidden="true"
          />
          <span>API Token</span>
        </button>
        <span
          class="lib-sep"
          aria-hidden="true"
        />
        <button
          type="button"
          class="lib-link is-danger"
          @click="emit('logout')"
        >
          <span
            class="i-tabler-logout lib-icon"
            aria-hidden="true"
          />
          <span>{{ $t('wsHome.k484e7015') }}</span>
        </button>
      </nav>
      <div class="head-cta">
        <!-- 项目中心：Project 层的前端入口（与"新建工作区"并置，工作台首页即可达） -->
        <button
          class="aw-pill outline im"
          data-testid="goto-projects"
          @click="navigateTo('/projects')"
        >
          <span class="i-tabler-briefcase im-pop" />
          项目中心
        </button>
        <button
          class="aw-pill im"
          @click="emit('newWorkspace')"
        >
          <span class="i-tabler-plus im-pop" />
          {{ $t('wsHome.newWs') }}
        </button>
      </div>
    </div>
  </div>
</template>

<style scoped>
.aw-page-head {
  align-items: end;
  gap: 18px 24px;
  padding-block: 10px 20px;
  margin-bottom: 24px;
}

.aw-page-head h1 { font-size: clamp(25px, 3vw, 36px); }
.sub { margin: 8px 0 0; font-size: 13px; line-height: 1.55; color: var(--ink-faint); }

.head-acts {
  display: flex;
  flex-direction: column;
  gap: 10px;
  align-items: flex-end;
  min-width: 0;
  max-width: 100%;
}

.head-cta { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
.head-cta .aw-pill { justify-content: center; min-height: 36px; }

.lib-links {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
  align-items: center;
  padding: 4px;
  background: var(--surface-sunken);
  border: 1px solid var(--line);
  border-radius: var(--radius-panel);
}

.lib-link {
  display: inline-flex;
  gap: 6px;
  align-items: center;
  min-width: 0;
  min-height: 32px;
  padding: 5px 9px;
  font: 550 12.5px/1.3 var(--font-body);
  color: var(--ink-soft);
  text-align: start;
  cursor: pointer;
  background: transparent;
  border: 1px solid transparent;
  border-radius: var(--radius-control);
}

.lib-icon { flex: none; font-size: 15px; color: currentColor; }
.lib-link:hover { color: var(--ink); background: var(--paper-raised); border-color: var(--line); }
.lib-link:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: 1px; }
.lib-link.is-danger { color: var(--tone-danger-dot); }
.lib-link.is-danger:hover { background: var(--tone-danger-bg); border-color: transparent; }
.lib-sep { width: 1px; height: 18px; margin: 0 2px; background: var(--line); }

@media (max-width: 900px) {
  .aw-page-head { align-items: stretch; }
  .head-acts { align-items: stretch; }
  .head-cta .aw-pill { flex: 1 1 120px; }
}

@media (max-width: 640px) {
  .aw-page-head { padding-block: 4px 14px; margin-bottom: 16px; }
  .lib-links { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .lib-link { min-height: 40px; overflow-wrap: anywhere; }
  .lib-sep { display: none; }
}

@media (pointer: coarse) {
  .lib-link, .head-cta .aw-pill { min-height: 44px; }
}
</style>
