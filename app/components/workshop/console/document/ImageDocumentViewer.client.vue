<script setup lang="ts">
/**
 * 只读图片预览:PNG/JPEG/GIF/WebP/BMP 以 Blob URL 展示,支持缩放与适应窗口。
 */
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { documentLabels } from './document-labels'

const props = defineProps<{ bytes: Uint8Array, mime?: string, path: string, locale?: string }>()
const emit = defineEmits<{ error: [message: string] }>()
const labels = computed(() => documentLabels(props.locale))

const objectUrl = ref('')
const scale = ref(1)
const natural = ref({ width: 0, height: 0 })
const imageRef = ref<HTMLImageElement | null>(null)

function revoke() {
  if (objectUrl.value) URL.revokeObjectURL(objectUrl.value)
  objectUrl.value = ''
}

watch(() => props.bytes, (bytes) => {
  revoke()
  const copy = new Uint8Array(bytes)
  objectUrl.value = URL.createObjectURL(new Blob([copy], { type: props.mime || 'application/octet-stream' }))
}, { immediate: true })

onBeforeUnmount(revoke)

const zoomLabel = computed(() => `${Math.round(scale.value * 100)}%`)
function onLoad() {
  if (!imageRef.value) return
  natural.value = { width: imageRef.value.naturalWidth, height: imageRef.value.naturalHeight }
  if (!natural.value.width || !natural.value.height) emit('error', labels.value.imageDecodeError)
}
function zoom(delta: number) {
  scale.value = Math.min(4, Math.max(0.2, Number((scale.value + delta).toFixed(2))))
}
function fit() {
  scale.value = 1
}
</script>

<template>
  <div class="doc-image-viewer">
    <div class="doc-image-toolbar">
      <span class="doc-image-meta">{{ natural.width }} × {{ natural.height }} px</span>
      <span class="doc-image-spacer" />
      <button
        type="button"
        :aria-label="labels.imageZoomOut"
        @click="zoom(-0.2)"
      >
        −
      </button>
      <span class="doc-image-zoom">{{ zoomLabel }}</span>
      <button
        type="button"
        :aria-label="labels.imageZoomIn"
        @click="zoom(0.2)"
      >
        +
      </button>
      <button
        type="button"
        @click="fit"
      >
        {{ labels.imageFit }}
      </button>
    </div>
    <div class="doc-image-stage">
      <img
        ref="imageRef"
        :src="objectUrl"
        :alt="path"
        :style="{ width: natural.width ? `${natural.width * scale}px` : undefined }"
        draggable="false"
        @load="onLoad"
        @error="emit('error', labels.imageLoadError)"
      >
    </div>
  </div>
</template>

<style scoped>
.doc-image-viewer { display: flex; flex-direction: column; width: 100%; height: 100%; min-height: 0; background: var(--paper-deep); }
.doc-image-toolbar { display: flex; flex: none; gap: 6px; align-items: center; min-height: 34px; padding: 3px 10px; font-size: 12px; color: var(--chat-ink-soft); background: var(--chat-surface); border-bottom: 1px solid var(--chat-line); }
.doc-image-meta { font-variant-numeric: tabular-nums; }
.doc-image-spacer { flex: 1 1 auto; }
.doc-image-toolbar button { min-width: 28px; min-height: 26px; padding: 2px 8px; font-size: 12px; color: var(--chat-ink); cursor: pointer; background: var(--chat-canvas); border: 1px solid var(--chat-line); border-radius: 6px; }
.doc-image-toolbar button:hover { background: var(--ws-hover); }
.doc-image-zoom { min-width: 44px; font-variant-numeric: tabular-nums; text-align: center; }
.doc-image-stage { display: flex; flex: 1 1 auto; align-items: flex-start; justify-content: center; min-height: 0; padding: 18px; overflow: auto; }
.doc-image-stage img { display: block; max-width: none; height: auto; background: #fff; border: 1px solid var(--chat-line); box-shadow: 0 4px 18px rgb(12 10 9 / 10%); }
</style>
