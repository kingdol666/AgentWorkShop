<script setup lang="ts">
/**
 * 资料空间（R34）—— ChatGPT 资料管理面的 1:1 复刻（只做资料，不做编辑器）。
 * 空态欢迎 → 新建空间/上传；列表按工作区隔离；默认空间星标；
 * 点击进入空间详情上传/解析/重解析/删除。
 */
import { message } from 'ant-design-vue'
import { useWorkspacesStore } from '@/app/stores/workshop/workspaces'
import { useSpacesApi, type SpaceDto } from '@/app/composables/workshop/useSpacesApi'

definePageMeta({ layout: 'default' })
useHead({ title: () => '资料空间 · AgentWorkShop' })

const api = useSpacesApi()
const wsStore = useWorkspacesStore()
const loading = ref(false)
const spaces = ref<SpaceDto[]>([])
const filterWs = ref<string>('all')
const search = ref('')
const createOpen = ref(false)
const creating = ref(false)
const form = reactive({
  workspaceId: '',
  name: '',
  description: '',
  visibility: 'private' as 'private' | 'workspace',
})
const uploadInput = ref<HTMLInputElement | null>(null)
const uploading = ref(false)

const filtered = computed(() => {
  const term = search.value.trim().toLowerCase()
  return spaces.value.filter((space) => {
    if (filterWs.value !== 'all' && space.workspaceId !== filterWs.value) return false
    if (!term) return true
    return space.name.toLowerCase().includes(term) || space.description.toLowerCase().includes(term)
  })
})
const defaultSpace = computed(() => spaces.value.find(space => space.isDefault) ?? spaces.value[0] ?? null)
const totalDocs = computed(() => spaces.value.reduce((sum, space) => sum + space.counts.total, 0))

async function load(): Promise<void> {
  loading.value = true
  try {
    const res = await api.listSpaces()
    spaces.value = res.data.spaces
  }
  finally {
    loading.value = false
  }
}

onMounted(async () => {
  if (!wsStore.loaded) await wsStore.load()
  if (!form.workspaceId) form.workspaceId = wsStore.workspaces[0]?.id ?? ''
  await load()
})

function openCreate(): void {
  form.name = ''
  form.description = ''
  form.visibility = 'private'
  if (!form.workspaceId) form.workspaceId = wsStore.workspaces[0]?.id ?? ''
  createOpen.value = true
}

async function create(): Promise<void> {
  if (!form.workspaceId) {
    message.warning('请先选择工作区')
    return
  }
  if (!form.name.trim()) {
    message.warning('请输入资料空间名称')
    return
  }
  creating.value = true
  try {
    const res = await api.createSpace({
      workspaceId: form.workspaceId,
      name: form.name.trim(),
      description: form.description.trim(),
      visibility: form.visibility,
    })
    createOpen.value = false
    await navigateTo(`/spaces/${res.data.id}`)
  }
  finally {
    creating.value = false
  }
}

async function makeDefault(space: SpaceDto): Promise<void> {
  const res = await api.setDefaultSpace(space.id)
  spaces.value = spaces.value.map(item => item.id === space.id
    ? res.data
    : { ...item, isDefault: false })
  message.success(`已将「${res.data.name}」设为默认资料空间`)
}

async function removeSpace(space: SpaceDto): Promise<void> {
  await api.deleteSpace(space.id)
  spaces.value = spaces.value.filter(item => item.id !== space.id)
  message.success('资料空间已删除')
}

function pickUpload(): void {
  uploadInput.value?.click()
}

async function onPickUpload(event: Event): Promise<void> {
  const input = event.target as HTMLInputElement
  const files = Array.from(input.files ?? [])
  input.value = ''
  if (files.length === 0) return
  if (!defaultSpace.value) {
    openCreate()
    return
  }
  uploading.value = true
  try {
    for (const file of files) {
      await api.uploadDocument(defaultSpace.value.id, file)
    }
    message.success(`已上传 ${files.length} 份资料到「${defaultSpace.value.name}」`)
    await navigateTo(`/spaces/${defaultSpace.value.id}`)
  }
  finally {
    uploading.value = false
  }
}

function onCreateMenu(info: { key: string | number }): void {
  const key = String(info.key)
  if (key === 'space') openCreate()
  else pickUpload()
}

function statusLabel(space: SpaceDto): string {
  if (space.counts.parsing > 0) return `解析中 ${space.counts.parsing}`
  if (space.counts.failed > 0) return `失败 ${space.counts.failed}`
  if (space.counts.total === 0) return '空'
  return `就绪 ${space.counts.ready}/${space.counts.total}`
}
</script>

<template>
  <div class="sp-page">
    <header class="sp-head">
      <div class="sp-title-block">
        <h1>资料空间</h1>
        <p>把资料集中到空间，在会话里按需检索并引用出处。</p>
      </div>
      <div class="sp-head-actions">
        <a-select
          v-model:value="filterWs"
          style="width: 168px"
          size="middle"
          :options="[{ value: 'all', label: '全部工作区' }, ...wsStore.workspaces.map(w => ({ value: w.id, label: w.name }))]"
        />
        <a-input-search
          v-model:value="search"
          placeholder="搜索空间"
          style="width: 220px"
          allow-clear
        />
        <a-dropdown
          :trigger="['click']"
          placement="bottomRight"
        >
          <a-button type="primary">
            <span class="i-tabler-plus" /> 创建
          </a-button>
          <template #overlay>
            <a-menu @click="onCreateMenu">
              <a-menu-item key="space">
                新建资料空间
              </a-menu-item>
              <a-menu-item key="upload">
                上传文件
              </a-menu-item>
            </a-menu>
          </template>
        </a-dropdown>
      </div>
    </header>

    <div class="sp-summary">
      <span>{{ spaces.length }} 个空间</span>
      <span class="sp-dot">·</span>
      <span>{{ totalDocs }} 份资料</span>
      <span
        v-if="defaultSpace"
        class="sp-dot"
      >·</span>
      <span v-if="defaultSpace">默认：{{ defaultSpace.name }}</span>
    </div>

    <div
      v-if="loading"
      class="sp-grid"
    >
      <a-skeleton
        v-for="n in 3"
        :key="n"
        active
      />
    </div>

    <div
      v-else-if="spaces.length === 0"
      class="sp-welcome"
    >
      <div class="sp-welcome-icon">
        <span class="i-tabler-stack-2" />
      </div>
      <h2>欢迎来到资料空间</h2>
      <p>上传合同、手册、报告或表格。解析完成后，会话中的 Agent 会在需要时检索并给出引用。</p>
      <div class="sp-welcome-actions">
        <a-button
          type="primary"
          :loading="uploading"
          @click="pickUpload"
        >
          <span class="i-tabler-upload" /> 上传文件
        </a-button>
        <a-button @click="openCreate">
          新建资料空间
        </a-button>
      </div>
      <div class="sp-types">
        <span
          v-for="type in ['PDF', 'Word', 'Markdown', '文本', 'HTML', 'Excel', 'PPT', 'CSV']"
          :key="type"
          class="sp-type"
        >{{ type }}</span>
      </div>
    </div>

    <div
      v-else-if="filtered.length === 0"
      class="sp-empty"
    >
      <a-empty description="没有匹配的资料空间" />
    </div>

    <div
      v-else
      class="sp-grid"
    >
      <article
        v-for="space in filtered"
        :key="space.id"
        class="sp-card"
        @click="navigateTo(`/spaces/${space.id}`)"
      >
        <div class="sp-card-top">
          <div class="sp-card-icon">
            <span class="i-tabler-folder" />
          </div>
          <div class="sp-card-title">
            <h3>
              {{ space.name }}
              <span
                v-if="space.isDefault"
                class="i-tabler-star-filled sp-star"
                title="默认空间"
              />
            </h3>
            <div class="sp-card-meta">
              {{ space.workspaceName || '工作区' }} · {{ space.visibility === 'workspace' ? '工作区可见' : '仅自己' }}
            </div>
          </div>
          <div
            class="sp-card-tools"
            @click.stop
          >
            <button
              v-if="!space.isDefault"
              type="button"
              class="sp-more"
              title="设为默认"
              @click.stop="makeDefault(space)"
            >
              <span class="i-tabler-star" />
            </button>
            <a-popconfirm
              title="删除后该空间的资料将不再参与检索，确定删除？"
              ok-text="删除"
              cancel-text="取消"
              @confirm="removeSpace(space)"
            >
              <button
                type="button"
                class="sp-more is-danger"
                title="删除空间"
                @click.stop
              >
                <span class="i-tabler-trash" />
              </button>
            </a-popconfirm>
          </div>
        </div>
        <p
          v-if="space.description"
          class="sp-card-desc"
        >
          {{ space.description }}
        </p>
        <div class="sp-card-foot">
          <span
            class="sp-chip"
            :class="{ 'is-busy': space.counts.parsing > 0, 'is-fail': space.counts.failed > 0 }"
          >
            {{ statusLabel(space) }}
          </span>
          <span class="sp-card-time">{{ space.updatedAt.slice(0, 10) }}</span>
        </div>
      </article>
    </div>

    <input
      ref="uploadInput"
      type="file"
      multiple
      class="sp-hidden-input"
      accept=".pdf,.docx,.md,.markdown,.txt,.text,.html,.htm,.xlsx,.pptx,.csv"
      @change="onPickUpload"
    >

    <a-modal
      v-model:open="createOpen"
      title="新建资料空间"
      :confirm-loading="creating"
      ok-text="创建"
      cancel-text="取消"
      @ok="create"
    >
      <div class="sp-form">
        <label>名称</label>
        <a-input
          v-model:value="form.name"
          placeholder="例如：2026 采购合同"
          :maxlength="80"
        />
        <label>工作区</label>
        <a-select
          v-model:value="form.workspaceId"
          :options="wsStore.workspaces.map(w => ({ value: w.id, label: w.name }))"
          placeholder="选择工作区"
        />
        <label>可见性</label>
        <a-radio-group v-model:value="form.visibility">
          <a-radio value="private">
            仅自己（默认）
          </a-radio>
          <a-radio value="workspace">
            工作区可见
          </a-radio>
        </a-radio-group>
        <p class="sp-form-hint">
          仅自己：资料只对你可见，可跨工作区在会话中使用；工作区可见：本工作区会话成员可使用，但只有你能管理。
        </p>
        <label>描述（可选）</label>
        <a-input
          v-model:value="form.description"
          placeholder="这个空间放什么资料"
          :maxlength="200"
        />
      </div>
    </a-modal>
  </div>
</template>

<style scoped>
.sp-page { max-width: 1180px; padding: 26px 32px 64px; margin: 0 auto; }
.sp-head { display: flex; flex-wrap: wrap; gap: 16px; align-items: flex-end; justify-content: space-between; }
.sp-title-block h1 { margin: 0; font-size: 24px; font-weight: 650; letter-spacing: -0.01em; color: var(--chat-ink); }
.sp-title-block p { margin: 6px 0 0; font-size: 13px; color: var(--chat-ink-soft); }
.sp-head-actions { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; }
.sp-summary { display: flex; gap: 6px; margin-top: 18px; font-size: 12px; color: var(--chat-ink-faint); }
.sp-dot { opacity: 0.6; }
.sp-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(300px, 1fr)); gap: 14px; margin-top: 16px; }
.sp-card {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 16px;
  cursor: pointer;
  background: var(--chat-surface);
  border: 1px solid var(--chat-line);
  border-radius: 12px;
  transition: border-color 0.15s ease, box-shadow 0.15s ease;
}
.sp-card:hover { border-color: var(--chat-ink-faint); box-shadow: 0 6px 18px rgb(15 23 42 / 6%); }
.sp-card-top { display: flex; gap: 10px; align-items: flex-start; }
.sp-card-icon {
  display: grid;
  flex: 0 0 auto;
  place-items: center;
  width: 34px;
  height: 34px;
  font-size: 17px;
  color: var(--chat-ink-soft);
  background: color-mix(in srgb, var(--chat-ink) 6%, var(--chat-surface));
  border-radius: 9px;
}
.sp-card-title { flex: 1 1 auto; min-width: 0; }
.sp-card-title h3 { display: flex; gap: 5px; align-items: center; margin: 2px 0 0; overflow: hidden; font-size: 15px; font-weight: 600; color: var(--chat-ink); text-overflow: ellipsis; white-space: nowrap; }
.sp-star { font-size: 12px; color: #d4a017; }
.sp-card-meta { margin-top: 3px; font-size: 11.5px; color: var(--chat-ink-faint); }
.sp-card-tools { display: flex; flex: 0 0 auto; gap: 2px; opacity: 0; transition: opacity 0.12s ease; }
.sp-card:hover .sp-card-tools { opacity: 1; }
.sp-more { flex: 0 0 auto; padding: 4px; font-size: 16px; color: var(--chat-ink-faint); cursor: pointer; background: transparent; border: 0; border-radius: 6px; }
.sp-more:hover { background: var(--hover-tint); }
.sp-more.is-danger:hover { color: #c53030; background: #fee2e2; }
.sp-card-desc { display: -webkit-box; overflow: hidden; font-size: 12.5px; color: var(--chat-ink-soft); -webkit-line-clamp: 2; -webkit-box-orient: vertical; }
.sp-card-foot { display: flex; gap: 8px; align-items: center; justify-content: space-between; margin-top: auto; }
.sp-chip { padding: 2px 8px; font-size: 11px; color: var(--chat-ink-soft); background: color-mix(in srgb, var(--chat-ink) 5%, var(--chat-surface)); border-radius: 999px; }
.sp-chip.is-busy { color: #b7791f; background: #fef3c7; }
.sp-chip.is-fail { color: #b91c1c; background: #fee2e2; }
.sp-card-time { font-size: 11px; color: var(--chat-ink-faint); }
.sp-danger { color: #c53030; }
.sp-welcome { display: flex; flex-direction: column; gap: 10px; align-items: center; max-width: 560px; padding: 64px 24px; margin: 40px auto 0; text-align: center; }
.sp-welcome-icon { display: grid; place-items: center; width: 56px; height: 56px; font-size: 26px; color: var(--chat-ink-soft); background: color-mix(in srgb, var(--chat-ink) 6%, var(--chat-surface)); border-radius: 16px; }
.sp-welcome h2 { margin: 6px 0 0; font-size: 19px; font-weight: 620; color: var(--chat-ink); }
.sp-welcome p { max-width: 440px; margin: 0; font-size: 13px; line-height: 1.65; color: var(--chat-ink-soft); }
.sp-welcome-actions { display: flex; gap: 10px; margin-top: 8px; }
.sp-types { display: flex; flex-wrap: wrap; gap: 6px; justify-content: center; margin-top: 14px; }
.sp-type { padding: 3px 9px; font-size: 11px; color: var(--chat-ink-faint); border: 1px solid var(--chat-line); border-radius: 999px; }
.sp-empty { padding: 48px 0; }
.sp-hidden-input { display: none; }
.sp-form { display: flex; flex-direction: column; gap: 8px; }
.sp-form label { margin-top: 4px; font-size: 12.5px; font-weight: 560; color: var(--chat-ink-soft); }
.sp-form-hint { margin: 0; font-size: 11.5px; line-height: 1.55; color: var(--chat-ink-faint); }
@media (max-width: 720px) {
  .sp-page { padding: 18px 16px 48px; }
  .sp-head-actions { width: 100%; }
}
</style>
