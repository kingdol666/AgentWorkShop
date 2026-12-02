<script setup lang="ts">
/**
 * 会话任务线：root 任务卡片（状态/进度/子任务数/执行者），可折叠。
 */
import { computed, ref } from 'vue'
import type { SessionAgentMemberDto, TaskDto } from '@/app/composables/workshop/useWorkshopApi'

const props = defineProps<{
  tasks: TaskDto[]
  agents: SessionAgentMemberDto[]
  loading: boolean
}>()

const emit = defineEmits<{
  (e: 'openTask', taskId: string): void
  (e: 'refresh'): void
}>()

const open = ref(true)
const roots = computed(() => props.tasks.filter(task => !task.parentId))
const agentName = (id: string): string => (props.agents.find(a => a.agentId === id)?.name ?? id.slice(0, 8)).replace(/·session·\d+$/, '')
const childCount = (id: string): number => props.tasks.filter(task => task.parentId === id).length

const STATE: Record<string, { label: string, tone: string }> = {
  SUBMITTED: { label: '排队', tone: 'queued' },
  ASSIGNED: { label: '已派发', tone: 'queued' },
  WORKING: { label: '执行中', tone: 'working' },
  WAITING: { label: '等待', tone: 'waiting' },
  COMPLETED: { label: '已完成', tone: 'done' },
  FAILED: { label: '失败', tone: 'failed' },
  CANCELED: { label: '已取消', tone: 'muted' },
}
function stateOf(task: TaskDto): { label: string, tone: string } {
  return STATE[task.state] ?? { label: task.state, tone: 'muted' }
}
</script>

<template>
  <section
    v-if="roots.length || loading"
    class="tp"
  >
    <button
      type="button"
      class="tp-head"
      :aria-expanded="open"
      @click="open = !open"
    >
      <span class="i-tabler-checklist tp-icon" />
      <span class="tp-title">任务线</span>
      <span class="tp-count">{{ roots.length }}</span>
      <span class="tp-spacer" />
      <span
        v-if="roots.some(t => t.state === 'WORKING')"
        class="tp-active"
      ><span class="tp-active-dot" />执行中</span>
      <span
        class="i-tabler-chevron-down tp-caret"
        :class="{ 'is-open': open }"
      />
    </button>
    <div
      v-if="open"
      class="tp-list"
    >
      <button
        v-for="task in roots"
        :key="task.id"
        type="button"
        class="tp-row"
        :class="`is-${stateOf(task).tone}`"
        @click="emit('openTask', task.id)"
      >
        <span class="tp-state">{{ stateOf(task).label }}</span>
        <span class="tp-name">{{ task.title }}</span>
        <span
          v-if="childCount(task.id)"
          class="tp-child"
        >{{ childCount(task.id) }} 子任务</span>
        <span class="tp-agent">{{ agentName(task.assigneeId) }}</span>
        <span class="tp-progress">
          <span class="tp-bar"><span :style="{ width: `${Math.max(0, Math.min(100, task.progress))}%` }" /></span>
          <span class="tp-pct">{{ task.progress }}%</span>
        </span>
      </button>
    </div>
  </section>
</template>

<style scoped>
.tp {
  flex: 0 0 auto;
  padding: 6px max(var(--ws-gutter), calc((100% - var(--ws-content-width)) / 2));
  background: color-mix(in srgb, var(--ws-panel) 70%, var(--chat-canvas));
  border-bottom: 1px solid var(--chat-line);
}
.tp-head {
  display: flex;
  gap: 7px;
  align-items: center;
  width: 100%;
  padding: 2px 0;
  font-size: 11px;
  color: var(--chat-ink-soft);
  cursor: pointer;
  background: transparent;
  border: 0;
}
.tp-icon { color: var(--chat-ink-faint); }
.tp-title { font-weight: 600; letter-spacing: 0.02em; }
.tp-count { font-family: var(--font-mono); font-size: 10px; color: var(--chat-ink-faint); }
.tp-spacer { flex: 1 1 auto; }
.tp-active { display: inline-flex; gap: 4px; align-items: center; font-size: 10px; color: var(--ws-accent); }
.tp-active-dot { width: 5px; height: 5px; background: var(--ws-accent); border-radius: 50%; animation: tp-pulse 1.6s infinite; }
.tp-caret { transition: transform 0.15s ease; }
.tp-caret.is-open { transform: rotate(180deg); }
.tp-list { display: flex; flex-direction: column; gap: 4px; padding: 3px 0 4px; }
.tp-row {
  display: flex;
  gap: 8px;
  align-items: center;
  width: 100%;
  min-width: 0;
  padding: 5px 8px;
  font-size: 11.5px;
  color: var(--chat-ink);
  text-align: left;
  cursor: pointer;
  background: var(--chat-surface);
  border: 1px solid var(--chat-line);
  border-radius: 8px;
}
.tp-row:hover { border-color: var(--chat-line-strong); }
.tp-state {
  flex: 0 0 auto;
  padding: 1px 6px;
  font-family: var(--font-mono);
  font-size: 9px;
  border-radius: 4px;
}
.tp-row.is-queued .tp-state { color: var(--tone-warning-dot); background: color-mix(in srgb, var(--tone-warning-dot) 10%, transparent); }
.tp-row.is-working .tp-state { color: var(--ws-accent); background: color-mix(in srgb, var(--ws-accent) 10%, transparent); }
.tp-row.is-waiting .tp-state { color: var(--chat-ink-soft); background: color-mix(in srgb, var(--chat-ink) 6%, transparent); }
.tp-row.is-done .tp-state { color: var(--tone-success-dot); background: color-mix(in srgb, var(--tone-success-dot) 10%, transparent); }
.tp-row.is-failed .tp-state { color: var(--tone-danger-dot); background: color-mix(in srgb, var(--tone-danger-dot) 10%, transparent); }
.tp-row.is-muted .tp-state { color: var(--chat-ink-faint); background: color-mix(in srgb, var(--chat-ink) 5%, transparent); }
.tp-name { flex: 1 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.tp-child { flex: 0 0 auto; font-family: var(--font-mono); font-size: 9px; color: var(--chat-ink-faint); }
.tp-agent { flex: 0 0 auto; max-width: 120px; overflow: hidden; font-size: 10px; color: var(--chat-ink-faint); text-overflow: ellipsis; white-space: nowrap; }
.tp-progress { display: flex; flex: 0 0 auto; gap: 5px; align-items: center; width: 76px; }
.tp-bar { flex: 1 1 auto; height: 3px; overflow: hidden; background: color-mix(in srgb, var(--chat-ink) 8%, transparent); border-radius: 999px; }
.tp-bar > span { display: block; height: 100%; background: var(--ws-accent); border-radius: inherit; transition: width 0.4s ease; }
.tp-pct { width: 28px; font-family: var(--font-mono); font-size: 8.5px; color: var(--chat-ink-faint); text-align: right; }
@keyframes tp-pulse { 0%, 100% { opacity: 1; } 50% { opacity: 0.3; } }
@media (max-width: 760px) {
  .tp-agent, .tp-child { display: none; }
  .tp-progress { width: 60px; }
}
@media (prefers-reduced-motion: reduce) {
  .tp-active-dot { animation: none; }
}
</style>
