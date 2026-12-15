<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue'
import { parseDiffLines } from '@/app/composables/workshop/event-blocks/tool-files'

const props = defineProps<{
  open: boolean
  filePath: string
  fileOp?: 'read' | 'edit' | 'write'
  diff?: string
  diffTruncated?: boolean
  additions?: number
  deletions?: number
  channelId?: string
  sessionId?: string
  showOpenInEditor?: boolean
}>()

const emit = defineEmits<{
  close: []
  openInEditor: []
}>()

const { t } = useI18n()
const http = useHttp()
const dialog = ref<HTMLElement | null>(null)
const loading = ref(false)
const errorStatus = ref(0)
const content = ref('')
let requestSeq = 0
let previousFocus: HTMLElement | null = null

const fileName = computed(() => props.filePath.split('/').at(-1) ?? props.filePath)
const hasDiff = computed(() => !!props.diff?.trim())
const parsedDiff = computed(() => parseDiffLines(props.diff ?? ''))
const contentLines = computed(() => content.value.split('\n'))
const tab = ref<'diff' | 'content'>('content')
const showDiffTab = computed(() => (props.fileOp === 'edit' || props.fileOp === 'write') && hasDiff.value)
const showStats = computed(() => (props.fileOp === 'edit' || props.fileOp === 'write')
  && (showDiffTab.value || props.additions !== undefined || props.deletions !== undefined))
const resolvedAdd = computed(() => props.additions ?? parsedDiff.value.filter(line => line.kind === 'add').length)
const resolvedDel = computed(() => props.deletions ?? parsedDiff.value.filter(line => line.kind === 'del').length)

const errorMessage = computed(() => {
  switch (errorStatus.value) {
    case 403: return t('workshopActivity.fileForbidden')
    case 404: return t('workshopActivity.fileMissing')
    case 409:
    case 503: return t('workshopActivity.fileUnavailable')
    case 413:
    case 415: return t('workshopActivity.fileUnsupported')
    default: return t('workshopActivity.fileLoadError')
  }
})

function statusOf(error: unknown): number {
  const failed = error as { status?: number, response?: { status?: number } } | undefined
  return failed?.response?.status ?? failed?.status ?? 0
}

async function load(): Promise<void> {
  const seq = ++requestSeq
  errorStatus.value = 0
  content.value = ''
  if (!props.channelId || !props.sessionId) {
    errorStatus.value = 503
    return
  }
  loading.value = true
  try {
    const { data } = await http.get<{ data: { content: string, encoding?: string } }>(
      `/workshop/channels/${encodeURIComponent(props.channelId)}/sessions/${encodeURIComponent(props.sessionId)}/workspace/file`,
      { path: props.filePath, textOnly: 1 },
    )
    if (seq !== requestSeq) return
    if (data?.encoding === 'base64') {
      errorStatus.value = 415
      return
    }
    content.value = data?.content ?? ''
  }
  catch (error) {
    if (seq === requestSeq) errorStatus.value = statusOf(error) || 500
  }
  finally {
    if (seq === requestSeq) loading.value = false
  }
}

function close(): void {
  emit('close')
}

function onKeydown(event: KeyboardEvent): void {
  if (event.key === 'Escape') {
    event.preventDefault()
    close()
  }
}

watch(() => props.open, async (open) => {
  requestSeq++
  if (typeof window === 'undefined') return
  if (!open) {
    window.removeEventListener('keydown', onKeydown)
    previousFocus?.focus?.()
    previousFocus = null
    return
  }
  previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null
  tab.value = showDiffTab.value ? 'diff' : 'content'
  window.addEventListener('keydown', onKeydown)
  void load()
  await nextTick()
  dialog.value?.focus()
}, { immediate: true })

watch(() => props.filePath, () => {
  if (!props.open) return
  tab.value = showDiffTab.value ? 'diff' : 'content'
  void load()
})

onBeforeUnmount(() => {
  requestSeq++
  if (typeof window !== 'undefined') window.removeEventListener('keydown', onKeydown)
})
</script>

<template>
  <Teleport to="body">
    <div
      v-if="open"
      class="tfv-backdrop"
      @mousedown.self="close"
    >
      <section
        ref="dialog"
        class="tfv-dialog"
        role="dialog"
        aria-modal="true"
        :aria-label="t('workshopActivity.viewerTitle')"
        tabindex="-1"
      >
        <header class="tfv-head">
          <span
            class="i-tabler-file-code tfv-icon"
            aria-hidden="true"
          />
          <div class="tfv-title">
            <span class="tfv-name">{{ fileName }}</span>
            <span
              class="tfv-path"
              :title="filePath"
            >{{ filePath }}</span>
          </div>
          <span
            v-if="showStats"
            class="tfv-stat"
          >
            <span class="is-add">+{{ resolvedAdd }}</span>
            <span class="is-del">-{{ resolvedDel }}</span>
          </span>
          <button
            type="button"
            class="tfv-close"
            :aria-label="t('workshopActivity.close')"
            :title="t('workshopActivity.close')"
            @click="close"
          >
            <span
              class="i-tabler-x"
              aria-hidden="true"
            />
          </button>
        </header>

        <div
          v-if="showDiffTab"
          class="tfv-tabs"
          role="tablist"
          :aria-label="t('workshopActivity.viewerTitle')"
        >
          <button
            type="button"
            role="tab"
            :aria-selected="tab === 'diff'"
            :data-active="tab === 'diff'"
            @click="tab = 'diff'"
          >
            {{ t('workshopActivity.tabDiff') }}
          </button>
          <button
            type="button"
            role="tab"
            :aria-selected="tab === 'content'"
            :data-active="tab === 'content'"
            @click="tab = 'content'"
          >
            {{ t('workshopActivity.tabContent') }}
          </button>
        </div>

        <div
          class="tfv-body"
          tabindex="0"
        >
          <div
            v-if="tab === 'diff' && showDiffTab"
            class="tfv-diff"
            role="table"
            :aria-label="t('workshopActivity.tabDiff')"
          >
            <div
              v-for="(line, index) in parsedDiff"
              :key="index"
              class="diff-row"
              :class="`is-${line.kind}`"
              role="row"
            >
              <span class="diff-no">{{ line.oldNo ?? '' }}</span>
              <span class="diff-no">{{ line.newNo ?? '' }}</span>
              <span
                class="diff-sign"
                aria-hidden="true"
              >{{ line.kind === 'add' ? '+' : line.kind === 'del' ? '-' : '' }}</span>
              <code class="diff-text">{{ line.text || ' ' }}</code>
            </div>
            <p
              v-if="diffTruncated"
              class="tfv-note"
            >
              {{ t('workshopActivity.diffTruncated') }}
            </p>
          </div>

          <div
            v-else
            class="tfv-content"
          >
            <p
              v-if="loading"
              class="tfv-status"
              role="status"
            >
              {{ t('workshopActivity.fileLoading') }}
            </p>
            <div
              v-else-if="errorStatus"
              class="tfv-error"
              role="alert"
            >
              <span>{{ errorMessage }}</span>
              <button
                type="button"
                @click="load"
              >
                {{ t('workshopActivity.retry') }}
              </button>
            </div>
            <template v-else>
              <ol class="code-lines">
                <li
                  v-for="(line, index) in contentLines"
                  :key="index"
                >
                  <span class="code-no">{{ index + 1 }}</span>
                  <code class="code-text">{{ line || ' ' }}</code>
                </li>
              </ol>
              <p
                v-if="showDiffTab"
                class="tfv-note"
              >
                {{ t('workshopActivity.currentContent') }}
              </p>
              <p
                v-else-if="fileOp === 'edit'"
                class="tfv-note"
              >
                {{ t('workshopActivity.noDiff') }}
              </p>
            </template>
          </div>
        </div>

        <footer class="tfv-foot">
          <button
            v-if="showOpenInEditor"
            type="button"
            class="tfv-primary"
            @click="emit('openInEditor')"
          >
            <span
              class="i-tabler-external-link"
              aria-hidden="true"
            />
            {{ t('workshopActivity.openInEditor') }}
          </button>
          <button
            type="button"
            @click="load"
          >
            {{ t('workshopActivity.retry') }}
          </button>
          <button
            type="button"
            @click="close"
          >
            {{ t('workshopActivity.close') }}
          </button>
        </footer>
      </section>
    </div>
  </Teleport>
</template>

<style scoped>
.tfv-backdrop {
  position: fixed;
  z-index: 1000;
  inset: 0;
  display: grid;
  place-items: center;
  padding: 20px;
  background: var(--scrim);
  backdrop-filter: blur(2px);
}
.tfv-dialog {
  display: flex;
  flex-direction: column;
  width: min(920px, calc(100vw - 32px));
  max-height: min(84vh, 760px);
  min-height: 240px;
  overflow: hidden;
  color: var(--chat-ink);
  background: var(--chat-canvas);
  border: 1px solid var(--chat-line-strong);
  border-radius: 12px;
  box-shadow: var(--chat-shadow);
  outline: none;
}
.tfv-head {
  display: flex;
  flex: none;
  gap: 9px;
  align-items: center;
  min-height: 48px;
  padding: 7px 10px 7px 14px;
  background: var(--ws-nav, var(--chat-surface));
  border-bottom: 1px solid var(--chat-line);
}
.tfv-icon { flex: none; font-size: 18px; color: var(--chat-accent); }
.tfv-title { display: flex; flex: 1 1 auto; flex-direction: column; gap: 1px; min-width: 0; }
.tfv-name { overflow: hidden; font-size: 13.5px; font-weight: 600; text-overflow: ellipsis; white-space: nowrap; }
.tfv-path { overflow: hidden; font: 11.5px/1.4 var(--font-mono); color: var(--chat-ink-faint); text-overflow: ellipsis; white-space: nowrap; }
.tfv-stat { display: inline-flex; flex: none; gap: 5px; font: 12px/1.4 var(--font-mono); font-variant-numeric: tabular-nums; }
.tfv-stat .is-add { color: var(--tone-success-dot); }
.tfv-stat .is-del { color: var(--tone-danger-dot); }
.tfv-close {
  display: inline-grid;
  flex: none;
  place-items: center;
  width: 30px;
  height: 30px;
  padding: 0;
  font-size: 17px;
  color: var(--chat-ink-soft);
  cursor: pointer;
  background: transparent;
  border: 0;
  border-radius: 7px;
}
.tfv-close:hover { color: var(--chat-ink); background: var(--ws-hover, color-mix(in srgb, var(--chat-ink) 7%, transparent)); }
.tfv-close:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: 1px; }
.tfv-tabs {
  display: flex;
  flex: none;
  gap: 4px;
  padding: 5px 10px 0;
  background: var(--chat-canvas);
  border-bottom: 1px solid var(--chat-line);
}
.tfv-tabs button {
  padding: 6px 11px;
  font: 500 12.5px/1.4 var(--font-body);
  color: var(--chat-ink-soft);
  cursor: pointer;
  background: transparent;
  border: 0;
  border-bottom: 2px solid transparent;
  border-radius: 6px 6px 0 0;
}
.tfv-tabs button:hover { color: var(--chat-ink); background: var(--ws-hover, color-mix(in srgb, var(--chat-ink) 7%, transparent)); }
.tfv-tabs button[data-active='true'] { color: var(--chat-ink); border-bottom-color: var(--chat-accent); }
.tfv-tabs button:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: -2px; }
.tfv-body { flex: 1 1 auto; min-height: 0; overflow: auto; background: var(--chat-canvas); scrollbar-width: thin; }
.tfv-body:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: -2px; }
.tfv-diff, .code-lines { min-width: max-content; padding: 6px 0 10px; margin: 0; font: 12.5px/20px var(--font-mono); }
.diff-row {
  display: grid;
  grid-template-columns: 42px 42px 18px minmax(0, 1fr);
  align-items: baseline;
  padding-inline-end: 12px;
}
.diff-row.is-add { background: color-mix(in srgb, var(--tone-success-dot) 13%, transparent); box-shadow: inset 2px 0 0 var(--tone-success-dot); }
.diff-row.is-del { background: color-mix(in srgb, var(--tone-danger-dot) 12%, transparent); box-shadow: inset 2px 0 0 var(--tone-danger-dot); }
.diff-row.is-hunk { color: var(--chat-ink-faint); background: var(--chat-surface-raised); }
.diff-row.is-meta { color: var(--chat-ink-faint); }
.diff-no { padding-inline-end: 7px; font-size: 11px; font-variant-numeric: tabular-nums; color: var(--chat-ink-faint); text-align: end; user-select: none; }
.diff-sign { color: var(--chat-ink-faint); text-align: center; user-select: none; }
.diff-row.is-add .diff-sign { color: var(--tone-success-dot); }
.diff-row.is-del .diff-sign { color: var(--tone-danger-dot); }
.diff-text { display: block; min-width: 0; padding-inline-end: 12px; color: var(--chat-ink-soft); white-space: pre; }
.diff-row.is-hunk .diff-text, .diff-row.is-meta .diff-text { color: var(--chat-ink-faint); }
.tfv-content { padding-bottom: 8px; }
.code-lines { list-style: none; }
.code-lines li { display: grid; grid-template-columns: 48px minmax(0, 1fr); align-items: baseline; padding-inline-end: 12px; }
.code-lines li:hover { background: color-mix(in srgb, var(--chat-ink) 4%, transparent); }
.code-no { padding-inline-end: 10px; font-size: 11px; font-variant-numeric: tabular-nums; color: var(--chat-ink-faint); text-align: end; user-select: none; }
.code-text { display: block; color: var(--chat-ink-soft); white-space: pre; }
.tfv-note { padding: 4px 14px 2px; margin: 0; font-size: 11.5px; color: var(--chat-ink-faint); }
.tfv-status { padding: 24px 16px; margin: 0; font-size: 13px; color: var(--chat-ink-soft); text-align: center; }
.tfv-error { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; padding: 20px 16px; font-size: 13px; color: var(--chat-ink-soft); }
.tfv-error button { padding: 3px 9px; font-size: 12px; color: var(--chat-ink); cursor: pointer; background: var(--chat-surface); border: 1px solid var(--chat-line); border-radius: 6px; }
.tfv-foot {
  display: flex;
  flex: none;
  flex-wrap: wrap;
  gap: 7px;
  align-items: center;
  justify-content: flex-end;
  padding: 8px 12px;
  background: var(--ws-nav, var(--chat-surface));
  border-top: 1px solid var(--chat-line);
}
.tfv-foot button {
  display: inline-flex;
  gap: 5px;
  align-items: center;
  min-height: 29px;
  padding: 4px 10px;
  font-size: 12.5px;
  color: var(--chat-ink-soft);
  cursor: pointer;
  background: var(--chat-surface);
  border: 1px solid var(--chat-line);
  border-radius: 7px;
}
.tfv-foot button:hover { color: var(--chat-ink); border-color: var(--chat-line-strong); }
.tfv-foot button:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: 1px; }
.tfv-foot .tfv-primary { color: var(--chat-canvas); background: var(--chat-ink); border-color: var(--chat-ink); }
.tfv-foot .tfv-primary:hover { color: var(--chat-canvas); opacity: .9; }
@media (max-width: 640px) {
  .tfv-backdrop { padding: 8px; }
  .tfv-dialog { width: 100%; max-height: 92vh; }
  .tfv-foot button { min-height: 38px; }
}
@media (prefers-reduced-motion: reduce) {
  .tfv-backdrop { backdrop-filter: none; }
}
</style>
