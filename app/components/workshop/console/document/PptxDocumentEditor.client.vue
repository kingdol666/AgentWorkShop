<script setup lang="ts">
/**
 * PPTX 原生编辑器:基于 @pptx-editor.dev/vue(core 解析/编辑/保存完整 OOXML 包,
 * 修改直接落到 slide XML 并回写 .pptx,不是截图或只读预览)。
 */
import { computed, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue'
import { PptxEditor } from '@pptx-editor.dev/vue'
import type { PptxEditorRef } from '@pptx-editor.dev/vue'
import '@pptx-editor.dev/vue/styles.css'
import { documentLabels } from './document-labels'

const props = defineProps<{
  bytes: Uint8Array
  path: string
  readOnly: boolean
  locale?: string
}>()
const emit = defineEmits<{ change: [], ready: [], error: [message: string] }>()
const labels = computed(() => documentLabels(props.locale))

const editorRef = shallowRef<PptxEditorRef | null>(null)
const loading = ref(true)
let fallbackTimer: ReturnType<typeof setTimeout> | null = null
let ready = false
let lastRevision = -1

function clearTimer() {
  if (fallbackTimer) clearTimeout(fallbackTimer)
  fallbackTimer = null
}

watch(() => props.bytes, () => {
  ready = false
  lastRevision = -1
  loading.value = true
  clearTimer()
  fallbackTimer = setTimeout(() => {
    loading.value = false
  }, 6000)
})

function onChange(editor: { snapshot?: () => { revision?: number } }): void {
  if (!ready || !editor?.snapshot) return
  const revision = editor.snapshot().revision
  if (typeof revision !== 'number' || revision === lastRevision) return
  lastRevision = revision
  emit('change')
}

function onReady(editor: { snapshot?: () => { revision?: number } }): void {
  ready = true
  lastRevision = editor?.snapshot?.().revision ?? -1
  loading.value = false
  clearTimer()
  emit('ready')
}

async function saveBytes(): Promise<Uint8Array> {
  const result = editorRef.value?.save()
  if (!result) throw new Error(labels.value.pptxNotReady)
  return result
}

function onFontError(error: unknown): void {
  console.warn('[pptx-editor] font warning', error)
}

onMounted(() => {
  fallbackTimer = setTimeout(() => {
    loading.value = false
  }, 6000)
})
onBeforeUnmount(clearTimer)

defineExpose({ saveBytes })
</script>

<template>
  <div class="pptx-editor-host">
    <div
      v-if="loading"
      class="pptx-loading"
      role="status"
    >
      {{ labels.pptxLoading }}
    </div>
    <PptxEditor
      ref="editorRef"
      :document="bytes"
      :mode="readOnly ? 'view' : 'edit'"
      :menu="false"
      color-mode="light"
      class="pptx-editor-surface"
      @change="onChange"
      @ready="onReady"
      @font-error="onFontError"
    />
  </div>
</template>

<style scoped>
.pptx-editor-host { position: relative; width: 100%; height: 100%; min-height: 0; overflow: hidden; background: var(--paper-deep); }
.pptx-editor-surface { width: 100%; height: 100%; }
.pptx-loading { position: absolute; inset: 0; z-index: 4; display: grid; place-items: center; font-size: 13px; color: var(--chat-ink-soft); pointer-events: none; background: color-mix(in srgb, var(--chat-canvas) 72%, transparent); }
</style>
