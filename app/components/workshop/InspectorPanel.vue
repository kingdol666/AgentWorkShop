<script setup lang="ts">
/**
 * 右侧 Inspector:成员/任务/记忆 三 Tab。
 * 成员:实时状态 + 队列;点击 → 打开 Agent 抽屉(独立流/队列/记忆)。
 * 任务:根任务列表;点击 → 打开 Task 抽屉(状态时间线/交付物/取消)。
 */
import { useEntitiesStore } from '@/app/stores/workshop/entities'

const { t } = useI18n()

const props = defineProps<{
  channelId: string
  /** 平台会话作用域（null = 未选择；成员/任务不展示频道混合数据） */
  sessionId?: string | null
}>()
const emit = defineEmits<{
  (e: 'openAgent' | 'openTask', id: string): void
}>()
const entities = useEntitiesStore()

const tab = ref<'members' | 'tasks' | 'memory' | 'stats'>('members')

const agents = computed(() => props.sessionId
  ? entities.sessionAgents(props.channelId, props.sessionId)
  : [])
const tasks = computed(() => props.sessionId
  ? entities.sessionTasks(props.channelId, props.sessionId)
  : [])
const rootTasks = computed(() => tasks.value.filter(t => !t.parentId))
/** 实体基线(WS 快照)是否已到达:未到时列表为空 ≠ 真的没有,展示同步提示 */
const synced = computed(() => entities.channels[props.channelId] !== undefined)

// 成员能力画像(koda 运营信号):按任务历史算成功率/均耗时
const capability = computed(() => {
  const map = new Map<string, { total: number, completed: number, failed: number, durationSum: number }>()
  for (const t of tasks.value) {
    if (t.state !== 'COMPLETED' && t.state !== 'FAILED') continue
    const agg = map.get(t.assigneeId) ?? { total: 0, completed: 0, failed: 0, durationSum: 0 }
    agg.total += 1
    if (t.state === 'COMPLETED') {
      agg.completed += 1
      if (t.updatedAt && t.createdAt) {
        agg.durationSum += Math.max(0, new Date(t.updatedAt).getTime() - new Date(t.createdAt).getTime())
      }
    }
    else {
      agg.failed += 1
    }
    map.set(t.assigneeId, agg)
  }
  return map
})
const capLine = (agentId: string): string => {
  const agg = capability.value.get(agentId)
  if (!agg || agg.total === 0) return t('inspectorPanel.k1el1plr007')
  const rate = Math.round((agg.completed / agg.total) * 100)
  const avg = agg.completed > 0 ? Math.round(agg.durationSum / agg.completed / 1000) : 0
  return t('inspectorPanel.k12oip5c010', { p0: rate, p1: avg, p2: agg.failed })
}
const childCount = (id: string): number => tasks.value.filter(t => t.parentId === id).length

const stateDot: Record<string, string> = {
  idle: 'var(--tone-success-dot)',
  busy: 'var(--tone-info-dot)',
  stopped: 'var(--tone-neutral-dot)',
}
</script>

<template>
  <div class="inspector">
    <a-tabs
      v-model:active-key="tab"
      size="small"
      class="tabs"
    >
      <a-tab-pane
        key="members"
        :tab="$t('inspectorPanel.tabMembers')"
      >
        <div
          v-for="a in agents"
          :key="a.agentId"
          class="member aw-tile"
          role="button"
          tabindex="0"
          @click="emit('openAgent', a.agentId)"
          @keydown.enter="emit('openAgent', a.agentId)"
        >
          <span
            class="dot"
            :style="{ background: stateDot[a.state] ?? 'var(--tone-neutral-dot)' }"
          />
          <div class="member-info">
            <div class="member-name">
              <span class="name-text">{{ a.name }}</span>
              <span
                class="role-chip"
                :class="a.role"
              >{{ a.role }}</span>
            </div>
            <div class="member-meta">
              <template v-if="a.state === 'busy' && a.currentTaskTitle">
                {{ a.currentTaskTitle }}
                <span
                  v-if="a.currentTaskProgress != null"
                  class="prog"
                >{{ a.currentTaskProgress }}%</span>
              </template>
              <template v-else>
                {{ a.state }}
                <template v-if="a.queued">
                  · {{ $t('inspectorPanel.k498bf001') }} {{ a.queued }}
                </template>
                <template v-if="a.completed">
                  · {{ $t('inspectorPanel.k3ypnl002') }} {{ a.completed }}
                </template>
              </template>
            </div>
            <div class="member-cap">
              {{ capLine(a.agentId) }}
            </div>
          </div>
        </div>
        <div
          v-if="agents.length === 0"
          class="empty"
        >
          {{ synced ? $t('inspectorPanel.k1el4cgf005') : $t('inspectorPanel.k1tqitzl008') }}
        </div>
      </a-tab-pane>

      <a-tab-pane
        key="tasks"
        :tab="$t('inspectorPanel.tabTasks')"
      >
        <div
          v-for="task in rootTasks"
          :key="task.id"
          class="task aw-tile"
          role="button"
          tabindex="0"
          @click="emit('openTask', task.id)"
          @keydown.enter="emit('openTask', task.id)"
        >
          <div class="task-head">
            <span class="state-chip aw-mono">{{ task.state }}</span>
            <span class="task-title">{{ task.title }}</span>
          </div>
          <div class="task-meta">
            {{ task.id.slice(0, 8) }} · {{ task.progress }}%
            <span v-if="childCount(task.id)">· {{ $t('inspectorPanel.k3mp44x003') }} {{ childCount(task.id) }}</span>
            <span v-if="task.artifacts">· {{ $t('inspectorPanel.k3w9q9004') }} {{ task.artifacts }}</span>
          </div>
          <a-progress
            v-if="task.state === 'WORKING'"
            :percent="task.progress"
            size="small"
            :show-info="false"
          />
        </div>
        <div
          v-if="rootTasks.length === 0"
          class="empty"
        >
          {{ synced ? $t('inspectorPanel.k1el0vqb006') : $t('inspectorPanel.kks0y5h009') }}
        </div>
      </a-tab-pane>

      <a-tab-pane
        key="memory"
        :tab="$t('inspectorPanel.tabMemory')"
      >
        <workshop-memory-panel
          :channel-id="channelId"
          :session-id="sessionId"
        />
      </a-tab-pane>

      <a-tab-pane
        key="stats"
        :tab="$t('inspectorPanel.tabStats')"
      >
        <workshop-stats-panel :channel-id="channelId" />
      </a-tab-pane>
    </a-tabs>
  </div>
</template>

<style scoped>
.inspector {
  height: 100%;
  padding: 0 8px;
  overflow-y: auto;
}
.tabs { height: 100%; }
.tabs :deep(.ant-tabs-content-holder) {
  overflow-y: auto;
}
.tabs :deep(.ant-tabs-nav) {
  margin-bottom: 8px;
}
.member {
  display: flex;
  gap: 9px;
  align-items: center;
  padding: 9px 10px;
  margin: 3px 0;
  cursor: pointer;
  background: var(--chat-surface);
  border: 1px solid var(--chat-line);
  border-radius: 12px;
  transition: border-color var(--transition-fast);
}
.member:hover { border-color: var(--chat-line-strong); }
.dot { flex: 0 0 auto; width: 8px; height: 8px; border-radius: 50%; }
.member-info { flex: 1 1 auto; min-width: 0; }
.member-name {
  display: flex;
  gap: 7px;
  align-items: center;
  font-size: 13px;
  color: var(--chat-ink);
}
.name-text {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
/* 角色 chip:lead 油墨填充 / worker 发丝线(ChatGPT 声部:强调只留给信号色) */
.role-chip {
  flex: 0 0 auto;
  padding: 0 7px;
  font-size: var(--fs-micro);
  letter-spacing: 0.05em;
  line-height: 16px;
  text-transform: uppercase;
  border-radius: var(--radius-pill);
}
.role-chip.lead { color: var(--on-av, #fff); background: var(--chat-ink); }
.role-chip.worker { color: var(--chat-ink-soft); border: 1px solid var(--chat-line-strong); }
.member-meta { font-size: 11px; font-family: var(--font-mono); color: var(--chat-ink-faint); }
.prog { padding: 0 5px; color: var(--tone-info-dot); background: color-mix(in srgb, var(--tone-info-dot) 10%, transparent); border-radius: var(--radius-pill); }

.member-cap {
  margin-top: 2px;
  font-family: var(--font-mono);
  font-size: var(--fs-micro);
  letter-spacing: 0.02em;
  color: var(--chat-ink-faint);
}
.ct { opacity: 0.8; }
.task {
  padding: 9px 10px;
  margin: 3px 0;
  cursor: pointer;
  background: var(--chat-surface);
  border: 1px solid var(--chat-line);
  border-radius: 12px;
  transition: border-color var(--transition-fast);
}
.task:hover { border-color: var(--chat-line-strong); }
.task-head { display: flex; gap: 6px; align-items: center; }
/* 状态 chip:等宽枚举 + 细边(不靠彩色 tag 堆叠,色锁;语义仍由文字传达) */
.state-chip {
  flex: none;
  padding: 1px 7px;
  font-size: var(--fs-micro);
  line-height: 15px;
  letter-spacing: 0.04em;
  color: var(--chat-ink-soft);
  background: transparent;
  border: 1px solid var(--chat-line-strong);
  border-radius: var(--radius-pill);
}
.task-title {
  flex: 1 1 auto;
  overflow: hidden;
  font-size: 13px;
  color: var(--chat-ink);
  text-overflow: ellipsis;
  white-space: nowrap;
}
.task-meta { font-size: 11px; font-family: var(--font-mono); color: var(--chat-ink-faint); }
.empty { padding: 16px 8px; font-size: 12px; color: var(--chat-ink-faint); }

/* ── 窄屏(≤1023):本面板在窄屏不再是右侧常驻栏,而是切换条上的第 4 区 ──
   因此要能占满整宽、行高够手指点、铭牌字号抬到可读。 */
@media (max-width: 1023.98px) {
  .inspector {
    width: 100%;
    padding: 0 10px;
  }

  .tabs :deep(.ant-tabs-tab) {
    min-height: 44px;
  }

  .member,
  .task {
    padding: 10px;
    min-height: 44px;
  }

  .member-meta,
  .task-meta,
  .member-cap,
  .role-chip,
  .state-chip {
    font-size: 11.5px;
  }

  .role-chip,
  .state-chip {
    line-height: 18px;
  }

  .empty {
    font-size: 13px;
  }
}

/* v6 inspector polish: this is a context surface, so keep it quieter than the transcript. */
.inspector {
  padding: 0 10px 14px;
  background: linear-gradient(180deg, color-mix(in srgb, var(--chat-surface) 78%, transparent), transparent 32%);
}

.tabs :deep(.ant-tabs-nav) {
  position: sticky;
  top: 0;
  z-index: 2;
  padding-top: 4px;
  margin-bottom: 10px;
  background: var(--chat-canvas);
}

.tabs :deep(.ant-tabs-tab) {
  min-height: 36px;
  padding: 8px 6px;
  font-size: 12px;
}

.member,
.task {
  border-radius: 10px;
  box-shadow: 0 1px 0 color-mix(in srgb, var(--chat-ink) 3%, transparent);
  transition: transform var(--transition-fast), border-color var(--transition-fast), background var(--transition-fast), box-shadow var(--transition-fast);
}

.member:hover,
.task:hover {
  background: color-mix(in srgb, var(--chat-surface) 84%, var(--chat-accent-soft));
  box-shadow: 0 4px 14px color-mix(in srgb, var(--chat-ink) 5%, transparent);
  transform: translateY(-1px);
}

.empty {
  padding: 28px 10px;
  text-align: center;
}
</style>
