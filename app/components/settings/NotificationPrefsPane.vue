<script setup lang="ts">
/**
 * 设置页 · 通知偏好(Stream E2)。
 *
 * 站内通知始终开启(唯一且不可关的投递渠道,如实呈现);可选的 Webhook 推送:
 * GET|PATCH /api/workshop/notification-prefs({ webhookUrl },'' = 清除)+ 发送测试
 * POST /api/workshop/notification-prefs/test → 展示真实结果(ok/status/error),不伪装成功。
 * 平台没有邮件渠道 —— 本页不出现任何邮件选项。
 */
import { message } from 'ant-design-vue'
import { apiErrorMessage } from '@/app/utils/api-error'
import {
  fetchNotificationPrefs,
  patchNotificationPrefs,
  testNotificationWebhook,
  type WebhookTestResult,
} from '@/app/composables/workshop/notification-prefs-api'

defineProps<{ activeTab: string }>()

const { t } = useI18n()

const loading = ref(false)
const loadError = ref('')
const loaded = ref(false)
const saving = ref(false)
const testing = ref(false)

const webhookUrl = ref('')
const savedUrl = ref('')
const testResult = ref<WebhookTestResult | null>(null)

const dirty = computed(() => loaded.value && webhookUrl.value.trim() !== savedUrl.value)
const configured = computed(() => savedUrl.value !== '')

async function load(): Promise<void> {
  loading.value = true
  loadError.value = ''
  try {
    const prefs = await fetchNotificationPrefs()
    webhookUrl.value = prefs.webhookUrl
    savedUrl.value = prefs.webhookUrl
    loaded.value = true
  }
  catch (err) {
    loadError.value = apiErrorMessage(err)
  }
  finally {
    loading.value = false
  }
}

async function save(): Promise<void> {
  if (saving.value || !loaded.value) return
  const next = webhookUrl.value.trim()
  // 非 https 在本地就说明原因;服务端仍是权威(私网地址等继续由服务端判定)
  if (next && !/^https:\/\/\S+$/iu.test(next)) {
    message.error(t('notificationPrefs.httpsOnly'))
    return
  }
  saving.value = true
  try {
    const prefs = await patchNotificationPrefs(next)
    webhookUrl.value = prefs.webhookUrl
    savedUrl.value = prefs.webhookUrl
    // 已保存的 URL 变化后,先前的测试结果不再对应现配置,清空避免误导。
    testResult.value = null
    message.success(t('notificationPrefs.saved'))
  }
  catch (err) {
    message.error(apiErrorMessage(err))
  }
  finally {
    saving.value = false
  }
}

/** 发送测试:结果来自服务端真实投递(ok=false 时展示真实 error/status)。 */
async function sendTest(): Promise<void> {
  if (testing.value || dirty.value || !configured.value) return
  testing.value = true
  try {
    testResult.value = await testNotificationWebhook()
  }
  catch (err) {
    // 请求本身失败(网络/权限等):同样如实呈现,不落成假成功。
    testResult.value = { ok: false, error: apiErrorMessage(err) }
  }
  finally {
    testing.value = false
  }
}

const testLine = computed(() => {
  const result = testResult.value
  if (!result) return ''
  if (result.ok) {
    return typeof result.status === 'number'
      ? t('notificationPrefs.testOkStatus', { p0: result.status })
      : t('notificationPrefs.testOk')
  }
  const reason = result.error || (typeof result.status === 'number' ? `HTTP ${result.status}` : '')
  return reason ? t('notificationPrefs.testFailedReason', { p0: reason }) : t('notificationPrefs.testFailed')
})

onMounted(() => void load())
</script>

<template>
  <section class="np-pane">
    <h2>{{ t('notificationPrefs.tab') }}</h2>
    <p class="np-lead">
      {{ t('notificationPrefs.lead') }}
    </p>

    <p
      v-if="loading && !loaded"
      class="np-state"
      role="status"
    >
      {{ t('common.stateLoading') }}
    </p>
    <template v-else-if="loadError && !loaded">
      <p
        class="np-state np-error"
        role="alert"
      >
        {{ loadError }}
      </p>
      <button
        type="button"
        class="np-ghost"
        @click="load()"
      >
        {{ t('common.stateRetry') }}
      </button>
    </template>

    <template v-else>
      <!-- 站内通知:始终开启,不是配置项 -->
      <fieldset class="np-section">
        <legend class="np-section-head">
          <span class="np-section-title">{{ t('notificationPrefs.inApp') }}</span>
          <label
            class="np-switch-row"
            for="np-in-app-on"
          >
            <span class="np-switch-label">{{ t('notificationPrefs.inAppOn') }}</span>
            <input
              id="np-in-app-on"
              type="checkbox"
              role="switch"
              class="np-switch"
              checked
              disabled
              aria-readonly="true"
            >
          </label>
        </legend>
        <p class="np-hint">
          {{ t('notificationPrefs.inAppDesc') }}
        </p>
      </fieldset>

      <!-- Webhook 推送:可选;https;保存后才能测试(测试的是已保存配置) -->
      <fieldset
        class="np-section"
        :disabled="saving"
      >
        <legend class="np-section-title">
          {{ t('notificationPrefs.webhook') }}
        </legend>
        <p class="np-hint">
          {{ t('notificationPrefs.webhookDesc') }}
        </p>
        <label
          class="np-label"
          for="np-webhook-url"
        >{{ t('notificationPrefs.webhookUrl') }}</label>
        <input
          id="np-webhook-url"
          v-model="webhookUrl"
          type="url"
          class="np-input"
          inputmode="url"
          autocomplete="off"
          spellcheck="false"
          :placeholder="t('notificationPrefs.webhookPlaceholder')"
        >
        <p
          v-if="!configured"
          class="np-hint np-hint-muted"
          role="status"
        >
          {{ t('notificationPrefs.notConfigured') }}
        </p>
        <div class="np-actions">
          <button
            type="button"
            class="np-primary"
            :disabled="!dirty || saving"
            @click="save()"
          >
            {{ saving ? t('common.stateLoading') : t('common.save') }}
          </button>
          <button
            type="button"
            class="np-ghost"
            :disabled="dirty || testing || !configured"
            :title="dirty ? t('notificationPrefs.saveBeforeTest') : undefined"
            @click="sendTest()"
          >
            {{ testing ? t('common.stateLoading') : t('notificationPrefs.test') }}
          </button>
          <span
            v-if="dirty"
            class="np-dirty"
            role="status"
          >
            {{ t('notificationPrefs.unsavedHint') }}
          </span>
        </div>
        <p
          v-if="testLine"
          class="np-test"
          :class="testResult?.ok ? 'ok' : 'error'"
          role="status"
        >
          {{ testLine }}
        </p>
      </fieldset>
    </template>
  </section>
</template>

<style scoped>
.np-pane { display: grid; gap: 10px; max-inline-size: 640px; padding: 18px 20px 28px; }
.np-pane h2 { margin: 0; font-size: 17px; font-weight: 650; color: var(--ink); }
.np-lead, .np-state, .np-hint { margin: 0; font-size: 13px; line-height: 1.6; color: var(--ink-soft); }
.np-state { font-size: 13px; }
.np-error { color: var(--tone-danger-dot); }
.np-hint { font-size: 12px; }
.np-hint-muted { color: var(--ink-faint); }

.np-section { display: grid; gap: 8px; padding: 12px; margin: 4px 0 0; background: var(--surface-sunken); border: 1px solid var(--line); border-radius: var(--radius-control); }
.np-section-head { display: flex; flex-wrap: wrap; gap: 6px 12px; align-items: center; justify-content: space-between; padding: 0; }
.np-section-title { font-size: 13px; font-weight: 650; color: var(--ink); }

.np-switch-row { display: flex; flex: none; gap: 8px; align-items: center; }
.np-switch-label { font-size: 12px; font-weight: 550; color: var(--ink-soft); }
.np-switch {
  appearance: none;
  position: relative;
  flex: none;
  inline-size: 34px;
  block-size: 20px;
  margin: 0;
  background: var(--accent);
  border: 1px solid var(--accent);
  border-radius: 999px;
}
.np-switch::after {
  content: '';
  position: absolute;
  inline-size: 14px;
  block-size: 14px;
  background: #fff;
  border-radius: 50%;
  box-shadow: 0 1px 2px rgba(0, 0, 0, 0.2);
  translate: 14px 0;
}

.np-label { margin-block-start: 2px; font-size: 12px; font-weight: 600; color: var(--ink); }
.np-input {
  inline-size: 100%;
  min-inline-size: 0;
  min-block-size: 34px;
  padding: 6px 10px;
  font-size: 13px;
  color: var(--ink);
  background: var(--surface-card);
  border: 1px solid var(--line-strong);
  border-radius: var(--radius-control);
}
.np-input:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: 2px; }

.np-actions { display: flex; flex-wrap: wrap; gap: 8px 10px; align-items: center; margin-block-start: 2px; }
.np-primary {
  min-block-size: 30px;
  padding-inline: 16px;
  font-size: 13px;
  font-weight: 600;
  color: #fff;
  cursor: pointer;
  background: var(--accent);
  border: 1px solid var(--accent);
  border-radius: var(--radius-control);
}
.np-primary:hover:not(:disabled) { filter: brightness(1.05); }
.np-ghost {
  min-block-size: 30px;
  padding-inline: 12px;
  font-size: 13px;
  color: var(--ink);
  cursor: pointer;
  background: var(--surface-card);
  border: 1px solid var(--line-strong);
  border-radius: var(--radius-control);
}
.np-ghost:hover:not(:disabled) { background: var(--hover-tint); }
.np-primary:disabled, .np-ghost:disabled { cursor: not-allowed; opacity: 0.5; }
.np-primary:focus-visible, .np-ghost:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: 2px; }
.np-dirty { font-size: 12px; font-weight: 550; color: var(--tone-warning-dot, #d4a017); }
.np-test { margin: 0; font-size: 12.5px; line-height: 1.55; overflow-wrap: anywhere; }
.np-test.ok { color: var(--tone-success-dot); }
.np-test.error { color: var(--tone-danger-dot); }

@media (max-width: 479px) {
  .np-pane { padding: 12px 12px 24px; }
  .np-section { padding: 10px; }
}
</style>
