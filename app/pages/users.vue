<script setup lang="ts">
/**
 * 用户管理页(仅 admin):真实数据源 GET /api/users(其余角色 → 403 门禁视图)。
 * 角色 admin/editor/user;状态 active/disabled;支持角色调整、启停、删除。
 */
import { message, Modal } from 'ant-design-vue'
import { useUserStore } from '../stores/workshop/user'
import { narrowFetch } from '../stores/workshop/narrow-fetch'
import { apiErrorMessage } from '../utils/api-error'

const { t } = useI18n()
const userStore = useUserStore()

interface UserRecord {
  id: string
  name: string
  email: string
  role: 'admin' | 'editor' | 'user'
  status: 'active' | 'disabled'
  createdAt: string
}
interface ApiEnvelope<T> { code: number | string, message: string, data: T | null }

const loading = ref(false)
const users = ref<UserRecord[]>([])
const keyword = ref('')
const authHeaders = computed(() => userStore.authHeaders())

const load = async (): Promise<void> => {
  if (!userStore.isAdmin) return
  loading.value = true
  try {
    const res = await narrowFetch<ApiEnvelope<{ items: UserRecord[] }>>('/api/users', {
      headers: authHeaders.value,
      query: { pageSize: 100, keyword: keyword.value || undefined },
    })
    users.value = res.data?.items ?? []
  }
  catch (e) {
    message.error(apiErrorMessage(e, t('users.k1br33vc006')))
  }
  finally {
    loading.value = false
  }
}
watch(() => userStore.isLoggedIn, (v) => {
  if (v) void load()
}, { immediate: true })

const roleColor: Record<UserRecord['role'], string> = {
  admin: 'volcano',
  editor: 'blue',
  user: 'default',
}

const columns = computed(() => [
  { title: t('users.name'), dataIndex: 'name', key: 'name' },
  { title: t('users.email'), dataIndex: 'email', key: 'email' },
  { title: t('users.role'), dataIndex: 'role', key: 'role', width: 110 },
  { title: t('common.status'), dataIndex: 'status', key: 'status', width: 90 },
  { title: t('users.created'), dataIndex: 'createdAt', key: 'createdAt', width: 150 },
  { title: t('common.actions'), key: 'action', width: 220 },
])

function roleLabel(role: UserRecord['role']) {
  return t(`users.role${role.charAt(0).toUpperCase()}${role.slice(1)}`)
}

// 角色变更 = 权限面突变:先确认再落盘(交互宪法 §2-1);同值变更不弹窗
const changeRole = (u: UserRecord, role: UserRecord['role']): void => {
  if (role === u.role) return
  Modal.confirm({
    title: t('users.roleConfirm', { p0: u.name, p1: roleLabel(role) }),
    okText: t('common.confirm'),
    cancelText: t('common.cancel'),
    onOk: () => applyRole(u, role),
  })
}

const applyRole = async (u: UserRecord, role: UserRecord['role']): Promise<void> => {
  try {
    await narrowFetch<ApiEnvelope<unknown>>(`/api/users/${u.id}`, {
      method: 'PUT',
      headers: authHeaders.value,
      body: { role },
    })
    message.success(t('users.krkb23h011', { p0: u.name, p1: role }))
    void load()
  }
  catch (e) {
    message.error(apiErrorMessage(e, t('users.k1enhqn3007')))
  }
}

const toggleStatus = async (u: UserRecord): Promise<void> => {
  const status = u.status === 'active' ? 'disabled' : 'active'
  try {
    await narrowFetch<ApiEnvelope<unknown>>(`/api/users/${u.id}`, {
      method: 'PUT',
      headers: authHeaders.value,
      body: { status },
    })
    message.success(t('users.k1u7u12g012', { p0: u.name, p1: status === 'active' ? t('users.k3xhfg009') : t('users.k3wsi1010') }))
    void load()
  }
  catch (e) {
    message.error(apiErrorMessage(e, t('users.k1enhqn3007')))
  }
}

const removeUser = async (u: UserRecord): Promise<void> => {
  try {
    await narrowFetch<ApiEnvelope<unknown>>(`/api/users/${u.id}`, {
      method: 'DELETE',
      headers: authHeaders.value,
    })
    message.success(t('users.knh5f2r013', { p0: u.name }))
    void load()
  }
  catch (e) {
    message.error(apiErrorMessage(e, t('users.k1bphrb3008')))
  }
}

const isSelf = (u: UserRecord): boolean => u.id === userStore.user?.id

useHead({ title: () => t('titles.users') })

// The browser restores its session before hydration. Keep both initial trees identical.
const mounted = useMounted()
</script>

<template>
  <div class="page-wrap">
    <div class="aw-page-head">
      <div>
        <p class="aw-kicker">
          agentworkshop / identity
        </p>
        <h1>
          {{ t('users.title') }}
          <a-tag
            color="volcano"
            class="admin-tag"
          >
            <span class="i-tabler-shield-check" />
            admin
          </a-tag>
        </h1>
        <p class="sub">
          {{ $t('users.k1flpho5002') }}
        </p>
      </div>
      <a-input-search
        v-model:value="keyword"
        :placeholder="t('users.search')"
        :aria-label="t('users.search')"
        class="user-search"
        @search="load"
      />
    </div>

    <!-- 会话恢复中:骨架;SSR 与客户端首帧一致,避免 admin 分支水合错位把门禁卡样式套到表格上 -->
    <a-card
      v-if="!mounted || !userStore.sessionReady"
      :bordered="false"
      :loading="true"
      class="table-card"
    />

    <!-- 非 admin 门禁视图 -->
    <a-card
      v-else-if="!userStore.isAdmin"
      :bordered="false"
      class="gate-card"
    >
      <span class="i-tabler-lock gate-icon" />
      <p class="gate-title">
        {{ $t('users.kpdo6rc003') }}
      </p>
      <p class="gate-hint">
        {{ $t('users.k1mue9bl004') }}
      </p>
    </a-card>

    <a-card
      v-else
      :bordered="false"
      class="table-card"
    >
      <a-table
        :data-source="users"
        :columns="columns"
        :loading="loading"
        row-key="id"
        size="small"
        :pagination="false"
        :scroll="{ x: 780 }"
      >
        <template #bodyCell="{ column, record }">
          <template v-if="column.key === 'role'">
            <a-tag :color="roleColor[record.role as UserRecord['role']]">
              {{ roleLabel(record.role as UserRecord['role']) }}
            </a-tag>
          </template>
          <template v-else-if="column.key === 'status'">
            <a-tag :color="record.status === 'active' ? 'green' : 'default'">
              {{ record.status === 'active' ? $t('users.k3xhfg009') : $t('users.k3wsi1010') }}
            </a-tag>
          </template>
          <template v-else-if="column.key === 'action'">
            <a-space size="small">
              <a-select
                :value="record.role"
                size="small"
                style="width: 92px"
                :disabled="isSelf(record as UserRecord)"
                :options="[
                  { value: 'user', label: 'user' },
                  { value: 'editor', label: 'editor' },
                  { value: 'admin', label: 'admin' },
                ]"
                @change="(v: unknown) => changeRole(record as UserRecord, v as UserRecord['role'])"
              />
              <!-- 停用/启用立即影响该用户全部会话:二次确认(交互宪法 §2-1) -->
              <a-popconfirm
                :title="$t('users.statusConfirm', { p0: record.name, p1: record.status === 'active' ? $t('users.k3wsi1010') : $t('users.k3xhfg009') })"
                :ok-text="$t('common.confirm')"
                :cancel-text="$t('common.cancel')"
                :disabled="isSelf(record as UserRecord)"
                @confirm="toggleStatus(record as UserRecord)"
              >
                <a-button
                  size="small"
                  type="text"
                  :disabled="isSelf(record as UserRecord)"
                >
                  {{ record.status === 'active' ? $t('users.k3wsi1010') : $t('users.k3xhfg009') }}
                </a-button>
              </a-popconfirm>
              <a-popconfirm
                :title="$t('users.k1jk2os9001')"
                :disabled="isSelf(record as UserRecord)"
                :ok-button-props="{ danger: true }"
                @confirm="removeUser(record as UserRecord)"
              >
                <a-button
                  size="small"
                  type="text"
                  danger
                  :disabled="isSelf(record as UserRecord)"
                >
                  {{ $t('users.k3xakp005') }}
                </a-button>
              </a-popconfirm>
            </a-space>
          </template>
        </template>
      </a-table>
    </a-card>
  </div>
</template>

<style scoped>
.page-wrap { max-width: 1180px; min-width: 0; margin: 0 auto; }
.admin-tag { vertical-align: middle; }
.sub { margin: 8px 0 0; font-size: 13px; line-height: 1.55; color: var(--ink-faint); }
.gate-card {
  padding: 44px 14px;
  text-align: center;
  background: var(--surface-card);
  border: 1px dashed var(--line-strong);
  border-radius: var(--radius-shell);
}
.gate-icon {
  display: inline-grid;
  width: 46px;
  height: 46px;
  margin-bottom: 12px;
  place-items: center;
  font-size: 22px;
  color: var(--ink-soft);
  background: var(--paper-deep);
  border-radius: var(--radius-panel);
}
.gate-title { margin: 0; font-size: 16px; font-weight: 600; }
.gate-hint { margin: 6px 0 0; font-size: 13px; line-height: 1.55; color: var(--ink-faint); }

.table-card { min-width: 0; background: var(--surface-card); border: 1px solid var(--line); border-radius: var(--radius-shell); }
.table-card :deep(.ant-table-thead > tr > th) { font-size: 12px; color: var(--ink-soft); background: var(--paper-deep); }
.user-search { width: min(100%, 260px); }
.table-card :deep(.ant-table-tbody > tr > td) { padding-block: 11px; }
.table-card :deep(.ant-table-placeholder .ant-table-cell) { padding-block: 28px; color: var(--ink-faint); }

@media (max-width: 900px) {
  /* Search has an inline desktop width. */
  .user-search { width: 100%; }
  .table-card :deep(.ant-table-thead > tr > th:first-child),
  .table-card :deep(.ant-table-tbody > tr > td:first-child) { min-width: 128px; }
}
@media (max-width: 640px) {
  .table-card :deep(.ant-table .ant-btn-sm) { min-height: 34px; }
}
</style>
