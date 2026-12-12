<script setup lang="ts">
/**
 * Workspace 运行时设置弹窗(Stream E2,Owner-only)。
 *
 * 三节,对应 GET|PATCH /api/workshop/workspaces/:id/runtime-settings:
 *  - 指令:启用开关 + 文本(≤4000,带计数),低优先级,从下一轮生效;
 *  - 记忆:继承频道策略 / 仅本工作区 / 关闭 —— 关闭只是不再读写,已保存的记忆不会被删除;
 *  - 知识:启用开关 + 模式 + 库名与真实状态行(文档数或真实错误),「立即创建」展示真实结果。
 *
 * 诚实呈现:knowledgeLibrary 未就绪时原样显示 error 或「尚未创建」,绝不伪装成功;
 * 非所有者访问时直接显示服务端真实错误。保存是显式动作;带未保存更改关闭时
 * 先就地确认,取消不关闭也不发任何请求。
 */
import { Modal, message } from 'ant-design-vue'
import { apiErrorMessage } from '@/app/utils/api-error'
import {
  ensureWorkspaceKnowledgeLibrary,
  fetchWorkspaceRuntimeSettings,
  patchWorkspaceRuntimeSettings,
  type WorkspaceKnowledgeLibraryStatus,
} from '@/app/composables/workshop/workspace-runtime-settings'
import {
  WORKSPACE_INSTRUCTIONS_MAX_CHARS,
  parseWorkspaceSettings,
  workspaceKnowledgeLibraryName,
  WORKSPACE_MEMORY_MODES,
  WORKSPACE_KNOWLEDGE_MODES,
  type WorkspaceSettings,
} from '#shared/workspace-settings'

const props = defineProps<{
  workspaceId: string
  workspaceName: string
}>()

const emit = defineEmits<{
  (e: 'close'): void
}>()

const { t } = useI18n()

// 弹窗打开态由组件自持(挂载即开);宿主只接收 close 事件后自行卸载。
const open = ref(true)
const status = ref<'loading' | 'loadError' | 'ready' | 'saving' | 'saveError'>('loading')
const loadError = ref('')
const library = ref<WorkspaceKnowledgeLibraryStatus | null>(null)
const ensuring = ref(false)
const ensureError = ref('')

const draft = reactive<WorkspaceSettings>(parseWorkspaceSettings(null))
const baseline = ref(JSON.stringify(parseWorkspaceSettings(null)))
const dirty = computed(() => JSON.stringify(parseWorkspaceSettings(draft)) !== baseline.value)
const saving = computed(() => status.value === 'saving')
const canSave = computed(() => (status.value === 'ready' || status.value === 'saveError') && dirty.value)

const libraryName = computed(() => library.value?.name || workspaceKnowledgeLibraryName(props.workspaceId))
const memoryModes = WORKSPACE_MEMORY_MODES
const knowledgeModes = WORKSPACE_KNOWLEDGE_MODES

function applyPayload(payload: { settings: WorkspaceSettings, knowledgeLibrary: WorkspaceKnowledgeLibraryStatus }): void {
  const settings = parseWorkspaceSettings(payload.settings)
  draft.memory.mode = settings.memory.mode
  draft.knowledge.enabled = settings.knowledge.enabled
  draft.knowledge.mode = settings.knowledge.mode
  draft.instructions.enabled = settings.instructions.enabled
  draft.instructions.text = settings.instructions.text
  baseline.value = JSON.stringify(parseWorkspaceSettings(draft))
  library.value = payload.knowledgeLibrary
}

let generation = 0
async function load(): Promise<void> {
  const current = ++generation
  status.value = 'loading'
  loadError.value = ''
  try {
    const payload = await fetchWorkspaceRuntimeSettings(props.workspaceId)
    if (current !== generation) return
    applyPayload(payload)
    status.value = 'ready'
  }
  catch (err) {
    if (current !== generation) return
    loadError.value = apiErrorMessage(err)
    status.value = 'loadError'
  }
}

/** 关闭并通知宿主卸载(保存成功与各关闭入口共用)。 */
function closeModal(): void {
  open.value = false
  emit('close')
}

async function save(): Promise<void> {
  if (!canSave.value) return
  const current = ++generation
  status.value = 'saving'
  try {
    const payload = await patchWorkspaceRuntimeSettings(props.workspaceId, parseWorkspaceSettings(draft))
    if (current !== generation) return
    applyPayload(payload)
    status.value = 'ready'
    message.success(t('workspaceRuntimeSettings.saved'))
    // 保存成功即关闭(与「保存 / 取消」的模态语义一致);失败留在弹窗内并显示真实错误
    closeModal()
  }
  catch (err) {
    if (current !== generation) return
    loadError.value = apiErrorMessage(err)
    status.value = 'saveError'
  }
}

/** 「立即创建」:向插件请求创建/认领库,如实展示结果或真实错误(不做乐观更新)。 */
async function createLibrary(): Promise<void> {
  if (ensuring.value) return
  ensuring.value = true
  ensureError.value = ''
  try {
    const res = await ensureWorkspaceKnowledgeLibrary(props.workspaceId)
    library.value = res.knowledgeLibrary
    if (res.knowledgeLibrary.ready) message.success(t('workspaceRuntimeSettings.libraryCreated'))
  }
  catch (err) {
    ensureError.value = apiErrorMessage(err)
  }
  finally {
    ensuring.value = false
  }
}

/** 带未保存更改关闭时先就地确认;取消不关闭、不发任何请求。 */
function requestClose(): void {
  if (!dirty.value || saving.value) {
    closeModal()
    return
  }
  Modal.confirm({
    title: t('workspaceRuntimeSettings.closeDirtyTitle'),
    content: t('workspaceRuntimeSettings.closeDirtyDesc'),
    okText: t('workspaceRuntimeSettings.discard'),
    okType: 'danger',
    cancelText: t('common.cancel'),
    onOk: closeModal,
  })
}

/** 知识库状态行:文档数 / 真实错误 / 尚未创建,按服务端返回如实选择文案。 */
const libraryStatusText = computed(() => {
  const lib = library.value
  if (!lib) return ''
  if (lib.ready) {
    return typeof lib.documentCount === 'number'
      ? t('workspaceRuntimeSettings.libraryDocCount', { p0: lib.documentCount })
      : t('workspaceRuntimeSettings.libraryReadyNoCount')
  }
  if (lib.error) return lib.error
  return t('workspaceRuntimeSettings.libraryNotCreated')
})

const libraryStatusTone = computed(() => {
  const lib = library.value
  if (!lib) return ''
  if (lib.ready) return 'ok'
  if (lib.error || ensureError.value) return 'error'
  return ''
})

onMounted(() => void load())
</script>

<template>
  <a-modal
    :open="open"
    wrap-class-name="wrs-wrap"
    :title="t('workspaceRuntimeSettings.title', { p0: workspaceName })"
    :ok-text="t('common.save')"
    :cancel-text="t('common.cancel')"
    :ok-button-props="{ disabled: !canSave }"
    :cancel-button-props="{ disabled: saving }"
    :confirm-loading="saving"
    :closable="!saving"
    :keyboard="!saving"
    :mask-closable="!saving"
    @ok="save"
    @cancel="requestClose"
  >
    <p class="wrs-scope">
      {{ t('workspaceRuntimeSettings.scope') }}
    </p>
    <p
      v-if="status === 'loading'"
      role="status"
    >
      {{ t('common.stateLoading') }}
    </p>
    <template v-else-if="status === 'loadError'">
      <a-alert
        :message="loadError"
        type="error"
        show-icon
      />
      <a-button
        class="wrs-retry"
        @click="load()"
      >
        {{ t('common.stateRetry') }}
      </a-button>
    </template>
    <template v-else>
      <!-- 指令(开关在 legend 之外:legend 后代不受 fieldset[disabled] 约束) -->
      <fieldset
        class="wrs-section"
        :disabled="saving"
      >
        <legend class="wrs-section-title">
          {{ t('workspaceRuntimeSettings.instructions') }}
        </legend>
        <label
          class="wrs-toggle-row"
          for="wrs-instructions-on"
        >
          <span class="wrs-toggle-text">
            <strong>{{ t('workspaceRuntimeSettings.instructionsOn') }}</strong>
            <small>{{ t('workspaceRuntimeSettings.instructionsDesc') }}</small>
          </span>
          <input
            id="wrs-instructions-on"
            v-model="draft.instructions.enabled"
            type="checkbox"
            role="switch"
            class="wrs-switch"
          >
        </label>
        <label
          class="wrs-sr-only"
          for="wrs-instructions-text"
        >{{ t('workspaceRuntimeSettings.instructions') }}</label>
        <textarea
          id="wrs-instructions-text"
          v-model="draft.instructions.text"
          class="wrs-text"
          rows="5"
          :maxlength="WORKSPACE_INSTRUCTIONS_MAX_CHARS"
          :placeholder="t('workspaceRuntimeSettings.instructionsPlaceholder')"
        />
        <p class="wrs-counter">
          <span aria-hidden="true">{{ draft.instructions.text.length }}/{{ WORKSPACE_INSTRUCTIONS_MAX_CHARS }}</span>
          <span class="wrs-sr-only">{{ t('workspaceRuntimeSettings.charCount', { p0: draft.instructions.text.length, p1: WORKSPACE_INSTRUCTIONS_MAX_CHARS }) }}</span>
        </p>
        <p
          v-if="!draft.instructions.enabled"
          class="wrs-hint wrs-hint-muted"
        >
          {{ t('workspaceRuntimeSettings.instructionsOffHint') }}
        </p>
      </fieldset>

      <!-- 记忆 -->
      <fieldset
        class="wrs-section"
        :disabled="saving"
      >
        <legend class="wrs-section-title">
          {{ t('workspaceRuntimeSettings.memory') }}
        </legend>
        <label
          v-for="mode in memoryModes"
          :key="mode"
          class="wrs-mode"
          :for="`wrs-memory-${mode}`"
        >
          <input
            :id="`wrs-memory-${mode}`"
            v-model="draft.memory.mode"
            type="radio"
            name="wrs-memory-mode"
            :value="mode"
          >
          <span>
            <strong>{{ t(`workspaceRuntimeSettings.memoryModes.${mode}`) }}</strong>
            <small>{{ t(`workspaceRuntimeSettings.memoryModes.${mode}Desc`) }}</small>
          </span>
        </label>
        <p class="wrs-hint wrs-hint-muted">
          {{ t('workspaceRuntimeSettings.memoryKeepNote') }}
        </p>
      </fieldset>

      <!-- 知识(开关在 legend 之外;未就绪时如实显示 error 或「尚未创建」) -->
      <fieldset
        class="wrs-section"
        :disabled="saving"
      >
        <legend class="wrs-section-title">
          {{ t('workspaceRuntimeSettings.knowledge') }}
        </legend>
        <label
          class="wrs-toggle-row"
          for="wrs-knowledge-on"
        >
          <span class="wrs-toggle-text">
            <strong>{{ t('workspaceRuntimeSettings.knowledgeOn') }}</strong>
            <small>{{ t('workspaceRuntimeSettings.knowledgeOnDesc') }}</small>
          </span>
          <input
            id="wrs-knowledge-on"
            v-model="draft.knowledge.enabled"
            type="checkbox"
            role="switch"
            class="wrs-switch"
          >
        </label>
        <template v-if="draft.knowledge.enabled">
          <div
            class="wrs-modes"
            role="radiogroup"
            :aria-label="t('workspaceRuntimeSettings.knowledgeMode')"
          >
            <label
              v-for="mode in knowledgeModes"
              :key="mode"
              class="wrs-mode"
              :for="`wrs-knowledge-${mode}`"
            >
              <input
                :id="`wrs-knowledge-${mode}`"
                v-model="draft.knowledge.mode"
                type="radio"
                name="wrs-knowledge-mode"
                :value="mode"
              >
              <span>
                <strong>{{ t(`workspaceRuntimeSettings.knowledgeModes.${mode}`) }}</strong>
                <small>{{ t(`workspaceRuntimeSettings.knowledgeModes.${mode}Desc`) }}</small>
              </span>
            </label>
          </div>
        </template>
        <p class="wrs-hint">
          <span class="wrs-lib-name">{{ t('workspaceRuntimeSettings.libraryName') }}</span>
          <code class="wrs-lib">{{ libraryName }}</code>
        </p>
        <p
          class="wrs-status"
          :class="libraryStatusTone"
          role="status"
        >
          {{ libraryStatusText }}
        </p>
        <p
          v-if="ensureError"
          class="wrs-status error"
          role="alert"
        >
          {{ ensureError }}
        </p>
        <div class="wrs-lib-actions">
          <button
            type="button"
            class="wrs-create"
            :disabled="ensuring || saving"
            @click="createLibrary()"
          >
            {{ ensuring ? t('common.stateLoading') : t('workspaceRuntimeSettings.libraryCreate') }}
          </button>
          <span class="wrs-hint wrs-hint-muted">{{ t('workspaceRuntimeSettings.libraryCreateHint') }}</span>
        </div>
      </fieldset>

      <a-alert
        v-if="status === 'saveError'"
        :message="loadError"
        type="error"
        show-icon
      />
    </template>
  </a-modal>
</template>

<style scoped>
.wrs-scope { margin: 0 0 12px; font-size: 13px; line-height: 1.6; color: var(--ink-soft); }
.wrs-retry { margin-block-start: 12px; }
.wrs-section { display: grid; gap: 8px; padding: 12px; margin: 0 0 12px; background: var(--surface-sunken); border: 1px solid var(--line); border-radius: var(--radius-control); }
.wrs-section:last-of-type { margin-block-end: 0; }
.wrs-section-title { font-size: 13px; font-weight: 650; color: var(--ink); }
.wrs-hint { margin: 0; font-size: 12px; line-height: 1.55; color: var(--ink-soft); overflow-wrap: anywhere; }
.wrs-hint-muted { color: var(--ink-faint); }

.wrs-toggle-row { display: flex; gap: 10px; align-items: center; justify-content: space-between; padding: 8px 10px; cursor: pointer; background: var(--surface-card); border: 1px solid var(--line); border-radius: 9px; }
.wrs-toggle-row:has(.wrs-switch:focus-visible) { outline: 2px solid var(--focus-ring); outline-offset: 2px; }
.wrs-toggle-text { display: grid; flex: 1 1 auto; gap: 2px; min-inline-size: 0; }
.wrs-toggle-text strong { font-size: 13px; font-weight: 600; color: var(--ink); }
.wrs-toggle-text small { font-size: 12px; line-height: 1.5; color: var(--ink-soft); overflow-wrap: anywhere; }

.wrs-mode { display: flex; gap: 10px; flex-wrap: wrap; align-items: flex-start; padding: 8px 10px; cursor: pointer; background: var(--surface-card); border: 1px solid var(--line); border-radius: 9px; }
.wrs-switch {
  appearance: none;
  position: relative;
  flex: none;
  inline-size: 34px;
  block-size: 20px;
  margin: 0;
  cursor: pointer;
  background: var(--line-strong);
  border: 1px solid var(--line-strong);
  border-radius: 999px;
  transition: background 0.15s ease, border-color 0.15s ease;
}
.wrs-switch::after {
  content: '';
  position: absolute;
  inline-size: 14px;
  block-size: 14px;
  background: #fff;
  border-radius: 50%;
  box-shadow: 0 1px 2px rgba(0, 0, 0, 0.2);
  transition: translate 0.15s ease;
}
.wrs-switch:checked { background: var(--accent); border-color: var(--accent); }
.wrs-switch:checked::after { translate: 14px 0; }
.wrs-switch:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: 2px; }

.wrs-modes { display: grid; gap: 6px; }
.wrs-mode:has(input:checked) { border-color: var(--accent); background: color-mix(in srgb, var(--accent) 6%, transparent); }
.wrs-mode:has(input:focus-visible) { outline: 2px solid var(--focus-ring); outline-offset: 2px; }
.wrs-mode span { display: grid; flex: 1 1 auto; gap: 2px; min-inline-size: 0; }
.wrs-mode strong { font-size: 13px; font-weight: 600; color: var(--ink); }
.wrs-mode small { font-size: 12px; line-height: 1.5; color: var(--ink-soft); }
.wrs-mode input { flex: none; margin-block-start: 3px; accent-color: var(--accent); }

.wrs-text {
  inline-size: 100%;
  min-inline-size: 0;
  min-block-size: 80px;
  padding: 8px 10px;
  font: 400 13px/1.6 var(--font-body);
  color: var(--ink);
  background: var(--surface-card);
  border: 1px solid var(--line-strong);
  border-radius: var(--radius-control);
  resize: vertical;
}
.wrs-text:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: 2px; }
.wrs-counter { display: flex; justify-content: flex-end; margin: -2px 0 0; font-size: 12px; color: var(--ink-faint); font-variant-numeric: tabular-nums; }

.wrs-lib-name { display: block; margin-block-end: 2px; font-weight: 600; color: var(--ink); }
.wrs-lib { font: 500 12px var(--font-mono); color: var(--ink-soft); overflow-wrap: anywhere; }
.wrs-status { margin: 0; font-size: 12.5px; line-height: 1.55; color: var(--ink-soft); }
.wrs-status.ok { color: var(--tone-success-dot); }
.wrs-status.error { color: var(--tone-danger-dot); }
.wrs-lib-actions { display: flex; flex-wrap: wrap; gap: 8px 10px; align-items: center; }
.wrs-create {
  min-block-size: 30px;
  padding-inline: 12px;
  font-size: 13px;
  font-weight: 600;
  color: var(--ink);
  cursor: pointer;
  background: var(--surface-card);
  border: 1px solid var(--line-strong);
  border-radius: var(--radius-control);
}
.wrs-create:hover:not(:disabled) { background: var(--hover-tint); }
.wrs-create:disabled { cursor: not-allowed; opacity: 0.5; }
.wrs-create:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: 2px; }

.wrs-sr-only {
  position: absolute;
  inline-size: 1px;
  block-size: 1px;
  overflow: hidden;
  clip-path: inset(50%);
  white-space: nowrap;
}
</style>

<style>
/* 弹窗挂载在 body 门户下,scoped 不可达:320px 不横向溢出、矮视口内滚。 */
.wrs-wrap .ant-modal { max-inline-size: calc(100vw - 16px); }
.wrs-wrap .ant-modal-body { max-block-size: min(72vh, 620px); overflow-y: auto; }
</style>
