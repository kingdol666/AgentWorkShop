<script setup lang="ts">
/**
 * 成员实例抽屉 —— 单个会话成员（AgentRuntime 实例）的元数据与热重载入口。
 *
 * 设计要点（2026-11-29 用户需求）：
 *  - 「运行实例」不再以整张表占据会话页正文，而是收进成员对象：点击成员 chip 打开本抽屉；
 *  - 抽屉里展示该 runtime 的有效元数据（harness/模型/prefab/revision/自定义状态），
 *    并提供「编辑运行配置」——复用 SessionRuntimeEditModal（CAS + next_turn 热切换）；
 *  - 「重建运行实例」= 请求下一回合重建（刷新装配期提示/工具面），与系统真实作业逻辑一致：
 *    当前执行中的回合不打断，保存/重建都在下一条消息回合生效；
 *  - 成员事件流仍可通过「打开成员流」进入原 Agent 抽屉（不重复实现 transcript）。
 */
import { computed, ref, watch } from 'vue'
import { message } from 'ant-design-vue'
import { useWorkshopApi, type SessionRuntimeDto } from '~/composables/workshop/useWorkshopApi'
import { apiErrorCode, apiErrorMessage } from '@/app/utils/api-error'

export interface SessionMemberTarget {
  agentId: string
  name: string
  role: string
  baseAgentId?: string
  baseName?: string
  enabled?: number
  state?: string
  queuedCount?: number
  completedCount?: number
}

const props = defineProps<{
  channelId: string
  sessionId: string | null
  member: SessionMemberTarget | null
}>()
const open = defineModel<boolean>('open', { default: false })
const emit = defineEmits<{
  (e: 'openAgent', id: string): void
  (e: 'changed'): void
}>()

const { t } = useI18n()
const api = useWorkshopApi()

const runtime = ref<SessionRuntimeDto | null>(null)
const loading = ref(false)
const error = ref('')
const editorOpen = ref(false)
const rebuilding = ref(false)
let loadSeq = 0

const stateLabel = computed(() => {
  const state = props.member?.state ?? ''
  if (state === 'busy') return t('sessionManage.stateBusy')
  if (state === 'stopped') return t('sessionManage.stateStopped')
  if (state === 'idle') return t('sessionManage.stateIdle')
  return '—'
})
const stateTone = computed(() => props.member?.state === 'busy' ? 'is-busy' : props.member?.state === 'stopped' ? 'is-stopped' : 'is-idle')

const modelLabel = computed(() => {
  const effective = runtime.value?.effective
  if (!effective?.model && !effective?.provider) return '—'
  return `${effective.provider ? `${effective.provider}/` : ''}${effective.model ?? '—'}${effective.effort ? ` · ${effective.effort}` : ''}`
})
const prefabLabel = computed(() => {
  const prefab = runtime.value?.effective.prefab
  if (!prefab) return t('sessionManage.runtime.prefabInherited')
  return `${prefab.name ?? prefab.prefabId} · r${prefab.revision}`
})
const editable = computed(() => !!runtime.value && runtime.value.manageable && runtime.value.active)
const teamEditable = computed(() => !!runtime.value && runtime.value.teamManageable && runtime.value.active && runtime.value.enabled === 1)
const runtimePrompt = computed(() => runtime.value?.effective.runtimePrompt?.trim() ?? '')

async function load(): Promise<void> {
  const sid = props.sessionId
  const agentId = props.member?.agentId
  if (!sid || !agentId) {
    runtime.value = null
    error.value = ''
    return
  }
  const seq = ++loadSeq
  loading.value = true
  error.value = ''
  try {
    const res = await api.getSessionRuntime(props.channelId, sid, agentId)
    if (seq !== loadSeq || props.sessionId !== sid || props.member?.agentId !== agentId) return
    runtime.value = res.data?.runtime ?? null
  }
  catch (err) {
    if (seq !== loadSeq || props.sessionId !== sid || props.member?.agentId !== agentId) return
    runtime.value = null
    // 项目会话/只读成员也会返回 403：如实展示，不伪装成"加载失败可重试"
    error.value = apiErrorCode(err) === 'FORBIDDEN' ? t('sessionManage.memberDrawer.forbidden') : apiErrorMessage(err)
  }
  finally {
    if (seq === loadSeq) loading.value = false
  }
}

watch(
  () => [props.channelId, props.sessionId, props.member?.agentId, open.value] as const,
  () => {
    if (!open.value) return
    void load()
  },
  { immediate: true },
)

function onSaved(next: SessionRuntimeDto): void {
  runtime.value = next
  emit('changed')
}

const removing = ref(false)
async function removeClone(): Promise<void> {
  const sid = props.sessionId
  const member = props.member
  if (!sid || !member || removing.value) return
  removing.value = true
  try {
    await api.removeSessionAgent(props.channelId, sid, member.agentId)
    message.success('已从会话移除该 Agent')
    open.value = false
    emit('changed')
  }
  catch (err) {
    message.error(apiErrorMessage(err))
  }
  finally {
    removing.value = false
  }
}

async function rebuild(): Promise<void> {
  const sid = props.sessionId
  const agentId = props.member?.agentId
  if (!sid || !agentId || rebuilding.value) return
  rebuilding.value = true
  try {
    const res = await api.rebuildSessionRuntime(props.channelId, sid, agentId)
    message.success(res.data?.queued ? t('sessionManage.runtime.rebuildQueued') : t('sessionManage.runtime.rebuildAlreadyFresh'))
    await load()
    emit('changed')
  }
  catch (err) {
    message.error(apiErrorMessage(err))
  }
  finally {
    rebuilding.value = false
  }
}
</script>

<template>
  <a-drawer
    v-model:open="open"
    placement="right"
    :width="440"
    :title="member ? `${member.name}（${member.role}）` : t('sessionManage.memberDrawer.title')"
    class="aw-member-drawer"
  >
    <template v-if="member">
      <!-- 身份与运行态 -->
      <section class="md-card">
        <div class="md-identity">
          <span
            class="md-dot"
            :class="stateTone"
          />
          <b class="md-name">{{ member.name }}</b>
          <span class="md-role">{{ member.role }}</span>
          <span class="md-state">{{ stateLabel }}</span>
        </div>
        <div class="md-kv">
          <span class="md-k">{{ t('sessionManage.memberDrawer.agentId') }}</span>
          <code class="md-v">{{ member.agentId }}</code>
        </div>
        <div
          v-if="member.baseAgentId"
          class="md-kv"
        >
          <span class="md-k">{{ t('sessionManage.memberDrawer.baseAgent') }}</span>
          <span class="md-v">{{ member.baseName || member.baseAgentId }}</span>
        </div>
        <div class="md-kv">
          <span class="md-k">{{ t('sessionManage.memberDrawer.queue') }}</span>
          <span class="md-v">
            <template v-if="member.enabled === 0">{{ t('sessionManage.disabled') }}</template>
            <template v-else>{{ t('sessionManage.queuedN', { p0: member.queuedCount ?? 0 }) }} · {{ t('sessionManage.completedN', { p0: member.completedCount ?? 0 }) }}</template>
          </span>
        </div>
      </section>

      <!-- 运行实例（AgentRuntime）元数据 -->
      <section class="md-card md-runtime">
        <header class="md-head">
          <div>
            <h4>{{ t('sessionManage.runtime.title') }}</h4>
            <p>{{ t('sessionManage.runtime.hint') }}</p>
          </div>
          <button
            type="button"
            class="md-refresh"
            :disabled="loading"
            @click="load"
          >
            {{ t('sessionManage.runtime.refresh') }}
          </button>
        </header>

        <div
          v-if="loading"
          class="md-hint"
          role="status"
        >
          <a-spin size="small" />
          <span>{{ t('sessionManage.runtime.loading') }}</span>
        </div>
        <a-alert
          v-else-if="error"
          type="error"
          show-icon
          :message="error"
        >
          <template #action>
            <a-button
              size="small"
              @click="load"
            >
              {{ t('sessionManage.runtime.retry') }}
            </a-button>
          </template>
        </a-alert>
        <div
          v-else-if="!runtime"
          class="md-hint"
        >
          {{ t('sessionManage.runtime.empty') }}
        </div>
        <template v-else>
          <div class="md-kv">
            <span class="md-k">{{ t('sessionManage.runtime.objectId') }}</span>
            <a-typography-text
              class="md-v md-mono"
              copyable
            >
              {{ runtime.runtimeObjectId }}
            </a-typography-text>
          </div>
          <div class="md-kv">
            <span class="md-k">{{ t('sessionManage.runtime.harness') }}</span>
            <span class="md-v md-mono">
              {{ runtime.harness }}
              <a-tag
                v-if="runtime.harness !== runtime.baseHarness"
                color="gold"
                class="md-tag"
                :title="`${t('sessionManage.runtime.baseHarness')}: ${runtime.baseHarness}`"
              >
                {{ t('sessionManage.runtime.harnessOverridden') }}
              </a-tag>
            </span>
          </div>
          <div class="md-kv">
            <span class="md-k">{{ t('sessionManage.runtime.model') }}</span>
            <span class="md-v md-mono">{{ modelLabel }}</span>
          </div>
          <div class="md-kv">
            <span class="md-k">{{ t('sessionManage.runtime.prefab') }}</span>
            <span class="md-v">{{ prefabLabel }}</span>
          </div>
          <div class="md-kv">
            <span class="md-k">{{ t('sessionManage.runtime.revision') }}</span>
            <span class="md-v">
              <span class="md-mono">{{ runtime.revision }}</span>
              <a-tag
                :color="runtime.customized ? 'gold' : 'default'"
                class="md-tag"
              >
                {{ runtime.customized ? t('sessionManage.runtime.customized') : t('sessionManage.runtime.inherited') }}
              </a-tag>
            </span>
          </div>
          <div class="md-kv">
            <span class="md-k">{{ t('sessionManage.runtime.state') }}</span>
            <span class="md-v">
              <a-tag :color="runtime.active ? (runtime.enabled === 1 ? 'green' : 'red') : 'default'">
                {{ runtime.active ? (runtime.enabled === 1 ? t('sessionManage.runtime.active') : t('sessionManage.runtime.disabled')) : t('sessionManage.runtime.closed') }}
              </a-tag>
            </span>
          </div>
          <div
            v-if="runtime.updatedAt"
            class="md-kv"
          >
            <span class="md-k">{{ t('sessionManage.memberDrawer.updated') }}</span>
            <span class="md-v md-mono">{{ runtime.updatedAt }}<template v-if="runtime.updatedBy"> · {{ runtime.updatedBy }}</template></span>
          </div>

          <a-alert
            v-for="warning in runtime.warnings"
            :key="warning.code"
            class="md-warning"
            type="warning"
            show-icon
            :message="warning.message"
          />

          <details
            v-if="runtimePrompt"
            class="md-prompt"
          >
            <summary>{{ t('sessionManage.runtime.prompt') }}</summary>
            <pre>{{ runtimePrompt }}</pre>
          </details>

          <div class="md-actions">
            <a-button
              type="primary"
              size="small"
              :disabled="!editable"
              data-testid="session-member-runtime-edit"
              @click="editorOpen = true"
            >
              <span
                class="i-tabler-pencil"
                aria-hidden="true"
              />
              <span>{{ t('sessionManage.runtime.edit') }}</span>
            </a-button>
            <ConfirmPopover
              :title="t('sessionManage.runtime.rebuildTitle')"
              :description="t('sessionManage.runtime.rebuildDesc')"
              :ok-text="t('sessionManage.runtime.rebuild')"
              @confirm="rebuild"
            >
              <a-button
                size="small"
                :loading="rebuilding"
                :disabled="!teamEditable"
                data-testid="session-member-runtime-rebuild"
              >
                {{ t('sessionManage.runtime.rebuild') }}
              </a-button>
            </ConfirmPopover>
            <ConfirmPopover
              v-if="member.role !== 'lead'"
              title="从会话移除 Agent"
              description="将停止该 clone 的独立 runtime 并移除其会话绑定；有未终态任务时会拒绝。"
              ok-text="移除"
              @confirm="removeClone"
            >
              <a-button
                size="small"
                danger
                :loading="removing"
                :disabled="!teamEditable"
              >
                移除
              </a-button>
            </ConfirmPopover>
            <span class="md-spacer" />
            <a-button
              type="link"
              size="small"
              data-testid="session-member-open-stream"
              @click="emit('openAgent', member.agentId)"
            >
              {{ t('sessionManage.memberDrawer.openStream') }}
            </a-button>
          </div>
          <p
            v-if="editable"
            class="md-note"
          >
            {{ t('sessionManage.runtime.nextTurnHint') }}
          </p>
          <p
            v-else
            class="md-note"
          >
            {{ t('sessionManage.memberDrawer.readonlyHint') }}
          </p>

          <workshop-session-runtime-edit-modal
            v-if="sessionId"
            v-model:open="editorOpen"
            :channel-id="channelId"
            :session-id="sessionId"
            :runtime="runtime"
            @saved="onSaved"
          />
        </template>
      </section>
    </template>
  </a-drawer>
</template>

<style scoped>
.md-card {
  margin-bottom: 14px;
  padding: 12px 14px;
  border: 1px solid var(--chat-line, var(--line, #e5e7eb));
  border-radius: var(--radius-control, 8px);
  background: var(--chat-surface, var(--surface-card, #fff));
}
.md-identity {
  display: flex;
  gap: 8px;
  align-items: center;
  min-width: 0;
  margin-bottom: 8px;
}
.md-dot {
  flex: 0 0 auto;
  width: 8px;
  height: 8px;
  border-radius: 50%;
  background: var(--ink-faint, #9ca3af);
}
.md-dot.is-busy { background: var(--tone-success-dot, #22c55e); }
.md-dot.is-stopped { background: var(--tone-danger-dot, #ef4444); }
.md-dot.is-idle { background: var(--tone-info-dot, #3b82f6); }
.md-name {
  overflow: hidden;
  font-size: 13.5px;
  color: var(--chat-ink, var(--ink, #111827));
  text-overflow: ellipsis;
  white-space: nowrap;
}
.md-role,
.md-state {
  flex: 0 0 auto;
  padding: 0 7px;
  font-size: 11px;
  line-height: 17px;
  color: var(--chat-ink-soft, var(--ink-soft, #6b7280));
  background: color-mix(in srgb, var(--chat-ink, #111827) 6%, transparent);
  border-radius: var(--radius-pill, 999px);
}
.md-kv {
  display: flex;
  gap: 10px;
  align-items: baseline;
  padding: 4px 0;
  font-size: 12px;
}
.md-k {
  flex: 0 0 92px;
  color: var(--chat-ink-faint, var(--ink-faint, #9ca3af));
}
.md-v {
  flex: 1 1 auto;
  min-width: 0;
  overflow-wrap: anywhere;
  color: var(--chat-ink, var(--ink, #111827));
}
.md-mono {
  font-family: var(--font-mono, ui-monospace, monospace);
}
.md-tag {
  margin-left: 6px;
}
.md-head {
  display: flex;
  gap: 10px;
  align-items: flex-start;
  justify-content: space-between;
}
.md-head h4 {
  margin: 0;
  font-size: 13px;
  font-weight: 600;
  color: var(--chat-ink, var(--ink, #111827));
}
.md-head p {
  margin: 3px 0 0;
  font-size: 11.5px;
  color: var(--chat-ink-faint, var(--ink-faint, #9ca3af));
}
.md-refresh {
  flex: 0 0 auto;
  padding: 3px 10px;
  font-size: 11.5px;
  color: var(--chat-ink-soft, var(--ink-soft, #6b7280));
  cursor: pointer;
  background: transparent;
  border: 1px solid var(--chat-line, var(--line, #e5e7eb));
  border-radius: var(--radius-control, 8px);
}
.md-refresh:hover:not(:disabled) {
  background: var(--hover-tint, rgba(0, 0, 0, 0.04));
}
.md-hint {
  display: flex;
  gap: 8px;
  align-items: center;
  padding: 14px 2px;
  font-size: 12.5px;
  color: var(--chat-ink-soft, var(--ink-soft, #6b7280));
}
.md-warning {
  margin-top: 8px;
}
.md-prompt {
  margin-top: 8px;
  font-size: 11.5px;
}
.md-prompt summary {
  color: var(--chat-ink-faint, var(--ink-faint, #9ca3af));
  cursor: pointer;
  user-select: none;
}
.md-prompt pre {
  max-height: 220px;
  margin: 6px 0 0;
  padding: 8px 10px;
  overflow: auto;
  font-family: var(--font-mono, ui-monospace, monospace);
  font-size: 11px;
  line-height: 1.6;
  color: var(--chat-ink-soft, var(--ink-soft, #6b7280));
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  background: var(--chat-canvas, #fafafa);
  border: 1px solid var(--chat-line, var(--line, #e5e7eb));
  border-radius: 8px;
}
.md-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  align-items: center;
  margin-top: 12px;
}
.md-spacer {
  flex: 1 1 auto;
}
.md-note {
  margin: 8px 0 0;
  font-size: 11px;
  line-height: 1.6;
  color: var(--chat-ink-faint, var(--ink-faint, #9ca3af));
}
</style>
