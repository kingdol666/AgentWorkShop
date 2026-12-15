<script setup lang="ts">
/**
 * 文档编辑器分发器:按扩展名/快照 kind 懒加载对应编辑器,
 * 统一暴露 saveBytes() 供 IDE 保存按钮调用;PDF/Office 编辑器只在打开时下载对应 chunk。
 */
import { computed, ref, shallowRef } from 'vue'
import type { WorkspaceFileSnapshot } from '../session-workspace-types'
import { documentLabels } from './document-labels'

const props = defineProps<{
  bytes: Uint8Array
  snapshot: WorkspaceFileSnapshot
  readOnly: boolean
  locale?: string
}>()
const emit = defineEmits<{ change: [], error: [message: string] }>()

const DocxEditor = defineAsyncComponent(() => import('./DocxDocumentEditor.client.vue'))
const PptxEditor = defineAsyncComponent(() => import('./PptxDocumentEditor.client.vue'))
const PdfEditor = defineAsyncComponent(() => import('./PdfDocumentEditor.client.vue'))
const SpreadsheetEditor = defineAsyncComponent(() => import('./SpreadsheetDocumentEditor.client.vue'))
const ImageViewer = defineAsyncComponent(() => import('./ImageDocumentViewer.client.vue'))

interface SaveableEditor { saveBytes: () => Promise<Uint8Array>, markSaved?: () => void }
const activeRef = shallowRef<SaveableEditor | null>(null)
const imageError = ref('')
const labels = computed(() => documentLabels(props.locale))

function bindRef(node: unknown): void {
  activeRef.value = (node as SaveableEditor | null) ?? null
}

async function saveBytes(): Promise<Uint8Array> {
  if (!activeRef.value?.saveBytes) throw new Error(labels.value.editorNotReady)
  return await activeRef.value.saveBytes()
}

function markSaved(): void {
  activeRef.value?.markSaved?.()
}

function onImageError(message: string): void {
  imageError.value = message
  emit('error', message)
}

defineExpose({ saveBytes, markSaved })
</script>

<template>
  <div class="doc-editor-frame">
    <component
      :is="DocxEditor"
      v-if="snapshot.kind === 'docx'"
      :ref="bindRef"
      :bytes="props.bytes"
      :path="snapshot.path"
      :read-only="readOnly"
      :locale="locale"
      @change="emit('change')"
      @error="emit('error', $event)"
    />
    <component
      :is="PptxEditor"
      v-else-if="snapshot.kind === 'pptx'"
      :ref="bindRef"
      :bytes="props.bytes"
      :path="snapshot.path"
      :read-only="readOnly"
      :locale="locale"
      @change="emit('change')"
      @error="emit('error', $event)"
    />
    <component
      :is="PdfEditor"
      v-else-if="snapshot.kind === 'pdf'"
      :ref="bindRef"
      :bytes="props.bytes"
      :path="snapshot.path"
      :read-only="readOnly"
      :locale="locale"
      @change="emit('change')"
      @error="emit('error', $event)"
    />
    <component
      :is="SpreadsheetEditor"
      v-else-if="snapshot.kind === 'xlsx'"
      :ref="bindRef"
      :bytes="props.bytes"
      :path="snapshot.path"
      :read-only="readOnly"
      :locale="locale"
      @change="emit('change')"
      @error="emit('error', $event)"
    />
    <template v-else-if="snapshot.kind === 'image'">
      <p
        v-if="imageError"
        class="doc-image-error"
        role="alert"
      >
        {{ imageError }}
      </p>
      <component
        :is="ImageViewer"
        v-else
        :bytes="props.bytes"
        :mime="snapshot.mime"
        :path="snapshot.path"
        :locale="locale"
        @error="onImageError"
      />
    </template>
  </div>
</template>

<style scoped>
.doc-editor-frame { width: 100%; height: 100%; min-height: 0; overflow: hidden; background: var(--chat-canvas); }
.doc-image-error { padding: 20px; margin: 0; font-size: 13px; color: var(--tone-danger-dot); }
</style>
