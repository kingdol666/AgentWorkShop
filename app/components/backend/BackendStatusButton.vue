<script setup lang="ts">
/**
 * 常驻后端状态入口(页头 / 控制台顶栏共用):显示状态点 + 读数,点击打开监控与操作面板。
 * 弹层 Teleport 到 body,避免被页头 overflow:hidden 裁切;Esc/点击外部/滚动关闭。
 */
import { useBackendConnectionStore } from '~/stores/workshop/backend'
import BackendConnectionPanel from './BackendConnectionPanel.vue'

const props = withDefaults(defineProps<{ compact?: boolean }>(), { compact: false })
const store = useBackendConnectionStore()
const { t } = useI18n()

const open = ref(false)
const hydrated = ref(false)
const trigger = ref<HTMLButtonElement | null>(null)
const popover = ref<HTMLElement | null>(null)
const position = reactive({ top: 56, right: 16 })

// 探活在客户端挂载前就可能完成:首帧(SSR/水合)固定展示初始态,挂载后再接真实状态,
// 避免 server 输出 is-checking 而 client 首帧 is-online 的 class 水合错配。
const label = computed(() => hydrated.value ? t(`backendConnection.status.${store.status}`) : t('backendConnection.status.checking'))
const latency = computed(() => hydrated.value && store.latencyMs != null ? `${store.latencyMs}ms` : '')
const statusClass = computed(() => `is-${hydrated.value ? store.status : 'checking'}`)

onMounted(() => {
  hydrated.value = true
})

function place(): void {
  const rect = trigger.value?.getBoundingClientRect()
  if (!rect) return
  const width = 348
  position.top = Math.round(rect.bottom + 8)
  position.right = Math.round(Math.max(12, Math.min(window.innerWidth - rect.right, window.innerWidth - width - 12)))
}

function toggle(): void {
  open.value = !open.value
  if (open.value) place()
}

function onDocPointerDown(event: PointerEvent): void {
  const target = event.target as Node | null
  if (!target) return
  if (trigger.value?.contains(target) || popover.value?.contains(target)) return
  open.value = false
}

function onKeyDown(event: KeyboardEvent): void {
  if (event.key === 'Escape') open.value = false
}

function onViewportChange(): void {
  // 滚动/缩放时只重算位置,不关闭弹层:点击按钮触发的 scrollIntoView 等滚动事件
  // 不应把刚打开的监控面板立刻关掉(真实浏览器实测会闪关)。
  if (open.value) place()
}

watch(open, (isOpen) => {
  if (typeof document === 'undefined') return
  if (isOpen) {
    document.addEventListener('pointerdown', onDocPointerDown, true)
    document.addEventListener('keydown', onKeyDown)
    window.addEventListener('resize', onViewportChange)
    window.addEventListener('scroll', onViewportChange, true)
  }
  else {
    document.removeEventListener('pointerdown', onDocPointerDown, true)
    document.removeEventListener('keydown', onKeyDown)
    window.removeEventListener('resize', onViewportChange)
    window.removeEventListener('scroll', onViewportChange, true)
  }
})

onBeforeUnmount(() => {
  if (typeof document === 'undefined') return
  document.removeEventListener('pointerdown', onDocPointerDown, true)
  document.removeEventListener('keydown', onKeyDown)
  window.removeEventListener('resize', onViewportChange)
  window.removeEventListener('scroll', onViewportChange, true)
})
</script>

<template>
  <button
    ref="trigger"
    type="button"
    class="backend-status-btn"
    :class="[statusClass, { 'is-compact': props.compact }]"
    :aria-label="`${t('backendConnection.title')}: ${label}`"
    :aria-expanded="open"
    aria-haspopup="dialog"
    :title="label"
    data-testid="backend-status-button"
    @click.stop="toggle"
  >
    <span
      class="status-dot"
      aria-hidden="true"
    />
    <span class="status-label">{{ label }}</span>
    <span
      v-if="latency && !props.compact && store.status !== 'offline'"
      class="status-latency"
    >{{ latency }}</span>
  </button>

  <Teleport to="body">
    <div
      v-if="open"
      ref="popover"
      class="backend-popover"
      :style="{ top: `${position.top}px`, right: `${position.right}px` }"
      role="dialog"
      :aria-label="t('backendConnection.title')"
      data-testid="backend-status-popover"
    >
      <BackendConnectionPanel
        variant="popover"
        detailed
      />
    </div>
  </Teleport>
</template>

<style scoped>
.backend-status-btn {
  display: inline-flex;
  flex: 0 0 auto;
  gap: 6px;
  align-items: center;
  min-height: 30px;
  padding: 0 9px;
  font-size: 12px;
  font-weight: 500;
  color: var(--chat-ink-soft, var(--ink-soft));
  white-space: nowrap;
  cursor: pointer;
  background: transparent;
  border: 1px solid transparent;
  border-radius: 8px;
  transition: color 120ms ease-out, background-color 120ms ease-out, border-color 120ms ease-out;
}

.backend-status-btn:hover {
  color: var(--chat-ink, var(--ink));
  background: var(--paper-deep);
  border-color: var(--chat-line);
}

.backend-status-btn:focus-visible {
  outline: 2px solid var(--focus-ring);
  outline-offset: 2px;
}

.status-dot {
  flex: none;
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: var(--tone-success-dot);
}

.is-checking .status-dot { background: var(--tone-neutral-dot); }
.is-degraded .status-dot { background: var(--tone-warning-dot); animation: bsb-pulse 1.3s ease-in-out infinite; }
.is-offline .status-dot,
.is-restarting .status-dot { background: var(--tone-danger-dot); }
.is-restarting .status-dot { animation: bsb-pulse 1.3s ease-in-out infinite; }

@keyframes bsb-pulse {
  50% { opacity: 0.4; }
}

.is-degraded .status-label { color: var(--tone-warning-dot); }
.is-offline .status-label,
.is-restarting .status-label { color: var(--tone-danger-dot); }

.status-latency {
  font-size: 11px;
  font-variant-numeric: tabular-nums;
  color: var(--chat-ink-faint, var(--ink-faint));
}

@media (max-width: 720px) {
  .backend-status-btn:not(.is-compact) .status-label,
  .backend-status-btn:not(.is-compact) .status-latency {
    display: none;
  }
}

@media (prefers-reduced-motion: reduce) {
  .is-degraded .status-dot,
  .is-restarting .status-dot { animation: none; }
}
</style>

<style>
/* Teleport 到 body:不能用 scoped 选择器命中宿主外节点。 */
.backend-popover {
  position: fixed;
  z-index: 1200;
  width: 348px;
  max-width: calc(100vw - 24px);
  max-height: min(70vh, 560px);
  padding: 12px;
  overflow: auto;
  color: var(--chat-ink, var(--ink));
  background: var(--chat-surface, var(--paper-raised));
  border: 1px solid var(--chat-line-strong, var(--line-strong));
  border-radius: 11px;
  box-shadow: 0 16px 40px rgb(12 10 9 / 18%);
}
</style>
