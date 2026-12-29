<script setup lang="ts">
/**
 * MarkdownContent —— Agent 一般信息/回复正文的统一 Markdown 渲染块。
 *
 * 用于所有「非思考、非工具」的消息消费面（会话回复、流式正文、交付物、任务结果）：
 *  - marked 安全渲染（原始 HTML 转义、危险链接拒绝、代码块转义）；
 *  - 统一的阅读排版与代码块头栏（语言 + 复制），支持流式光标；
 *  - 内建复制按钮（传入 show-copy）；代码块复制由 useCodeCopy 事件委托处理。
 */
import { computed, nextTick, ref, watch } from 'vue'
import { useCodeCopy } from '@/app/composables/useCodeCopy'
import { renderRichMarkdown } from '@/app/composables/workshop/event-blocks/markdown-rich'
import type { MentionMember } from '@/app/composables/workshop/event-blocks/mentions'
import { useCopyFeedback } from '@/app/composables/workshop/useCopyFeedback'

const props = withDefaults(defineProps<{
  source: string
  members?: MentionMember[]
  streaming?: boolean
  showCopy?: boolean
  compact?: boolean
}>(), {
  members: () => [],
  streaming: false,
  showCopy: false,
  compact: false,
})

const { t } = useI18n()
useCodeCopy()
const { copied, copyText: writeClipboard } = useCopyFeedback<boolean>(1600)

const copyText = computed(() => t('common.copy'))
const copiedText = computed(() => t('common.copied'))
const html = computed(() => renderRichMarkdown(props.source, {
  members: props.members,
  copyLabel: copyText.value,
}))
const body = ref<HTMLElement>()
// v-html replaces the code/table DOM. Keep the reader's horizontal position during a burst.
watch(html, async () => {
  if (!body.value || !props.streaming) return
  const selector = '.code-block pre, .md-table-scroll'
  const offsets = Array.from(body.value.querySelectorAll(selector), el => el.scrollLeft)
  if (!offsets.some(Boolean)) return
  await nextTick()
  body.value?.querySelectorAll(selector).forEach((el, i) => {
    const left = offsets[i]
    if (left) el.scrollLeft = left
  })
})

async function copySource(): Promise<void> {
  await writeClipboard(props.source, true)
}
</script>

<template>
  <div
    class="aw-md"
    :class="{ 'is-compact': compact, 'is-streaming': streaming }"
  >
    <!-- eslint-disable vue/no-v-html -- renderRichMarkdown escapes raw HTML and restricts links -->
    <div
      ref="body"
      class="aw-md-body"
      v-html="html"
    />
    <!-- eslint-enable vue/no-v-html -->
    <div
      v-if="showCopy"
      class="aw-md-actions"
    >
      <button
        type="button"
        class="aw-md-copy"
        :class="{ 'is-copied': copied }"
        :aria-label="copied ? copiedText : copyText"
        :title="copied ? copiedText : copyText"
        @click.stop="copySource"
      >
        <span
          :class="copied ? 'i-tabler-check' : 'i-tabler-copy'"
          aria-hidden="true"
        />
        <span>{{ copied ? copiedText : copyText }}</span>
      </button>
    </div>
  </div>
</template>

<style scoped>
.aw-md {
  min-width: 0;
  max-width: 100%;
  color: var(--chat-ink);
}
.aw-md-body {
  min-width: 0;
  max-width: 100%;
  font-size: 15px;
  line-height: 1.75;
  overflow-wrap: anywhere;
}
.aw-md.is-compact .aw-md-body { font-size: 14px; line-height: 1.7; }

/* Paragraphs & inline rhythm */
.aw-md-body :deep(p) { margin: 0 0 0.72em; }
.aw-md-body :deep(p:last-child) { margin-bottom: 0; }
.aw-md-body :deep(strong) { font-weight: 650; color: var(--chat-ink); }
.aw-md-body :deep(em) { font-style: italic; }
.aw-md-body :deep(del) { color: var(--chat-ink-faint); }

/* Headings */
.aw-md-body :deep(h1),
.aw-md-body :deep(h2),
.aw-md-body :deep(h3),
.aw-md-body :deep(h4),
.aw-md-body :deep(h5),
.aw-md-body :deep(h6) {
  margin: 1.35em 0 0.55em;
  font-family: var(--font-body);
  font-weight: 650;
  line-height: 1.35;
  letter-spacing: -0.015em;
  color: var(--chat-ink);
}
.aw-md-body :deep(h1) { font-size: 1.32em; padding-bottom: 0.3em; border-bottom: 1px solid var(--chat-line); }
.aw-md-body :deep(h2) { font-size: 1.2em; padding-bottom: 0.24em; border-bottom: 1px solid var(--chat-line); }
.aw-md-body :deep(h3) { font-size: 1.1em; }
.aw-md-body :deep(h4) { font-size: 1.02em; }
.aw-md-body :deep(h5),
.aw-md-body :deep(h6) { font-size: 0.96em; color: var(--chat-ink-soft); }
.aw-md-body :deep(h1:first-child),
.aw-md-body :deep(h2:first-child),
.aw-md-body :deep(h3:first-child),
.aw-md-body :deep(h4:first-child),
.aw-md-body :deep(h5:first-child),
.aw-md-body :deep(h6:first-child) { margin-top: 0; }

/* Lists */
.aw-md-body :deep(ul),
.aw-md-body :deep(ol) {
  padding-left: 1.45em;
  margin: 0.35em 0 0.85em;
}
.aw-md-body :deep(ul) { list-style: disc; }
.aw-md-body :deep(ol) { list-style: decimal; }
.aw-md-body :deep(li) { margin: 0.22em 0; padding-left: 0.12em; }
.aw-md-body :deep(li::marker) { color: var(--chat-ink-faint); }
.aw-md-body :deep(li > ul),
.aw-md-body :deep(li > ol) { margin: 0.22em 0 0.3em; }
.aw-md-body :deep(li > p) { margin: 0.28em 0; }

/* Task list checkboxes from marked */
.aw-md-body :deep(.md-task-check) {
  display: inline-grid;
  place-items: center;
  width: 15px;
  height: 15px;
  margin-inline-end: 0.42em;
  margin-block-start: 0.2em;
  vertical-align: -2px;
  font-size: 10px;
  line-height: 1;
  color: var(--chat-surface);
  border: 1px solid var(--chat-line-strong);
  border-radius: 4px;
}
.aw-md-body :deep(.md-task-check.is-checked) {
  background: var(--chat-accent);
  border-color: var(--chat-accent);
}

/* Blockquotes */
.aw-md-body :deep(blockquote) {
  margin: 0.7em 0;
  padding: 0.45em 0.8em 0.45em 0.9em;
  color: var(--chat-ink-soft);
  background: color-mix(in srgb, var(--chat-ink) 3%, transparent);
  border-left: 3px solid var(--chat-line-strong);
  border-radius: 0 8px 8px 0;
}
.aw-md-body :deep(blockquote > p:last-child) { margin-bottom: 0; }
.aw-md-body :deep(hr) {
  margin: 1.1em 0;
  border: 0;
  border-top: 1px solid var(--chat-line);
}

/* Links & inline code */
.aw-md-body :deep(a) {
  color: var(--chat-accent);
  text-decoration: underline;
  text-decoration-color: color-mix(in srgb, var(--chat-accent) 45%, transparent);
  text-underline-offset: 2px;
  transition: text-decoration-color var(--transition-fast);
}
.aw-md-body :deep(a:hover) { text-decoration-color: var(--chat-accent); }
.aw-md-body :deep(code) {
  padding: 0.14em 0.4em;
  font-family: var(--font-mono);
  font-size: 0.82em;
  color: color-mix(in srgb, var(--chat-ink) 88%, var(--chat-accent));
  background: color-mix(in srgb, var(--chat-ink) 6.5%, transparent);
  border: 1px solid color-mix(in srgb, var(--chat-line) 70%, transparent);
  border-radius: 5px;
  overflow-wrap: anywhere;
}
.aw-md-body :deep(code.md-citation) {
  color: var(--chat-accent);
  background: color-mix(in srgb, var(--chat-accent) 8%, transparent);
  border-color: color-mix(in srgb, var(--chat-accent) 26%, var(--chat-line));
}

/* Fenced code blocks: header with language + copy, scrollable body */
.aw-md-body :deep(.code-block) {
  margin: 0.8em 0;
  overflow: hidden;
  background: color-mix(in srgb, var(--chat-ink) 4%, var(--chat-surface));
  border: 1px solid var(--chat-line);
  border-radius: 12px;
}
.aw-md-body :deep(.code-head) {
  display: flex;
  gap: 8px;
  align-items: center;
  justify-content: space-between;
  padding: 6px 10px 6px 12px;
  background: color-mix(in srgb, var(--chat-ink) 3%, transparent);
  border-bottom: 1px solid var(--chat-line);
}
.aw-md-body :deep(.code-lang) {
  min-width: 0;
  overflow: hidden;
  font-family: var(--font-mono);
  font-size: 12px;
  font-weight: 600;
  letter-spacing: 0.08em;
  text-transform: uppercase;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--chat-ink-faint);
}
.aw-md-body :deep(.code-copy) {
  flex: none;
  min-height: 28px;
  padding: 3px 9px;
  font-family: var(--font-body);
  font-size: 12px;
  color: var(--chat-ink-soft);
  cursor: pointer;
  background: var(--chat-surface);
  border: 1px solid var(--chat-line);
  border-radius: 6px;
  transition: color var(--transition-fast), border-color var(--transition-fast), background var(--transition-fast);
}
.aw-md-body :deep(.code-copy:hover) {
  color: var(--chat-ink);
  border-color: var(--chat-line-strong);
}
.aw-md-body :deep(.code-block pre) {
  padding: 12px 14px;
  margin: 0;
  overflow-x: auto;
  font-family: var(--font-mono);
  font-size: 13px;
  line-height: 1.62;
  color: var(--chat-ink);
  background: transparent;
}
.aw-md-body :deep(.code-block code) {
  padding: 0;
  font-size: inherit;
  color: inherit;
  background: none;
  border: 0;
  border-radius: 0;
  white-space: pre;
}

/* Tables */
.aw-md-body :deep(.md-table-scroll) {
  max-inline-size: 100%;
  margin: 0.8em 0;
  overflow: auto;
  border: 1px solid var(--chat-line);
  border-radius: 10px;
}
.aw-md-body :deep(table) {
  width: 100%;
  border-collapse: collapse;
  font-size: 0.9em;
  font-variant-numeric: tabular-nums;
}
.aw-md-body :deep(th),
.aw-md-body :deep(td) {
  min-width: 6em;
  padding: 8px 12px;
  text-align: start;
  border-bottom: 1px solid var(--chat-line);
  overflow-wrap: anywhere;
}
.aw-md-body :deep(th) {
  font-weight: 650;
  color: var(--chat-ink);
  background: color-mix(in srgb, var(--chat-ink) 4%, var(--chat-surface));
}
.aw-md-body :deep(tbody tr:last-child td) { border-bottom: 0; }
.aw-md-body :deep(tbody tr:nth-child(2n)) {
  background: color-mix(in srgb, var(--chat-ink) 1.6%, transparent);
}

/* Images / mentions */
.aw-md-body :deep(img) {
  display: block;
  max-width: 100%;
  height: auto;
  margin: 0.7em 0;
  border: 1px solid var(--chat-line);
  border-radius: 10px;
}
.aw-md-body :deep(.md-mention) {
  padding: 0.05em 0.32em;
  font-weight: 600;
  color: var(--chat-accent);
  cursor: pointer;
  background: color-mix(in srgb, var(--chat-accent) 11%, transparent);
  border-radius: 5px;
}
.aw-md-body :deep(.md-mention:hover) {
  background: color-mix(in srgb, var(--chat-accent) 18%, transparent);
}
.aw-md-body :deep(.md-image-alt) { color: var(--chat-ink-faint); font-size: 0.9em; }

/* Keep the live indicator on the last line, including inside a fenced block. */
.aw-md.is-streaming .aw-md-body :deep(> :is(p, h1, h2, h3, h4, h5, h6):last-child::after),
.aw-md.is-streaming .aw-md-body :deep(> :is(ul, ol):last-child > li:last-child::after),
.aw-md.is-streaming .aw-md-body :deep(> blockquote:last-child > p:last-child::after),
.aw-md.is-streaming .aw-md-body :deep(> .code-block:last-child pre code::after),
.aw-md.is-streaming .aw-md-body :deep(> .md-table-scroll:last-child tr:last-child > td:last-child::after) {
  display: inline-block;
  width: 0.5em;
  height: 0.5em;
  margin-inline-start: 0.25em;
  vertical-align: 0.05em;
  content: '';
  background: var(--chat-accent);
  border-radius: 50%;
  animation: aw-md-caret 1.2s ease-in-out var(--aw-caret-repeat, infinite);
}
@keyframes aw-md-caret {
  50% { opacity: 0.4; }
}
@media (prefers-reduced-motion: reduce) {
  .aw-md { --aw-caret-repeat: 0; }
}

/* Copy footer */
.aw-md-actions {
  display: flex;
  justify-content: flex-end;
  margin-top: 6px;
}
.aw-md-copy {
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
.aw-md-copy > span:first-child { font-size: 13px; }
.aw-md-copy:hover {
  color: var(--chat-ink);
  background: color-mix(in srgb, var(--chat-ink) 5%, transparent);
  border-color: var(--chat-line);
}
.aw-md-copy:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: 1px; }
.aw-md-copy.is-copied { color: var(--tone-success-dot); }

/* Narrow IDE dock */
@media (pointer: coarse) {
  .aw-md-copy,
  .aw-md-body :deep(.code-copy) { min-height: 44px; }
}
</style>
