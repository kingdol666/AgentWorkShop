<script setup lang="ts">
/**
 * 常驻后端状态入口(页头 / 控制台顶栏共用):右上角指示灯 + 状态文本,点击打开监控与操作面板。
 * 绿色=正常,橙色=警告,红色=错误;弹层 Teleport 到 body,避免被页头 overflow:hidden 裁切。
 */
import { useBackendConnectionStore } from '~/stores/workshop/backend'
import { backendStatusTone } from '~/utils/backend-connectivity'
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
const effectiveStatus = computed(() => hydrated.value ? store.status : 'checking')
const label = computed(() => t(`backendConnection.status.${effectiveStatus.value}`))
const latency = computed(() => hydrated.value && store.latencyMs != null ? `${store.latencyMs}ms` : '')
const statusClass = computed(() => `is-${effectiveStatus.value}`)
const tone = computed(() => backendStatusTone(effectiveStatus.value))
const showLatency = computed(() =>
  !props.compact && store.latencyMs != null && (effectiveStatus.value === 'online' || effectiveStatus.value === 'degraded'))
const accessibleLabel = computed(() =>
  `${t('backendConnection.title')}: ${label.value}${showLatency.value && latency.value ? ` (${latency.value})` : ''}`)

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

// 状态切换时收起弹层:异常交给右上角提示卡展示,避免弹层与提示卡重叠;恢复后只保留恢复提示。
watch(() => store.status, (next, prev) => {
  if (!open.value || next === prev) return
  if (next !== 'online' || prev !== 'online') open.value = false
})

watch(open, (isOpen) => {
  store.panelOpen = isOpen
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
  store.panelOpen = false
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
    :data-tone="tone"
    :aria-label="accessibleLabel"
    :aria-expanded="open"
    aria-haspopup="dialog"
    :title="accessibleLabel"
    data-testid="backend-status-button"
    @click.stop="toggle"
  >
    <span
      class="status-dot"
      aria-hidden="true"
    />
    <span class="status-label">{{ label }}</span>
    <span
      v-if="showLatency"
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
  gap: 7px;
  align-items: center;
  min-height: 30px;
  padding: 0 10px 0 9px;
  font-size: 12px;
  font-weight: 500;
  color: var(--chat-ink-soft, var(--ink-soft));
  white-space: nowrap;
  cursor: pointer;
  background: transparent;
  border: 1px solid transparent;
  border-radius: 999px;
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

.backend-status-btn.is-online {
  background: color-mix(in srgb, var(--tone-success-dot) 5%, transparent);
  border-color: color-mix(in srgb, var(--tone-success-dot) 14%, transparent);
}

.backend-status-btn.is-online:hover {
  background: color-mix(in srgb, var(--tone-success-dot) 9%, transparent);
  border-color: color-mix(in srgb, var(--tone-success-dot) 22%, transparent);
}

.status-dot {
  position: relative;
  flex: none;
  width: 9px;
  height: 9px;
  border-radius: 50%;
  background: var(--tone-success-dot);
  box-shadow: 0 0 0 2px color-mix(in srgb, var(--tone-success-dot) 20%, transparent), 0 0 8px color-mix(in srgb, var(--tone-success-dot) 55%, transparent);
}

.backend-status-btn.is-checking .status-dot {
  background: var(--tone-neutral-dot);
  box-shadow: 0 0 0 2px color-mix(in srgb, var(--tone-neutral-dot) 16%, transparent);
}

.backend-status-btn.is-degraded,
.backend-status-btn.is-restarting {
  color: var(--tone-warning-dot);
  background: color-mix(in srgb, var(--tone-warning-dot) 8%, transparent);
  border-color: color-mix(in srgb, var(--tone-warning-dot) 22%, transparent);
}

.backend-status-btn.is-offline {
  color: var(--tone-danger-dot);
  background: color-mix(in srgb, var(--tone-danger-dot) 8%, transparent);
  border-color: color-mix(in srgb, var(--tone-danger-dot) 24%, transparent);
}

.backend-status-btn.is-degraded:hover,
.backend-status-btn.is-restarting:hover {
  color: var(--tone-warning-dot);
  background: color-mix(in srgb, var(--tone-warning-dot) 13%, transparent);
  border-color: color-mix(in srgb, var(--tone-warning-dot) 30%, transparent);
}

.backend-status-btn.is-offline:hover {
  color: var(--tone-danger-dot);
  background: color-mix(in srgb, var(--tone-danger-dot) 13%, transparent);
  border-color: color-mix(in srgb, var(--tone-danger-dot) 32%, transparent);
}

.backend-status-btn.is-degraded .status-dot,
.backend-status-btn.is-restarting .status-dot {
  background: var(--tone-warning-dot);
  box-shadow: 0 0 0 2px color-mix(in srgb, var(--tone-warning-dot) 20%, transparent), 0 0 7px color-mix(in srgb, var(--tone-warning-dot) 48%, transparent);
}

.backend-status-btn.is-offline .status-dot {
  background: var(--tone-danger-dot);
  box-shadow: 0 0 0 2px color-mix(in srgb, var(--tone-danger-dot) 20%, transparent), 0 0 7px color-mix(in srgb, var(--tone-danger-dot) 52%, transparent);
}

.backend-status-btn.is-degraded .status-dot::after,
.backend-status-btn.is-restarting .status-dot::after,
.backend-status-btn.is-offline .status-dot::after {
  position: absolute;
  inset: -3px;
  content: '';
  border: 1px solid currentColor;
  border-radius: 50%;
  animation: bsb-halo 1.8s ease-out infinite;
}

.backend-status-btn.is-offline .status-dot::after {
  animation-duration: 1.35s;
}

@keyframes bsb-halo {
  0% {
    opacity: 0.55;
    transform: scale(0.72);
  }

  70%,
  100% {
    opacity: 0;
    transform: scale(1.75);
  }
}

.backend-status-btn.is-online .status-label {
  font-weight: 600;
  color: var(--tone-success-dot);
}

.backend-status-btn.is-degraded .status-label,
.backend-status-btn.is-restarting .status-label {
  font-weight: 600;
  color: var(--tone-warning-dot);
}

.backend-status-btn.is-offline .status-label {
  font-weight: 600;
  color: var(--tone-danger-dot);
}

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
  .backend-status-btn.is-degraded .status-dot::after,
  .backend-status-btn.is-restarting .status-dot::after,
  .backend-status-btn.is-offline .status-dot::after { animation: none; }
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
  border-radius: 12px;
  box-shadow: 0 16px 40px rgb(12 10 9 / 16%), 0 2px 6px rgb(12 10 9 / 6%);
}
</style>
