<script setup lang="ts">
import { apiErrorCode } from '~/utils/api-error'

type EntryKind = 'file' | 'directory'
type Entry = { name: string, path: string, kind: EntryKind }

const props = defineProps<{ workspaceUrl: string, directory: string, disabled?: boolean }>()
const emit = defineEmits<{ created: [entry: Entry] }>()
const { locale } = useI18n()
const http = useHttp()

const labels = computed(() => locale.value.startsWith('zh')
  ? {
      file: '新建文件', directory: '新建文件夹', fileName: '文件名', directoryName: '文件夹名称',
      create: '创建', creating: '创建中…', cancel: '取消', exists: '已有同名文件或文件夹。',
      invalid: '请输入有效的名称。', unsupportedFile: '请输入受支持的文本文件名，例如 notes.txt。',
      unsupportedFolder: '此文件夹名称或位置不可用。', missing: '当前文件夹不可用。',
      forbidden: '你没有在当前文件夹中创建文件或文件夹的权限。',
      readOnly: '此会话的项目文件为只读。', error: '创建失败。',
    }
  : {
      file: 'New file', directory: 'New folder', fileName: 'File name', directoryName: 'Folder name',
      create: 'Create', creating: 'Creating…', cancel: 'Cancel', exists: 'A file or folder with this name already exists.',
      invalid: 'Enter a valid name.', unsupportedFile: 'Use a supported text file name, such as notes.txt.',
      unsupportedFolder: 'This folder name or location is unavailable.', missing: 'The current folder is unavailable.',
      forbidden: 'You need permission to create entries in this folder.',
      readOnly: 'This session’s project files are read only.', error: 'Could not create the entry.',
    })

const kind = ref<EntryKind>()
const name = ref('')
const input = ref<HTMLInputElement>()
const pending = shallowRef<symbol>()
const errorCode = ref('')
let opener: HTMLButtonElement | undefined

const controlsDisabled = computed(() => props.disabled || !props.workspaceUrl || !!pending.value)
const errorMessage = computed(() => {
  switch (errorCode.value) {
    case '': return ''
    case 'SESSION_WORKSPACE_ENTRY_EXISTS': return labels.value.exists
    case 'SESSION_WORKSPACE_INVALID_PATH': return labels.value.invalid
    case 'SESSION_WORKSPACE_UNSUPPORTED': return kind.value === 'file' ? labels.value.unsupportedFile : labels.value.unsupportedFolder
    case 'SESSION_WORKSPACE_ENTRY_NOT_FOUND': return labels.value.missing
    case 'SESSION_WORKSPACE_FORBIDDEN': return labels.value.forbidden
    case 'SESSION_WORKSPACE_READ_ONLY': return labels.value.readOnly
    default: return labels.value.error
  }
})

function reset() {
  pending.value = undefined
  kind.value = undefined
  name.value = ''
  errorCode.value = ''
  opener = undefined
}

async function choose(nextKind: EntryKind, event: MouseEvent) {
  if (controlsDisabled.value) return
  opener = event.currentTarget as HTMLButtonElement
  kind.value = nextKind
  errorCode.value = ''
  await nextTick()
  input.value?.focus()
}

function cancel() {
  if (pending.value) return
  const button = opener
  reset()
  button?.focus()
}

async function submit() {
  if (controlsDisabled.value || !kind.value || !name.value.trim()) return
  if (/[\\/]/.test(name.value)) {
    errorCode.value = 'SESSION_WORKSPACE_INVALID_PATH'
    return
  }
  const request = Symbol()
  const path = props.directory ? `${props.directory}/${name.value}` : name.value
  pending.value = request
  errorCode.value = ''
  try {
    const { data } = await http.post<{ data: Entry }>(`${props.workspaceUrl}/entries`, { path, kind: kind.value })
    if (pending.value !== request) return
    reset()
    emit('created', data)
  }
  catch (error) {
    if (pending.value === request) errorCode.value = apiErrorCode(error) || 'unknown'
  }
  finally {
    if (pending.value === request) pending.value = undefined
  }
}

watch([() => props.workspaceUrl, () => props.directory], reset, { flush: 'sync' })
onBeforeUnmount(reset)
</script>

<template>
  <div class="project-create">
    <div class="project-create-actions">
      <button
        type="button"
        :aria-pressed="kind === 'file'"
        :disabled="controlsDisabled"
        @click="choose('file', $event)"
      >
        <span
          class="i-tabler-file-plus"
          aria-hidden="true"
        />
        {{ labels.file }}
      </button>
      <button
        type="button"
        :aria-pressed="kind === 'directory'"
        :disabled="controlsDisabled"
        @click="choose('directory', $event)"
      >
        <span
          class="i-tabler-folder-plus"
          aria-hidden="true"
        />
        {{ labels.directory }}
      </button>
    </div>
    <form
      v-if="kind"
      class="project-create-actions"
      @submit.prevent="submit"
      @keydown.esc.stop.prevent="cancel"
    >
      <input
        ref="input"
        v-model="name"
        type="text"
        :aria-label="kind === 'file' ? labels.fileName : labels.directoryName"
        :aria-invalid="!!errorMessage"
        :placeholder="kind === 'file' ? 'notes.txt' : undefined"
        maxlength="255"
        autocomplete="off"
        spellcheck="false"
        :disabled="controlsDisabled"
        @input="errorCode = ''"
      >
      <button
        type="submit"
        :disabled="controlsDisabled || !name.trim()"
      >
        {{ pending ? labels.creating : labels.create }}
      </button>
      <button
        type="button"
        :disabled="!!pending"
        @click="cancel"
      >
        {{ labels.cancel }}
      </button>
    </form>
    <p
      v-if="errorMessage"
      class="project-create-error"
      role="alert"
    >
      {{ errorMessage }}
    </p>
  </div>
</template>

<style scoped>
.project-create { display: grid; flex: none; gap: 4px; padding: 4px 8px; border-bottom: 1px solid var(--ws-line); }
.project-create-actions { display: flex; flex-wrap: wrap; gap: 4px; align-items: center; min-width: 0; }
.project-create button { display: inline-flex; gap: 6px; align-items: center; min-height: 29px; padding: 2px 6px; color: inherit; white-space: nowrap; cursor: pointer; background: transparent; border: 0; border-radius: 5px; }
.project-create button:not(:disabled):hover { background: var(--ws-hover); }
.project-create button[aria-pressed='true'] { background: var(--ws-selected); }
.project-create button:disabled { cursor: default; opacity: .58; }
.project-create input { flex: 1 1 100px; min-width: 0; min-height: 29px; padding: 2px 6px; font: inherit; color: var(--chat-ink); background: var(--chat-canvas); border: 1px solid var(--ws-line); border-radius: 5px; }
.project-create :is(button, input):focus-visible { outline: 2px solid var(--ws-focus); outline-offset: -2px; }
.project-create-error { margin: 0; font-size: 13px; color: var(--chat-ink-soft); }
</style>
