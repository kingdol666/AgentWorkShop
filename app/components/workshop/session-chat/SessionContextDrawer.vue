<script setup lang="ts">
/**
 * 会话上下文抽屉：Session brief + 注入预览（只读）。
 */
import { computed } from 'vue'
import type { SessionBriefDto } from '@/app/composables/workshop/useWorkshopApi'

const props = defineProps<{
  open: boolean
  brief: SessionBriefDto | null
  blockPreview: string | null
}>()

const emit = defineEmits<{
  (e: 'update:open', open: boolean): void
}>()

const task = computed(() => props.brief?.currentTask ?? null)
const deliverables = computed(() => props.brief?.deliverables ?? [])
</script>

<template>
  <a-drawer
    :open="open"
    placement="right"
    :width="430"
    title="会话上下文"
    @close="emit('update:open', false)"
  >
    <div class="cx">
      <section class="cx-card">
        <div class="cx-label">
          当前任务
        </div>
        <template v-if="task">
          <div class="cx-task-title">
            {{ task.title }}
          </div>
          <div class="cx-task-meta">
            {{ task.state }} · {{ task.progress }}%
          </div>
          <div class="cx-bar">
            <span :style="{ width: `${task.progress}%` }" />
          </div>
        </template>
        <div
          v-else
          class="cx-muted"
        >
          暂无进行中的任务
        </div>
      </section>

      <section class="cx-card">
        <div class="cx-label">
          下一步
        </div>
        <div class="cx-text">
          {{ brief?.nextStep || '暂无建议' }}
        </div>
      </section>

      <section
        v-if="brief?.openQuestions?.length"
        class="cx-card"
      >
        <div class="cx-label">
          未决问题
        </div>
        <ul class="cx-list">
          <li
            v-for="(question, index) in brief.openQuestions"
            :key="index"
          >
            {{ question }}
          </li>
        </ul>
      </section>

      <section
        v-if="deliverables.length"
        class="cx-card"
      >
        <div class="cx-label">
          交付物
        </div>
        <div
          v-for="item in deliverables"
          :key="item.artifactId ?? item.name"
          class="cx-deliverable"
        >
          <span class="i-tabler-file-text" />
          <span class="cx-deliverable-name">{{ item.name }}</span>
          <span class="cx-deliverable-meta">{{ item.status }}</span>
        </div>
      </section>

      <section
        v-if="blockPreview"
        class="cx-card"
      >
        <div class="cx-label">
          注入预览（每回合进入 harness 的上下文块）
        </div>
        <pre class="cx-pre">{{ blockPreview }}</pre>
      </section>
    </div>
  </a-drawer>
</template>

<style scoped>
.cx { display: flex; flex-direction: column; gap: 10px; }
.cx-card {
  padding: 11px 12px;
  background: var(--chat-canvas);
  border: 1px solid var(--chat-line);
  border-radius: 10px;
}
.cx-label {
  margin-bottom: 6px;
  font-size: 9.5px;
  font-weight: 650;
  color: var(--chat-ink-faint);
  letter-spacing: 0.05em;
  text-transform: uppercase;
}
.cx-task-title { font-size: 13px; font-weight: 600; color: var(--chat-ink); }
.cx-task-meta { margin-top: 2px; font-family: var(--font-mono); font-size: 9.5px; color: var(--chat-ink-faint); }
.cx-bar { height: 3px; margin-top: 7px; overflow: hidden; background: color-mix(in srgb, var(--chat-ink) 8%, transparent); border-radius: 999px; }
.cx-bar > span { display: block; height: 100%; background: var(--ws-accent); border-radius: inherit; }
.cx-text { font-size: 12.5px; line-height: 1.65; color: var(--chat-ink-soft); white-space: pre-wrap; }
.cx-muted { font-size: 12px; color: var(--chat-ink-faint); }
.cx-list { padding-left: 16px; margin: 0; font-size: 12.5px; line-height: 1.7; color: var(--chat-ink-soft); }
.cx-deliverable { display: flex; gap: 7px; align-items: center; padding: 3px 0; font-size: 12px; color: var(--chat-ink); }
.cx-deliverable-name { flex: 1 1 auto; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.cx-deliverable-meta { font-family: var(--font-mono); font-size: 9px; color: var(--chat-ink-faint); }
.cx-pre {
  max-height: 360px;
  padding: 9px 10px;
  margin: 0;
  overflow: auto;
  font-family: var(--font-mono);
  font-size: 10.5px;
  line-height: 1.6;
  color: var(--chat-ink-soft);
  white-space: pre-wrap;
  background: var(--chat-surface);
  border: 1px solid var(--chat-line);
  border-radius: 8px;
}
</style>
