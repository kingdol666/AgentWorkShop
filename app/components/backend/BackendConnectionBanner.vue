<script setup lang="ts">
/**
 * 全局后端连接横幅:后端异常时固定展示,恢复后短暂展示绿色恢复提示。
 * 只在有连接问题时占据视觉焦点,常态不遮挡页面;顶栏状态按钮提供常驻详情入口。
 */
import { useBackendConnectionStore } from '~/stores/workshop/backend'
import BackendConnectionPanel from './BackendConnectionPanel.vue'

const store = useBackendConnectionStore()
const showRecovered = ref(false)
let recoveredTimer: ReturnType<typeof setTimeout> | null = null

watch(() => store.recoveredAt, (at) => {
  if (!at) return
  showRecovered.value = true
  if (recoveredTimer) clearTimeout(recoveredTimer)
  recoveredTimer = setTimeout(() => {
    showRecovered.value = false
    recoveredTimer = null
  }, 4_500)
}, { immediate: true })

onBeforeUnmount(() => {
  if (recoveredTimer) clearTimeout(recoveredTimer)
})

const issueVisible = computed(() =>
  store.status === 'degraded' || store.status === 'offline' || store.status === 'restarting')
const visible = computed(() => issueVisible.value || showRecovered.value)
const variantStatus = computed(() => issueVisible.value ? store.status : 'online')
</script>

<template>
  <ClientOnly>
    <Transition name="bc-banner">
      <div
        v-if="visible"
        class="backend-banner-host"
        data-testid="backend-connection-banner"
        :data-status="variantStatus"
        :role="issueVisible ? 'alert' : 'status'"
        aria-live="polite"
      >
        <div
          class="backend-banner-card"
          :class="`is-${variantStatus}`"
        >
          <BackendConnectionPanel
            variant="banner"
            :detailed="false"
          />
        </div>
      </div>
    </Transition>
  </ClientOnly>
</template>

<style scoped>
.backend-banner-host {
  position: fixed;
  top: 12px;
  left: 50%;
  z-index: 1100;
  width: min(760px, calc(100vw - 24px));
  transform: translateX(-50%);
  pointer-events: none;
}

.backend-banner-card {
  padding: 11px 14px;
  pointer-events: auto;
  background: var(--chat-surface, var(--paper-raised));
  border: 1px solid var(--chat-line-strong, var(--line-strong));
  border-left: 3px solid var(--tone-warning-dot);
  border-radius: 10px;
  box-shadow: 0 12px 32px rgb(12 10 9 / 14%);
}

.backend-banner-card.is-offline,
.backend-banner-card.is-restarting {
  border-left-color: var(--tone-danger-dot);
}

.backend-banner-card.is-online {
  border-left-color: var(--tone-success-dot);
}

.bc-banner-enter-active,
.bc-banner-leave-active {
  transition: opacity 180ms ease-out, transform 180ms ease-out;
}

.bc-banner-enter-from,
.bc-banner-leave-to {
  opacity: 0;
  transform: translate(-50%, -8px);
}

@media (prefers-reduced-motion: reduce) {
  .bc-banner-enter-active,
  .bc-banner-leave-active { transition: none; }
}
</style>
