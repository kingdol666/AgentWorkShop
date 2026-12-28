<script setup lang="ts">
/**
 * 会话内统一 HITL 弹窗（2026-12-03）。
 *
 * 目标：把后端所有 harness 的 HITL 块消费成同一种人类交互面 ——
 *  - approval：批准 / 拒绝 / 取消（opencode 原生 once|always|reject 单列）；
 *  - question：单题/多题、单选/多选、自由文本（codex/opencode/omp）；
 *  - 兼容 omp-dialog / dcw-approval / codex / opencode / dsh / claude / qwen / hermes。
 *
 * 队列语义：一条一条处理；提交成功后自动切到下一条未处理项；“稍后处理”只收起当前项，
 * 不丢条目（时间线里的 HITL 卡仍可重新打开）。
 */
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue'
import { useHitlAnswer } from '@/app/composables/workshop/useHitlAnswer'
import { apiErrorMessage } from '@/app/utils/api-error'
import { narrowFetch } from '@/app/stores/workshop/narrow-fetch'
import type { AepHitlItem, AepHitlQuestion } from '#shared/workshop-protocol'

interface ApprovalPackageParam {
  nodeId?: string
  paramName?: string
  from?: number | null
  to?: number
  unit?: string
}

interface ApprovalPackage {
  name?: string
  rationale?: string
  params?: ApprovalPackageParam[]
}

interface ApprovalRow {
  id: string
  payload?: { schemaVersion?: number, packages?: ApprovalPackage[] }
}

const props = defineProps<{
  items: AepHitlItem[]
  paused?: boolean
}>()

const emit = defineEmits<{
  (e: 'closed'): void
  (e: 'openRuntime', item: AepHitlItem): void
}>()

const { t } = useI18n()
const {
  HITL_KINDS,
  synchronized,
  hitlKindLabel,
  permsKnown,
  canAnswer,
  isQuestion,
  isNativeOptionApproval,
  qFree,
  slotOf,
  isChosen,
  chooseOption,
  questionsOf,
  submitQuestion,
  submitNativeOption,
  submitApproval,
  submitCancel,
  policyLabel,
} = useHitlAnswer()

const bodyRef = ref<HTMLElement | null>(null)
const currentKey = ref<string | null>(null)
const dismissed = ref<string[]>([])
const submitting = ref(false)
const now = ref(Date.now())
const approvalChoices = ref<ApprovalPackage[]>([])
const choiceLoading = ref(false)
const choiceError = ref('')
const selectedChoice = ref<number>()
const comments = ref<Record<string, string>>({})
let choiceSeq = 0
let ticker: ReturnType<typeof setInterval> | null = null
let knownKeys: string[] = []

const keyOf = (item: Pick<AepHitlItem, 'kind' | 'id'>): string => `${item.kind}:${item.id}`

const current = computed<AepHitlItem | null>(() => {
  if (!currentKey.value) return null
  return props.items.find(item => keyOf(item) === currentKey.value) ?? null
})
const open = computed(() => {
  const item = current.value
  return !!item && !dismissed.value.includes(keyOf(item))
})
const pendingCount = computed(() => props.items.length)
const queueIndex = computed(() => {
  const item = current.value
  return item ? props.items.findIndex(row => keyOf(row) === keyOf(item)) + 1 : 0
})
const isQuestionCurrent = computed(() => (current.value ? isQuestion(current.value) : false))
const questions = computed<AepHitlQuestion[]>(() => (current.value ? questionsOf(current.value) : []))
const permsLoading = computed(() => (current.value ? !permsKnown(current.value) : false))
const waitingForSync = computed(() => props.paused || (!!current.value && !synchronized(current.value)))
const answerable = computed(() => {
  const item = current.value
  if (waitingForSync.value || !item || !HITL_KINDS.includes(item.kind) || !permsKnown(item)) return false
  return canAnswer(item)
})
const unknownEngine = computed(() => (current.value ? !HITL_KINDS.includes(current.value.kind) : false))
const nativeOptions = computed<string[]>(() => {
  const item = current.value
  return item && isNativeOptionApproval(item) ? (item.options ?? []) : []
})
/** 结构化整包审批：必须让人类选定方案序号，批准时携带 0 基 choice。 */
const structuredApproval = computed(() => {
  const item = current.value
  return !!item && item.kind === 'dcw-approval' && /^(?:recipe-propose|optimizer-recipe):/.test(item.nodeId ?? '')
})
const choiceReady = computed(() => !structuredApproval.value || (
  !choiceLoading.value && !choiceError.value && selectedChoice.value !== undefined && !!approvalChoices.value[selectedChoice.value]
))
const displayAgent = computed(() => (current.value?.agentName ?? 'Agent').replace(/·session·\d+$/, ''))
const detailText = computed(() => {
  const item = current.value
  if (!item) return ''
  const parts = [item.detail, item.message].map(part => String(part ?? '').trim()).filter(Boolean)
  return [...new Set(parts)].join('\n')
})
const policyText = computed(() => (current.value ? policyLabel(current.value) : ''))
const expiresIn = computed(() => {
  const at = current.value?.expiresAt
  if (!at) return null
  const atMs = new Date(at).getTime()
  return Number.isFinite(atMs) ? atMs - now.value : null
})
const expired = computed(() => expiresIn.value !== null && expiresIn.value <= 0)
const expiryText = computed(() => {
  if (expiresIn.value === null) return ''
  if (expiresIn.value <= 0) return t('chatSessions.hitl.expired')
  const sec = Math.ceil(expiresIn.value / 1000)
  const mm = Math.floor(sec / 60)
  const ss = String(sec % 60).padStart(2, '0')
  return t('chatSessions.hitl.expiry', { p0: `${mm}:${ss}` })
})

function pickNext(): void {
  const next = props.items.find(item => !dismissed.value.includes(keyOf(item)))
  currentKey.value = next ? keyOf(next) : null
}

function resetChoices(): void {
  choiceSeq += 1
  approvalChoices.value = []
  choiceLoading.value = false
  choiceError.value = ''
  selectedChoice.value = undefined
}

/** 从审批面板读取结构化 payload（packages）：Dcw approval item 本身不带 payload。 */
async function loadApprovalChoices(item: AepHitlItem): Promise<void> {
  if (!structuredApproval.value) {
    resetChoices()
    return
  }
  const seq = ++choiceSeq
  approvalChoices.value = []
  choiceError.value = ''
  choiceLoading.value = true
  try {
    const res = await narrowFetch<{ code: number | string, data?: { approvals?: ApprovalRow[] } }>(
      '/api/workshop/agent-tools/approvals?scope=pending',
    )
    if (seq !== choiceSeq) return
    const row = res?.data?.approvals?.find(candidate => candidate.id === item.id)
    const packages = Array.isArray(row?.payload?.packages) ? row!.payload!.packages! : []
    if (packages.length === 0) {
      choiceError.value = t('chatSessions.hitl.choiceMissing')
      return
    }
    approvalChoices.value = packages
    selectedChoice.value = undefined
  }
  catch (err) {
    if (seq !== choiceSeq) return
    choiceError.value = apiErrorMessage(err)
  }
  finally {
    if (seq === choiceSeq) choiceLoading.value = false
  }
}

watch(currentKey, () => {
  const item = current.value
  if (item) void loadApprovalChoices(item)
  else resetChoices()
}, { immediate: true })

watch(
  () => props.items.map(keyOf).join('|'),
  () => {
    const keys = props.items.map(keyOf)
    const fresh = keys.filter(key => !knownKeys.includes(key))
    knownKeys = keys
    dismissed.value = dismissed.value.filter(key => keys.includes(key))
    for (const key of Object.keys(comments.value)) {
      if (!keys.includes(key)) Reflect.deleteProperty(comments.value, key)
    }
    if (currentKey.value && !keys.includes(currentKey.value)) currentKey.value = null
    // 当前项被“稍后处理”时，新到达的 HITL 仍应主动弹出来（不打断正在看的弹窗）。
    const currentDismissed = !!currentKey.value && dismissed.value.includes(currentKey.value)
    if (!currentKey.value || (currentDismissed && fresh.length > 0)) pickNext()
  },
  { immediate: true },
)

watch(open, async (value) => {
  if (value) {
    now.value = Date.now()
    stopTicker()
    ticker = setInterval(() => {
      now.value = Date.now()
    }, 1000)
    await nextTick()
    focusFirst()
  }
  else {
    stopTicker()
    emit('closed')
  }
})

function stopTicker(): void {
  if (ticker) {
    clearInterval(ticker)
    ticker = null
  }
}

function focusFirst(): void {
  const root = bodyRef.value
  if (!root) return
  const textarea = root.querySelector<HTMLTextAreaElement>('textarea')
  if (textarea) {
    textarea.focus()
    return
  }
  const option = root.querySelector<HTMLButtonElement>('.shd-option')
  if (option) {
    option.focus()
    return
  }
  root.querySelector<HTMLButtonElement>('.shd-primary')?.focus()
}

function close(): void {
  const item = current.value
  if (!item || submitting.value) return
  dismissed.value = [...new Set([...dismissed.value, keyOf(item)])]
}

/** 供时间线卡片/测试重新打开某条待办（即使此前“稍后处理”过） */
function openItem(item: AepHitlItem): void {
  dismissed.value = dismissed.value.filter(key => key !== keyOf(item))
  currentKey.value = keyOf(item)
}

function advanceAfterAnswer(): void {
  currentKey.value = null
  nextTick(() => pickNext())
}

function slotFor(question: AepHitlQuestion): string {
  return current.value ? slotOf(current.value, question.id) : ''
}

function isChosenFor(question: AepHitlQuestion, label: string): boolean {
  return current.value ? isChosen(current.value, question, label) : false
}

function chooseFor(question: AepHitlQuestion, label: string): void {
  if (current.value && !submitting.value) chooseOption(current.value, question, label)
}

async function onSubmitQuestion(): Promise<void> {
  const item = current.value
  if (!item || !answerable.value || submitting.value || expired.value) return
  submitting.value = true
  try {
    if (await submitQuestion(item)) advanceAfterAnswer()
  }
  finally {
    submitting.value = false
  }
}

async function onApproval(confirmed: boolean): Promise<void> {
  const item = current.value
  if (!item || !answerable.value || submitting.value || expired.value) return
  if (confirmed && structuredApproval.value && !choiceReady.value) return
  const choice = confirmed && structuredApproval.value ? selectedChoice.value : undefined
  const comment = item.kind === 'dcw-approval' ? comments.value[keyOf(item)]?.trim() : undefined
  submitting.value = true
  try {
    if (await submitApproval(item, confirmed, choice, comment)) advanceAfterAnswer()
  }
  finally {
    submitting.value = false
  }
}

async function onNativeOption(response: string): Promise<void> {
  const item = current.value
  if (!item || !answerable.value || submitting.value || expired.value) return
  submitting.value = true
  try {
    if (await submitNativeOption(item, response)) advanceAfterAnswer()
  }
  finally {
    submitting.value = false
  }
}

async function onCancelRequest(): Promise<void> {
  const item = current.value
  if (!item || !answerable.value || submitting.value || expired.value) return
  submitting.value = true
  try {
    if (await submitCancel(item)) advanceAfterAnswer()
  }
  finally {
    submitting.value = false
  }
}

function nativeLabel(value: string): string {
  const normalized = value.toLowerCase()
  if (normalized === 'once' || normalized === 'allow_once' || normalized === 'allow-once') {
    return t('chatSessions.hitl.nativeOnce')
  }
  if (normalized === 'always' || normalized === 'allow_always' || normalized === 'allow-always') {
    return t('chatSessions.hitl.nativeAlways')
  }
  if (normalized.includes('reject') || normalized.includes('deny')) return t('chatSessions.hitl.nativeReject')
  return value
}

function textareaRows(question: AepHitlQuestion): number {
  if (question.options?.length) return 2
  const method = current.value?.method
  if (method === 'editor') return 6
  return 4
}

function textPlaceholder(question: AepHitlQuestion): string {
  return question.options?.length
    ? t('appHeader.hitlSupplementPlaceholder')
    : t('chatSessions.hitl.freeTextHint')
}

onBeforeUnmount(stopTicker)

defineExpose({ open: openItem, close })
</script>

<template>
  <a-modal
    :open="open"
    :width="580"
    :footer="null"
    :closable="false"
    :mask-closable="false"
    :keyboard="!submitting"
    centered
    wrap-class-name="shd-modal"
    @cancel="close"
  >
    <div
      v-if="current"
      class="shd"
    >
      <header class="shd-head">
        <span class="shd-icon"><span class="i-tabler-shield-exclamation" /></span>
        <div class="shd-head-main">
          <div class="shd-eyebrow">
            <span class="shd-kind">{{ hitlKindLabel(current.kind) }}</span>
            <span
              class="shd-reqtype"
              :data-type="isQuestionCurrent ? 'question' : 'approval'"
            >{{ isQuestionCurrent ? t('appHeader.hitlReqQuestion') : t('appHeader.hitlReqApproval') }}</span>
            <span class="shd-sep">·</span>
            <span>{{ t('chatSessions.hitl.from', { p0: displayAgent }) }}</span>
            <span class="shd-queue">{{ t('chatSessions.hitl.queue', { p0: queueIndex, p1: pendingCount }) }}</span>
          </div>
          <h2 class="shd-title">
            {{ current.title || (isQuestionCurrent ? t('appHeader.hitlReqQuestion') : t('appHeader.hitlReqApproval')) }}
          </h2>
        </div>
        <button
          type="button"
          class="shd-close"
          :title="t('chatSessions.hitl.later')"
          :aria-label="t('chatSessions.hitl.later')"
          :disabled="submitting"
          @click="close"
        >
          <span class="i-tabler-x" />
        </button>
      </header>

      <div
        ref="bodyRef"
        class="shd-body"
      >
        <p class="shd-hint">
          {{ isQuestionCurrent
            ? t('chatSessions.hitl.questionHint', { p0: displayAgent })
            : t('chatSessions.hitl.approvalHint', { p0: displayAgent }) }}
        </p>

        <div
          v-if="detailText"
          class="shd-detail-wrap"
        >
          <div class="shd-detail-label">
            {{ t('chatSessions.hitl.detail') }}
          </div>
          <pre class="shd-detail">{{ detailText }}</pre>
        </div>

        <div class="shd-meta">
          <span
            v-if="policyText"
            class="shd-policy"
          >
            <span class="i-tabler-shield-lock" /> {{ policyText }}
          </span>
          <span
            v-if="expiryText"
            class="shd-expiry"
            :class="{ 'is-expired': expired }"
          >{{ expiryText }}</span>
          <span
            v-if="pendingCount > 1"
            class="shd-more"
          >{{ t('chatSessions.hitl.pendingMore', { p0: pendingCount - 1 }) }}</span>
        </div>

        <div
          v-if="waitingForSync"
          class="shd-note"
          role="status"
        >
          {{ t('sessionThread.control.incomplete') }}
        </div>
        <div
          v-else-if="permsLoading"
          class="shd-note"
        >
          {{ t('chatSessions.hitl.permissionsLoading') }}
        </div>
        <div
          v-else-if="unknownEngine"
          class="shd-note"
        >
          {{ t('chatSessions.hitl.unknownEngine') }}
        </div>
        <div
          v-else-if="!answerable"
          class="shd-note"
        >
          {{ t('chatSessions.hitl.noPermission') }}
        </div>

        <!-- 提问：单题/多题、选项、自由文本 -->
        <div
          v-else-if="isQuestionCurrent"
          class="shd-questions"
        >
          <section
            v-for="(question, qi) in questions"
            :key="`${current.kind}:${current.id}:${question.id}:${qi}`"
            class="shd-q"
          >
            <div class="shd-q-head">
              <span
                v-if="questions.length > 1"
                class="shd-q-index"
              >{{ qi + 1 }}</span>
              <div class="shd-q-copy">
                <div
                  v-if="question.header"
                  class="shd-q-title"
                >
                  {{ question.header }}
                </div>
                <div class="shd-q-text">
                  {{ question.question }}
                </div>
                <div
                  v-if="question.multiSelect"
                  class="shd-q-multi"
                >
                  {{ t('chatSessions.hitl.multiHint') }}
                </div>
              </div>
            </div>

            <div
              v-if="question.options && question.options.length"
              class="shd-options"
            >
              <button
                v-for="option in question.options"
                :key="option.label"
                type="button"
                class="shd-option"
                :class="{ on: isChosenFor(question, option.label) }"
                :aria-pressed="isChosenFor(question, option.label)"
                :disabled="submitting"
                @click="chooseFor(question, option.label)"
              >
                <span class="shd-option-mark">
                  <span
                    v-if="isChosenFor(question, option.label)"
                    class="i-tabler-check"
                  />
                </span>
                <span class="shd-option-copy">
                  <span class="shd-option-label">{{ option.label }}</span>
                  <span
                    v-if="option.description"
                    class="shd-option-desc"
                  >{{ option.description }}</span>
                </span>
              </button>
            </div>

            <textarea
              v-if="!question.options || question.options.length === 0 || question.freeText"
              v-model="qFree[slotFor(question)]"
              class="shd-textarea"
              :rows="textareaRows(question)"
              :placeholder="textPlaceholder(question)"
              :disabled="submitting"
            />
          </section>
        </div>

        <!-- 审批：原生枚举（opencode once/always/reject）或批准/拒绝 -->
        <div
          v-else
          class="shd-approval"
        >
          <!-- 结构化整包审批：必须选定方案序号，批准才携带 choice -->
          <div
            v-if="structuredApproval"
            class="shd-choices"
          >
            <div class="shd-choices-head">
              {{ t('chatSessions.hitl.choosePackage') }}
            </div>
            <div
              v-if="choiceLoading"
              class="shd-note"
            >
              {{ t('chatSessions.hitl.choiceLoading') }}
            </div>
            <div
              v-else-if="choiceError"
              class="shd-note is-danger"
            >
              {{ t('chatSessions.hitl.choiceMissing') }}:{{ choiceError }}
            </div>
            <template v-else>
              <button
                v-for="(pkg, pi) in approvalChoices"
                :key="`${current.id}:${pi}`"
                type="button"
                class="shd-choice"
                :class="{ on: selectedChoice === pi }"
                :disabled="submitting"
                @click="selectedChoice = pi"
              >
                <span class="shd-choice-mark">{{ pi + 1 }}</span>
                <span class="shd-choice-copy">
                  <span class="shd-choice-name">{{ pkg.name || `方案 ${pi + 1}` }}</span>
                  <span
                    v-if="pkg.rationale"
                    class="shd-choice-rationale"
                  >{{ pkg.rationale }}</span>
                  <span class="shd-choice-params">
                    <span
                      v-for="(param, xi) in pkg.params ?? []"
                      :key="`${pi}:${xi}`"
                      class="shd-choice-param"
                    >{{ param.paramName || param.nodeId }} {{ param.from ?? '?' }} → {{ param.to }}{{ param.unit || '' }}</span>
                  </span>
                </span>
                <span class="shd-choice-radio">
                  <span
                    v-if="selectedChoice === pi"
                    class="i-tabler-check"
                  />
                </span>
              </button>
            </template>
          </div>
          <textarea
            v-if="current.kind === 'dcw-approval'"
            v-model="comments[keyOf(current)]"
            class="shd-textarea"
            rows="3"
            :aria-label="t('dcwDetail.apCommentPh')"
            :placeholder="t('dcwDetail.apCommentPh')"
            :disabled="submitting || expired"
          />
          <div
            v-if="nativeOptions.length"
            class="shd-native"
          >
            <button
              v-for="option in nativeOptions"
              :key="option"
              type="button"
              class="shd-native-option"
              :class="{ 'is-danger': option.toLowerCase().includes('reject') || option.toLowerCase().includes('deny') }"
              :disabled="submitting"
              @click="onNativeOption(option)"
            >
              <span class="shd-native-label">{{ nativeLabel(option) }}</span>
              <span
                v-if="nativeLabel(option) !== option"
                class="shd-native-raw"
              >{{ option }}</span>
            </button>
            <p class="shd-native-hint">
              {{ t('chatSessions.hitl.nativeHint', { p0: displayAgent }) }}
            </p>
          </div>
        </div>
      </div>

      <footer class="shd-foot">
        <button
          type="button"
          class="shd-link"
          @click="current && emit('openRuntime', current)"
        >
          {{ t('chatSessions.hitl.viewRuntime') }}
        </button>
        <span class="shd-spacer" />
        <template v-if="answerable">
          <button
            type="button"
            class="shd-link is-danger"
            :disabled="submitting"
            @click="onCancelRequest"
          >
            {{ t('chatSessions.hitl.cancelRequest') }}
          </button>
          <template v-if="isQuestionCurrent">
            <button
              type="button"
              class="shd-primary"
              :disabled="submitting || expired"
              @click="onSubmitQuestion"
            >
              <span
                v-if="submitting"
                class="i-tabler-loader-2 shd-spin"
              />
              {{ t('chatSessions.hitl.submit') }}
            </button>
          </template>
          <template v-else-if="!nativeOptions.length">
            <button
              type="button"
              class="shd-btn is-danger"
              :disabled="submitting || expired"
              @click="onApproval(false)"
            >
              {{ t('chatSessions.hitl.reject') }}
            </button>
            <button
              type="button"
              class="shd-primary"
              :disabled="submitting || expired || !choiceReady"
              @click="onApproval(true)"
            >
              <span
                v-if="submitting"
                class="i-tabler-loader-2 shd-spin"
              />
              {{ t('chatSessions.hitl.approve') }}
            </button>
          </template>
        </template>
      </footer>
    </div>
  </a-modal>
</template>

<style scoped>
.shd {
  /* a-modal 传送到 body，拿不到 workspace 根上的 --ws-accent；回落全局品牌色。 */
  --shd-accent: var(--ws-accent, var(--tone-info-dot, #3e5c7e));
  --shd-on-accent: var(--on-accent, #fff);
  display: flex;
  flex-direction: column;
  min-height: 0;
}
.shd-head {
  display: flex;
  gap: 12px;
  align-items: flex-start;
  padding: 20px 22px 14px;
  border-bottom: 1px solid var(--chat-line);
}
.shd-icon {
  display: grid;
  flex: 0 0 auto;
  place-items: center;
  width: 34px;
  height: 34px;
  font-size: 18px;
  color: var(--tone-warning-dot, #d4a017);
  background: color-mix(in srgb, var(--tone-warning-dot, #d4a017) 10%, transparent);
  border-radius: 10px;
}
.shd-head-main { flex: 1 1 auto; min-width: 0; }
.shd-eyebrow {
  display: flex;
  flex-wrap: wrap;
  gap: 5px;
  align-items: center;
  font-family: var(--font-mono);
  font-size: 9.5px;
  letter-spacing: 0.04em;
  color: var(--chat-ink-faint);
}
.shd-kind { color: var(--tone-warning-dot, #d4a017); }
.shd-reqtype {
  padding: 0 5px;
  font-family: var(--font-body);
  color: var(--tone-warning-dot, #d4a017);
  border: 1px solid color-mix(in srgb, var(--tone-warning-dot, #d4a017) 35%, var(--chat-line));
  border-radius: 999px;
}
.shd-reqtype[data-type='question'] {
  color: var(--tone-info-dot, #3b82f6);
  border-color: color-mix(in srgb, var(--tone-info-dot, #3b82f6) 35%, var(--chat-line));
}
.shd-sep { opacity: 0.55; }
.shd-queue {
  margin-left: auto;
  padding: 0 6px;
  color: var(--chat-ink-faint);
  border: 1px solid var(--chat-line);
  border-radius: 999px;
}
.shd-title {
  margin: 4px 0 0;
  overflow: hidden;
  font-size: 15px;
  font-weight: 650;
  line-height: 1.45;
  color: var(--chat-ink);
  text-overflow: ellipsis;
}
.shd-close {
  display: grid;
  flex: 0 0 auto;
  place-items: center;
  width: 28px;
  height: 28px;
  margin: -3px -5px 0 0;
  font-size: 16px;
  color: var(--chat-ink-faint);
  cursor: pointer;
  background: transparent;
  border: 0;
  border-radius: 7px;
}
.shd-close:hover { color: var(--chat-ink); background: var(--hover-tint); }
.shd-close:disabled { cursor: default; opacity: 0.4; }
.shd-body {
  max-height: min(58vh, 560px);
  padding: 15px 22px 6px;
  overflow-y: auto;
}
.shd-hint {
  margin: 0 0 12px;
  font-size: 12.5px;
  line-height: 1.65;
  color: var(--chat-ink-soft);
}
.shd-detail-wrap { margin-bottom: 12px; }
.shd-detail-label {
  margin-bottom: 4px;
  font-family: var(--font-mono);
  font-size: 9px;
  letter-spacing: 0.08em;
  color: var(--chat-ink-faint);
  text-transform: uppercase;
}
.shd-detail {
  max-height: 150px;
  padding: 9px 11px;
  margin: 0;
  overflow: auto;
  font-family: var(--font-mono);
  font-size: 11px;
  line-height: 1.6;
  color: var(--chat-ink-soft);
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  background: var(--chat-canvas);
  border: 1px solid var(--chat-line);
  border-radius: 8px;
}
.shd-meta {
  display: flex;
  flex-wrap: wrap;
  gap: 9px;
  align-items: center;
  margin-bottom: 13px;
  font-size: 10px;
  color: var(--chat-ink-faint);
}
.shd-policy { display: inline-flex; gap: 4px; align-items: center; }
.shd-expiry { font-family: var(--font-mono); }
.shd-expiry.is-expired { color: var(--tone-danger-dot); }
.shd-more { margin-left: auto; }
.shd-note {
  padding: 12px 13px;
  font-size: 12px;
  line-height: 1.6;
  color: var(--chat-ink-soft);
  background: var(--chat-canvas);
  border: 1px dashed var(--chat-line-strong);
  border-radius: 9px;
}
.shd-questions { display: flex; flex-direction: column; gap: 17px; }
.shd-q { display: flex; flex-direction: column; gap: 9px; }
.shd-q-head { display: flex; gap: 8px; align-items: flex-start; }
.shd-q-index {
  display: grid;
  flex: 0 0 auto;
  place-items: center;
  width: 20px;
  height: 20px;
  margin-top: 1px;
  font-family: var(--font-mono);
  font-size: 10px;
  color: var(--chat-ink-soft);
  background: var(--chat-canvas);
  border: 1px solid var(--chat-line);
  border-radius: 6px;
}
.shd-q-copy { min-width: 0; }
.shd-q-title { font-size: 12.5px; font-weight: 650; color: var(--chat-ink); }
.shd-q-text { margin-top: 2px; font-size: 12.5px; line-height: 1.6; color: var(--chat-ink-soft); }
.shd-q-multi { margin-top: 2px; font-size: 10px; color: var(--chat-ink-faint); }
.shd-options { display: flex; flex-direction: column; gap: 6px; }
.shd-option {
  display: flex;
  gap: 9px;
  align-items: flex-start;
  width: 100%;
  padding: 8px 10px;
  font-family: var(--font-body);
  text-align: left;
  cursor: pointer;
  background: var(--chat-surface);
  border: 1px solid var(--chat-line);
  border-radius: 8px;
  transition: border-color var(--transition-fast), background var(--transition-fast);
}
.shd-option:hover { background: var(--hover-tint); border-color: var(--chat-line-strong); }
.shd-option.on {
  background: color-mix(in srgb, var(--shd-accent) 6%, var(--chat-surface));
  border-color: color-mix(in srgb, var(--shd-accent) 55%, var(--chat-line));
}
.shd-option:disabled { cursor: default; opacity: 0.65; }
.shd-option-mark {
  display: grid;
  flex: 0 0 auto;
  place-items: center;
  width: 17px;
  height: 17px;
  margin-top: 1px;
  font-size: 11px;
  color: var(--shd-on-accent);
  border: 1px solid var(--chat-line-strong);
  border-radius: 5px;
}
.shd-option.on .shd-option-mark { background: var(--shd-accent); border-color: var(--shd-accent); }
.shd-option-copy { display: flex; flex-direction: column; gap: 2px; min-width: 0; }
.shd-option-label { font-size: 12.5px; line-height: 1.5; color: var(--chat-ink); }
.shd-option-desc { font-size: 11px; line-height: 1.5; color: var(--chat-ink-faint); }
.shd-textarea {
  width: 100%;
  padding: 9px 11px;
  font-family: var(--font-body);
  font-size: 12.5px;
  line-height: 1.65;
  color: var(--chat-ink);
  resize: vertical;
  background: var(--chat-surface);
  border: 1px solid var(--chat-line);
  border-radius: 8px;
  outline: none;
}
.shd-textarea:focus { border-color: var(--shd-accent); }
.shd-approval { display: flex; flex-direction: column; gap: 8px; }
.shd-choices { display: flex; flex-direction: column; gap: 7px; }
.shd-choices-head {
  font-family: var(--font-mono);
  font-size: 9px;
  letter-spacing: 0.08em;
  color: var(--chat-ink-faint);
  text-transform: uppercase;
}
.shd-note.is-danger { color: var(--tone-danger-dot); border-color: color-mix(in srgb, var(--tone-danger-dot) 32%, var(--chat-line)); }
.shd-choice {
  display: flex;
  gap: 10px;
  align-items: flex-start;
  width: 100%;
  padding: 10px 11px;
  font-family: var(--font-body);
  text-align: left;
  cursor: pointer;
  background: var(--chat-surface);
  border: 1px solid var(--chat-line);
  border-radius: 9px;
}
.shd-choice:hover { background: var(--hover-tint); border-color: var(--chat-line-strong); }
.shd-choice.on {
  background: color-mix(in srgb, var(--shd-accent) 6%, var(--chat-surface));
  border-color: color-mix(in srgb, var(--shd-accent) 55%, var(--chat-line));
}
.shd-choice:disabled { cursor: default; opacity: 0.6; }
.shd-choice-mark {
  display: grid;
  flex: 0 0 auto;
  place-items: center;
  width: 20px;
  height: 20px;
  font-family: var(--font-mono);
  font-size: 10px;
  color: var(--chat-ink-soft);
  background: var(--chat-canvas);
  border: 1px solid var(--chat-line);
  border-radius: 6px;
}
.shd-choice.on .shd-choice-mark { color: var(--shd-on-accent); background: var(--shd-accent); border-color: var(--shd-accent); }
.shd-choice-copy { display: flex; flex: 1 1 auto; flex-direction: column; gap: 3px; min-width: 0; }
.shd-choice-name { font-size: 12.5px; font-weight: 650; color: var(--chat-ink); }
.shd-choice-rationale { font-size: 11px; line-height: 1.55; color: var(--chat-ink-faint); }
.shd-choice-params { display: flex; flex-wrap: wrap; gap: 5px; margin-top: 2px; }
.shd-choice-param {
  padding: 1px 6px;
  font-family: var(--font-mono);
  font-size: 9.5px;
  color: var(--chat-ink-soft);
  background: var(--chat-canvas);
  border: 1px solid var(--chat-line);
  border-radius: 999px;
}
.shd-choice-radio {
  display: grid;
  flex: 0 0 auto;
  place-items: center;
  width: 18px;
  height: 18px;
  font-size: 11px;
  color: var(--shd-on-accent);
  border: 1px solid var(--chat-line-strong);
  border-radius: 50%;
}
.shd-choice.on .shd-choice-radio { background: var(--shd-accent); border-color: var(--shd-accent); }
.shd-native { display: flex; flex-direction: column; gap: 7px; }
.shd-native-option {
  display: flex;
  gap: 8px;
  align-items: baseline;
  width: 100%;
  padding: 10px 12px;
  font-family: var(--font-body);
  text-align: left;
  cursor: pointer;
  background: var(--chat-surface);
  border: 1px solid var(--chat-line);
  border-radius: 9px;
}
.shd-native-option:hover { background: var(--hover-tint); border-color: var(--chat-line-strong); }
.shd-native-option.is-danger { color: var(--tone-danger-dot); }
.shd-native-option.is-danger:hover { background: color-mix(in srgb, var(--tone-danger-dot) 6%, transparent); }
.shd-native-option:disabled { cursor: default; opacity: 0.55; }
.shd-native-label { font-size: 12.5px; font-weight: 600; color: inherit; }
.shd-native-raw { margin-left: auto; font-family: var(--font-mono); font-size: 9.5px; color: var(--chat-ink-faint); }
.shd-native-hint { margin: 2px 2px 0; font-size: 10.5px; line-height: 1.55; color: var(--chat-ink-faint); }
.shd-approval-note {
  display: flex;
  gap: 7px;
  align-items: flex-start;
  padding: 9px 11px;
  font-size: 11.5px;
  line-height: 1.6;
  color: var(--chat-ink-faint);
  background: var(--chat-canvas);
  border-radius: 8px;
}
.shd-foot {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  align-items: center;
  padding: 13px 22px 18px;
  border-top: 1px solid var(--chat-line);
}
.shd-spacer { flex: 1 1 auto; }
.shd-link {
  padding: 3px 0;
  font-size: 11px;
  color: var(--chat-ink-faint);
  cursor: pointer;
  background: transparent;
  border: 0;
}
.shd-link:hover { color: var(--chat-ink); }
.shd-link.is-danger { margin-right: 4px; color: color-mix(in srgb, var(--tone-danger-dot) 82%, var(--chat-ink)); }
.shd-link:disabled { cursor: default; opacity: 0.45; }
.shd-btn,
.shd-primary {
  display: inline-flex;
  gap: 6px;
  align-items: center;
  padding: 6px 15px;
  font-family: var(--font-body);
  font-size: 12.5px;
  font-weight: 550;
  color: var(--chat-ink-soft);
  cursor: pointer;
  background: var(--chat-surface);
  border: 1px solid var(--chat-line-strong);
  border-radius: 8px;
}
.shd-btn:hover { color: var(--chat-ink); background: var(--hover-tint); }
.shd-btn.is-danger { color: var(--tone-danger-dot); border-color: color-mix(in srgb, var(--tone-danger-dot) 32%, var(--chat-line)); }
.shd-primary {
  color: var(--shd-on-accent);
  background: var(--shd-accent);
  border-color: var(--shd-accent);
}
.shd-primary:hover { filter: brightness(1.06); }
.shd-btn:disabled,
.shd-primary:disabled { cursor: default; opacity: 0.5; }
.shd-spin { animation: shd-spin 1s linear infinite; }
@keyframes shd-spin { to { transform: rotate(360deg); } }

@media (max-width: 620px) {
  .shd-head { padding: 16px 16px 12px; }
  .shd-body { padding: 13px 16px 4px; }
  .shd-foot { padding: 11px 16px 15px; }
  .shd-queue { margin-left: 0; }
  .shd-more { margin-left: 0; }
}
</style>

<style>
/* a-modal 默认外壳会带 20px 内边距/标题栏；这里只保留自定义内容。 */
.shd-modal .ant-modal-content {
  padding: 0;
  overflow: hidden;
  background: var(--chat-surface);
  border: 1px solid var(--chat-line);
  border-radius: 14px;
  box-shadow: 0 24px 80px rgb(0 0 0 / 22%);
}
.shd-modal .ant-modal-body { padding: 0; }
.shd-modal .ant-modal-close { display: none; }
@media (max-width: 620px) {
  .shd-modal { max-width: calc(100vw - 24px); margin: 0 auto; }
}
</style>
