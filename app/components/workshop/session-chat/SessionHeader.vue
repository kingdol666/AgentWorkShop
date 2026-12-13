<script setup lang="ts">
/**
 * 会话头部：标题/状态/可见性/成员栈/分享与上下文入口。
 * 视觉目标是 Claude/ChatGPT 的安静标题条：信息分层，动作收敛到右侧。
 */
import { computed, nextTick, ref } from 'vue'
import { agentHueColor } from '@/app/composables/workshop/useEventBlocks'
import type { ChannelSessionSummaryDto, SessionAgentMemberDto, SessionHumanMemberDto } from '@/app/composables/workshop/useWorkshopApi'

const props = defineProps<{
  session: ChannelSessionSummaryDto | null
  humans: SessionHumanMemberDto[]
  agents: SessionAgentMemberDto[]
  visibility: 'private' | 'channel'
  canManage: boolean
  canJoin: boolean
  canPost: boolean
  isMember: boolean
  canLeave: boolean
  liveOpen: boolean
  /** R34：本会话生效的资料空间数量（0/未加载 → 不显示计数） */
  spaceCount?: number
}>()

const emit = defineEmits<{
  invite: []
  addAgent: []
  openAgent: [agentId: string]
  toggleVisibility: []
  rename: [title: string]
  close: []
  leave: []
  join: []
  openContext: []
  openSpaces: []
}>()

const editing = ref(false)
const draft = ref('')
const titleInput = ref<HTMLInputElement | null>(null)
const menuOpen = ref(false)

const activeHumans = computed(() => props.humans.filter(h => h.status === 'active'))
const humanCount = computed(() => activeHumans.value.length)
const agentCount = computed(() => props.agents.length)
const memberCount = computed(() => humanCount.value + agentCount.value)
const ownerName = computed(() => {
  const owner = props.humans.find(h => h.role === 'owner' && h.status === 'active')
  return owner?.name ?? props.session?.ownerName ?? '—'
})
const statusLabel = computed(() => props.session?.status === 'active' ? '进行中' : props.session?.status === 'closed' ? '已关闭' : '关闭中')
const visibilityLabel = computed(() => props.visibility === 'channel' ? '公开' : '私有')
const visibilityIcon = computed(() => props.visibility === 'channel' ? 'i-tabler-world' : 'i-tabler-lock')
const avatars = computed(() => {
  const humans = activeHumans.value.slice(0, 3).map(h => ({ key: `u:${h.userId}`, name: h.name, color: '', kind: 'human' as const }))
  const agents = props.agents.slice(0, Math.max(0, 4 - humans.length)).map(a => ({ key: `a:${a.agentId}`, name: a.name.replace(/·session·\d+$/, ''), color: agentHueColor(a.agentId), kind: 'agent' as const }))
  return [...humans, ...agents]
})
const overflow = computed(() => Math.max(0, memberCount.value - avatars.value.length))

function startRename(): void {
  if (!props.canManage || !props.session) return
  menuOpen.value = false
  draft.value = props.session.title
  editing.value = true
  nextTick(() => {
    titleInput.value?.focus()
    titleInput.value?.select()
  })
}

function commitRename(): void {
  const next = draft.value.trim()
  editing.value = false
  if (next && next !== props.session?.title) emit('rename', next)
}

function toggleVisibility(): void {
  menuOpen.value = false
  emit('toggleVisibility')
}
</script>

<template>
  <header class="sh">
    <div class="sh-main">
      <div class="sh-title-row">
        <input
          v-if="editing"
          ref="titleInput"
          v-model="draft"
          class="sh-title-input"
          maxlength="120"
          @keydown.enter.prevent="commitRename"
          @keydown.esc.prevent="editing = false"
          @blur="commitRename"
        >
        <h1
          v-else
          class="sh-title"
          :title="session?.title"
          @dblclick="startRename"
        >
          {{ session?.title || '会话' }}
        </h1>
        <span
          class="sh-status"
          :class="{ 'is-closed': session?.status !== 'active' }"
        >{{ statusLabel }}</span>
        <button
          v-if="canManage"
          type="button"
          class="sh-vis"
          :class="{ 'is-public': visibility === 'channel' }"
          :title="visibility === 'channel' ? '公开：频道成员可发现并加入' : '私有：仅成员可见'"
          @click="toggleVisibility"
        >
          <span :class="visibilityIcon" />
          {{ visibilityLabel }}
        </button>
        <span
          v-else
          class="sh-vis is-static"
        >
          <span :class="visibilityIcon" />
          {{ visibilityLabel }}
        </span>
      </div>
      <div class="sh-sub">
        <span class="sh-owner">{{ ownerName }}</span>
        <template v-if="session?.workProjectName">
          <span class="sh-dot">·</span>
          <span
            class="sh-project"
            :title="session.workProjectName"
          >
            <span
              class="i-tabler-folder"
              aria-hidden="true"
            />
            {{ session.workProjectName }}
          </span>
        </template>
        <span class="sh-dot">·</span>
        <span>{{ humanCount }} 位成员</span>
        <span class="sh-dot">·</span>
        <span>{{ agentCount }} 个 Agent</span>
        <span
          class="sh-live"
          :class="{ 'is-off': !liveOpen }"
        >
          <span class="sh-live-dot" />
          {{ liveOpen ? '实时' : '重连中' }}
        </span>
      </div>
    </div>

    <div class="sh-actions">
      <a-popover
        placement="bottomRight"
        trigger="click"
      >
        <button
          type="button"
          class="sh-members"
          :aria-label="`成员 ${memberCount} 人`"
        >
          <span
            v-for="avatar in avatars"
            :key="avatar.key"
            class="sh-avatar"
            :class="avatar.kind"
            :style="avatar.color ? { background: avatar.color } : undefined"
            :title="avatar.name"
          >{{ avatar.name.charAt(0) }}</span>
          <span
            v-if="overflow > 0"
            class="sh-avatar is-more"
          >+{{ overflow }}</span>
        </button>
        <template #content>
          <div class="sh-pop">
            <div class="sh-pop-label">
              人类成员
            </div>
            <div
              v-for="human in activeHumans"
              :key="human.userId"
              class="sh-pop-row"
            >
              <span class="sh-pop-avatar">{{ human.name.charAt(0) }}</span>
              <span class="sh-pop-name">{{ human.name }}</span>
              <span class="sh-pop-role">{{ human.role === 'owner' ? '创建者' : '成员' }}</span>
            </div>
            <div class="sh-pop-label">
              Agent
            </div>
            <button
              v-for="agent in agents"
              :key="agent.agentId"
              type="button"
              class="sh-pop-row is-button"
              @click="emit('openAgent', agent.agentId)"
            >
              <span
                class="sh-pop-avatar is-agent"
                :style="{ background: agentHueColor(agent.agentId) }"
              >{{ agent.name.replace(/·session·\d+$/, '').charAt(0) }}</span>
              <span class="sh-pop-name">{{ agent.name.replace(/·session·\d+$/, '') }}</span>
              <span class="sh-pop-role">运行配置</span>
            </button>
          </div>
        </template>
      </a-popover>

      <button
        v-if="canJoin"
        type="button"
        class="sh-btn is-primary"
        @click="emit('join')"
      >
        <span class="i-tabler-user-plus" />
        加入
      </button>
      <button
        v-if="canManage && session?.status === 'active'"
        type="button"
        class="sh-btn"
        @click="emit('invite')"
      >
        <span class="i-tabler-user-plus" />
        邀请
      </button>
      <button
        type="button"
        class="sh-btn is-ghost"
        title="资料空间"
        @click="emit('openSpaces')"
      >
        <span class="i-tabler-stack-2" />
        <span class="sh-btn-text">资料空间{{ spaceCount ? ` · ${spaceCount}` : '' }}</span>
      </button>
      <button
        type="button"
        class="sh-btn is-ghost"
        title="会话上下文"
        @click="emit('openContext')"
      >
        <span class="i-tabler-list-details" />
        <span class="sh-btn-text">上下文</span>
      </button>

      <div
        v-if="canManage || isMember"
        class="sh-more-wrap"
      >
        <button
          type="button"
          class="sh-icon-btn"
          aria-label="更多会话操作"
          @click="menuOpen = !menuOpen"
        >
          <span class="i-tabler-dots" />
        </button>
        <div
          v-if="menuOpen"
          class="sh-menu"
          @click.stop
        >
          <button
            type="button"
            class="sh-menu-item"
            @click="startRename"
          >
            <span class="i-tabler-pencil" />
            改名
          </button>
          <button
            v-if="canManage && session?.status === 'active' && session.instanceKind === 'manual'"
            type="button"
            class="sh-menu-item"
            @click="menuOpen = false; emit('addAgent')"
          >
            <span class="i-tabler-user-plus" />
            添加 Agent 到会话
          </button>
          <button
            type="button"
            class="sh-menu-item"
            @click="toggleVisibility"
          >
            <span :class="visibilityIcon" />
            {{ visibility === 'channel' ? '设为私有' : '公开给频道' }}
          </button>
          <button
            type="button"
            class="sh-menu-item"
            @click="menuOpen = false; emit('openContext')"
          >
            <span class="i-tabler-list-details" />
            上下文预览
          </button>
          <div class="sh-menu-sep" />
          <a-popconfirm
            v-if="canManage && session?.status === 'active'"
            title="关闭会话？将取消在飞任务并停用实例。"
            ok-text="关闭"
            cancel-text="取消"
            @confirm="menuOpen = false; emit('close')"
          >
            <button
              type="button"
              class="sh-menu-item is-danger"
            >
              <span class="i-tabler-archive" />
              关闭会话
            </button>
          </a-popconfirm>
          <a-popconfirm
            v-else-if="canLeave"
            title="退出会话？"
            ok-text="退出"
            cancel-text="取消"
            @confirm="menuOpen = false; emit('leave')"
          >
            <button
              type="button"
              class="sh-menu-item is-danger"
            >
              <span class="i-tabler-logout" />
              离开会话
            </button>
          </a-popconfirm>
        </div>
      </div>
    </div>
  </header>
</template>

<style scoped>
.sh {
  display: flex;
  flex: 0 0 auto;
  gap: 12px;
  align-items: center;
  justify-content: space-between;
  min-height: 58px;
  padding: 8px var(--ws-gutter, 16px);
  background: var(--chat-canvas);
  border-bottom: 1px solid var(--chat-line);
}
.sh-main { min-width: 0; }
.sh-title-row { display: flex; gap: 8px; align-items: center; min-width: 0; }
.sh-project {
  display: inline-flex;
  gap: 4px;
  align-items: center;
  min-width: 0;
  max-width: 22ch;
  overflow: hidden;
  color: var(--chat-ink-soft);
  text-overflow: ellipsis;
  white-space: nowrap;
}
.sh-project .i-tabler-folder { flex: none; font-size: 12.5px; color: var(--chat-accent); }
.sh-title {
  max-width: min(46vw, 560px);
  margin: 0;
  overflow: hidden;
  font-size: 16px;
  font-weight: 650;
  letter-spacing: -0.015em;
  color: var(--chat-ink);
  text-overflow: ellipsis;
  white-space: nowrap;
  cursor: text;
}
.sh-title-input {
  width: min(46vw, 560px);
  padding: 2px 6px;
  font-family: inherit;
  font-size: 15px;
  font-weight: 600;
  color: var(--chat-ink);
  background: var(--chat-surface);
  border: 1px solid var(--chat-line-strong);
  border-radius: var(--radius-control);
}
.sh-status {
  display: inline-flex;
  flex: 0 0 auto;
  gap: 5px;
  align-items: center;
  font-size: 11.5px;
  color: var(--chat-ink-faint);
}
.sh-status::before {
  width: 5px;
  height: 5px;
  content: "";
  background: var(--tone-success-dot);
  border-radius: 50%;
}
.sh-status.is-closed::before { background: var(--chat-ink-faint); opacity: 0.5; }
.sh-vis {
  display: inline-flex;
  flex: 0 0 auto;
  gap: 4px;
  align-items: center;
  height: 24px;
  padding: 0 8px;
  font-size: 11.5px;
  color: var(--chat-ink-faint);
  cursor: pointer;
  background: transparent;
  border: 1px solid var(--chat-line);
  border-radius: 999px;
}
.sh-vis:hover { color: var(--chat-ink-soft); border-color: var(--chat-line-strong); }
.sh-vis.is-public { color: var(--chat-ink-soft); }
.sh-vis.is-static { cursor: default; }
.sh-sub {
  display: flex;
  gap: 6px;
  align-items: center;
  margin-top: 3px;
  font-size: 11.5px;
  color: var(--chat-ink-faint);
}
.sh-owner { color: var(--chat-ink-soft); font-weight: 500; }
.sh-dot { display: none; }
.sh-live { display: inline-flex; gap: 4px; align-items: center; margin-left: 4px; }
.sh-live-dot { width: 5px; height: 5px; background: var(--tone-success-dot); border-radius: 50%; }
.sh-live.is-off { color: var(--tone-warning-dot); }
.sh-live.is-off .sh-live-dot { background: var(--tone-warning-dot); }

.sh-actions { display: flex; flex: 0 0 auto; gap: 4px; align-items: center; }
.sh-members {
  display: flex;
  align-items: center;
  padding: 0 6px 0 0;
  cursor: pointer;
  background: transparent;
  border: 0;
  border-radius: 999px;
}
.sh-members:hover { background: var(--hover-tint); }
.sh-avatar {
  display: grid;
  place-items: center;
  width: 24px;
  height: 24px;
  margin-left: -6px;
  font-size: 9.5px;
  font-weight: 650;
  color: var(--chat-ink-soft);
  background: color-mix(in srgb, var(--chat-ink) 12%, var(--chat-surface));
  border: 2px solid var(--chat-canvas);
  border-radius: 50%;
}
.sh-avatar:first-child { margin-left: 0; }
.sh-avatar.agent { color: #fff; }
.sh-avatar.is-more { color: var(--chat-ink-faint); background: var(--chat-surface); }
.sh-btn {
  display: inline-flex;
  gap: 5px;
  align-items: center;
  height: 28px;
  padding: 0 10px;
  font-size: 12px;
  font-weight: 500;
  color: var(--chat-ink-soft);
  cursor: pointer;
  background: transparent;
  border: 1px solid var(--chat-line);
  border-radius: 8px;
}
.sh-btn:hover { color: var(--chat-ink); background: var(--chat-surface); border-color: var(--chat-line-strong); }
.sh-btn.is-primary {
  color: var(--chat-surface);
  background: var(--chat-accent);
  border-color: var(--chat-accent);
}
.sh-btn.is-primary:hover { background: var(--chat-accent-strong); border-color: var(--chat-accent-strong); }
.sh-btn.is-ghost { border-color: transparent; }
.sh-btn.is-ghost:hover { border-color: var(--chat-line); }
.sh-btn-text { display: inline; }
.sh-icon-btn {
  display: grid;
  place-items: center;
  width: 28px;
  height: 28px;
  font-size: 15px;
  color: var(--chat-ink-soft);
  cursor: pointer;
  background: transparent;
  border: 1px solid transparent;
  border-radius: 7px;
}
.sh-icon-btn:hover { color: var(--chat-ink); background: var(--hover-tint); }
.sh-more-wrap { position: relative; }
.sh-menu {
  position: absolute;
  top: calc(100% + 6px);
  right: 0;
  z-index: 20;
  width: 196px;
  padding: 5px;
  background: var(--chat-material);
  border: 1px solid var(--chat-line);
  border-radius: var(--radius-shell);
  box-shadow: var(--chat-shadow);
  backdrop-filter: var(--ui-material-filter);
}
.sh-menu-item {
  display: flex;
  gap: 8px;
  align-items: center;
  width: 100%;
  height: 30px;
  padding: 0 8px;
  font-size: 12.5px;
  color: var(--chat-ink);
  text-align: left;
  cursor: pointer;
  background: transparent;
  border: 0;
  border-radius: 7px;
}
.sh-menu-item:hover { background: var(--hover-tint); }
.sh-menu-item.is-danger { color: var(--tone-danger-dot); }
.sh-menu-sep { height: 1px; margin: 4px 6px; background: var(--chat-line); }
.sh-pop { width: 248px; }
.sh-pop-label {
  padding: 6px 4px 4px;
  font-size: 10.5px;
  font-weight: 500;
  color: var(--chat-ink-faint);
}
.sh-pop-row { display: flex; gap: 8px; align-items: center; padding: 5px 4px; }
.sh-pop-row.is-button {
  width: 100%;
  font-family: var(--font-body);
  text-align: left;
  cursor: pointer;
  background: transparent;
  border: 0;
  border-radius: 6px;
}
.sh-pop-row.is-button:hover { background: var(--hover-tint); }
.sh-pop-avatar {
  display: grid;
  place-items: center;
  width: 22px;
  height: 22px;
  font-size: 9.5px;
  font-weight: 650;
  color: var(--chat-ink-soft);
  background: color-mix(in srgb, var(--chat-ink) 12%, var(--chat-surface));
  border-radius: 50%;
}
.sh-pop-avatar.is-agent { color: #fff; }
.sh-pop-name { flex: 1 1 auto; overflow: hidden; font-size: 12.5px; color: var(--chat-ink); text-overflow: ellipsis; white-space: nowrap; }
.sh-pop-role { font-size: 10.5px; color: var(--chat-ink-faint); }
@media (max-width: 900px) {
  .sh-btn-text { display: none; }
  .sh-title { max-width: 34vw; }
}
@media (max-width: 760px) {
  .sh { flex-wrap: wrap; gap: 4px 8px; }
  .sh-actions { gap: 2px; margin-inline-start: auto; }
  .sh-sub { display: none; }
}
@media (pointer: coarse) {
  .sh-btn, .sh-icon-btn, .sh-menu-item, .sh-members { min-height: 44px; }
  .sh-icon-btn, .sh-btn { min-width: 44px; justify-content: center; }
}
</style>
