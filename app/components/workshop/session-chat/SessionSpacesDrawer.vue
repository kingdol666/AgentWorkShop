<script setup lang="ts">
/**
 * 会话资料空间选择器（R34）。
 * 语义：默认全开；取消勾选 = 保存时落 exclude 覆盖；新空间自动进入生效集。
 * 共享会话（≥2 成员）中私有空间自动停用（服务端强制，UI 同步禁用并说明）。
 */
import { message } from 'ant-design-vue'
import { useSpacesApi, type SessionSpacesDto } from '@/app/composables/workshop/useSpacesApi'

const props = defineProps<{
  open: boolean
  channelId: string
  sessionId: string
  canManage: boolean
}>()
const emit = defineEmits<{
  'update:open': [value: boolean]
  'changed': [count: number]
}>()

const api = useSpacesApi()
const loading = ref(false)
const saving = ref(false)
const state = ref<SessionSpacesDto | null>(null)
const selected = ref<string[]>([])

const dirty = computed(() => {
  if (!state.value) return false
  const a = [...selected.value].sort().join(',')
  const b = [...state.value.effectiveSpaceIds].sort().join(',')
  return a !== b
})

async function load(): Promise<void> {
  if (!props.channelId || !props.sessionId) return
  loading.value = true
  try {
    const res = await api.sessionSpaces(props.channelId, props.sessionId)
    state.value = res.data
    selected.value = [...res.data.effectiveSpaceIds]
  }
  catch {
    state.value = null
  }
  finally {
    loading.value = false
  }
}

watch(() => [props.open, props.channelId, props.sessionId], () => {
  if (props.open) void load()
})

function isDisabled(space: SessionSpacesDto['spaces'][number]): boolean {
  if (!props.canManage) return true
  // 服务端给 selectable=false（共享会话里的私有空间等），UI 同步禁用。
  if (space.selectable === false) return true
  return state.value?.shared === true && space.visibility === 'private'
}

function toggle(spaceId: string, checked: boolean): void {
  if (checked) {
    if (!selected.value.includes(spaceId)) selected.value = [...selected.value, spaceId]
  }
  else {
    selected.value = selected.value.filter(id => id !== spaceId)
  }
}

function selectAll(): void {
  if (!state.value) return
  selected.value = state.value.spaces.filter(space => !isDisabled(space)).map(space => space.id)
}

function clearAll(): void {
  selected.value = []
}

async function save(): Promise<void> {
  if (!state.value || !props.canManage) return
  saving.value = true
  try {
    const res = await api.saveSessionSpaces(props.channelId, props.sessionId, selected.value)
    state.value = res.data
    selected.value = [...res.data.effectiveSpaceIds]
    emit('changed', selected.value.length)
    message.success(`已应用到本会话（${selected.value.length} 个资料空间生效）`)
  }
  finally {
    saving.value = false
  }
}
</script>

<template>
  <a-drawer
    :open="open"
    :width="430"
    placement="right"
    :title="'资料空间'"
    @update:open="emit('update:open', $event)"
  >
    <div class="ssd">
      <div
        v-if="loading"
        class="ssd-loading"
      >
        <a-skeleton
          :paragraph="{ rows: 4 }"
          active
        />
      </div>

      <template v-else-if="state && !state.bound">
        <a-empty description="当前会话未绑定工作区，资料空间不可用" />
        <p class="ssd-hint">
          资料空间按工作区隔离。请在频道挂载工作区后重新打开本会话。
        </p>
      </template>

      <template v-else-if="state">
        <a-alert
          v-if="state.shared"
          type="warning"
          show-icon
          class="ssd-alert"
          message="本会话已共享"
          :description="`为保护隐私，${state.droppedPrivate} 个私有资料空间已自动停用；成员离开后会自动恢复。`"
        />
        <div class="ssd-toolbar">
          <span class="ssd-count">{{ selected.length }} / {{ state.spaces.length }} 已启用</span>
          <div class="ssd-tools">
            <button
              type="button"
              class="ssd-link"
              :disabled="!canManage"
              @click="selectAll"
            >
              全选
            </button>
            <button
              type="button"
              class="ssd-link"
              :disabled="!canManage"
              @click="clearAll"
            >
              清空
            </button>
          </div>
        </div>

        <div
          v-if="state.spaces.length === 0"
          class="ssd-empty"
        >
          <a-empty description="还没有资料空间" />
          <NuxtLink
            to="/spaces"
            class="ssd-link"
          >
            去创建资料空间
          </NuxtLink>
        </div>

        <ul
          v-else
          class="ssd-list"
        >
          <li
            v-for="space in state.spaces"
            :key="space.id"
            class="ssd-row"
            :class="{ 'is-off': !selected.includes(space.id), 'is-disabled': isDisabled(space) }"
          >
            <a-checkbox
              :checked="selected.includes(space.id)"
              :disabled="isDisabled(space)"
              @change="toggle(space.id, $event.target.checked)"
            />
            <div class="ssd-main">
              <div class="ssd-name">
                {{ space.name }}
                <span
                  v-if="space.isDefault"
                  class="i-tabler-star-filled ssd-star"
                  title="默认空间"
                />
              </div>
              <div class="ssd-meta">
                {{ space.workspaceName || '工作区' }} · {{ space.visibility === 'workspace' ? '工作区可见' : '仅自己' }}
                · 就绪 {{ space.counts.ready }}/{{ space.counts.total }}
                <span
                  v-if="space.counts.parsing"
                  class="ssd-parsing"
                > · 解析中 {{ space.counts.parsing }}</span>
                <span
                  v-if="space.counts.failed"
                  class="ssd-failed"
                > · 失败 {{ space.counts.failed }}</span>
              </div>
            </div>
          </li>
        </ul>

        <div class="ssd-footer">
          <span
            v-if="!canManage"
            class="ssd-hint"
          >只有会话创建者可以修改资料空间设置</span>
          <a-button
            type="primary"
            :loading="saving"
            :disabled="!canManage || !dirty"
            @click="save"
          >
            应用到本会话
          </a-button>
        </div>
      </template>

      <a-empty
        v-else
        description="加载失败"
      />
    </div>
  </a-drawer>
</template>

<style scoped>
.ssd { display: flex; flex-direction: column; gap: 12px; min-height: 100%; }
.ssd-loading { padding-top: 8px; }
.ssd-alert { margin-bottom: 4px; }
.ssd-toolbar { display: flex; align-items: center; justify-content: space-between; }
.ssd-count { font-size: 12.5px; color: var(--chat-ink-soft); }
.ssd-tools { display: flex; gap: 10px; }
.ssd-link {
  padding: 0;
  font-size: 12.5px;
  color: var(--chat-ink-soft);
  cursor: pointer;
  background: transparent;
  border: 0;
}
.ssd-link:hover { color: var(--chat-ink); }
.ssd-link:disabled { cursor: default; opacity: 0.5; }
.ssd-empty { display: flex; flex-direction: column; gap: 8px; align-items: center; padding: 24px 0; }
.ssd-list { display: flex; flex-direction: column; gap: 2px; margin: 0; padding: 0; list-style: none; }
.ssd-row {
  display: flex;
  gap: 10px;
  align-items: flex-start;
  padding: 10px 8px;
  border-radius: 8px;
}
.ssd-row:hover { background: var(--hover-tint); }
.ssd-row.is-off .ssd-main { opacity: 0.62; }
.ssd-row.is-disabled { opacity: 0.55; }
.ssd-main { display: flex; flex-direction: column; gap: 3px; min-width: 0; }
.ssd-name { display: flex; gap: 5px; align-items: center; font-size: 13.5px; font-weight: 560; color: var(--chat-ink); }
.ssd-star { font-size: 12px; color: #d4a017; }
.ssd-meta { font-size: 11.5px; color: var(--chat-ink-faint); }
.ssd-parsing { color: #b7791f; }
.ssd-failed { color: #c53030; }
.ssd-footer {
  position: sticky;
  bottom: 0;
  display: flex;
  gap: 12px;
  align-items: center;
  justify-content: flex-end;
  padding: 12px 0 4px;
  background: var(--chat-surface, #fff);
}
.ssd-hint { margin: 0; font-size: 12px; color: var(--chat-ink-faint); }
</style>
