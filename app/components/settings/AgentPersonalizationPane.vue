<script setup lang="ts">
/**
 * 设置页 · Agent 个性化(Stream E2)。
 *
 * 左列:可管理的 Agent(聚合路由 GET /api/workshop/agent-personalization),
 * 按频道分组;右列:AgentPersonalizationEditor(单 Agent 的个性化编辑)。
 * 切换目标时若有未保存更改,先就地确认(Modal.confirm)——取消不切换、不发任何请求;
 * 保存始终是编辑器内的显式动作。
 */
import { Modal } from 'ant-design-vue'
import { apiErrorMessage } from '@/app/utils/api-error'
import { fetchManageableAgents, type ManageableAgentRow } from '@/app/composables/workshop/agent-personalization-api'
import AgentPersonalizationEditor from './AgentPersonalizationEditor.vue'

defineProps<{ activeTab: string }>()

const { t } = useI18n()

const rows = ref<ManageableAgentRow[]>([])
const loading = ref(false)
const loadError = ref('')
const selected = ref<{ channelId: string, agentId: string, name: string } | null>(null)
const editorRef = ref<InstanceType<typeof AgentPersonalizationEditor> | null>(null)

interface ChannelGroup { channelId: string, channelName: string, agents: ManageableAgentRow[] }
const groups = computed<ChannelGroup[]>(() => {
  const byChannel = new Map<string, ChannelGroup>()
  for (const row of rows.value) {
    let group = byChannel.get(row.channelId)
    if (!group) {
      group = { channelId: row.channelId, channelName: row.channelName || row.channelId, agents: [] }
      byChannel.set(row.channelId, group)
    }
    group.agents.push(row)
  }
  return [...byChannel.values()]
})

async function load(): Promise<void> {
  loading.value = true
  loadError.value = ''
  try {
    rows.value = await fetchManageableAgents()
    // 目标失效(列表刷新后不存在)时回落到第一个;仅在没有未保存更改时自动回落,
    // 有未保存更改则保留当前目标(用户显式保存或确认放弃后才离开)。
    if (selected.value && !rows.value.some(r => r.channelId === selected.value?.channelId && r.agentId === selected.value?.agentId)) {
      if (!editorRef.value?.dirty) selectFirst()
    }
    if (!selected.value) selectFirst()
  }
  catch (err) {
    loadError.value = apiErrorMessage(err)
  }
  finally {
    loading.value = false
  }
}

function selectFirst(): void {
  const first = rows.value[0]
  selected.value = first ? { channelId: first.channelId, agentId: first.agentId, name: first.name } : null
}

function isSelected(row: ManageableAgentRow): boolean {
  return selected.value?.channelId === row.channelId && selected.value?.agentId === row.agentId
}

/** 切换目标:有未保存更改先就地确认;取消时不切换、不发任何请求。 */
function selectAgent(row: ManageableAgentRow): void {
  if (isSelected(row)) return
  const apply = (): void => {
    selected.value = { channelId: row.channelId, agentId: row.agentId, name: row.name }
  }
  if (editorRef.value?.dirty) {
    Modal.confirm({
      title: t('agentPersonalization.switchDirtyTitle'),
      content: t('agentPersonalization.switchDirtyDesc', { p0: row.name }),
      okText: t('agentPersonalization.discard'),
      okType: 'danger',
      cancelText: t('common.cancel'),
      onOk: apply,
    })
    return
  }
  apply()
}

function roleLabel(row: ManageableAgentRow): string {
  return row.role === 'lead' ? t('agentPersonalization.roleLead') : t('agentPersonalization.roleWorker')
}

onMounted(() => void load())
</script>

<template>
  <section class="ap-pane">
    <h2>{{ t('agentPersonalization.tab') }}</h2>
    <p class="ap-lead">
      {{ t('agentPersonalization.lead') }}
    </p>

    <p
      v-if="loading && !rows.length"
      class="ap-state"
      role="status"
    >
      {{ t('common.stateLoading') }}
    </p>
    <template v-else-if="loadError && !rows.length">
      <p
        class="ap-state ap-state-error"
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
    <p
      v-else-if="!rows.length"
      class="ap-state"
      role="status"
    >
      {{ t('agentPersonalization.empty') }}
    </p>

    <div
      v-else
      class="ap-layout"
    >
      <nav
        class="ap-list"
        :aria-label="t('agentPersonalization.listLabel')"
      >
        <div
          v-for="group in groups"
          :key="group.channelId"
          class="ap-group"
        >
          <p class="ap-group-label">
            {{ group.channelName }}
          </p>
          <button
            v-for="agent in group.agents"
            :key="`${group.channelId}/${agent.agentId}`"
            type="button"
            class="ap-item"
            :class="{ active: isSelected(agent) }"
            :aria-current="isSelected(agent) ? 'true' : undefined"
            @click="selectAgent(agent)"
          >
            <span class="ap-item-name">{{ agent.name }}</span>
            <span class="ap-item-role">{{ roleLabel(agent) }}</span>
          </button>
        </div>
      </nav>

      <div
        v-if="selected"
        class="ap-detail"
      >
        <p class="ap-detail-head">
          <span class="ap-detail-name">{{ selected.name }}</span>
          <span class="ap-hint">{{ t('agentPersonalization.detailHint') }}</span>
        </p>
        <AgentPersonalizationEditor
          ref="editorRef"
          :key="`${selected.channelId}/${selected.agentId}`"
          :channel-id="selected.channelId"
          :agent-id="selected.agentId"
        />
      </div>
    </div>
  </section>
</template>

<style scoped>
.ap-pane { display: grid; gap: 10px; max-inline-size: 960px; padding: 18px 20px 28px; }
.ap-pane h2 { margin: 0; font-size: 17px; font-weight: 650; color: var(--ink); }
.ap-lead, .ap-state { margin: 0; font-size: 13px; line-height: 1.6; color: var(--ink-soft); }
.ap-state-error { color: var(--tone-danger-dot); }
.ap-retry {
  justify-self: start;
  min-block-size: 30px;
  padding-inline: 12px;
  font-size: 13px;
  color: var(--ink);
  cursor: pointer;
  background: var(--surface-card);
  border: 1px solid var(--line-strong);
  border-radius: var(--radius-control);
}
.ap-retry:hover { background: var(--hover-tint); }
.ap-retry:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: 2px; }

.ap-layout {
  display: grid;
  grid-template-columns: minmax(180px, 240px) minmax(0, 1fr);
  gap: 16px;
  align-items: start;
  margin-block-start: 6px;
}
.ap-list { display: grid; gap: 12px; min-inline-size: 0; }
.ap-group { display: grid; gap: 4px; }
.ap-group-label { margin: 0 0 2px; padding-inline: 8px; font-size: 12px; font-weight: 600; color: var(--ink-soft); }
.ap-item {
  display: flex;
  flex-wrap: wrap;
  gap: 2px 8px;
  align-items: baseline;
  min-block-size: 38px;
  padding: 7px 9px;
  font: 500 13px/1.4 var(--font-body);
  color: var(--ink-soft);
  text-align: start;
  cursor: pointer;
  background: transparent;
  border: 1px solid transparent;
  border-radius: var(--radius-control);
}
.ap-item:hover { color: var(--ink); background: var(--hover-tint); }
.ap-item.active { color: var(--ink); font-weight: 650; background: var(--surface-card); border-color: var(--line-strong); }
.ap-item:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: 2px; }
.ap-item-name { min-inline-size: 0; overflow-wrap: anywhere; }
.ap-item-role { font-size: 11.5px; color: var(--ink-faint); }

.ap-detail { display: grid; gap: 10px; min-inline-size: 0; }
.ap-detail-head { display: flex; flex-wrap: wrap; gap: 4px 10px; align-items: baseline; margin: 0; }
.ap-detail-name { font-size: 14px; font-weight: 650; color: var(--ink); }
.ap-hint { margin: 0; font-size: 12px; line-height: 1.55; color: var(--ink-faint); }

@media (max-width: 719px) {
  .ap-pane { padding: 12px 12px 24px; }
  .ap-layout { grid-template-columns: minmax(0, 1fr); }
  .ap-list { grid-auto-flow: column; grid-auto-columns: max-content; overflow-x: auto; padding-block-end: 4px; }
}
</style>
