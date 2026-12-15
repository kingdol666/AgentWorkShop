<script setup lang="ts">
/**
 * DOCX 原生编辑器:基于 @docx-editor.dev/vue(core 负责 OOXML 解析/编辑/序列化,
 * 保留不支持的 OOXML 结构),字体只使用随包字体,不触发外部字体网络请求。
 */
import { computed, ref, shallowRef, watch } from 'vue'
import { packagedFonts } from '@docx-editor.dev/fonts'
import { DocxEditor, useFonts } from '@docx-editor.dev/vue'
import type { DocxEditorRef } from '@docx-editor.dev/vue'
import '@docx-editor.dev/vue/styles.css'
import { documentLabels } from './document-labels'

const props = defineProps<{
  bytes: Uint8Array
  path: string
  readOnly: boolean
  locale?: string
}>()
const emit = defineEmits<{ change: [], ready: [], error: [message: string] }>()

const editorRef = shallowRef<DocxEditorRef | null>(null)
const fonts = useFonts(packagedFonts())
const loading = ref(true)
const fileName = computed(() => props.path.split('/').at(-1) ?? props.path)
const editorLocale = computed(() => props.locale?.startsWith('zh') ? 'zh-CN' : 'en-US')
const labels = computed(() => documentLabels(props.locale))

watch(() => props.bytes, () => {
  loading.value = true
})

function onChange(change: { source?: string } | undefined): void {
  // 仅用户编辑/撤销重做标记未保存;初次加载与文档刷新不算用户修改。
  if (change && typeof change === 'object' && 'source' in change && change.source) return
  emit('change')
}

function onReady(): void {
  loading.value = false
  emit('ready')
}

function onFontError(error: unknown): void {
  console.warn('[docx-editor] font warning', error)
}

async function saveBytes(): Promise<Uint8Array> {
  const result = await editorRef.value?.save()
  if (!result) throw new Error(labels.value.docxNotReady)
  return new Uint8Array(result)
}

defineExpose({ saveBytes })
</script>

<template>
  <div class="docx-editor-host">
    <div
      v-if="loading"
      class="docx-loading"
      role="status"
    >
      {{ labels.docxLoading }}
    </div>
    <DocxEditor
      ref="editorRef"
      :document="bytes"
      :fonts="fonts"
      :mode="readOnly ? 'view' : 'edit'"
      :menu="false"
      :title="fileName"
      :locale="editorLocale"
      color-mode="light"
      class="docx-editor-surface"
      @change="onChange"
      @ready="onReady"
      @font-error="onFontError"
    />
  </div>
</template>

<style scoped>
.docx-editor-host { position: relative; width: 100%; height: 100%; min-height: 0; overflow: hidden; background: var(--paper-deep); }
.docx-editor-surface { width: 100%; height: 100%; }
.docx-loading { position: absolute; inset: 0; z-index: 4; display: grid; place-items: center; font-size: 13px; color: var(--chat-ink-soft); pointer-events: none; background: color-mix(in srgb, var(--chat-canvas) 72%, transparent); }
</style>
