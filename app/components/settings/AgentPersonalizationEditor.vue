<script setup lang="ts">
/**
 * Agent 个性化编辑器(Stream E2,可复用)。
 *
 * 同一份编辑面在两处使用:设置页 AgentPersonalizationPane(右侧编辑区)与
 * 频道成员编辑弹窗的「个性化」分节(EditMemberModal)。自身负责按
 * channelId+agentId 拉取(GET personalization)与显式保存(PATCH 全量对象),
 * 通过 defineExpose({ dirty, save, reload }) 交给宿主:
 *  - dirty:宿主在切换目标/关闭弹窗前用它决定是否就地确认(取消不发任何请求);
 *  - save():宿主可在自己的保存流里调用,或让用户点编辑器内的保存按钮。
 * 文案与控件沿用设置页的安静风格:fieldset/legend 单选组、原生 role="switch"
 * 开关(均有可见标签)、13px 字号,无微缩等宽标签。
 */
import { message } from 'ant-design-vue'
import { apiErrorMessage } from '@/app/utils/api-error'
import {
  fetchAgentPersonalization,
  patchAgentPersonalization,
  type AgentToolInfo,
} from '@/app/composables/workshop/agent-personalization-api'
import {
  AGENT_CUSTOM_INSTRUCTIONS_MAX_CHARS,
  DEFAULT_AGENT_PERSONALIZATION,
  type AgentPersonalization,
} from '#shared/agent-personalization'

const props = defineProps<{
  channelId: string
  agentId: string
}>()

const emit = defineEmits<{
  (e: 'saved'): void
}>()

const { t } = useI18n()

const loading = ref(false)
const loadError = ref('')
const saving = ref(false)
const tools = ref<AgentToolInfo[]>([])
const loaded = ref(false)

// 草稿 = 服务端已持久化值的本地副本;baseline 是持久化快照,两者逐字段比较得 dirty。
const draft = reactive<AgentPersonalization>({
  customInstructions: { enabled: false, text: '' },
  memory: DEFAULT_AGENT_PERSONALIZATION.memory,
  knowledge: DEFAULT_AGENT_PERSONALIZATION.knowledge,
  disabledTools: [],
})
const baseline = ref(JSON.stringify(snapshotOf(DEFAULT_AGENT_PERSONALIZATION)))
const dirty = computed(() => loaded.value && JSON.stringify(snapshotOf(draft)) !== baseline.value)

function snapshotOf(value: AgentPersonalization) {
  return {
    customInstructions: { enabled: value.customInstructions.enabled === true, text: value.customInstructions.text },
    memory: value.memory !== false,
    knowledge: value.knowledge !== false,
    disabledTools: [...new Set(value.disabledTools)].sort(),
  }
}

function applyPersonalization(next: AgentPersonalization): void {
  const snapshot = snapshotOf(next)
  draft.customInstructions.enabled = snapshot.customInstructions.enabled
  draft.customInstructions.text = snapshot.customInstructions.text
  draft.memory = snapshot.memory
  draft.knowledge = snapshot.knowledge
  draft.disabledTools = snapshot.disabledTools
  baseline.value = JSON.stringify(snapshot)
  loaded.value = true
}

let generation = 0
async function load(): Promise<void> {
  if (!props.channelId || !props.agentId) return
  const current = ++generation
  loading.value = true
  loadError.value = ''
  try {
    const payload = await fetchAgentPersonalization(props.channelId, props.agentId)
    if (current !== generation) return
    applyPersonalization(payload.personalization)
    tools.value = payload.availableTools
  }
  catch (err) {
    if (current === generation) loadError.value = apiErrorMessage(err)
  }
  finally {
    if (current === generation) loading.value = false
  }
}

watch(() => [props.channelId, props.agentId] as const, () => void load(), { immediate: true })

/** 显式保存(PATCH 全量对象);成功后以服务端返回值收敛基线,失败如实转述。 */
async function save(): Promise<boolean> {
  if (!dirty.value || saving.value || loading.value) return false
  saving.value = true
  try {
    const payload = await patchAgentPersonalization(props.channelId, props.agentId, snapshotOf(draft))
    applyPersonalization(payload.personalization)
    tools.value = payload.availableTools
    message.success(t('agentPersonalization.saved'))
    emit('saved')
    return true
  }
  catch (err) {
    message.error(apiErrorMessage(err))
    return false
  }
  finally {
    saving.value = false
  }
}

defineExpose({ dirty, save, reload: load })

function isToolOff(tool: AgentToolInfo): boolean {
  return draft.disabledTools.includes(tool.name)
}

function toggleTool(tool: AgentToolInfo, event: Event): void {
  if (tool.protected) {
    event.preventDefault()
    return
  }
  const checked = (event.target as HTMLInputElement).checked
  const set = new Set(draft.disabledTools)
  if (checked) set.delete(tool.name)
  else set.add(tool.name)
  draft.disabledTools = [...set].sort()
}
</script>

<template>
  <div class="ap-editor">
    <p
      v-if="loading && !loaded"
      class="ap-status"
      role="status"
    >
      {{ t('common.stateLoading') }}
    </p>
    <template v-else-if="loadError && !loaded">
      <p
        class="ap-status ap-error"
        role="alert"
      >
        {{ loadError }}
      </p>
      <button
        type="button"
        class="ap-retry"
        @click="load()"
      >
        {{ t('common.stateRetry') }}
      </button>
    </template>
    <template v-else>
      <!-- 自定义指令:开关关闭时保留文本但不再应用;从下一轮对话生效。
           开关放在 legend 之外(legend 后代不受 fieldset[disabled] 约束,保存中必须一并禁用)。 -->
      <fieldset
        class="ap-section"
        :disabled="saving"
      >
        <legend class="ap-section-title">
          {{ t('agentPersonalization.instructions') }}
        </legend>
        <label
          class="ap-toggle-row"
          for="ap-instructions-on"
        >
          <span class="ap-toggle-text">
            <strong>{{ t('agentPersonalization.instructionsOn') }}</strong>
            <small>{{ t('agentPersonalization.instructionsDesc') }}</small>
          </span>
          <input
            id="ap-instructions-on"
            v-model="draft.customInstructions.enabled"
            type="checkbox"
            role="switch"
            class="ap-switch"
          >
        </label>
        <label
          class="ap-sr-only"
          for="ap-instructions-text"
        >{{ t('agentPersonalization.instructions') }}</label>
        <textarea
          id="ap-instructions-text"
          v-model="draft.customInstructions.text"
          class="ap-text"
          rows="6"
          :maxlength="AGENT_CUSTOM_INSTRUCTIONS_MAX_CHARS"
          :placeholder="t('agentPersonalization.instructionsPlaceholder')"
        />
        <p class="ap-counter">
          <span aria-hidden="true">{{ draft.customInstructions.text.length }}/{{ AGENT_CUSTOM_INSTRUCTIONS_MAX_CHARS }}</span>
          <span class="ap-sr-only">{{ t('agentPersonalization.charCount', { p0: draft.customInstructions.text.length, p1: AGENT_CUSTOM_INSTRUCTIONS_MAX_CHARS }) }}</span>
        </p>
        <p
          v-if="!draft.customInstructions.enabled"
          class="ap-hint ap-hint-muted"
        >
          {{ t('agentPersonalization.instructionsOffHint') }}
        </p>
      </fieldset>

      <!-- 记忆 / 知识库:两个独立开关,均为服务端强制执行的能力闸 -->
      <fieldset
        class="ap-section"
        :disabled="saving"
      >
        <legend class="ap-section-title">
          {{ t('agentPersonalization.capabilitiesCore') }}
        </legend>
        <div class="ap-toggle-row">
          <label
            class="ap-toggle-text"
            for="ap-memory"
          >
            <strong>{{ t('agentPersonalization.memory') }}</strong>
            <small>{{ t('agentPersonalization.memoryDesc') }}</small>
          </label>
          <input
            id="ap-memory"
            v-model="draft.memory"
            type="checkbox"
            role="switch"
            class="ap-switch"
            :aria-label="t('agentPersonalization.memoryOn')"
          >
        </div>
        <div class="ap-toggle-row">
          <label
            class="ap-toggle-text"
            for="ap-knowledge"
          >
            <strong>{{ t('agentPersonalization.knowledge') }}</strong>
            <small>{{ t('agentPersonalization.knowledgeDesc') }}</small>
          </label>
          <input
            id="ap-knowledge"
            v-model="draft.knowledge"
            type="checkbox"
            role="switch"
            class="ap-switch"
            :aria-label="t('agentPersonalization.knowledgeOn')"
          >
        </div>
      </fieldset>

      <!-- 能力开关:按服务端 availableTools 渲染;protected 工具锁死(保持任务闭环) -->
      <fieldset
        class="ap-section"
        :disabled="saving"
      >
        <legend class="ap-section-title">
          {{ t('agentPersonalization.capabilities') }}
        </legend>
        <p class="ap-hint">
          {{ t('agentPersonalization.capabilitiesDesc') }}
        </p>
        <p
          v-if="!tools.length"
          class="ap-hint ap-hint-muted"
        >
          {{ t('agentPersonalization.capabilitiesEmpty') }}
        </p>
        <div
          v-for="tool in tools"
          :key="tool.name"
          class="ap-toggle-row"
        >
          <label
            class="ap-toggle-text"
            :for="`ap-tool-${tool.name}`"
          >
            <strong>{{ tool.label || tool.name }}</strong>
            <small>
              {{ tool.protected ? t('agentPersonalization.toolLocked') : (isToolOff(tool) ? t('agentPersonalization.toolOff') : tool.name) }}
            </small>
          </label>
          <a-tooltip :title="tool.protected ? t('agentPersonalization.toolLocked') : ''">
            <input
              :id="`ap-tool-${tool.name}`"
              type="checkbox"
              role="switch"
              class="ap-switch"
              :checked="!isToolOff(tool)"
              :disabled="tool.protected"
              :title="tool.protected ? t('agentPersonalization.toolLocked') : tool.label || tool.name"
              @change="toggleTool(tool, $event)"
            >
          </a-tooltip>
        </div>
      </fieldset>

      <div class="ap-actions">
        <button
          type="button"
          class="ap-save"
          :disabled="!dirty || saving || loading"
          @click="save()"
        >
          {{ saving ? t('common.stateLoading') : t('common.save') }}
        </button>
        <span
          v-if="dirty"
          class="ap-dirty"
          role="status"
        >
          {{ t('agentPersonalization.unsavedHint') }}
        </span>
        <span
          v-else-if="loaded"
          class="ap-hint ap-hint-muted ap-actions-note"
        >
          {{ t('agentPersonalization.nextTurnNote') }}
        </span>
      </div>
    </template>
  </div>
</template>

<style scoped>
.ap-editor { display: grid; gap: 14px; min-inline-size: 0; }
.ap-status { margin: 0; font-size: 13px; line-height: 1.6; color: var(--ink-soft); }
.ap-error { color: var(--tone-danger-dot); }
.ap-retry {
  justify-self: start;
  min-height: 30px;
  padding-inline: 12px;
  font-size: 13px;
  color: var(--ink);
  cursor: pointer;
  background: var(--surface-card);
  border: 1px solid var(--line-strong);
  border-radius: var(--radius-control);
}
.ap-retry:hover { background: var(--hover-tint); }

.ap-section { display: grid; gap: 8px; padding: 12px; margin: 0; background: var(--surface-sunken); border: 1px solid var(--line); border-radius: var(--radius-control); }
.ap-section-title { font-size: 13px; font-weight: 650; color: var(--ink); }
.ap-hint { margin: 0; font-size: 12px; line-height: 1.55; color: var(--ink-soft); }
.ap-hint-muted { color: var(--ink-faint); }

.ap-toggle-row { display: flex; gap: 10px; align-items: center; justify-content: space-between; padding: 8px 10px; background: var(--surface-card); border: 1px solid var(--line); border-radius: 9px; cursor: pointer; }
.ap-toggle-row:has(.ap-switch:focus-visible) { outline: 2px solid var(--focus-ring); outline-offset: 2px; }
.ap-toggle-text { display: grid; flex: 1 1 auto; gap: 2px; min-inline-size: 0; cursor: pointer; }
.ap-toggle-text strong { font-size: 13px; font-weight: 600; color: var(--ink); }
.ap-toggle-text small { font-size: 12px; line-height: 1.5; color: var(--ink-soft); overflow-wrap: anywhere; }

/* 原生开关:role="switch" 的 checkbox,30px 触达高度、键盘焦点环 */
.ap-switch {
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
.ap-switch::after {
  content: '';
  position: absolute;
  inline-size: 14px;
  block-size: 14px;
  background: #fff;
  border-radius: 50%;
  box-shadow: 0 1px 2px rgba(0, 0, 0, 0.2);
  transition: translate 0.15s ease;
}
.ap-switch:checked { background: var(--accent); border-color: var(--accent); }
.ap-switch:checked::after { translate: 14px 0; }
.ap-switch:disabled { cursor: not-allowed; opacity: 0.45; }
.ap-switch:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: 2px; }

.ap-text {
  inline-size: 100%;
  min-inline-size: 0;
  min-block-size: 96px;
  padding: 8px 10px;
  font: 400 13px/1.6 var(--font-body);
  color: var(--ink);
  background: var(--surface-card);
  border: 1px solid var(--line-strong);
  border-radius: var(--radius-control);
  resize: vertical;
}
.ap-text:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: 2px; }
.ap-counter { display: flex; justify-content: flex-end; margin: -2px 0 0; font-size: 12px; color: var(--ink-faint); font-variant-numeric: tabular-nums; }

.ap-actions { display: flex; flex-wrap: wrap; gap: 10px; align-items: center; }
.ap-actions-note { flex: 1 1 100%; }
.ap-save {
  min-block-size: 30px;
  padding-inline: 16px;
  font-size: 13px;
  font-weight: 600;
  color: #fff;
  cursor: pointer;
  background: var(--accent);
  border: 1px solid var(--accent);
  border-radius: var(--radius-control);
}
.ap-save:hover:not(:disabled) { filter: brightness(1.05); }
.ap-save:disabled { cursor: not-allowed; opacity: 0.5; }
.ap-save:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: 2px; }
.ap-dirty { font-size: 12px; font-weight: 550; color: var(--tone-warning-dot, #d4a017); }

.ap-sr-only {
  position: absolute;
  inline-size: 1px;
  block-size: 1px;
  overflow: hidden;
  clip-path: inset(50%);
  white-space: nowrap;
}

@media (max-width: 479px) {
  .ap-section { padding: 10px; }
  .ap-toggle-row { align-items: flex-start; }
}
</style>
