<script setup lang="ts">
/**
 * 右上角后端连接提示卡:异常时在页头下方自然滑出,不遮挡页头/页面中心;恢复后短暂展示绿色提示。
 * 用户可以收起提示,顶栏状态灯仍保持红/橙提醒并可再次打开详情;状态切换时提示重新出现。
 */
import { useBackendConnectionStore } from '~/stores/workshop/backend'
import { backendStatusTone } from '~/utils/backend-connectivity'
import BackendConnectionPanel from './BackendConnectionPanel.vue'

const store = useBackendConnectionStore()
const showRecovered = ref(false)
const dismissed = ref(false)
let recoveredTimer: ReturnType<typeof setTimeout> | null = null

watch(() => store.recoveredAt, (at) => {
  if (!at) return
  dismissed.value = false
  showRecovered.value = true
  if (recoveredTimer) clearTimeout(recoveredTimer)
  recoveredTimer = setTimeout(() => {
    showRecovered.value = false
    recoveredTimer = null
  }, 4_500)
}, { immediate: true })

watch(() => store.status, () => {
  // 新的状态(含首次从 online 变为警告/错误)重新展示提示,避免用户上次收起后错过新问题。
  dismissed.value = false
})

onBeforeUnmount(() => {
  if (recoveredTimer) clearTimeout(recoveredTimer)
})

const issueStatus = computed(() =>
  store.status === 'degraded' || store.status === 'offline' || store.status === 'restarting')
// 详细弹层展开时收起提示卡,避免两层浮层重叠;关闭弹层后若仍异常会重新出现。
const issueVisible = computed(() => issueStatus.value && !store.panelOpen)
const visible = computed(() => (issueVisible.value && !dismissed.value) || (showRecovered.value && !store.panelOpen))
const variantStatus = computed(() => issueStatus.value ? store.status : 'online')
const tone = computed(() => backendStatusTone(variantStatus.value))

function dismissNotice(): void {
  dismissed.value = true
  showRecovered.value = false
  // 按钮随提示卡移除,把焦点送回常驻状态灯,避免键盘焦点掉到 body。
  void nextTick(() => {
    document.querySelector<HTMLElement>('[data-testid="backend-status-button"]')?.focus()
  })
}
</script>

<template>
  <ClientOnly>
    <Transition name="bc-banner">
      <div
        v-if="visible"
        class="backend-banner-host"
        data-testid="backend-connection-banner"
        :data-status="variantStatus"
        :data-tone="tone"
        role="status"
        aria-live="polite"
      >
        <div
          class="backend-banner-card"
          :class="`is-${variantStatus}`"
        >
          <BackendConnectionPanel
            variant="banner"
            :detailed="false"
            :dismissible="issueVisible"
            @dismiss="dismissNotice"
          />
        </div>
      </div>
    </Transition>
  </ClientOnly>
</template>

<style scoped>
.backend-banner-host {
  position: fixed;
  top: calc(var(--app-header-h, 56px) + 10px);
  right: 16px;
  z-index: 1100;
  width: min(356px, calc(100vw - 24px));
  pointer-events: none;
}

.backend-banner-card {
  --bc-tone: var(--tone-warning-dot);

  padding: 12px 13px 12px 14px;
  pointer-events: auto;
  background: var(--chat-surface, var(--paper-raised));
  border: 1px solid color-mix(in srgb, var(--bc-tone) 24%, var(--chat-line, var(--line)));
  border-left: 3px solid var(--bc-tone);
  border-radius: 12px;
  box-shadow: 0 10px 30px rgb(12 10 9 / 12%), 0 1px 2px rgb(12 10 9 / 6%);
  backdrop-filter: var(--ui-material-filter);
}

.backend-banner-card.is-degraded,
.backend-banner-card.is-restarting {
  --bc-tone: var(--tone-warning-dot);
}

.backend-banner-card.is-offline {
  --bc-tone: var(--tone-danger-dot);
}

.backend-banner-card.is-online {
  --bc-tone: var(--tone-success-dot);
}

.bc-banner-enter-active,
.bc-banner-leave-active {
  transition: opacity 190ms ease-out, transform 190ms cubic-bezier(0.22, 1, 0.36, 1);
}

.bc-banner-enter-from,
.bc-banner-leave-to {
  opacity: 0;
  transform: translateX(10px);
}

@media (max-width: 640px) {
  .backend-banner-host {
    top: calc(var(--app-header-h, 56px) + 8px);
    right: 10px;
    width: calc(100vw - 20px);
  }
}

@media (prefers-reduced-motion: reduce) {
  .bc-banner-enter-active,
  .bc-banner-leave-active { transition: none; }
}
</style>
