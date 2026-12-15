<script setup lang="ts">
import { computed, inject, onBeforeUnmount, ref, watch } from 'vue'
import { isAgentToolBlock } from '#shared/agent-blocks'
import { TOOL_META, type EventBlock } from '@/app/composables/workshop/useEventBlocks'
import { projectToolCalls, type ToolCallRow } from '@/app/composables/workshop/event-blocks/tool-calls'
import { summarizeToolCalls, toolViewOf, type ToolView } from '@/app/composables/workshop/event-blocks/tool-files'
import { timestampMs } from '@/app/composables/workshop/event-blocks/text-utils'
import { useVisibleInterval } from '@/app/composables/workshop/useVisibleInterval'
import ToolFileViewer from './tool/ToolFileViewer.vue'

type SessionScope = { channelId?: string, sessionId?: string }
type OpenIdeFile = (target: { path: string, lineStart?: number, lineEnd?: number, channelId?: string, sessionId?: string }) => void
type CallRow = ToolCallRow & {
  view: ToolView
  result: string | null
  hasDetails: boolean
}

const props = defineProps<{ block: EventBlock }>()
const { t, locale } = useI18n()
const scope = inject<SessionScope | null>('aw:session-scope', null)
const openIdeFile = inject<OpenIdeFile | null>('aw:open-ide-file', null)

// Replayed payloads reach this component verbatim: validate before projection.
const events = computed(() => props.block.events.filter((event) => {
  if (event.type !== 'agent.block') return true
  return isAgentToolBlock((event.payload as { block?: unknown }).block)
}))

const calls = computed<CallRow[]>(() => projectToolCalls(events.value).map((call) => {
  const summary = call.resultSummary
  const result = summary
    ? t(`workshopActivity.resultSummary.${summary.kind}`, { n: 'count' in summary ? summary.count : 0 })
    : (call.state === 'error' ? (call.errorText ?? call.result) : call.result)
  const state = call.state === 'running' && props.block.settled ? 'unknown' as const : call.state
  const view = toolViewOf(call)
  return {
    ...call,
    state,
    view,
    result,
    hasDetails: Boolean(call.args || result || call.errorText || view.filePath || call.diff),
  }
}))

const summary = computed(() => summarizeToolCalls(calls.value))
const summaryParts = computed(() => {
  const items: string[] = []
  const lookedAt = summary.value.readCount + summary.value.searchCount
  if (lookedAt) items.push(t('workshopActivity.summaryRead', { n: lookedAt }))
  if (summary.value.commandCount) items.push(t('workshopActivity.summaryCommand', { n: summary.value.commandCount }))
  if (summary.value.editedFileCount) items.push(t('workshopActivity.summaryEdited', { n: summary.value.editedFileCount }))
  if (!items.length) items.push(`${t('workshopActivity.tools')} ${summary.value.total}`)
  if (summary.value.errorCount) items.push(t('workshopActivity.summaryFailed', { n: summary.value.errorCount }))
  return items
})
const summaryText = computed(() => summaryParts.value.join(locale.value.startsWith('zh') ? '，' : ', '))

const expanded = ref(false)
let expandedInitialized = false
watch(calls, (list) => {
  if (expandedInitialized || !list.length) return
  expandedInitialized = true
  expanded.value = list.some(call => call.state === 'running' || !!call.view.filePath) || list.length <= 3
}, { immediate: true })

const detailSeq = ref<number | null>(null)
function toggleDetails(call: CallRow): void {
  if (!call.hasDetails) return
  detailSeq.value = detailSeq.value === call.seq ? null : call.seq
}

const viewerCall = ref<CallRow | null>(null)
const viewerOpen = ref(false)
function openViewer(call: CallRow): void {
  if (!call.view.filePath) return
  viewerCall.value = call
  viewerOpen.value = true
}
function closeViewer(): void {
  viewerOpen.value = false
}
function openInEditor(): void {
  const call = viewerCall.value
  if (!call?.view.filePath || !openIdeFile) return
  openIdeFile({
    path: call.view.filePath,
    channelId: eventScope.value.channelId,
    sessionId: eventScope.value.sessionId,
  })
  viewerOpen.value = false
}

const eventScope = computed(() => {
  const event = events.value.find(item => item.channelId || item.sessionId)
  return {
    channelId: scope?.channelId ?? event?.channelId ?? undefined,
    sessionId: scope?.sessionId ?? event?.sessionId ?? undefined,
  }
})

const latestPlan = computed(() => calls.value.findLast(call => call.todos && call.state !== 'error'))

const now = ref(Date.now())
useVisibleInterval(() => {
  if (calls.value.some(call => call.state === 'running')) now.value = Date.now()
}, 1000, { bgMs: 30_000 })
const startedAt = computed(() => new Map(events.value.map(event => [event.seq, timestampMs(event.at)])))
function elapsedOf(call: { seq: number, state: string, endSeq?: number }): string {
  const started = startedAt.value.get(call.seq)
  if (!started) return ''
  if (call.state === 'running') {
    const seconds = Math.max(0, Math.floor((now.value - started) / 1000))
    return seconds >= 1 ? t('workshopActivity.elapsed', { n: seconds }) : ''
  }
  if (!call.endSeq) return ''
  const ended = startedAt.value.get(call.endSeq)
  if (!ended) return ''
  const seconds = Math.max(0, Math.round((ended - started) / 1000))
  return seconds >= 1 ? t('workshopActivity.elapsed', { n: seconds }) : ''
}

const stateIcon: Record<string, string> = {
  running: 'i-tabler-loader-2 spin',
  ok: 'i-tabler-check',
  error: 'i-tabler-alert-circle',
  unknown: 'i-tabler-minus',
}
const todoIcon = {
  pending: 'i-tabler-circle',
  in_progress: 'i-tabler-circle-dot',
  completed: 'i-tabler-circle-check',
}

function iconFor(call: CallRow): string {
  if (call.view.category === 'read') return 'i-tabler-file-search'
  if (call.view.category === 'edit') return 'i-tabler-pencil'
  if (call.view.category === 'exec') return 'i-tabler-square-check'
  if (call.view.category === 'search') return 'i-tabler-search'
  return TOOL_META[call.tool]?.icon ?? 'i-tabler-tool'
}

function isWriteCall(call: CallRow): boolean {
  const name = call.tool.toLowerCase()
  return call.fileOp === 'write' || name.includes('write') || name.includes('create')
}

function actionLabel(call: CallRow): string {
  const running = call.state === 'running'
  if (call.view.category === 'read') return t(running ? 'workshopActivity.actionReadRunning' : 'workshopActivity.actionRead')
  if (call.view.category === 'edit') {
    if (running) return t('workshopActivity.actionEditRunning')
    return t(isWriteCall(call) ? 'workshopActivity.actionWrite' : 'workshopActivity.actionEdit')
  }
  if (call.view.category === 'exec') return t(running ? 'workshopActivity.actionExecRunning' : 'workshopActivity.actionExec')
  if (call.view.category === 'search') return t(running ? 'workshopActivity.actionSearchRunning' : 'workshopActivity.actionSearch')
  return t(running ? 'workshopActivity.actionOtherRunning' : 'workshopActivity.actionOther')
}

function hasDiffStat(call: CallRow): boolean {
  return call.view.category === 'edit' && (call.view.hasDiff || call.view.add > 0 || call.view.del > 0)
}

function resultOf(call: CallRow): string {
  if (call.state === 'error') return call.errorText || call.result || t('workshopActivity.toolState.error')
  return call.result ?? ''
}

function inlineResultOf(call: CallRow): string {
  if (call.state === 'running') return ''
  if (call.state === 'error') return resultOf(call)
  if (call.view.filePath) return ''
  return resultOf(call)
}

const copiedSeq = ref<number | null>(null)
let copiedTimer: ReturnType<typeof setTimeout> | undefined
onBeforeUnmount(() => {
  if (copiedTimer) clearTimeout(copiedTimer)
})
async function copyResult(call: CallRow): Promise<void> {
  const value = resultOf(call)
  if (!value) return
  try {
    await navigator.clipboard.writeText(value)
    copiedSeq.value = call.seq
    if (copiedTimer) clearTimeout(copiedTimer)
    copiedTimer = setTimeout(() => {
      copiedSeq.value = null
    }, 1500)
  }
  catch { /* clipboard unavailable */ }
}
</script>

<template>
  <div
    v-if="calls.length"
    class="tool-cluster"
    :data-state="summary.runningCount ? 'running' : summary.errorCount ? 'error' : 'ok'"
  >
    <button
      type="button"
      class="tool-summary"
      :aria-expanded="expanded"
      @click="expanded = !expanded"
    >
      <span
        class="tool-summary-icon"
        :class="summary.runningCount ? 'i-tabler-loader-2 spin' : 'i-tabler-pencil'"
        aria-hidden="true"
      />
      <span class="tool-summary-text">{{ summaryText }}</span>
      <span
        v-if="summary.runningCount"
        class="tool-summary-running"
      >{{ $t('workshopActivity.toolState.running') }}</span>
      <span
        class="i-tabler-chevron-right tool-summary-chevron"
        :class="{ 'is-open': expanded }"
        aria-hidden="true"
      />
    </button>

    <div
      v-if="expanded"
      class="tool-list"
    >
      <div
        v-for="call in calls"
        :key="call.seq"
        class="tool-call"
        :data-state="call.state"
      >
        <div class="tool-row">
          <button
            type="button"
            class="tool-main-btn"
            :title="call.view.filePath ? $t('workshopActivity.viewFile') : undefined"
            @click="call.view.filePath ? openViewer(call) : toggleDetails(call)"
          >
            <span
              class="tool-icon"
              :class="iconFor(call)"
              aria-hidden="true"
            />
            <span class="tool-label">
              <span class="tool-action">{{ actionLabel(call) }}</span>
              <span
                v-if="call.view.filePath"
                class="tool-file-name"
                :title="call.view.filePath"
              >{{ call.view.fileName }}</span>
              <span
                v-else
                class="tool-other-name"
              >{{ call.tool }}</span>
              <span
                v-if="hasDiffStat(call)"
                class="tool-diffstat"
              >
                <span class="is-add">+{{ call.view.add }}</span>
                <span class="is-del">-{{ call.view.del }}</span>
              </span>
              <span
                v-if="!call.view.filePath && call.args"
                class="tool-preview"
              >{{ call.args }}</span>
            </span>
            <span
              class="tool-state"
              :data-state="call.state"
              :title="call.state === 'running' ? $t('workshopActivity.waitingResult') : undefined"
            >
              <span
                :class="stateIcon[call.state]"
                aria-hidden="true"
              />
              <span
                v-if="call.state === 'ok' && inlineResultOf(call)"
                class="tool-state-text tool-result-inline"
                :title="inlineResultOf(call)"
              >{{ inlineResultOf(call) }}</span>
              <span
                v-else-if="call.state !== 'running' || elapsedOf(call)"
                class="tool-state-text"
              >{{ $t(`workshopActivity.toolState.${call.state}`) }}<template v-if="elapsedOf(call)">
                · {{ elapsedOf(call) }}
              </template></span>
            </span>
          </button>
          <button
            v-if="call.hasDetails"
            type="button"
            class="tool-detail-toggle"
            :aria-expanded="detailSeq === call.seq"
            :aria-label="$t('workshopActivity.toggleDetails')"
            :title="$t('workshopActivity.toggleDetails')"
            @click="toggleDetails(call)"
          >
            <span
              class="i-tabler-chevron-right"
              :class="{ 'is-open': detailSeq === call.seq }"
              aria-hidden="true"
            />
          </button>
        </div>

        <div
          v-if="detailSeq === call.seq"
          class="tool-detail"
        >
          <div
            v-if="call.args"
            class="tool-detail-block"
          >
            <span class="tool-detail-label">{{ $t('workshopActivity.args') }}</span>
            <pre class="tool-args">{{ call.args }}</pre>
          </div>
          <div
            v-if="resultOf(call) || call.view.filePath"
            class="tool-result"
          >
            <div class="tool-result-head">
              <span class="tool-result-label">{{ $t('workshopActivity.result') }}</span>
              <button
                v-if="resultOf(call)"
                type="button"
                class="tool-result-copy"
                :class="{ 'is-copied': copiedSeq === call.seq }"
                :aria-label="copiedSeq === call.seq ? $t('common.copied') : $t('common.copy')"
                :title="copiedSeq === call.seq ? $t('common.copied') : $t('common.copy')"
                @click.stop="copyResult(call)"
              >
                <span
                  :class="copiedSeq === call.seq ? 'i-tabler-check' : 'i-tabler-copy'"
                  aria-hidden="true"
                />
                <span>{{ copiedSeq === call.seq ? $t('common.copied') : $t('common.copy') }}</span>
              </button>
            </div>
            <p
              v-if="resultOf(call)"
              class="tool-result-text"
              :class="{ 'is-error': call.state === 'error' }"
            >
              {{ resultOf(call) }}
            </p>
            <div
              v-if="call.view.filePath"
              class="tool-detail-actions"
            >
              <button
                type="button"
                @click="openViewer(call)"
              >
                <span
                  class="i-tabler-file-code"
                  aria-hidden="true"
                />
                {{ $t('workshopActivity.viewFile') }}
              </button>
            </div>
          </div>
        </div>
      </div>

      <div
        v-if="latestPlan?.todos?.length"
        class="tool-plan"
      >
        <div class="tool-plan-heading">
          <span
            class="i-tabler-checklist"
            aria-hidden="true"
          />
          {{ $t('workshopActivity.todo') }}
        </div>
        <ul class="tool-checklist">
          <li
            v-for="(item, index) in latestPlan.todos"
            :key="index"
            :data-status="item.status"
          >
            <span
              :class="todoIcon[item.status]"
              aria-hidden="true"
            />
            <span>{{ item.text }}</span>
            <span class="todo-state">{{ $t(`workshopActivity.todoState.${item.status}`) }}</span>
          </li>
        </ul>
      </div>
    </div>

    <ToolFileViewer
      :open="viewerOpen"
      :file-path="viewerCall?.view.filePath ?? ''"
      :file-op="viewerCall?.view.fileOp"
      :diff="viewerCall?.diff"
      :diff-truncated="viewerCall?.diffTruncated"
      :additions="viewerCall?.view.add"
      :deletions="viewerCall?.view.del"
      :channel-id="eventScope.channelId"
      :session-id="eventScope.sessionId"
      :show-open-in-editor="!!openIdeFile"
      @close="closeViewer"
      @open-in-editor="openInEditor"
    />
  </div>
</template>

<style scoped>
.tool-cluster {
  min-width: 0;
  padding: 2px 0;
  color: var(--ink-soft);
}
.tool-summary {
  display: flex;
  gap: 7px;
  align-items: center;
  width: 100%;
  min-height: 30px;
  padding: 2px 6px;
  font: 500 12.5px/1.45 var(--font-body);
  color: var(--chat-ink-soft, var(--ink-soft));
  text-align: start;
  cursor: pointer;
  background: transparent;
  border: 0;
  border-radius: 8px;
}
.tool-summary:hover { color: var(--chat-ink, var(--ink)); background: var(--hover-tint, color-mix(in srgb, var(--chat-ink) 5%, transparent)); }
.tool-summary:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: -1px; }
.tool-summary-icon { flex: none; font-size: 14px; color: var(--chat-ink-faint, var(--ink-faint)); }
.tool-summary-text {
  flex: 1 1 auto;
  min-width: 0;
  overflow: hidden;
  font-weight: 600;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-variant-numeric: tabular-nums;
}
.tool-summary-running { flex: none; font-size: 11px; font-weight: 400; color: var(--tone-info-dot); }
.tool-summary-chevron { flex: none; font-size: 12px; color: var(--chat-ink-faint, var(--ink-faint)); transition: transform 140ms ease; }
.tool-summary-chevron.is-open { transform: rotate(90deg); }
.tool-list { min-width: 0; padding: 2px 0 2px 3px; }
.tool-call { min-width: 0; }
.tool-row {
  display: flex;
  gap: 2px;
  align-items: center;
  min-height: 28px;
  border-radius: 6px;
}
.tool-row:hover { background: var(--hover-tint); }
.tool-main-btn {
  display: grid;
  flex: 1 1 auto;
  grid-template-columns: 15px minmax(0, 1fr) auto;
  gap: 7px;
  align-items: center;
  min-width: 0;
  min-height: 28px;
  padding: 2px 5px;
  font: inherit;
  color: inherit;
  text-align: start;
  cursor: pointer;
  background: transparent;
  border: 0;
  border-radius: 6px;
}
.tool-main-btn:focus-visible, .tool-detail-toggle:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: -1px; }
.tool-icon { flex: none; font-size: 14px; color: var(--chat-ink-faint, var(--ink-faint)); }
.tool-call[data-state='error'] .tool-icon { color: var(--tone-danger-dot); }
.tool-label { display: flex; gap: 5px; align-items: baseline; min-width: 0; overflow: hidden; white-space: nowrap; }
.tool-action { flex: none; font-size: 12.5px; color: var(--chat-ink-faint, var(--ink-faint)); }
.tool-file-name {
  flex: 0 1 auto;
  min-width: 0;
  overflow: hidden;
  font: 500 12.5px/1.45 var(--font-mono);
  color: var(--chat-ink, var(--ink));
  text-overflow: ellipsis;
  white-space: nowrap;
}
.tool-other-name {
  flex: 0 1 auto;
  min-width: 0;
  overflow: hidden;
  font: 500 12px/1.45 var(--font-mono);
  color: var(--chat-ink, var(--ink));
  text-overflow: ellipsis;
  white-space: nowrap;
}
.tool-main-btn:hover .tool-file-name { color: var(--chat-accent, var(--ws-accent)); text-decoration: underline; text-underline-offset: 3px; }
.tool-diffstat { display: inline-flex; flex: none; gap: 4px; font: 11.5px/1.4 var(--font-mono); font-variant-numeric: tabular-nums; }
.tool-diffstat .is-add { color: var(--tone-success-dot); }
.tool-diffstat .is-del { color: var(--tone-danger-dot); }
.tool-preview {
  flex: 1 1 6em;
  min-width: 0;
  overflow: hidden;
  font: 11.5px/1.45 var(--font-mono);
  color: var(--chat-ink-faint, var(--ink-faint));
  text-overflow: ellipsis;
  white-space: nowrap;
}
.tool-state { display: inline-flex; flex: none; gap: 4px; align-items: center; font-size: 11px; color: var(--chat-ink-faint, var(--ink-faint)); }
.tool-state > span:first-child { font-size: 12px; color: var(--call-tone, var(--ink-faint)); }
.tool-call[data-state='ok'] .tool-state { --call-tone: var(--tone-success-dot); }
.tool-call[data-state='error'] .tool-state { --call-tone: var(--tone-danger-dot); }
.tool-call[data-state='running'] .tool-state { --call-tone: var(--tone-info-dot); }
.tool-state-text { font-variant-numeric: tabular-nums; white-space: nowrap; }
.tool-detail-toggle {
  display: inline-grid;
  flex: none;
  place-items: center;
  width: 24px;
  height: 26px;
  padding: 0;
  font-size: 12px;
  color: var(--chat-ink-faint, var(--ink-faint));
  cursor: pointer;
  background: transparent;
  border: 0;
  border-radius: 5px;
}
.tool-detail-toggle:hover { color: var(--chat-ink, var(--ink)); background: var(--ws-hover, var(--hover-tint)); }
.tool-detail-toggle .i-tabler-chevron-right { transition: transform 140ms ease; }
.tool-detail-toggle .i-tabler-chevron-right.is-open { transform: rotate(90deg); }
.tool-detail {
  display: grid;
  gap: 10px;
  min-width: 0;
  padding: 10px 12px;
  margin: 2px 4px 8px 22px;
  background: color-mix(in srgb, var(--chat-surface) 78%, var(--chat-ink) 2%);
  border: 1px solid var(--chat-line, var(--line));
  border-radius: 10px;
}
.tool-detail-block { display: grid; gap: 4px; min-width: 0; }
.tool-detail-label {
  font-size: 10.5px;
  font-weight: 600;
  letter-spacing: 0.06em;
  text-transform: uppercase;
  color: var(--chat-ink-faint, var(--ink-faint));
}
.tool-args {
  margin: 0;
  padding: 7px 9px;
  overflow-x: auto;
  font: 12px/1.55 var(--font-mono);
  color: var(--chat-ink-soft, var(--ink-soft));
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  background: color-mix(in srgb, var(--chat-ink) 3.5%, transparent);
  border: 1px solid var(--chat-line);
  border-radius: 7px;
}
.tool-result { display: grid; gap: 5px; min-width: 0; }
.tool-result-head {
  display: flex;
  gap: 8px;
  align-items: center;
  justify-content: space-between;
}
.tool-result-label {
  display: block;
  font-size: 10.5px;
  font-weight: 600;
  letter-spacing: 0.06em;
  text-transform: uppercase;
  color: var(--chat-ink-faint, var(--ink-faint));
}
.tool-result-text {
  margin: 0;
  padding: 7px 9px;
  font-size: 12.5px;
  line-height: 1.6;
  color: var(--chat-ink-soft);
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  background: color-mix(in srgb, var(--chat-ink) 3.5%, transparent);
  border: 1px solid var(--chat-line);
  border-radius: 7px;
}
.tool-result-text.is-error {
  color: var(--tone-danger-dot);
  background: color-mix(in srgb, var(--tone-danger-dot) 7%, transparent);
  border-color: color-mix(in srgb, var(--tone-danger-dot) 25%, var(--chat-line));
}
.tool-result-copy {
  display: inline-flex;
  gap: 4px;
  align-items: center;
  min-height: 22px;
  padding: 1px 7px;
  font-size: 11px;
  color: var(--chat-ink-faint);
  cursor: pointer;
  background: transparent;
  border: 1px solid transparent;
  border-radius: 6px;
}
.tool-result-copy:hover { color: var(--chat-ink); background: var(--hover-tint); border-color: var(--chat-line); }
.tool-result-copy.is-copied { color: var(--tone-success-dot); }
.tool-result-inline {
  max-width: 15em;
  overflow: hidden;
  text-overflow: ellipsis;
  color: var(--chat-ink-faint);
}
.tool-detail-actions { display: flex; gap: 6px; }
.tool-detail-actions button {
  display: inline-flex;
  gap: 5px;
  align-items: center;
  min-height: 26px;
  padding: 2px 8px;
  font-size: 11.5px;
  color: var(--chat-ink, var(--ink));
  cursor: pointer;
  background: var(--chat-surface, var(--paper-raised));
  border: 1px solid var(--chat-line, var(--line));
  border-radius: 6px;
}
.tool-detail-actions button:hover { border-color: var(--chat-line-strong, var(--line-strong)); }
.tool-detail-actions button:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: 1px; }
.tool-plan { min-width: 0; margin-block: 4px; padding-block: 4px; border-block-start: 1px solid var(--line, var(--chat-line)); }
.tool-plan-heading { display: flex; gap: 6px; align-items: center; margin-block-end: 2px; font-size: 12px; font-weight: 600; color: var(--ink-soft, var(--chat-ink-soft)); }
.tool-plan-heading > span { flex: 0 0 14px; font-size: 14px; }
.tool-checklist { margin: 0; padding: 0; list-style: none; }
.tool-checklist li { display: grid; grid-template-columns: 14px minmax(0, 1fr) auto; gap: 6px; align-items: baseline; min-height: 23px; padding-inline-end: 6px; font-size: 12px; color: var(--ink-soft, var(--chat-ink-soft)); overflow-wrap: anywhere; }
.tool-checklist li > :first-child { color: var(--ink-faint, var(--chat-ink-faint)); }
.tool-checklist [data-status='in_progress'] > :first-child { color: var(--tone-info-dot); }
.tool-checklist [data-status='completed'] > :first-child { color: var(--tone-success-dot); }
.todo-state { font-size: 11px; color: var(--ink-faint, var(--chat-ink-faint)); }
@media (prefers-reduced-motion: reduce) {
  .tool-summary-chevron, .tool-detail-toggle .i-tabler-chevron-right { transition: none; }
}
</style>
