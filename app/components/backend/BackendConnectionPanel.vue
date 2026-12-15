<script setup lang="ts">
/**
 * 后端连接状态面板(全局横幅与顶栏弹层共用)。
 * 重启属于会中断在途任务的高影响动作:必须在本组件内就地二次确认,取消不发任何 IPC。
 */
import { useBackendConnectionStore } from '~/stores/workshop/backend'

const props = withDefaults(defineProps<{
  detailed?: boolean
  variant?: 'banner' | 'popover'
}>(), {
  detailed: false,
  variant: 'popover',
})

const store = useBackendConnectionStore()
const { t } = useI18n()

const confirmingRestart = ref(false)
const actionError = ref('')

const statusText = computed(() => t(`backendConnection.status.${store.status}`))

const title = computed(() => {
  if (store.status === 'online') {
    return props.variant === 'banner'
      ? t('backendConnection.banner.reconnectedTitle')
      : t('backendConnection.banner.onlineTitle')
  }
  if (store.status === 'restarting') return t('backendConnection.banner.restartingTitle')
  if (store.status === 'offline') return t('backendConnection.banner.offlineTitle')
  if (store.status === 'degraded') return t('backendConnection.banner.degradedTitle')
  return t('backendConnection.status.checking')
})

const description = computed(() => {
  if (store.status === 'online') {
    if (props.variant !== 'banner') return store.latencyMs != null
      ? t('backendConnection.banner.onlineHealthy') + ` · ${t('backendConnection.details.ms', { n: store.latencyMs })}`
      : t('backendConnection.banner.onlineHealthy')
    return store.latencyMs != null
      ? t('backendConnection.banner.reconnectedDesc', { ms: store.latencyMs })
      : t('backendConnection.banner.onlineHealthy')
  }
  if (store.status === 'restarting') return t('backendConnection.banner.restartingDesc')
  if (store.status === 'degraded') {
    if (store.lastErrorCode === 'WORKSHOP_STARTING') return t('backendConnection.banner.degradedStarting')
    if (store.lastErrorCode === 'SLOW') return t('backendConnection.banner.degradedSlow')
    if (store.lastErrorCode === 'TIMEOUT') return t('backendConnection.banner.degradedTimeout')
    return t('backendConnection.banner.degradedNetwork')
  }
  if (store.status === 'offline') {
    const text = store.lastErrorCode === 'TIMEOUT'
      ? t('backendConnection.banner.timeoutDesc', { n: Math.max(1, store.retryCount) })
      : t('backendConnection.banner.offlineDesc', { n: Math.max(1, store.retryCount) })
    return text
  }
  return t('backendConnection.banner.checkingDesc')
})

const latencyLabel = computed(() =>
  store.latencyMs != null ? t('backendConnection.details.ms', { n: store.latencyMs }) : t('backendConnection.details.never'))

function formatUptime(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return t('backendConnection.details.never')
  const seconds = Math.floor(ms / 1000)
  if (seconds < 60) return `${seconds}s`
  const minutes = Math.floor(seconds / 60)
  if (minutes < 60) return `${minutes}m ${seconds % 60}s`
  const hours = Math.floor(minutes / 60)
  return `${hours}h ${minutes % 60}m`
}

function formatTime(ts: number): string {
  if (!ts) return t('backendConnection.details.never')
  try {
    return new Date(ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })
  }
  catch {
    return t('backendConnection.details.never')
  }
}

const desktopStateLabel = computed(() => {
  const state = store.desktop.state
  if (!state) return ''
  return t(`backendConnection.desktopState.${state}`)
})

async function reconnectNow(): Promise<void> {
  actionError.value = ''
  await store.reconnectNow()
}

function askRestart(): void {
  actionError.value = ''
  confirmingRestart.value = true
}

function cancelRestart(): void {
  // 取消零请求:只收起确认区,不触发 IPC/探活。
  confirmingRestart.value = false
}

async function confirmRestart(): Promise<void> {
  confirmingRestart.value = false
  actionError.value = ''
  const result = await store.restartBackend()
  if (!result.ok && result.error && result.error !== 'desktop_only') actionError.value = result.error
}

const showActions = computed(() => props.variant === 'banner'
  ? store.status !== 'online'
  : true)

const bannerMode = computed(() => props.variant === 'banner')
</script>

<template>
  <div
    class="backend-panel"
    :class="[`is-${store.status}`, { 'is-banner': bannerMode, 'is-detailed': detailed }]"
    data-testid="backend-connection-panel"
  >
    <div class="panel-head">
      <span
        class="panel-dot"
        aria-hidden="true"
      />
      <div class="panel-copy">
        <div class="panel-title">
          {{ title }}
        </div>
        <div class="panel-desc">
          {{ description }}
        </div>
      </div>
      <span
        v-if="bannerMode"
        class="panel-badge"
        role="status"
      >{{ statusText }}</span>
    </div>

    <div
      v-if="!bannerMode && store.lastError && store.status !== 'online' && store.lastErrorCode !== 'WORKSHOP_STARTING'"
      class="panel-error"
    >
      {{ t('backendConnection.banner.lastError', { error: store.lastError }) }}
    </div>

    <dl
      v-if="detailed"
      class="panel-details"
    >
      <div>
        <dt>{{ t('backendConnection.details.latency') }}</dt>
        <dd>{{ latencyLabel }}</dd>
      </div>
      <div>
        <dt>{{ t('backendConnection.details.version') }}</dt>
        <dd>{{ store.version || t('backendConnection.details.never') }}</dd>
      </div>
      <div>
        <dt>{{ t('backendConnection.details.uptime') }}</dt>
        <dd>{{ formatUptime(store.uptimeMs) }}</dd>
      </div>
      <div>
        <dt>{{ t('backendConnection.details.lag') }}</dt>
        <dd>{{ store.lagMs ? t('backendConnection.details.ms', { n: store.lagMs }) : t('backendConnection.details.never') }}</dd>
      </div>
      <div>
        <dt>{{ t('backendConnection.details.lastOk') }}</dt>
        <dd>{{ formatTime(store.lastOkAt) }}</dd>
      </div>
      <div>
        <dt>{{ t('backendConnection.details.failures') }}</dt>
        <dd>{{ t('backendConnection.details.times', { n: store.consecutiveFailures }) }}</dd>
      </div>
      <div v-if="store.desktop.state">
        <dt>{{ t('backendConnection.details.desktop') }}</dt>
        <dd>
          <span>{{ desktopStateLabel }}</span>
          <span v-if="store.desktop.port"> · {{ t('backendConnection.details.port') }} {{ store.desktop.port }}</span>
        </dd>
      </div>
    </dl>

    <div
      v-if="actionError"
      class="panel-action-error"
      role="alert"
    >
      {{ actionError }}
    </div>

    <div
      v-if="confirmingRestart"
      class="restart-confirm"
      role="alertdialog"
      aria-live="assertive"
      data-testid="backend-restart-confirm"
    >
      <p>{{ t('backendConnection.banner.restartHint') }}</p>
      <div class="panel-actions">
        <button
          type="button"
          class="bc-btn danger"
          data-testid="backend-restart-confirm-btn"
          :disabled="store.restarting"
          @click="confirmRestart"
        >
          {{ t('backendConnection.banner.confirmRestart') }}
        </button>
        <button
          type="button"
          class="bc-btn"
          data-testid="backend-restart-cancel-btn"
          @click="cancelRestart"
        >
          {{ t('backendConnection.banner.cancel') }}
        </button>
      </div>
    </div>

    <div
      v-else-if="showActions"
      class="panel-actions"
    >
      <button
        type="button"
        class="bc-btn primary"
        data-testid="backend-reconnect-btn"
        :disabled="store.probing || store.restarting"
        @click="reconnectNow"
      >
        {{ store.probing ? t('backendConnection.banner.retrying') : t('backendConnection.banner.retryNow') }}
      </button>
      <button
        v-if="store.canRestartBackend && !store.restarting"
        type="button"
        class="bc-btn"
        data-testid="backend-restart-btn"
        @click="askRestart"
      >
        {{ t('backendConnection.banner.restart') }}
      </button>
      <span
        v-if="bannerMode && !store.canRestartBackend"
        class="panel-hint"
      >{{ t('backendConnection.banner.desktopOnly') }}</span>
    </div>
  </div>
</template>

<style scoped>
.backend-panel {
  display: flex;
  flex-direction: column;
  gap: 10px;
  color: var(--chat-ink, var(--ink));
}

.panel-head {
  display: flex;
  gap: 10px;
  align-items: flex-start;
}

.panel-dot {
  flex: none;
  width: 9px;
  height: 9px;
  margin-top: 5px;
  border-radius: 50%;
  background: var(--tone-warning-dot);
  box-shadow: 0 0 0 3px color-mix(in srgb, var(--tone-warning-dot) 18%, transparent);
}

.is-offline .panel-dot,
.is-restarting .panel-dot {
  background: var(--tone-danger-dot);
  box-shadow: 0 0 0 3px color-mix(in srgb, var(--tone-danger-dot) 18%, transparent);
}

.is-online .panel-dot {
  background: var(--tone-success-dot);
  box-shadow: 0 0 0 3px color-mix(in srgb, var(--tone-success-dot) 18%, transparent);
}

.is-checking .panel-dot {
  background: var(--tone-neutral-dot);
}

.is-degraded .panel-dot {
  animation: bc-pulse 1.3s ease-in-out infinite;
}

@keyframes bc-pulse {
  50% { opacity: 0.45; }
}

.panel-copy {
  flex: 1 1 auto;
  min-width: 0;
}

.panel-title {
  font-size: 13px;
  font-weight: 600;
  line-height: 1.35;
  color: var(--chat-ink, var(--ink));
}

.panel-desc {
  margin-top: 2px;
  font-size: 12px;
  line-height: 1.5;
  color: var(--chat-ink-soft, var(--ink-soft));
}

.panel-badge {
  flex: none;
  padding: 2px 8px;
  font-size: 11px;
  font-weight: 500;
  color: var(--tone-warning-dot);
  background: color-mix(in srgb, var(--tone-warning-dot) 12%, transparent);
  border-radius: 999px;
}

.is-offline .panel-badge,
.is-restarting .panel-badge {
  color: var(--tone-danger-dot);
  background: color-mix(in srgb, var(--tone-danger-dot) 12%, transparent);
}

.is-online .panel-badge {
  color: var(--tone-success-dot);
  background: color-mix(in srgb, var(--tone-success-dot) 12%, transparent);
}

.panel-details {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 6px 12px;
  padding: 9px 10px;
  margin: 0;
  font-size: 11.5px;
  background: var(--chat-surface-raised, var(--paper-deep));
  border: 1px solid var(--chat-line);
  border-radius: 8px;
}

.panel-details > div {
  display: flex;
  justify-content: space-between;
  gap: 8px;
  min-width: 0;
}

.panel-details dt {
  color: var(--chat-ink-faint, var(--ink-faint));
  white-space: nowrap;
}

.panel-details dd {
  margin: 0;
  overflow: hidden;
  color: var(--chat-ink, var(--ink));
  text-overflow: ellipsis;
  white-space: nowrap;
}

.panel-error,
.panel-action-error {
  font-size: 11.5px;
  line-height: 1.45;
  color: var(--tone-danger-dot);
}

.restart-confirm {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 9px 10px;
  background: color-mix(in srgb, var(--tone-danger-dot) 8%, transparent);
  border: 1px solid color-mix(in srgb, var(--tone-danger-dot) 28%, transparent);
  border-radius: 8px;
}

.restart-confirm p {
  margin: 0;
  font-size: 12px;
  line-height: 1.5;
  color: var(--chat-ink, var(--ink));
}

.panel-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  align-items: center;
}

.bc-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-height: 28px;
  padding: 0 11px;
  font-size: 12px;
  font-weight: 500;
  color: var(--chat-ink, var(--ink));
  cursor: pointer;
  background: var(--chat-surface, var(--paper-raised));
  border: 1px solid var(--chat-line-strong, var(--line-strong));
  border-radius: 7px;
  transition: background-color 120ms ease-out, border-color 120ms ease-out;
}

.bc-btn:hover:not(:disabled) {
  background: var(--paper-deep);
}

.bc-btn.primary {
  color: var(--on-accent);
  background: var(--accent);
  border-color: var(--accent);
}

.bc-btn.primary:hover:not(:disabled) {
  background: var(--accent-strong);
}

.bc-btn.danger {
  color: var(--on-accent);
  background: var(--tone-danger-dot);
  border-color: var(--tone-danger-dot);
}

.bc-btn:disabled {
  cursor: default;
  opacity: 0.55;
}

.bc-btn:focus-visible {
  outline: 2px solid var(--focus-ring);
  outline-offset: 2px;
}

.panel-hint {
  font-size: 11.5px;
  color: var(--chat-ink-faint, var(--ink-faint));
}

.is-banner .panel-title {
  font-size: 13.5px;
}

@media (max-width: 639px) {
  .panel-details {
    grid-template-columns: 1fr;
  }
}

@media (prefers-reduced-motion: reduce) {
  .is-degraded .panel-dot { animation: none; }
}
</style>
