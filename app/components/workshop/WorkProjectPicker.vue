<script setup lang="ts">
/**
 * 工作目录选择器（新会话 / 项目侧栏「+」共用）。
 *
 * 数据来自仓库层 `work-projects` 列表；桌面端可用系统目录对话框选择，
 * Web 端输入绝对路径由服务端校验。选择「不在项目中工作」= 不绑定项目，
 * 会话仍走受管目录/频道目录策略。
 */
import { message } from 'ant-design-vue'
import { apiErrorCode } from '~/utils/api-error'
import type { WorkProjectDto } from '@/app/composables/workshop/useWorkshopApi'
import { useWorkProjects } from '@/app/composables/workshop/useWorkProjects'

const props = defineProps<{ open: boolean, selectedId?: string | null }>()
const emit = defineEmits<{
  (e: 'update:open', value: boolean): void
  (e: 'select', project: WorkProjectDto | null): void
}>()
const { locale } = useI18n()
const { items, loading, error: listError, refresh, create } = useWorkProjects()

const labels = computed(() => locale.value.startsWith('zh')
  ? {
      title: '选择工作目录', search: '搜索项目或文件夹', empty: '还没有登记的工作目录',
      none: '不在项目中工作', noProjectHint: '使用该会话自己的受管目录',
      create: '新建项目', chooseFolder: '选择文件夹…', path: '文件夹路径', name: '项目名称（可选）',
      createAction: '添加并选择', creating: '正在添加…', cancel: '取消', createTitle: '新建项目',
      pathPlaceholder: '/path/to/project 或 D:\\projects\\demo', namePlaceholder: '默认使用文件夹名',
      exists: '这个文件夹已经登记过了。', invalidPath: '请输入一个存在的绝对文件夹路径。',
      loadFailed: '工作目录加载失败', retry: '重试', selected: '当前选中', noResults: '没有匹配的工作目录',
      blockedPath: '此目录不在服务端允许的范围内。请选择允许的目录，或联系管理员。',
    }
  : {
      title: 'Choose a work directory', search: 'Search projects or folders', empty: 'No work directories yet',
      none: 'Work outside a project', noProjectHint: 'Use this session’s own managed folder',
      create: 'New project', chooseFolder: 'Choose folder…', path: 'Folder path', name: 'Project name (optional)',
      createAction: 'Add and select', creating: 'Adding…', cancel: 'Cancel', createTitle: 'New project',
      pathPlaceholder: '/path/to/project or D:\\projects\\demo', namePlaceholder: 'Defaults to the folder name',
      exists: 'This folder is already registered.', invalidPath: 'Enter an existing absolute folder path.',
      loadFailed: 'Could not load work directories', retry: 'Retry', selected: 'Selected', noResults: 'No matching work directories',
      blockedPath: 'The server does not allow this directory. Choose an allowed folder or contact your administrator.',
    })

const query = ref('')
const creating = ref(false)
const path = ref('')
const name = ref('')
const pending = ref(false)
const error = ref('')
const desktopBridge = shallowRef<{ chooseDirectory?: () => Promise<string | null> }>()

const filtered = computed(() => {
  const q = query.value.trim().toLowerCase()
  if (!q) return items.value
  return items.value.filter(item => item.name.toLowerCase().includes(q) || item.rootPath.toLowerCase().includes(q))
})

const errorMessage = computed(() => {
  switch (error.value) {
    case 'WORK_PROJECT_EXISTS': return labels.value.exists
    case 'WORK_PROJECT_PATH_INVALID': return labels.value.invalidPath
    case 'WORK_PROJECT_PATH_FORBIDDEN': return labels.value.blockedPath
    default: return error.value
  }
})

watch(() => props.open, (open) => {
  if (!open) return
  query.value = ''
  creating.value = false
  error.value = ''
  void refresh()
}, { immediate: true })

onMounted(() => {
  const bridge = (window as Window & { awDesktop?: { chooseDirectory?: () => Promise<string | null> } }).awDesktop
  if (typeof bridge?.chooseDirectory === 'function') desktopBridge.value = bridge
})

function close() {
  emit('update:open', false)
}

function pick(project: WorkProjectDto | null) {
  emit('select', project)
  close()
}

async function chooseFolder() {
  const selected = await desktopBridge.value?.chooseDirectory?.().catch(() => null)
  if (selected) path.value = selected
}

async function addProject() {
  if (pending.value) return
  const target = path.value.trim()
  if (!target) return
  pending.value = true
  error.value = ''
  try {
    const project = await create({ path: target, name: name.value.trim() || undefined })
    if (project) {
      message.success(locale.value.startsWith('zh') ? `已添加工作目录 ${project.name}` : `Added ${project.name}`)
      emit('select', project)
      close()
    }
  }
  catch (err) {
    error.value = apiErrorCode(err) || (err instanceof Error ? err.message : String(err))
  }
  finally {
    pending.value = false
  }
}
</script>

<template>
  <a-modal
    :open="open"
    :title="labels.title"
    :footer="null"
    :width="560"
    centered
    destroy-on-close
    @cancel="close"
  >
    <div class="wp-picker">
      <label class="wp-search">
        <span
          class="i-tabler-search"
          aria-hidden="true"
        />
        <input
          v-model="query"
          type="search"
          :aria-label="labels.search"
          :placeholder="labels.search"
          autocomplete="off"
        >
      </label>

      <div class="wp-list">
        <button
          type="button"
          class="wp-row wp-none"
          :aria-current="!selectedId ? 'true' : undefined"
          @click="pick(null)"
        >
          <span
            class="i-tabler-minus"
            aria-hidden="true"
          />
          <span class="wp-text">
            <span class="wp-name">{{ labels.none }}</span>
            <span class="wp-path">{{ labels.noProjectHint }}</span>
          </span>
        </button>
        <div
          v-if="loading && !items.length"
          class="wp-hint"
          role="status"
        >
          …
        </div>
        <div
          v-else-if="listError"
          class="wp-hint"
          role="status"
        >
          {{ labels.loadFailed }}
          <button
            class="wp-choose"
            type="button"
            @click="refresh"
          >
            {{ labels.retry }}
          </button>
        </div>
        <p
          v-else-if="!filtered.length"
          class="wp-hint"
        >
          {{ query ? labels.noResults : labels.empty }}
        </p>
        <button
          v-for="item in filtered"
          :key="item.id"
          type="button"
          class="wp-row"
          :aria-current="selectedId === item.id ? 'true' : undefined"
          :title="item.rootPath"
          @click="pick(item)"
        >
          <span
            class="i-tabler-folder"
            aria-hidden="true"
          />
          <span class="wp-text">
            <span class="wp-name">{{ item.name }}</span>
            <span class="wp-path">{{ item.rootPath }}</span>
          </span>
          <span
            v-if="selectedId === item.id"
            class="i-tabler-check wp-check"
            :aria-label="labels.selected"
          />
        </button>
      </div>

      <div class="wp-create">
        <button
          v-if="!creating"
          type="button"
          class="wp-create-toggle"
          @click="creating = true"
        >
          <span
            class="i-tabler-plus"
            aria-hidden="true"
          />
          {{ labels.create }}
        </button>
        <form
          v-else
          class="wp-form"
          @submit.prevent="addProject"
        >
          <div class="wp-field">
            <label for="wp-path">{{ labels.path }}</label>
            <div class="wp-path-line">
              <input
                id="wp-path"
                v-model="path"
                type="text"
                :placeholder="labels.pathPlaceholder"
                autocomplete="off"
                spellcheck="false"
              >
              <button
                v-if="desktopBridge"
                type="button"
                class="wp-choose"
                @click="chooseFolder"
              >
                <span
                  class="i-tabler-folder-search"
                  aria-hidden="true"
                />
                {{ labels.chooseFolder }}
              </button>
            </div>
          </div>
          <div class="wp-field">
            <label for="wp-name">{{ labels.name }}</label>
            <input
              id="wp-name"
              v-model="name"
              type="text"
              :placeholder="labels.namePlaceholder"
              maxlength="60"
              autocomplete="off"
            >
          </div>
          <p
            v-if="errorMessage"
            class="wp-error"
            role="alert"
          >
            {{ errorMessage }}
          </p>
          <div class="wp-actions">
            <button
              type="button"
              class="wp-secondary"
              :disabled="pending"
              @click="creating = false"
            >
              {{ labels.cancel }}
            </button>
            <button
              type="submit"
              class="wp-primary"
              :disabled="pending || !path.trim()"
            >
              {{ pending ? labels.creating : labels.createAction }}
            </button>
          </div>
        </form>
      </div>
    </div>
  </a-modal>
</template>

<style scoped>
.wp-picker { display: grid; gap: 10px; min-height: 180px; }
.wp-search { display: flex; gap: 8px; align-items: center; min-height: 34px; padding: 0 10px; background: var(--chat-surface); border: 1px solid var(--chat-line); border-radius: var(--radius-control); }
.wp-search input { flex: 1 1 auto; min-width: 0; font: 13px/1.4 var(--font-body); color: var(--chat-ink); background: transparent; border: 0; outline: 0; }
.wp-search .i-tabler-search { flex: none; color: var(--chat-ink-faint); }
.wp-list { display: flex; flex-direction: column; gap: 2px; max-height: 320px; padding: 2px; overflow: auto; }
.wp-row { display: flex; gap: 10px; align-items: center; width: 100%; min-height: 44px; padding: 6px 8px; color: var(--chat-ink); text-align: start; cursor: pointer; background: transparent; border: 0; border-radius: 8px; }
.wp-row:hover, .wp-row[aria-current="true"] { background: var(--chat-surface); }
.wp-row > .i-tabler-folder, .wp-row > .i-tabler-minus { flex: none; font-size: 18px; color: var(--chat-ink-faint); }
.wp-text { display: grid; flex: 1 1 auto; min-width: 0; gap: 1px; }
.wp-name { overflow: hidden; font-size: 13.5px; font-weight: 500; text-overflow: ellipsis; white-space: nowrap; }
.wp-path { overflow: hidden; font-size: 11.5px; color: var(--chat-ink-faint); text-overflow: ellipsis; white-space: nowrap; }
.wp-check { flex: none; color: var(--chat-accent); }
.wp-hint { padding: 14px 10px; margin: 0; font-size: 13px; color: var(--chat-ink-faint); }
.wp-none .wp-name { font-weight: 500; }
.wp-create { padding-top: 6px; border-top: 1px solid var(--chat-line); }
.wp-create-toggle { display: inline-flex; gap: 6px; align-items: center; min-height: 32px; padding: 0 8px; font-size: 13px; color: var(--chat-accent); cursor: pointer; background: transparent; border: 0; border-radius: 6px; }
.wp-create-toggle:hover { background: var(--chat-surface); }
.wp-form { display: grid; gap: 8px; }
.wp-field { display: grid; gap: 4px; }
.wp-field label { font-size: 12px; color: var(--chat-ink-faint); }
.wp-field input { width: 100%; min-height: 32px; padding: 0 9px; font: 13px/1.4 var(--font-body); color: var(--chat-ink); background: var(--chat-surface); border: 1px solid var(--chat-line); border-radius: 7px; outline: 0; }
.wp-field input:focus-visible { border-color: var(--chat-accent); box-shadow: 0 0 0 2px color-mix(in srgb, var(--chat-accent) 18%, transparent); }
.wp-path-line { display: flex; gap: 6px; }
.wp-path-line input { flex: 1 1 auto; min-width: 0; }
.wp-choose { display: inline-flex; flex: none; gap: 5px; align-items: center; padding: 0 9px; font-size: 12.5px; color: var(--chat-ink-soft); cursor: pointer; background: var(--chat-surface); border: 1px solid var(--chat-line); border-radius: 7px; }
.wp-actions { display: flex; gap: 8px; justify-content: flex-end; }
.wp-actions button { min-height: 32px; padding: 0 14px; font-size: 13px; cursor: pointer; border-radius: 7px; }
.wp-secondary { color: var(--chat-ink-soft); background: transparent; border: 1px solid var(--chat-line); }
.wp-primary { color: var(--on-accent); background: var(--chat-accent); border: 1px solid transparent; }
.wp-primary:disabled { cursor: default; opacity: .55; }
.wp-error { margin: 0; font-size: 12.5px; color: var(--tone-danger-dot); }
</style>
