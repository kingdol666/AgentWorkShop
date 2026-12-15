<script setup lang="ts">
/**
 * PDF 查看/编辑:
 * - pdfjs-dist 负责逐页渲染(只取页面像素,不执行文档脚本);
 * - pdf-lib 负责页面级原生编辑(旋转、删除、上下移动、插入空白页)并回写 PDF。
 */
import { computed, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue'
import type { PDFDocument, PDFPage } from 'pdf-lib'
import { documentLabels } from './document-labels'

const props = defineProps<{ bytes: Uint8Array, path: string, readOnly: boolean, locale?: string }>()
const emit = defineEmits<{ change: [], ready: [], error: [message: string] }>()
const labels = computed(() => documentLabels(props.locale))

const canvasRef = ref<HTMLCanvasElement | null>(null)
const libDoc = shallowRef<PDFDocument | null>(null)
const currentBytes = shallowRef<Uint8Array>(new Uint8Array())
const pageIndex = ref(0)
const pageCount = ref(0)
const scale = ref(1.15)
const loading = ref(true)
const rendering = ref(false)
const error = ref('')
let pdfjsLoadingTask: { destroy(): Promise<void> } | null = null
let renderTask: { promise: Promise<void>, cancel(): void } | null = null
let disposed = false
let pdfjsLibPromise: Promise<typeof import('pdfjs-dist')> | null = null

async function loadPdfjs() {
  if (!pdfjsLibPromise) {
    pdfjsLibPromise = import('pdfjs-dist').then(async (lib) => {
      const worker = await import('pdfjs-dist/build/pdf.worker.min.mjs?url')
      lib.GlobalWorkerOptions.workerSrc = worker.default
      return lib
    })
  }
  return pdfjsLibPromise
}

function fail(message: string): void {
  error.value = message
  loading.value = false
  emit('error', message)
}

async function destroyPdfjs(): Promise<void> {
  try {
    renderTask?.cancel()
  }
  catch { /* ignore */ }
  renderTask = null
  const task = pdfjsLoadingTask
  pdfjsLoadingTask = null
  if (task) await task.destroy().catch(() => {})
}

async function renderPage(): Promise<void> {
  const bytes = currentBytes.value
  if (!bytes.length || !canvasRef.value) return
  rendering.value = true
  try {
    const lib = await loadPdfjs()
    const loadingTask = lib.getDocument({ data: new Uint8Array(bytes) })
    const doc = await loadingTask.promise
    if (disposed) {
      await loadingTask.destroy().catch(() => {})
      return
    }
    const previous = pdfjsLoadingTask
    pdfjsLoadingTask = loadingTask as unknown as { destroy(): Promise<void> }
    if (previous) await previous.destroy().catch(() => {})
    const total = doc.numPages
    pageCount.value = total
    if (pageIndex.value >= total) pageIndex.value = Math.max(0, total - 1)
    if (total === 0) return
    const page = await doc.getPage(pageIndex.value + 1)
    const viewport = page.getViewport({ scale: scale.value })
    const canvas = canvasRef.value
    if (!canvas) return
    const ratio = Math.min(window.devicePixelRatio || 1, 2)
    // 限制画布像素与边长,避免极端页面尺寸/缩放造成内存峰值卡死渲染进程。
    const MAX_CANVAS_SIDE = 4_096
    const MAX_CANVAS_PIXELS = 12_000_000
    const rawWidth = viewport.width * ratio
    const rawHeight = viewport.height * ratio
    const clamp = Math.min(1, MAX_CANVAS_SIDE / Math.max(1, rawWidth), MAX_CANVAS_SIDE / Math.max(1, rawHeight),
      Math.sqrt(MAX_CANVAS_PIXELS / Math.max(1, rawWidth * rawHeight)))
    const renderScale = ratio * clamp
    canvas.width = Math.max(1, Math.floor(viewport.width * renderScale))
    canvas.height = Math.max(1, Math.floor(viewport.height * renderScale))
    canvas.style.width = `${Math.max(1, Math.floor(viewport.width * clamp))}px`
    canvas.style.height = `${Math.max(1, Math.floor(viewport.height * clamp))}px`
    const context = canvas.getContext('2d')
    if (!context) return
    renderTask?.cancel()
    const task = page.render({
      canvas,
      canvasContext: context,
      viewport,
      transform: renderScale === 1 ? undefined : [renderScale, 0, 0, renderScale, 0, 0],
    })
    renderTask = task as unknown as typeof renderTask
    await task.promise.catch((err: unknown) => {
      if (!disposed && (err as { name?: string })?.name !== 'RenderingCancelledException') throw err
    })
  }
  catch (err) {
    if (!disposed) fail(err instanceof Error ? err.message : labels.value.pdfRenderError)
  }
  finally {
    if (!disposed) rendering.value = false
  }
}

async function load(bytes: Uint8Array): Promise<void> {
  loading.value = true
  error.value = ''
  await destroyPdfjs()
  try {
    const { PDFDocument } = await import('pdf-lib')
    const copy = new Uint8Array(bytes)
    const doc = await PDFDocument.load(copy, { updateMetadata: false })
    if (disposed) return
    libDoc.value = doc
    currentBytes.value = copy
    pageCount.value = doc.getPageCount()
    pageIndex.value = 0
    await renderPage()
    if (!disposed) emit('ready')
  }
  catch (err) {
    fail(err instanceof Error ? err.message : labels.value.pdfOpenError)
  }
  finally {
    if (!disposed) loading.value = false
  }
}

watch(() => props.bytes, (bytes) => {
  void load(bytes)
}, { immediate: true })
onMounted(() => {
  void nextTick(() => renderPage())
})
onBeforeUnmount(() => {
  disposed = true
  void destroyPdfjs()
})

function movePage(from: number, to: number): PDFPage | null {
  const doc = libDoc.value
  if (!doc || to < 0 || to >= pageCount.value || from === to) return null
  const page = doc.getPage(from)
  doc.removePage(from)
  doc.insertPage(to, page)
  return page
}

async function afterEdit(nextIndex = pageIndex.value): Promise<void> {
  const doc = libDoc.value
  if (!doc) return
  try {
    const saved = await doc.save({ useObjectStreams: false })
    currentBytes.value = new Uint8Array(saved)
    pageCount.value = doc.getPageCount()
    pageIndex.value = Math.max(0, Math.min(nextIndex, pageCount.value - 1))
    emit('change')
    await renderPage()
  }
  catch (err) {
    fail(err instanceof Error ? err.message : labels.value.pdfSaveError)
  }
}

async function rotate(delta: number): Promise<void> {
  const doc = libDoc.value
  if (!doc || props.readOnly) return
  const { degrees } = await import('pdf-lib')
  const page = doc.getPage(pageIndex.value)
  const current = page.getRotation().angle
  page.setRotation(degrees((current + delta + 360) % 360))
  await afterEdit()
}

async function removeCurrent(): Promise<void> {
  const doc = libDoc.value
  if (!doc || props.readOnly || pageCount.value <= 1) return
  doc.removePage(pageIndex.value)
  await afterEdit(Math.min(pageIndex.value, doc.getPageCount() - 1))
}

async function move(delta: number): Promise<void> {
  if (!libDoc.value || props.readOnly) return
  const target = pageIndex.value + delta
  if (target < 0 || target >= pageCount.value) return
  movePage(pageIndex.value, target)
  await afterEdit(target)
}

async function addBlank(): Promise<void> {
  const doc = libDoc.value
  if (!doc || props.readOnly) return
  doc.addPage([595.28, 841.89])
  await afterEdit(doc.getPageCount() - 1)
}

function go(delta: number): void {
  const next = pageIndex.value + delta
  if (next < 0 || next >= pageCount.value) return
  pageIndex.value = next
  void renderPage()
}

function zoom(delta: number): void {
  scale.value = Math.min(3, Math.max(0.4, Number((scale.value + delta).toFixed(2))))
  void renderPage()
}

async function saveBytes(): Promise<Uint8Array> {
  const doc = libDoc.value
  if (!doc) throw new Error(labels.value.pdfNotReady)
  const saved = await doc.save({ useObjectStreams: false })
  return new Uint8Array(saved)
}

const zoomLabel = computed(() => `${Math.round(scale.value * 100)}%`)

defineExpose({ saveBytes })
</script>

<template>
  <div class="pdf-editor">
    <div class="pdf-toolbar">
      <button
        type="button"
        :aria-label="labels.prevPage"
        :disabled="pageIndex <= 0"
        @click="go(-1)"
      >
        {{ labels.prevPage }}
      </button>
      <span class="pdf-page-indicator">{{ pageCount ? pageIndex + 1 : 0 }} / {{ pageCount }}</span>
      <button
        type="button"
        :aria-label="labels.nextPage"
        :disabled="pageIndex >= pageCount - 1"
        @click="go(1)"
      >
        {{ labels.nextPage }}
      </button>
      <span class="pdf-divider" />
      <button
        type="button"
        :aria-label="labels.zoomOut"
        @click="zoom(-0.15)"
      >
        −
      </button>
      <span class="pdf-zoom">{{ zoomLabel }}</span>
      <button
        type="button"
        :aria-label="labels.zoomIn"
        @click="zoom(0.15)"
      >
        +
      </button>
      <template v-if="!readOnly">
        <span class="pdf-divider" />
        <button
          type="button"
          data-testid="pdf-rotate-left"
          @click="rotate(-90)"
        >
          {{ labels.rotateLeft }}
        </button>
        <button
          type="button"
          data-testid="pdf-rotate-right"
          @click="rotate(90)"
        >
          {{ labels.rotateRight }}
        </button>
        <button
          type="button"
          data-testid="pdf-move-up"
          :disabled="pageIndex <= 0"
          @click="move(-1)"
        >
          {{ labels.moveUp }}
        </button>
        <button
          type="button"
          data-testid="pdf-move-down"
          :disabled="pageIndex >= pageCount - 1"
          @click="move(1)"
        >
          {{ labels.moveDown }}
        </button>
        <button
          type="button"
          data-testid="pdf-add-page"
          @click="addBlank"
        >
          {{ labels.addBlankPage }}
        </button>
        <button
          type="button"
          class="pdf-danger"
          data-testid="pdf-delete-page"
          :disabled="pageCount <= 1"
          @click="removeCurrent"
        >
          {{ labels.deletePage }}
        </button>
      </template>
      <span class="pdf-spacer" />
      <span
        v-if="readOnly"
        class="pdf-hint"
      >{{ labels.readOnly }}</span>
    </div>
    <div class="pdf-stage">
      <p
        v-if="error"
        class="pdf-error"
        role="alert"
      >
        {{ error }}
      </p>
      <div
        v-else
        class="pdf-canvas-wrap"
        :class="{ 'is-busy': loading || rendering }"
      >
        <canvas ref="canvasRef" />
      </div>
      <p
        v-if="loading"
        class="pdf-loading"
        role="status"
      >
        {{ labels.pdfLoading }}
      </p>
    </div>
  </div>
</template>

<style scoped>
.pdf-editor { display: flex; flex-direction: column; width: 100%; height: 100%; min-height: 0; background: var(--paper-deep); }
.pdf-toolbar { display: flex; flex: none; flex-wrap: wrap; gap: 5px; align-items: center; min-height: 36px; padding: 4px 9px; font-size: 12px; color: var(--chat-ink-soft); background: var(--chat-surface); border-bottom: 1px solid var(--chat-line); }
.pdf-toolbar button { min-height: 27px; padding: 2px 8px; font-size: 12px; color: var(--chat-ink); cursor: pointer; background: var(--chat-canvas); border: 1px solid var(--chat-line); border-radius: 6px; }
.pdf-toolbar button:hover:not(:disabled) { background: var(--ws-hover); }
.pdf-toolbar button:disabled { cursor: default; opacity: .45; }
.pdf-toolbar .pdf-danger { color: var(--tone-danger-dot); }
.pdf-page-indicator, .pdf-zoom { min-width: 48px; font-variant-numeric: tabular-nums; text-align: center; }
.pdf-divider { width: 1px; height: 18px; margin: 0 2px; background: var(--chat-line); }
.pdf-spacer { flex: 1 1 auto; }
.pdf-hint { color: var(--chat-ink-faint); }
.pdf-stage { position: relative; display: flex; flex: 1 1 auto; justify-content: center; min-height: 0; padding: 18px; overflow: auto; }
.pdf-canvas-wrap { display: inline-flex; align-items: flex-start; justify-content: center; min-height: 0; transition: opacity .15s ease; }
.pdf-canvas-wrap.is-busy { opacity: .55; }
.pdf-canvas-wrap canvas { display: block; background: #fff; border: 1px solid var(--chat-line); box-shadow: 0 4px 18px rgb(12 10 9 / 12%); }
.pdf-loading, .pdf-error { position: absolute; top: 18px; left: 50%; padding: 5px 12px; margin: 0; font-size: 12px; color: var(--chat-ink-soft); background: var(--chat-surface); border: 1px solid var(--chat-line); border-radius: 999px; transform: translateX(-50%); }
.pdf-error { color: var(--tone-danger-dot); border-color: color-mix(in srgb, var(--tone-danger-dot) 35%, var(--chat-line)); border-radius: 8px; }
</style>
