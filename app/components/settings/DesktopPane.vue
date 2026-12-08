<script setup lang="ts">
/**
 * 桌面端专属页签:自动更新开关 + 更新状态 + 重启并更新。
 *
 * 唯一数据源是 Electron 注入的 `window.awDesktop`(app-preload.cjs)。
 * web 部署没有这个桥,settings.vue 不会渲染本页签,页面本身也会兜底隐藏。
 */
defineProps<{ activeTab: string }>()

interface DesktopBridge {
  available?: boolean
  platform?: string
  get: () => Promise<DesktopState | null>
  set: (key: 'autoUpdate', value: boolean) => Promise<boolean>
  action: (name: 'check' | 'open-center' | 'restart-apply') => Promise<boolean>
  onState?: (callback: (state: DesktopState) => void) => () => void
}

interface DesktopState {
  desktop: boolean
  currentVersion: string
  autoUpdate: boolean
  autoCheckUpdates: boolean
  update: {
    status: string
    version: string | null
    progress: number | null
    error: string | null
    fetched: number
    total: number | null
    speed: number | null
    lastCheckedAt: string | null
    notice: string | null
    stage: string | null
    stagedVersion: string | null
  }
  canInstall: boolean
  busy: boolean
}

const { t } = useI18n()

const bridge = shallowRef<DesktopBridge | null>(null)
const state = ref<DesktopState | null>(null)
const saving = ref(false)
const note = ref('')

/** web 上恒为 false:没有桥就等于没有这一页。 */
const available = computed(() => Boolean(bridge.value?.available))

onMounted(async () => {
  const injected = (window as unknown as { awDesktop?: DesktopBridge }).awDesktop
  if (!injected?.available) return
  bridge.value = injected
  try {
    state.value = await injected.get()
  }
  catch {
    state.value = null
  }
  // 主进程会持续推送状态(下载进度/暂存完成),页面只做展示。
  injected.onState?.((next) => {
    if (next) state.value = next
  })
})

const update = computed(() => state.value?.update ?? null)
const staged = computed(() => update.value?.stage === 'staged' || update.value?.status === 'staged')
const working = computed(() => Boolean(state.value?.busy) || ['checking', 'downloading', 'verifying', 'staging'].includes(update.value?.status ?? ''))

const statusLabel = computed(() => {
  const status = update.value?.status ?? 'idle'
  const key = `settings.desktop.status.${status}`
  const translated = t(key)
  return translated === key ? status : translated
})

const statusDetail = computed(() => {
  const current = update.value
  if (!current) return ''
  if (current.status === 'error') return current.error ?? ''
  if (current.status === 'downloading' && current.progress != null) {
    const mb = (bytes: number | null) => (bytes == null ? '—' : `${Math.round(bytes / 1024 / 1024)}MB`)
    return `${current.progress}% · ${mb(current.fetched)} / ${mb(current.total)}`
  }
  if (current.notice) return current.notice
  if (current.version && ['available', 'downloading', 'ready', 'staging', 'staged'].includes(current.status)) {
    return `v${current.version}`
  }
  return ''
})

async function toggleAutoUpdate(next: boolean) {
  if (!bridge.value || saving.value) return
  saving.value = true
  note.value = ''
  try {
    const ok = await bridge.value.set('autoUpdate', next)
    if (!ok) note.value = t('settings.desktop.disabled')
    state.value = await bridge.value.get()
  }
  catch {
    note.value = t('settings.desktop.disabled')
  }
  finally {
    saving.value = false
  }
}

async function run(name: 'check' | 'open-center' | 'restart-apply') {
  if (!bridge.value) return
  try {
    await bridge.value.action(name)
    state.value = await bridge.value.get()
  }
  catch {
    note.value = t('settings.desktop.disabled')
  }
}
</script>

<template>
  <div
    v-if="available"
    v-show="activeTab === 'desktop'"
  >
    <h3 class="section-title">
      {{ t('settings.desktopTab') }}
    </h3>
    <p class="section-desc">
      {{ t('settings.desktop.desc') }}
    </p>

    <div class="desk-row">
      <div class="desk-text">
        <strong>{{ t('settings.desktop.autoUpdate') }}</strong>
        <p>{{ t('settings.desktop.autoUpdateDesc') }}</p>
      </div>
      <a-switch
        :checked="state?.autoUpdate === true"
        :loading="saving"
        :disabled="!state"
        data-testid="desktop-auto-update"
        @change="toggleAutoUpdate($event === true)"
      />
    </div>

    <p
      v-if="state"
      class="desk-hint"
    >
      {{ state.autoUpdate ? t('settings.desktop.autoOnHint') : t('settings.desktop.autoOffHint') }}
    </p>

    <a-descriptions
      v-if="state"
      bordered
      :column="1"
      size="small"
      class="desk-status"
    >
      <a-descriptions-item :label="t('settings.desktop.version')">
        <span class="aw-mono">v{{ state.currentVersion }}</span>
      </a-descriptions-item>
      <a-descriptions-item :label="t('settings.desktop.checkNow')">
        <span class="aw-mono">{{ statusLabel }}</span>
        <span
          v-if="statusDetail"
          class="desk-detail"
        >{{ statusDetail }}</span>
      </a-descriptions-item>
    </a-descriptions>

    <div class="desk-actions">
      <a-button
        size="small"
        :loading="working"
        :disabled="!state"
        data-testid="desktop-check"
        @click="run('check')"
      >
        {{ working ? t('settings.desktop.checking') : t('settings.desktop.checkNow') }}
      </a-button>
      <a-button
        size="small"
        :disabled="!state"
        @click="run('open-center')"
      >
        {{ t('settings.desktop.openCenter') }}
      </a-button>
      <a-button
        v-if="staged"
        type="primary"
        size="small"
        data-testid="desktop-restart-apply"
        @click="run('restart-apply')"
      >
        {{ t('settings.desktop.restartApply') }}
      </a-button>
    </div>

    <p
      v-if="staged"
      class="desk-hint staged"
    >
      {{ t('settings.desktop.stagedHint') }}
    </p>
    <p
      v-if="note"
      class="desk-hint"
    >
      {{ note }}
    </p>
  </div>
</template>

<style scoped>
.section-title {
  margin: 0 0 4px;
  font-family: var(--font-body);
  font-size: 20px;
  font-weight: 600;
  letter-spacing: -0.02em;
  color: var(--ink);
}

.section-desc {
  margin: 0 0 18px;
  font-size: 13px;
  line-height: 1.6;
  color: var(--ink-faint);
}

.desk-row {
  display: flex;
  gap: 16px;
  align-items: flex-start;
  justify-content: space-between;
  padding: 14px 0;
  border-top: 1px solid var(--line);
}

.desk-text strong {
  font-size: 14px;
  color: var(--ink);
}

.desk-text p {
  margin: 6px 0 0;
  max-width: 62ch;
  font-size: 12.5px;
  line-height: 1.6;
  color: var(--ink-faint);
}

.desk-hint {
  margin: 10px 0 0;
  font-size: 12.5px;
  line-height: 1.6;
  color: var(--ink-faint);
}

.desk-hint.staged {
  color: var(--ink);
}

.desk-status {
  margin-top: 14px;
}

.desk-detail {
  margin-left: 8px;
  font-size: 12px;
  color: var(--ink-faint);
}

.desk-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  margin-top: 14px;
}

@media (max-width: 899px) {
  .desk-text p,
  .desk-hint,
  .section-desc {
    font-size: 13px;
  }
}
</style>
