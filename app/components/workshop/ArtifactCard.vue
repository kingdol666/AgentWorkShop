<script setup lang="ts">
/**
 * Artifact 交付物卡片 —— 作为 Agent 回复的 Markdown 消费块渲染（不再原始 pre 打印 + 折叠展开）。
 * 文本/Markdown 直接走 MarkdownContent；JSON 结构化作 ```json 围栏代码展示；
 * 每个交付物块提供可见复制按钮。
 */
import { computed, onBeforeUnmount, ref } from 'vue'
import MarkdownContent from './MarkdownContent.vue'

const props = defineProps<{
  artifact: { artifactId: string, name?: string, parts: Array<{ text?: string }> }
}>()

const { t } = useI18n()

const text = computed(() =>
  props.artifact.parts.map(p => p.text ?? '').join('\n').trim(),
)

const isJson = computed(() => {
  const value = text.value
  if (!value) return false
  try {
    JSON.parse(value)
    return true
  }
  catch {
    return false
  }
})

const isDeliverable = computed(() =>
  props.artifact.name === 'deliverable' || props.artifact.name === 'summary' || props.artifact.name === 'result' || props.artifact.name === 'goal-summary',
)

const artifactIcon = computed(() => {
  switch (props.artifact.name) {
    case 'deliverable': return 'i-tabler-package'
    case 'summary': return 'i-tabler-list-check'
    case 'result': return 'i-tabler-circle-check'
    case 'output': return 'i-tabler-file-text'
    case 'input': return 'i-tabler-inbox'
    case 'goal-summary': return 'i-tabler-flag'
    default: return 'i-tabler-receipt-2'
  }
})

const markdownSource = computed(() => {
  if (!text.value) return ''
  return isJson.value ? `\`\`\`json\n${text.value}\n\`\`\`` : text.value
})

const copied = ref(false)
let copyTimer: ReturnType<typeof setTimeout> | undefined
onBeforeUnmount(() => {
  if (copyTimer) clearTimeout(copyTimer)
})

async function copy(): Promise<void> {
  try {
    await navigator.clipboard.writeText(text.value)
    copied.value = true
    if (copyTimer) clearTimeout(copyTimer)
    copyTimer = setTimeout(() => {
      copied.value = false
    }, 1500)
  }
  catch {
    copied.value = false
  }
}
</script>

<template>
  <div
    class="artifact-card"
    :class="{ deliverable: isDeliverable }"
    data-testid="markdown-artifact"
  >
    <div class="artifact-head">
      <span class="artifact-tag"><span :class="artifactIcon" /></span>
      <span class="artifact-name">{{ artifact.name ?? 'artifact' }}</span>
      <span
        v-if="isJson"
        class="artifact-kind"
      >JSON</span>
      <span class="artifact-spacer" />
      <button
        type="button"
        class="artifact-copy"
        :class="{ 'is-copied': copied }"
        :aria-label="copied ? t('artifactCard.k3n6o1m002') : t('artifactCard.k3y694004')"
        :title="copied ? t('artifactCard.k3n6o1m002') : t('artifactCard.k3y694004')"
        @click.stop="copy"
      >
        <span
          :class="copied ? 'i-tabler-check' : 'i-tabler-copy'"
          aria-hidden="true"
        />
        <span>{{ copied ? t('artifactCard.k3n6o1m002') : t('artifactCard.k3y694004') }}</span>
      </button>
    </div>
    <div
      v-if="text"
      class="artifact-body"
    >
      <MarkdownContent
        :source="markdownSource"
        :show-copy="false"
      />
    </div>
    <p
      v-else
      class="artifact-empty"
    >
      {{ $t('artifactCard.empty') }}
    </p>
  </div>
</template>

<style scoped>
.artifact-card {
  margin: 6px 0;
  padding: 8px 12px 10px;
  background: color-mix(in srgb, var(--chat-surface) 88%, var(--chat-ink) 2%);
  border: 1px solid var(--chat-line);
  border-radius: 12px;
}
.artifact-card.deliverable {
  border-left: 3px solid color-mix(in srgb, var(--chat-accent) 70%, var(--chat-line));
}
.artifact-head {
  display: flex;
  gap: 7px;
  align-items: center;
  min-height: 24px;
  margin-bottom: 4px;
}
.artifact-tag {
  display: inline-grid;
  place-items: center;
  width: 20px;
  height: 20px;
  font-size: 12px;
  color: var(--chat-ink-faint);
  background: color-mix(in srgb, var(--chat-ink) 6%, transparent);
  border-radius: 6px;
}
.artifact-name {
  font-family: var(--font-mono);
  font-size: 11.5px;
  font-weight: 600;
  letter-spacing: 0.04em;
  text-transform: uppercase;
  color: var(--chat-ink-faint);
}
.artifact-kind {
  padding: 0 5px;
  font-family: var(--font-mono);
  font-size: 10px;
  color: var(--chat-ink-faint);
  border: 1px solid var(--chat-line);
  border-radius: 4px;
}
.artifact-spacer { flex: 1 1 auto; }
.artifact-copy {
  display: inline-flex;
  gap: 5px;
  align-items: center;
  min-height: 26px;
  padding: 2px 8px;
  font-family: var(--font-body);
  font-size: 11.5px;
  font-weight: 500;
  color: var(--chat-ink-faint);
  cursor: pointer;
  background: transparent;
  border: 1px solid transparent;
  border-radius: 7px;
  transition: color var(--transition-fast), background var(--transition-fast), border-color var(--transition-fast);
}
.artifact-copy > span:first-child { font-size: 13px; }
.artifact-copy:hover {
  color: var(--chat-ink);
  background: color-mix(in srgb, var(--chat-ink) 5%, transparent);
  border-color: var(--chat-line);
}
.artifact-copy:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: 1px; }
.artifact-copy.is-copied { color: var(--tone-success-dot); }
.artifact-body {
  padding-top: 2px;
  font-size: 14px;
  line-height: 1.72;
  color: var(--chat-ink);
}
.artifact-empty {
  margin: 2px 0 0;
  font-size: 12.5px;
  color: var(--chat-ink-faint);
}
</style>
