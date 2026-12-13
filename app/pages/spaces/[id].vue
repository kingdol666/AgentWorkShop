<script setup lang="ts">
/**
 * 资料空间详情（R34）：上传（拖拽/选择）、解析状态轮询、重解析、删除、分块预览。
 * 删除入口一律就地 Popconfirm（取消零请求）。
 */
import { message } from 'ant-design-vue'
import { useSpacesApi, type SpaceDocumentDto, type SpaceDto } from '@/app/composables/workshop/useSpacesApi'

definePageMeta({ layout: 'default' })

const route = useRoute()
const router = useRouter()
const spaceId = String(route.params.id ?? '')
const api = useSpacesApi()

const loading = ref(true)
const space = ref<SpaceDto | null>(null)
const documents = ref<SpaceDocumentDto[]>([])
const uploadInput = ref<HTMLInputElement | null>(null)
const uploading = ref(false)
const queue = ref<Array<{ name: string, state: 'uploading' | 'done' | 'error', error?: string }>>([])
const renameOpen = ref(false)
const saving = ref(false)
const renameForm = reactive({ name: '', description: '', visibility: 'private' as 'private' | 'workspace' })
const chunksOpen = ref(false)
const chunksLoading = ref(false)
const chunksDoc = ref<SpaceDocumentDto | null>(null)
const chunks = ref<Array<{ chunkIndex: number, headingPath: string, pageFrom: number | null, pageTo: number | null, content: string, ref: string, tokenCount: number }>>([])

useHead({ title: () => `${space.value?.name ?? '资料空间'} · AgentWorkShop` })

const readyCount = computed(() => documents.value.filter(doc => doc.status === 'ready').length)
const busy = computed(() => documents.value.some(doc => doc.status === 'parsing' || doc.status === 'pending'))

let pollTimer: ReturnType<typeof setInterval> | null = null

function stopPoll(): void {
  if (pollTimer) {
    clearInterval(pollTimer)
    pollTimer = null
  }
}

async function load(silent = false): Promise<void> {
  if (!silent) loading.value = true
  try {
    const [spaceRes, docRes] = await Promise.all([api.getSpace(spaceId), api.listDocuments(spaceId)])
    space.value = spaceRes.data
    documents.value = docRes.data.documents
  }
  catch {
    if (!silent) await router.replace('/spaces')
  }
  finally {
    loading.value = false
  }
  stopPoll()
  if (busy.value) {
    pollTimer = setInterval(() => {
      void load(true)
    }, 4000)
  }
}

function startLoad(): void {
  void load()
}

onMounted(startLoad)
onUnmounted(stopPoll)

function pickUpload(): void {
  uploadInput.value?.click()
}

function onDrop(event: DragEvent): void {
  const files = Array.from(event.dataTransfer?.files ?? [])
  void uploadFiles(files)
}

async function onPick(event: Event): Promise<void> {
  const input = event.target as HTMLInputElement
  const files = Array.from(input.files ?? [])
  input.value = ''
  await uploadFiles(files)
}

async function uploadFiles(files: File[]): Promise<void> {
  if (files.length === 0) return
  uploading.value = true
  const entries = files.map(file => ({ name: file.name, state: 'uploading' as const }))
  queue.value = [...entries, ...queue.value]
  try {
    for (let i = 0; i < files.length; i++) {
      try {
        await api.uploadDocument(spaceId, files[i]!)
        const item = queue.value.find(entry => entry.name === files[i]!.name && entry.state === 'uploading')
        if (item) item.state = 'done'
      }
      catch (err) {
        const item = queue.value.find(entry => entry.name === files[i]!.name && entry.state === 'uploading')
        if (item) {
          item.state = 'error'
          item.error = err instanceof Error ? err.message : '上传失败'
        }
      }
    }
    message.success('上传完成，解析状态会自动刷新')
    await load(true)
  }
  finally {
    uploading.value = false
    setTimeout(() => {
      queue.value = queue.value.filter(entry => entry.state === 'error')
    }, 2500)
  }
}

async function reparse(doc: SpaceDocumentDto): Promise<void> {
  await api.reparseDocument(spaceId, doc.id)
  message.success('已提交重新解析')
  await load(true)
}

async function removeDoc(doc: SpaceDocumentDto): Promise<void> {
  await api.deleteDocument(spaceId, doc.id)
  documents.value = documents.value.filter(item => item.id !== doc.id)
  message.success('资料已删除')
}

function openRename(): void {
  if (!space.value) return
  renameForm.name = space.value.name
  renameForm.description = space.value.description
  renameForm.visibility = space.value.visibility
  renameOpen.value = true
}

async function saveRename(): Promise<void> {
  if (!renameForm.name.trim()) {
    message.warning('名称不能为空')
    return
  }
  saving.value = true
  try {
    const res = await api.patchSpace(spaceId, {
      name: renameForm.name.trim(),
      description: renameForm.description.trim(),
      visibility: renameForm.visibility,
    })
    space.value = res.data
    renameOpen.value = false
    message.success('已保存')
  }
  finally {
    saving.value = false
  }
}

async function makeDefault(): Promise<void> {
  const res = await api.setDefaultSpace(spaceId)
  space.value = res.data
  message.success('已设为默认资料空间')
}

async function removeSpace(): Promise<void> {
  await api.deleteSpace(spaceId)
  message.success('资料空间已删除')
  await router.push('/spaces')
}

async function openChunks(doc: SpaceDocumentDto): Promise<void> {
  chunksDoc.value = doc
  chunksOpen.value = true
  chunksLoading.value = true
  try {
    const res = await api.listChunks(spaceId, doc.id)
    chunks.value = res.data.chunks
  }
  catch {
    chunks.value = []
  }
  finally {
    chunksLoading.value = false
  }
}

async function copyRef(ref: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(ref)
    message.success('引用已复制')
  }
  catch {
    message.warning('复制失败，请手动选择')
  }
}

function sizeText(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`
}

function statusMeta(doc: SpaceDocumentDto): { label: string, cls: string } {
  if (doc.status === 'ready' && doc.errorCode) return { label: `就绪 · 最近重解析失败(${doc.errorCode})`, cls: 'is-warn' }
  if (doc.status === 'ready') return { label: `就绪 · ${doc.chunkCount} 块`, cls: 'is-ready' }
  if (doc.status === 'failed') return { label: `失败 · ${doc.errorCode ?? 'PARSE_FAILED'}`, cls: 'is-fail' }
  return { label: '解析中', cls: 'is-busy' }
}

const acceptTypes = '.pdf,.docx,.md,.markdown,.txt,.text,.html,.htm,.xlsx,.pptx,.csv'
</script>

<template>
  <div class="sd-page">
    <div class="sd-back">
      <NuxtLink
        to="/spaces"
        class="sd-back-link"
      >
        <span class="i-tabler-arrow-left" /> 资料空间
      </NuxtLink>
    </div>

    <div
      v-if="loading"
      class="sd-loading"
    >
      <a-skeleton
        active
        :paragraph="{ rows: 5 }"
      />
    </div>

    <template v-else-if="space">
      <header class="sd-head">
        <div class="sd-title">
          <h1>
            {{ space.name }}
            <span
              v-if="space.isDefault"
              class="i-tabler-star-filled sd-star"
              title="默认空间"
            />
          </h1>
          <p>
            {{ space.workspaceName || '工作区' }} · {{ space.visibility === 'workspace' ? '工作区可见' : '仅自己' }}
            · 就绪 {{ readyCount }}/{{ documents.length }}
          </p>
        </div>
        <div class="sd-actions">
          <a-button
            type="primary"
            :loading="uploading"
            @click="pickUpload"
          >
            <span class="i-tabler-upload" /> 上传文件
          </a-button>
          <a-button
            v-if="!space.isDefault"
            @click="makeDefault"
          >
            设为默认
          </a-button>
          <a-button @click="openRename">
            重命名
          </a-button>
          <a-popconfirm
            title="删除后资料将不再参与会话检索，确定删除整个空间？"
            ok-text="删除"
            cancel-text="取消"
            @confirm="removeSpace"
          >
            <a-button danger>
              删除空间
            </a-button>
          </a-popconfirm>
        </div>
      </header>

      <section
        class="sd-drop"
        @click="pickUpload"
        @dragover.prevent
        @drop.prevent="onDrop"
      >
        <span class="i-tabler-cloud-upload sd-drop-icon" />
        <div>
          <strong>拖拽文件到这里，或点击选择</strong>
          <p>支持 PDF / Word / Markdown / 文本 / HTML / Excel / PPT / CSV；单文件 ≤ 25 MiB。上传后立即解析。</p>
        </div>
      </section>
      <input
        ref="uploadInput"
        type="file"
        multiple
        class="sd-hidden"
        :accept="acceptTypes"
        @change="onPick"
      >

      <div
        v-if="queue.length > 0"
        class="sd-queue"
      >
        <div
          v-for="(item, index) in queue"
          :key="`${item.name}-${index}`"
          class="sd-queue-row"
          :class="`is-${item.state}`"
        >
          <span class="i-tabler-file-text" />
          <span class="sd-queue-name">{{ item.name }}</span>
          <span class="sd-queue-state">{{ item.state === 'uploading' ? '上传中' : item.state === 'done' ? '完成' : (item.error || '失败') }}</span>
        </div>
      </div>

      <div
        v-if="documents.length === 0"
        class="sd-empty"
      >
        <a-empty description="还没有资料，上传第一份文件开始解析" />
      </div>

      <ul
        v-else
        class="sd-docs"
      >
        <li
          v-for="doc in documents"
          :key="doc.id"
          class="sd-doc"
        >
          <div class="sd-doc-icon">
            <span class="i-tabler-file-text" />
          </div>
          <div class="sd-doc-main">
            <div class="sd-doc-name">
              {{ doc.name }}
            </div>
            <div class="sd-doc-meta">
              {{ doc.ext.toUpperCase() }} · {{ sizeText(doc.sizeBytes) }} · {{ doc.createdAt.slice(0, 16).replace('T', ' ') }}
              <span
                v-if="doc.status === 'failed' && doc.errorDetail"
                class="sd-doc-error"
              > · {{ doc.errorDetail }}</span>
            </div>
          </div>
          <span
            class="sd-chip"
            :class="statusMeta(doc).cls"
          >{{ statusMeta(doc).label }}</span>
          <div class="sd-doc-actions">
            <button
              v-if="doc.status === 'ready'"
              type="button"
              class="sd-link"
              @click="openChunks(doc)"
            >
              查看分块
            </button>
            <button
              type="button"
              class="sd-link"
              :disabled="doc.status === 'parsing'"
              @click="reparse(doc)"
            >
              重新解析
            </button>
            <a-popconfirm
              title="删除后该资料不再参与检索，确定？"
              ok-text="删除"
              cancel-text="取消"
              @confirm="removeDoc(doc)"
            >
              <button
                type="button"
                class="sd-link is-danger"
              >
                删除
              </button>
            </a-popconfirm>
          </div>
        </li>
      </ul>

      <a-modal
        v-model:open="renameOpen"
        title="编辑资料空间"
        :confirm-loading="saving"
        ok-text="保存"
        cancel-text="取消"
        @ok="saveRename"
      >
        <div class="sd-form">
          <label>名称</label>
          <a-input
            v-model:value="renameForm.name"
            :maxlength="80"
          />
          <label>可见性</label>
          <a-radio-group v-model:value="renameForm.visibility">
            <a-radio value="private">
              仅自己
            </a-radio>
            <a-radio value="workspace">
              工作区可见
            </a-radio>
          </a-radio-group>
          <label>描述</label>
          <a-input
            v-model:value="renameForm.description"
            :maxlength="200"
          />
        </div>
      </a-modal>

      <a-drawer
        v-model:open="chunksOpen"
        :width="560"
        title="分块预览"
        placement="right"
      >
        <div v-if="chunksLoading">
          <a-skeleton active />
        </div>
        <div v-else-if="chunks.length === 0">
          <a-empty description="没有分块" />
        </div>
        <div
          v-else
          class="sd-chunks"
        >
          <div class="sd-chunk-meta">
            {{ chunksDoc?.name }} · {{ chunks.length }} 块（引用随块携带）
          </div>
          <div
            v-for="chunk in chunks"
            :key="chunk.chunkIndex"
            class="sd-chunk"
          >
            <div class="sd-chunk-head">
              <span class="sd-chunk-title">
                #{{ chunk.chunkIndex }}
                {{ chunk.headingPath || '正文' }}
                <template v-if="chunk.pageFrom">
                  · 第 {{ chunk.pageFrom }}{{ chunk.pageTo && chunk.pageTo !== chunk.pageFrom ? `-${chunk.pageTo}` : '' }} 页
                </template>
              </span>
              <button
                type="button"
                class="sd-link"
                @click="copyRef(chunk.ref)"
              >
                复制引用
              </button>
            </div>
            <code class="sd-chunk-ref">{{ chunk.ref }}</code>
            <p class="sd-chunk-body">
              {{ chunk.content }}
            </p>
          </div>
        </div>
      </a-drawer>
    </template>
  </div>
</template>

<style scoped>
.sd-page { max-width: 1000px; padding: 24px 32px 64px; margin: 0 auto; }
.sd-back { margin-bottom: 10px; }
.sd-back-link { display: inline-flex; gap: 5px; align-items: center; font-size: 12.5px; color: var(--chat-ink-soft); text-decoration: none; }
.sd-back-link:hover { color: var(--chat-ink); }
.sd-loading { padding-top: 24px; }
.sd-head { display: flex; flex-wrap: wrap; gap: 14px; align-items: flex-end; justify-content: space-between; }
.sd-title h1 { display: flex; gap: 6px; align-items: center; margin: 0; font-size: 22px; font-weight: 650; color: var(--chat-ink); }
.sd-star { font-size: 14px; color: #d4a017; }
.sd-title p { margin: 6px 0 0; font-size: 12.5px; color: var(--chat-ink-soft); }
.sd-actions { display: flex; flex-wrap: wrap; gap: 8px; }
.sd-drop {
  display: flex;
  gap: 14px;
  align-items: center;
  padding: 18px 20px;
  margin-top: 18px;
  cursor: pointer;
  border: 1px dashed var(--chat-line-strong, var(--chat-line));
  border-radius: 12px;
  transition: background 0.15s ease, border-color 0.15s ease;
}
.sd-drop:hover { background: var(--hover-tint); border-color: var(--chat-ink-faint); }
.sd-drop-icon { font-size: 24px; color: var(--chat-ink-soft); }
.sd-drop strong { font-size: 13.5px; color: var(--chat-ink); }
.sd-drop p { margin: 4px 0 0; font-size: 11.5px; color: var(--chat-ink-faint); }
.sd-hidden { display: none; }
.sd-queue { display: flex; flex-direction: column; gap: 4px; margin-top: 12px; }
.sd-queue-row { display: flex; gap: 8px; align-items: center; padding: 6px 10px; font-size: 12px; color: var(--chat-ink-soft); background: color-mix(in srgb, var(--chat-ink) 4%, var(--chat-surface)); border-radius: 8px; }
.sd-queue-name { flex: 1 1 auto; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.sd-queue-row.is-error { color: #b91c1c; background: #fee2e2; }
.sd-queue-row.is-done { color: #166534; background: #dcfce7; }
.sd-empty { padding: 40px 0; }
.sd-docs { display: flex; flex-direction: column; gap: 2px; margin: 18px 0 0; padding: 0; list-style: none; }
.sd-doc { display: flex; gap: 12px; align-items: center; padding: 12px 10px; border-bottom: 1px solid var(--chat-line); }
.sd-doc:hover { background: var(--hover-tint); }
.sd-doc-icon { display: grid; flex: 0 0 auto; place-items: center; width: 32px; height: 32px; font-size: 16px; color: var(--chat-ink-soft); background: color-mix(in srgb, var(--chat-ink) 5%, var(--chat-surface)); border-radius: 8px; }
.sd-doc-main { flex: 1 1 auto; min-width: 0; }
.sd-doc-name { overflow: hidden; font-size: 13.5px; font-weight: 560; color: var(--chat-ink); text-overflow: ellipsis; white-space: nowrap; }
.sd-doc-meta { margin-top: 3px; font-size: 11.5px; color: var(--chat-ink-faint); }
.sd-doc-error { color: #b91c1c; }
.sd-chip { flex: 0 0 auto; padding: 2px 8px; font-size: 11px; border-radius: 999px; }
.sd-chip.is-ready { color: #166534; background: #dcfce7; }
.sd-chip.is-busy { color: #b7791f; background: #fef3c7; }
.sd-chip.is-fail { color: #b91c1c; background: #fee2e2; }
.sd-chip.is-warn { color: #92400e; background: #fef3c7; }
.sd-doc-actions { display: flex; flex: 0 0 auto; gap: 12px; align-items: center; }
.sd-link { padding: 0; font-size: 12px; color: var(--chat-ink-soft); cursor: pointer; background: transparent; border: 0; }
.sd-link:hover { color: var(--chat-ink); }
.sd-link:disabled { cursor: default; opacity: 0.45; }
.sd-link.is-danger { color: #b91c1c; }
.sd-form { display: flex; flex-direction: column; gap: 8px; }
.sd-form label { margin-top: 4px; font-size: 12.5px; font-weight: 560; color: var(--chat-ink-soft); }
.sd-chunks { display: flex; flex-direction: column; gap: 12px; }
.sd-chunk-meta { font-size: 12px; color: var(--chat-ink-faint); }
.sd-chunk { padding: 12px; border: 1px solid var(--chat-line); border-radius: 10px; }
.sd-chunk-head { display: flex; gap: 10px; align-items: center; justify-content: space-between; }
.sd-chunk-title { font-size: 12.5px; font-weight: 560; color: var(--chat-ink); }
.sd-chunk-ref { display: block; margin: 6px 0; font-size: 10.5px; color: var(--chat-ink-faint); word-break: break-all; }
.sd-chunk-body { margin: 0; font-size: 12.5px; line-height: 1.6; color: var(--chat-ink-soft); white-space: pre-wrap; }
@media (max-width: 720px) {
  .sd-page { padding: 16px 16px 48px; }
}
</style>
