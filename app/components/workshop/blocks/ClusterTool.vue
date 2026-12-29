<script setup lang="ts">
import { computed, effectScope, inject, ref, watch } from 'vue'
import { isAgentToolBlock } from '#shared/agent-blocks'
import { TOOL_META, type EventBlock } from '@/app/composables/workshop/useEventBlocks'
import { projectToolCalls, type ToolCallRow } from '@/app/composables/workshop/event-blocks/tool-calls'
import { summarizeToolCalls, toolViewOf, type ToolView } from '@/app/composables/workshop/event-blocks/tool-files'
import { timestampMs } from '@/app/composables/workshop/event-blocks/text-utils'
import { useCopyFeedback } from '@/app/composables/workshop/useCopyFeedback'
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

const calls = computed<CallRow[]>(() => projectToolCalls(events.value, props.block.settled).map((call) => {
  const summary = call.resultSummary
  const result = summary
    ? t(`workshopActivity.resultSummary.${summary.kind}`, { n: 'count' in summary ? summary.count : 0 })
    : (call.state === 'error' ? (call.errorText ?? call.result) : call.result)
  const view = toolViewOf(call)
  return {
    ...call,
    view,
    result,
    hasDetails: Boolean(call.args || result || call.errorText || view.filePath || call.diff),
  }
}))

const summary = computed(() => summarizeToolCalls(calls.value))
const state = computed(() => {
  if (summary.value.errorCount) return 'error'
  if (summary.value.runningCount) return 'running'
  if (summary.value.unknownCount) return 'unknown'
  return 'ok'
})
const summaryParts = computed(() => {
  const items: string[] = []
  if (summary.value.errorCount) items.push(t('workshopActivity.toolCounts.error', { n: summary.value.errorCount }))
  if (summary.value.unknownCount) items.push(t('workshopActivity.toolCounts.unknown', { n: summary.value.unknownCount }))
  if (summary.value.runningCount) items.push(t('workshopActivity.toolCounts.running', { n: summary.value.runningCount }))
  const lookedAt = summary.value.readCount + summary.value.searchCount
  if (lookedAt) items.push(t('workshopActivity.summaryRead', { n: lookedAt }))
  if (summary.value.commandCount) items.push(t('workshopActivity.summaryCommand', { n: summary.value.commandCount }))
  if (summary.value.editedFileCount) items.push(t('workshopActivity.summaryEdited', { n: summary.value.editedFileCount }))
  if (summary.value.otherCount) items.push(t('workshopActivity.toolCounts.ok', { n: summary.value.otherCount }))
  return items
})
const summaryText = computed(() => summaryParts.value.join(locale.value.startsWith('zh') ? '，' : ', '))

const preference = ref<boolean>()
const expanded = computed(() => preference.value ?? (state.value !== 'ok' || calls.value.some(call => !!call.view.filePath || !!call.todos?.length)))

const detailSeq = ref<number | null>(null)
function toggleDetails(call: CallRow): void {
  if (!call.hasDetails) return
  preference.value = true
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
watch(() => summary.value.runningCount > 0, (running, _, onCleanup) => {
  if (!running) return
  const clock = effectScope()
  clock.run(() => useVisibleInterval(() => {
    now.value = Date.now()
  }, 1000, { bgMs: 30_000 }))
  onCleanup(() => clock.stop())
}, { immediate: true })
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
  if (call.state === 'error' || call.state === 'unknown') return call.tool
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

const { copied: copiedSeq, copyText } = useCopyFeedback<number>(1500)
async function copyResult(call: CallRow): Promise<void> {
  const value = resultOf(call)
  if (!value) return
  await copyText(value, call.seq)
}
</script>

<template>
  <div
    v-if="calls.length"
    class="tool-cluster"
    :data-state="state"
  >
    <button
      type="button"
      class="tool-summary"
      :aria-expanded="expanded"
      @click="preference = !expanded"
    >
      <span
        class="tool-summary-icon"
        :class="stateIcon[state]"
        aria-hidden="true"
      />
      <span class="tool-summary-text">{{ summaryText }}</span>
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
            :disabled="!call.hasDetails"
            :aria-expanded="!call.view.filePath && call.hasDetails ? detailSeq === call.seq : undefined"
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
                v-else-if="call.state === 'running' || call.state === 'ok'"
                class="tool-other-name"
              >{{ call.tool }}</span>
              <span
                v-if="call.state === 'ok' && hasDiffStat(call)"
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
                v-if="inlineResultOf(call)"
                class="tool-state-text tool-result-inline"
                :title="inlineResultOf(call)"
              >
                {{ $t(`workshopActivity.toolState.${call.state}`) }}<template v-if="elapsedOf(call)">
                  · {{ elapsedOf(call) }}
                </template> · {{ inlineResultOf(call) }}
              </span>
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
  container: calls / inline-size;
  min-width: 0;
  margin-block: 6px;
  color: var(--chat-ink-soft);
  background: color-mix(in srgb, var(--chat-surface-raised) 55%, var(--chat-surface));
  border: 1px solid var(--chat-line);
  border-radius: var(--radius-shell);
}
.tool-summary {
  display: flex;
  gap: 7px;
  align-items: center;
  width: 100%;
  min-height: 38px;
  padding: 6px 11px;
  font: 500 13px/1.5 var(--font-body);
  color: var(--chat-ink-soft, var(--ink-soft));
  text-align: start;
  cursor: pointer;
  background: transparent;
  border: 0;
  border-radius: inherit;
}
.tool-summary:hover { color: var(--chat-ink, var(--ink)); background: var(--hover-tint, color-mix(in srgb, var(--chat-ink) 5%, transparent)); }
.tool-summary:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: -1px; }
.tool-summary-icon { flex: none; font-size: 16px; color: var(--chat-ink-soft); }
.tool-cluster[data-state='ok'] .tool-summary-icon { color: var(--tone-success-dot); }
.tool-cluster[data-state='error'] .tool-summary-icon { color: var(--tone-danger-dot); }
.tool-cluster[data-state='unknown'] .tool-summary-icon { color: var(--tone-warning-dot); }
.tool-cluster[data-state='running'] .tool-summary-icon { color: var(--tone-info-dot); }
.tool-summary-text {
  flex: 1 1 auto;
  min-width: 0;
  font-weight: 600;
  overflow-wrap: anywhere;
  font-variant-numeric: tabular-nums;
}
.tool-summary-chevron { flex: none; font-size: 15px; color: var(--chat-ink-faint); transition: transform 140ms ease; }
.tool-summary-chevron.is-open { transform: rotate(90deg); }
.tool-list { min-width: 0; padding: 4px 7px 7px; border-top: 1px solid var(--chat-line); }
.tool-call { min-width: 0; }
.tool-row {
  display: flex;
  gap: 2px;
  align-items: center;
  min-height: 34px;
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
  min-height: 34px;
  padding: 2px 5px;
  font: inherit;
  color: inherit;
  text-align: start;
  cursor: pointer;
  background: transparent;
  border: 0;
  border-radius: 6px;
}
.tool-main-btn:disabled { cursor: default; }
.tool-main-btn:focus-visible, .tool-detail-toggle:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: -1px; }
.tool-icon { flex: none; font-size: 14px; color: var(--chat-ink-faint, var(--ink-faint)); }
.tool-call[data-state='error'] .tool-icon { color: var(--tone-danger-dot); }
.tool-label { display: flex; gap: 5px; align-items: baseline; min-width: 0; overflow: hidden; white-space: nowrap; }
.tool-action { flex: 0 1 auto; min-width: 0; overflow: hidden; font-size: 13px; color: var(--chat-ink-soft); text-overflow: ellipsis; }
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
.tool-state { display: inline-flex; gap: 4px; align-items: center; min-width: 0; font-size: 12px; color: var(--chat-ink-soft); }
.tool-state > span:first-child { flex: none; font-size: 14px; color: var(--call-tone, var(--ink-faint)); }
.tool-call[data-state='ok'] .tool-state { --call-tone: var(--tone-success-dot); }
.tool-call[data-state='error'] .tool-state { --call-tone: var(--tone-danger-dot); }
.tool-call[data-state='running'] .tool-state { --call-tone: var(--tone-info-dot); }
.tool-call[data-state='unknown'] .tool-state { --call-tone: var(--tone-warning-dot); }
.tool-state-text { min-width: 0; overflow: hidden; font-variant-numeric: tabular-nums; text-overflow: ellipsis; white-space: nowrap; }
.tool-detail-toggle {
  display: inline-grid;
  flex: none;
  place-items: center;
  width: 30px;
  height: 32px;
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
  grid-template-columns: minmax(0, 1fr);
  gap: 10px;
  min-width: 0;
  padding: 10px 12px;
  margin: 2px 4px 8px 22px;
  background: var(--chat-surface);
  border: 1px solid var(--chat-line, var(--line));
  border-radius: 10px;
}
.tool-detail-block { display: grid; gap: 4px; min-width: 0; }
.tool-detail-label {
  font-size: 12px;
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
  font-size: 12px;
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
  max-width: min(15em, 34cqi);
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
@container calls (max-width: 470px) {
  .tool-main-btn { grid-template-columns: 15px minmax(0, 1fr); gap: 2px 7px; padding-block: 6px; }
  .tool-state { grid-column: 2; }
  .tool-result-inline { max-width: 100%; }
  .tool-detail { padding: 9px; margin-inline: 0; }
}
@media (pointer: coarse) {
  .tool-summary, .tool-detail-toggle, .tool-main-btn, .tool-result-copy, .tool-detail-actions button { min-height: 44px; }
  .tool-detail-toggle { min-width: 44px; }
}
@media (prefers-reduced-motion: reduce) {
  .tool-summary-chevron, .tool-detail-toggle .i-tabler-chevron-right { transition: none; }
}
</style>
