<script setup lang="ts">
/**
 * 工作台通知铃铛(Stream E2)。
 *
 * 与 NotificationCenter 共用同一事实源(workshop.notifications store:快照/补拉/未读/已读,
 * hostNotifications 引用计数订阅),只做呈现与跳转委托:
 *  - 所有条目点击后先标记已读;
 *  - 带频道的条目(含 'schedule' 定时任务结果)emit open({ workspaceId, channelId, sessionId }),
 *    由宿主(集成方)经工作台页面的受守卫路径路由跳转 —— 本组件不直接写 store/路由,
 *    workspaceId 由频道反查 Workspace 元数据得出,查不到时如实给 null。
 */
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { message } from 'ant-design-vue'
import { useNotificationsStore } from '@/app/stores/workshop/notifications'
import { useWorkspacesStore } from '@/app/stores/workshop/workspaces'
import { useWorkshopWs } from '@/app/composables/workshop/useWorkshopWs'
import { formatLocalClock } from '@/app/composables/workshop/useLocalTime'
import { useCollapseOnOverlayAndResize } from '@/app/composables/workshop/useCollapsibleOverlay'
import type { AepNotification, AepNotificationType } from '#shared/workshop-protocol'

/** open 事件载荷(workspaceId 反查自 Workspace 元数据;查不到如实为 null) */
interface WorkbenchNotificationOpen {
  workspaceId: string | null
  channelId: string | null
  sessionId: string | null
}

const emit = defineEmits<{
  (e: 'open', payload: WorkbenchNotificationOpen): void
}>()

const notifications = useNotificationsStore()
const wsStore = useWorkspacesStore()
const { hostNotifications } = useWorkshopWs()
const { t } = useI18n()

const open = ref(false)
const releaseHost = ref<(() => void) | null>(null)

/** 命令面板打开、窗口尺寸变化时收起:遮罩下不留旧菜单,变窄后不停在桌面坐标。 */
useCollapseOnOverlayAndResize(() => {
  open.value = false
})

onMounted(async () => {
  releaseHost.value = hostNotifications()
  if (notifications.loaded) await notifications.backfill()
  else await notifications.loadSnapshot()
})

onBeforeUnmount(() => {
  releaseHost.value?.()
  releaseHost.value = null
})

/** 实时通知 → 轻提示(仅直播帧;补拉不弹,防重连刷屏)。点击进列表语义,交给宿主路由。 */
watch(() => notifications.liveSeq, () => {
  const n = notifications.liveItem
  if (!n) return
  message.info({
    content: `${n.title}${n.body ? ` · ${n.body.slice(0, 60)}` : ''}`,
    duration: 6,
  })
})

/** 'schedule' 是 D3 新增类型;shared 协议类型由集成方统一扩宽,这里先按并集处理。 */
type BellNotificationType = AepNotificationType | 'schedule'

const TYPE_META: Record<BellNotificationType, { icon: string, tone: string }> = {
  mention: { icon: 'i-tabler-at', tone: 'mention' },
  agent_reply: { icon: 'i-tabler-robot', tone: 'reply' },
  hitl_request: { icon: 'i-tabler-alert-triangle', tone: 'hitl' },
  hitl_resolved: { icon: 'i-tabler-circle-check', tone: 'ok' },
  member: { icon: 'i-tabler-user-plus', tone: 'info' },
  schedule: { icon: 'i-tabler-clock-check', tone: 'sched' },
}

const typeLabels = computed<Record<BellNotificationType, string>>(() => ({
  mention: t('notifications.typeMention'),
  agent_reply: t('notifications.typeAgentReply'),
  hitl_request: t('notifications.typeHitlRequest'),
  hitl_resolved: t('notifications.typeHitlResolved'),
  member: t('notifications.typeMember'),
  schedule: t('workbenchNotifications.typeSchedule'),
}))

const badge = computed(() => (notifications.unreadCount > 99 ? '99+' : String(notifications.unreadCount)))

/** 带频道的条目才有可跳转目标;'schedule' 条目 payload 携带 sessionId(scheduleId 仅留服务端审计)。 */
function payloadOf(n: AepNotification): WorkbenchNotificationOpen | null {
  const channelId = n.channelId || null
  if (!channelId) return null
  const sessionId = typeof n.payload?.sessionId === 'string' && n.payload.sessionId ? n.payload.sessionId : null
  const workspace = wsStore.workspaces.find(w => w.channelIds.includes(channelId)) ?? null
  return { workspaceId: workspace?.id ?? null, channelId, sessionId }
}

async function onItem(n: AepNotification): Promise<void> {
  open.value = false
  if (!n.readAt) {
    try {
      await notifications.markRead({ id: n.id })
    }
    catch { /* 已读失败不阻塞跳转 */ }
  }
  const payload = payloadOf(n)
  if (payload) emit('open', payload)
}

/** 全部已读(重入闸:连点只发一条请求) */
const markingAll = ref(false)
async function markAll(): Promise<void> {
  if (markingAll.value) return
  markingAll.value = true
  try {
    await notifications.markRead({ all: true })
  }
  catch {
    message.error(t('notifications.markReadFailed'))
  }
  finally {
    markingAll.value = false
  }
}

function itemLabel(n: AepNotification): string {
  const kind = typeLabels.value[n.type as BellNotificationType] ?? n.type
  return `${kind} · ${n.title}`
}
</script>

<template>
  <a-dropdown
    v-model:open="open"
    placement="bottomRight"
    :trigger="['click']"
  >
    <button
      class="wb-bell"
      :class="{ unread: notifications.unreadCount > 0 }"
      type="button"
      :aria-label="$t('workbenchNotifications.bellTitle', { p0: notifications.unreadCount })"
      :title="$t('notifications.bellTitle')"
    >
      <span
        class="i-tabler-bell"
        aria-hidden="true"
      />
      <span
        v-if="notifications.unreadCount > 0"
        class="wb-count"
        aria-hidden="true"
      >{{ badge }}</span>
    </button>
    <template #overlay>
      <div
        class="wb-menu"
        role="dialog"
        :aria-label="$t('notifications.title')"
      >
        <div class="wb-menu-title">
          <span>{{ $t('notifications.title') }}</span>
          <span class="wb-unread">{{ $t('notifications.unreadCount', { p0: notifications.unreadCount }) }}</span>
          <button
            v-if="notifications.unreadCount > 0"
            type="button"
            class="wb-markall"
            @click.stop="markAll"
          >
            {{ $t('notifications.markAllRead') }}
          </button>
        </div>
        <div class="wb-list">
          <button
            v-for="n in notifications.items"
            :key="n.id"
            type="button"
            class="wb-item"
            :class="{ unread: !n.readAt, jump: !!payloadOf(n) }"
            :aria-label="itemLabel(n)"
            @click="onItem(n)"
          >
            <span
              class="wb-item-icon"
              :class="[TYPE_META[n.type as BellNotificationType]?.icon, TYPE_META[n.type as BellNotificationType]?.tone]"
              aria-hidden="true"
            />
            <span class="wb-item-body">
              <span class="wb-item-top">
                <span class="wb-item-type">{{ typeLabels[n.type as BellNotificationType] ?? n.type }}</span>
                <span class="wb-item-time">{{ formatLocalClock(n.createdAt, false) }}</span>
              </span>
              <span class="wb-item-title">{{ n.title }}</span>
              <span
                v-if="n.body"
                class="wb-item-text"
              >{{ n.body }}</span>
            </span>
            <span
              v-if="payloadOf(n)"
              class="i-tabler-arrow-forward wb-jump"
              aria-hidden="true"
            />
            <span
              v-if="!n.readAt"
              class="wb-dot"
              aria-hidden="true"
            />
          </button>
          <div
            v-if="notifications.items.length === 0"
            class="wb-empty"
          >
            {{ $t('notifications.empty') }}
          </div>
        </div>
      </div>
    </template>
  </a-dropdown>
</template>

<style scoped>
.wb-bell {
  position: relative;
  display: inline-grid;
  place-items: center;
  width: 34px;
  height: 34px;
  padding: 0;
  color: var(--chat-ink-soft, var(--ink-soft));
  cursor: pointer;
  background: transparent;
  border: 1px solid transparent;
  border-radius: 9px;
}
.wb-bell:hover { color: var(--chat-ink, var(--ink)); background: var(--ws-hover, var(--hover-tint)); }
.wb-bell:focus-visible { outline: 2px solid var(--ws-focus, var(--focus-ring)); outline-offset: 2px; }
.wb-bell.unread { color: var(--tone-info-dot, #3b82f6); }
.wb-count {
  position: absolute;
  top: 1px;
  right: 1px;
  min-width: 16px;
  height: 16px;
  padding: 0 4px;
  font-family: var(--font-mono);
  font-size: var(--fs-micro, 11px);
  font-weight: 700;
  line-height: 16px;
  color: var(--on-accent, #fff);
  text-align: center;
  background: var(--tone-info-dot, #3b82f6);
  border-radius: 8px;
}
@media (pointer: coarse) {
  .wb-bell { width: 44px; height: 44px; }
}

.wb-menu {
  width: 320px;
  max-width: calc(100vw - 16px);
  padding: 6px;
  background: var(--paper, #fff);
  border: 1px solid var(--line);
  border-radius: var(--radius-panel-sm, 10px);
  box-shadow: 0 10px 32px rgba(0, 0, 0, 0.14);
}
.wb-menu-title {
  display: flex;
  gap: 6px;
  align-items: center;
  padding: 5px 8px;
  font-size: 11px;
  font-weight: 600;
  letter-spacing: 0.06em;
  color: var(--ink-faint);
  border-bottom: 1px solid var(--line);
}
.wb-unread { font-family: var(--font-mono); font-size: var(--fs-micro, 11px); color: var(--ink-soft); }
.wb-markall {
  margin-left: auto;
  min-height: 24px;
  font-size: 11px;
  color: var(--tone-info-dot, #3b82f6);
  cursor: pointer;
  background: transparent;
  border: 0;
}
.wb-markall:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: 1px; border-radius: 4px; }
.wb-list { max-height: 380px; overflow-y: auto; }
.wb-item {
  position: relative;
  display: flex;
  gap: 8px;
  align-items: flex-start;
  width: 100%;
  margin-top: 4px;
  padding: 7px 8px;
  text-align: start;
  cursor: pointer;
  background: transparent;
  border: 1px solid transparent;
  border-radius: var(--radius-panel-sm, 8px);
  transition: background var(--transition-fast, 0.15s), border-color var(--transition-fast, 0.15s);
}
.wb-item:hover, .wb-item:focus-visible { background: var(--paper-deep, var(--surface-sunken)); border-color: var(--line); }
.wb-item:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: 1px; }
.wb-item.unread { background: color-mix(in srgb, var(--tone-info-dot, #3b82f6) 6%, transparent); }
.wb-item-icon { flex: none; margin-top: 2px; font-size: 14px; color: var(--ink-faint); }
.wb-item-icon.sched { color: var(--tone-warning-dot, #d4a017); }
.wb-item-icon.reply { color: var(--tone-info-dot, #3b82f6); }
.wb-item-icon.hitl { color: var(--tone-warning-dot, #d4a017); }
.wb-item-icon.ok { color: var(--tone-success-dot); }
.wb-item-body { display: flex; flex: 1 1 auto; flex-direction: column; gap: 2px; min-width: 0; }
.wb-item-top { display: flex; gap: 6px; align-items: baseline; justify-content: space-between; }
.wb-item-type { font-size: 11.5px; font-weight: 600; letter-spacing: 0.04em; color: var(--ink-faint); }
.wb-item-time { font-family: var(--font-mono); font-size: var(--fs-micro, 11px); color: var(--ink-fainter, var(--ink-faint)); }
.wb-item-title { font-size: 12.5px; font-weight: 600; color: var(--ink); overflow-wrap: anywhere; }
.wb-item-text {
  display: -webkit-box;
  overflow: hidden;
  font-size: 11.5px;
  line-height: 1.5;
  color: var(--ink-soft);
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 2;
}
.wb-jump { flex: none; margin-top: 3px; font-size: 13px; color: var(--ink-faint); }
.wb-dot {
  flex: none;
  width: 6px;
  height: 6px;
  margin-top: 5px;
  background: var(--tone-info-dot, #3b82f6);
  border-radius: 50%;
}
.wb-empty {
  padding: 18px 10px;
  font-size: 11.5px;
  line-height: 1.6;
  color: var(--ink-faint);
  text-align: center;
}
</style>
