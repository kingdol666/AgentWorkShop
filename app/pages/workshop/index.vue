<script setup lang="ts">
/**
 * Workspace 总览(用户级隔离):
 * - 未登录 → 注册/登录门(用户 token = 管理 API 凭证)
 * - 已登录 → workspace 卡片墙(服务端持久化;按用户隔离)+ 实时状态徽标
 *
 * 本页只做编排:登录门状态与动作在 ./composables/useWorkbenchAuth,workspace 加载 /
 * channel 订阅 / 新建 / 删除 / 卡片摘要在 ./composables/useWorkbenchWorkspaces,
 * 展示件在 components/workshop/workbench/**;样式随各自的标记进组件
 * (scoped 编译成 .x[data-v-<scopeId>],不能外移成公共 css)。
 *
 * ⚠️ 两个 composable 都必须在**页面 setup 期**调用(各一次):useWorkshopWs 的心跳
 * onMounted、needsSetup 的 onMounted 探测、channel 订阅的 watch 都注册在页面实例上。
 * 把这些调用挪进子组件会让副作用跟随子组件的挂载时机注册,页面也不再持有订阅引用计数。
 */
import AuthGate from '@/app/components/workshop/workbench/AuthGate.vue'
import ChangePasswordModal from '@/app/components/workshop/workbench/ChangePasswordModal.vue'
import CreateWorkspaceModal from '@/app/components/workshop/workbench/CreateWorkspaceModal.vue'
import WorkbenchHead from '@/app/components/workshop/workbench/WorkbenchHead.vue'
import WorkspaceCard from '@/app/components/workshop/workbench/WorkspaceCard.vue'
import { useWorkbenchAuth } from './composables/useWorkbenchAuth'
import { useWorkbenchWorkspaces } from './composables/useWorkbenchWorkspaces'

const { t } = useI18n()

definePageMeta({ layout: 'default' })

const {
  userStore,
  authTab,
  authName,
  authEmail,
  authPassword,
  authTokenInput,
  authLoading,
  needsSetup,
  allowRegister,
  doRegister,
  doLogin,
  doLoginWithToken,
  doLogout,
} = useWorkbenchAuth()
const { wsStore, ready, createOpen, createName, createLoading, create, remove, channelSummary } = useWorkbenchWorkspaces()

/** 卡片两个入口(摘要行 / 底部主按钮)共用同一跳转 */
const openWorkspace = (id: string): void => {
  navigateTo(`/workshop/w/${id}`)
}

useHead({ title: () => t('titles.workshop') })

// The browser restores its session before hydration. Keep both initial trees identical.
const mounted = useMounted()
</script>

<template>
  <div class="page">
    <!-- 首登强制改密门:admin 建号/重置后弹出,改密成功前不得进入工作台 -->
    <ChangePasswordModal />
    <!-- 登录门 -->
    <AwStateBlock
      v-if="!mounted"
      state="loading"
    />
    <AuthGate
      v-else-if="!userStore.isLoggedIn"
      v-model:active-tab="authTab"
      v-model:name="authName"
      v-model:email="authEmail"
      v-model:password="authPassword"
      v-model:token-input="authTokenInput"
      :loading="authLoading"
      :needs-setup="needsSetup"
      :allow-register="allowRegister"
      @register="doRegister"
      @login="doLogin"
      @login-with-token="doLoginWithToken"
    />

    <!-- 工作区(已登录) -->
    <template v-else>
      <WorkbenchHead
        :user-name="userStore.user?.name"
        @logout="doLogout"
        @new-workspace="createOpen = true"
      />

      <a-spin :spinning="!ready">
        <div class="grid">
          <WorkspaceCard
            v-for="ws in wsStore.workspaces"
            :key="ws.id"
            :workspace="ws"
            :channels="channelSummary(ws.channelIds)"
            @open="openWorkspace"
            @remove="remove"
          />

          <section
            v-if="wsStore.workspaces.length === 0 && ready"
            class="ws-empty"
          >
            <span
              class="i-tabler-layout-2 ws-empty-icon"
              aria-hidden="true"
            />
            <h2>{{ t('wsHome.emptyTitle') }}</h2>
            <p>{{ t('wsHome.emptySub') }}</p>
          </section>
        </div>
      </a-spin>

      <CreateWorkspaceModal
        v-model:open="createOpen"
        v-model:name="createName"
        :loading="createLoading"
        @ok="create"
      />
    </template>
  </div>
</template>

<style scoped>
.page { width: 100%; max-width: 1240px; min-width: 0; margin: 0 auto; }

.grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(min(100%, 320px), 1fr));
  gap: clamp(12px, 2vw, 20px);
}

@media (max-width: 640px) {
  .grid { grid-template-columns: minmax(0, 1fr); }
}

.ws-empty {
  display: grid;
  grid-column: 1 / -1;
  gap: 8px;
  place-items: center;
  padding: 40px 18px;
  color: var(--ink-soft);
  text-align: center;
  background: var(--surface-card);
  border: 1px dashed var(--line-strong);
  border-radius: var(--radius-shell);
}

.ws-empty-icon { font-size: 26px; }
.ws-empty h2 { margin: 0; font: 600 20px/1.25 var(--font-display); color: var(--ink); }
.ws-empty p { max-width: 46ch; margin: 0; font-size: 13px; line-height: 1.55; }
</style>
