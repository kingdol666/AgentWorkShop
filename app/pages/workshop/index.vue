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
import WorkspaceEmpty from '@/app/components/workshop/workbench/WorkspaceEmpty.vue'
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
</script>

<template>
  <div class="page">
    <!-- 首登强制改密门:admin 建号/重置后弹出,改密成功前不得进入工作台 -->
    <ChangePasswordModal />
    <!-- 登录门 -->
    <AuthGate
      v-if="!userStore.isLoggedIn"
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

          <!-- 已有工作区时保留一个"新建"占位砖:网格不留整列空白,
               新建入口也始终在视线内(页头按钮之外的第二落点)。 -->
          <button
            v-if="wsStore.workspaces.length > 0 && ready"
            type="button"
            class="ws-add"
            @click="createOpen = true"
          >
            <span class="ws-add-plus i-tabler-plus" />
            <span class="ws-add-title">{{ t('wsHome.newWs') }}</span>
            <span class="ws-add-sub">{{ t('wsHome.newWsHint') }}</span>
          </button>

          <WorkspaceEmpty
            v-if="wsStore.workspaces.length === 0 && ready"
            @create="createOpen = true"
          />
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

/* 卡片/空态/页头/登录门的规则都随各自的标记搬进了 components/workshop/workbench/*
   (scoped 编译成 .x[data-v-<scopeId>],样式必须与拥有该元素的标记同址);
   这里只剩页面自己的外壳类。 */
.grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(min(100%, 320px), 1fr));
  gap: clamp(12px, 2vw, 20px);
}

@media (max-width: 640px) {
  .grid { grid-template-columns: minmax(0, 1fr); }
}

/* 新建占位砖:与工作区卡同高同圆角,虚线边界表明"这里还能放一个" */
.ws-add {
  display: flex;
  flex-direction: column;
  gap: 6px;
  align-items: center;
  justify-content: center;
  min-height: 196px;
  padding: 22px;
  font-family: var(--font-body);
  color: var(--ink-faint);
  cursor: pointer;
  background: var(--surface-sunken);
  border: 1px dashed var(--line-strong);
  border-radius: var(--radius-shell);
  transition:
    color var(--transition-fast),
    border-color var(--transition-fast),
    background var(--transition-fast);
}

.ws-add:hover {
  color: var(--ink-soft);
  background: var(--hover-tint);
  border-color: color-mix(in srgb, var(--line-strong) 55%, var(--accent) 45%);
}

.ws-add:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: 3px; }

.ws-add-plus {
  display: grid;
  width: 38px;
  height: 38px;
  margin-bottom: 4px;
  place-items: center;
  font-size: 19px;
  color: var(--ink-soft);
  background: var(--paper-raised);
  border: 1px solid var(--line);
  border-radius: var(--radius-control);
}

.ws-add-title {
  font-size: 14px;
  font-weight: 600;
  color: var(--ink);
}

.ws-add-sub {
  font-size: 12px;
  color: var(--ink-faint);
  overflow-wrap: anywhere;
}
</style>
