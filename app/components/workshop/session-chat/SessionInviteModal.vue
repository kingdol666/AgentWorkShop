<script setup lang="ts">
/**
 * 邀请频道成员加入当前会话：可搜索、多选、显示已选人数。
 */
import { computed, ref, watch } from 'vue'

const props = defineProps<{
  open: boolean
  sessionTitle: string
  candidates: Array<{ userId: string, name: string, role: 'owner' | 'member' }>
  loading?: boolean
}>()

const emit = defineEmits<{
  (e: 'update:open', open: boolean): void
  (e: 'invite', userIds: string[]): void
}>()

const query = ref('')
const selected = ref<string[]>([])

watch(() => props.open, (open) => {
  if (open) {
    query.value = ''
    selected.value = []
  }
})

const filtered = computed(() => {
  const q = query.value.trim().toLowerCase()
  return q ? props.candidates.filter(c => c.name.toLowerCase().includes(q)) : props.candidates
})
const allSelected = computed(() => filtered.value.length > 0 && filtered.value.every(c => selected.value.includes(c.userId)))

function toggle(userId: string): void {
  selected.value = selected.value.includes(userId)
    ? selected.value.filter(id => id !== userId)
    : [...selected.value, userId]
}

function toggleAll(): void {
  if (allSelected.value) {
    const ids = new Set(filtered.value.map(c => c.userId))
    selected.value = selected.value.filter(id => !ids.has(id))
  }
  else {
    selected.value = [...new Set([...selected.value, ...filtered.value.map(c => c.userId)])]
  }
}

function submit(): void {
  if (!selected.value.length || props.loading) return
  emit('invite', selected.value)
}
</script>

<template>
  <a-modal
    :open="open"
    title="邀请成员加入会话"
    :width="460"
    :footer="null"
    :mask-closable="!loading"
    @cancel="emit('update:open', false)"
  >
    <p class="si-sub">
      邀请 <strong>{{ sessionTitle }}</strong> 的协作成员。被邀请人会在通知中收到邀请，接受后即可查看完整时间线并参与。
    </p>
    <div class="si-search">
      <span class="i-tabler-search" />
      <input
        v-model="query"
        type="text"
        placeholder="搜索频道成员"
        aria-label="搜索频道成员"
      >
    </div>
    <div class="si-toolbar">
      <button
        type="button"
        class="si-link"
        @click="toggleAll"
      >
        {{ allSelected ? '取消全选' : '全选' }}
      </button>
      <span class="si-spacer" />
      <span class="si-count">已选 {{ selected.length }} 人</span>
    </div>
    <div class="si-list">
      <button
        v-for="candidate in filtered"
        :key="candidate.userId"
        type="button"
        class="si-row"
        :class="{ on: selected.includes(candidate.userId) }"
        @click="toggle(candidate.userId)"
      >
        <span class="si-check">
          <span
            v-if="selected.includes(candidate.userId)"
            class="i-tabler-check"
          />
        </span>
        <span class="si-avatar">{{ candidate.name.charAt(0) }}</span>
        <span class="si-name">{{ candidate.name }}</span>
        <span class="si-role">{{ candidate.role === 'owner' ? '频道 owner' : '成员' }}</span>
      </button>
      <div
        v-if="!filtered.length"
        class="si-empty"
      >
        {{ candidates.length ? '没有匹配的成员' : '频道里没有可邀请的其他成员' }}
      </div>
    </div>
    <div class="si-actions">
      <button
        type="button"
        class="si-btn"
        :disabled="loading"
        @click="emit('update:open', false)"
      >
        取消
      </button>
      <button
        type="button"
        class="si-btn is-primary"
        :disabled="!selected.length || loading"
        @click="submit"
      >
        <span
          v-if="loading"
          class="i-tabler-loader-2 spin"
        />
        邀请 {{ selected.length ? selected.length : '' }} 人
      </button>
    </div>
  </a-modal>
</template>

<style scoped>
.si-sub {
  margin: 0 0 12px;
  font-size: 12.5px;
  line-height: 1.65;
  color: var(--chat-ink-soft);
}
.si-sub strong { color: var(--chat-ink); }
.si-search {
  display: flex;
  gap: 7px;
  align-items: center;
  padding: 6px 9px;
  background: var(--chat-canvas);
  border: 1px solid var(--chat-line);
  border-radius: 8px;
}
.si-search input {
  flex: 1 1 auto;
  font-size: 12.5px;
  color: var(--chat-ink);
  background: transparent;
  border: 0;
  outline: none;
}
.si-toolbar { display: flex; align-items: center; padding: 8px 2px 5px; }
.si-link { font-size: 11px; color: var(--ws-accent); cursor: pointer; background: transparent; border: 0; }
.si-spacer { flex: 1 1 auto; }
.si-count { font-family: var(--font-mono); font-size: 10px; color: var(--chat-ink-faint); }
.si-list { max-height: 300px; overflow-y: auto; border: 1px solid var(--chat-line); border-radius: 9px; }
.si-row {
  display: flex;
  gap: 9px;
  align-items: center;
  width: 100%;
  padding: 7px 9px;
  text-align: left;
  cursor: pointer;
  background: transparent;
  border: 0;
  border-bottom: 1px solid var(--chat-line);
}
.si-row:last-child { border-bottom: 0; }
.si-row:hover { background: var(--hover-tint); }
.si-row.on { background: color-mix(in srgb, var(--ws-accent) 6%, transparent); }
.si-check {
  display: grid;
  place-items: center;
  width: 16px;
  height: 16px;
  color: var(--chat-canvas);
  border: 1px solid var(--chat-line-strong);
  border-radius: 4px;
}
.si-row.on .si-check { background: var(--ws-accent); border-color: var(--ws-accent); }
.si-avatar {
  display: grid;
  place-items: center;
  width: 24px;
  height: 24px;
  font-size: 9.5px;
  font-weight: 700;
  color: var(--chat-ink-soft);
  background: color-mix(in srgb, var(--chat-ink) 12%, var(--chat-surface));
  border-radius: 50%;
}
.si-name { flex: 1 1 auto; overflow: hidden; font-size: 12.5px; color: var(--chat-ink); text-overflow: ellipsis; white-space: nowrap; }
.si-role { font-family: var(--font-mono); font-size: 9px; color: var(--chat-ink-faint); }
.si-empty { padding: 28px 12px; font-size: 12px; color: var(--chat-ink-faint); text-align: center; }
.si-actions { display: flex; gap: 8px; justify-content: flex-end; margin-top: 14px; }
.si-btn {
  padding: 5px 13px;
  font-size: 12px;
  color: var(--chat-ink-soft);
  cursor: pointer;
  background: var(--chat-surface);
  border: 1px solid var(--chat-line);
  border-radius: 7px;
}
.si-btn.is-primary { color: var(--chat-canvas); background: var(--ws-accent); border-color: var(--ws-accent); }
.si-btn:disabled { opacity: 0.5; cursor: default; }
.spin { animation: spin 1s linear infinite; }
@keyframes spin { to { transform: rotate(360deg); } }
</style>
