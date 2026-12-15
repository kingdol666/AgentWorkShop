<script setup lang="ts">
/**
 * 项目文件树（递归、按需展开）。
 * 只渲染服务端已授权的相对路径；目录点击才请求下一层。
 */
import type { WorkspaceEntry } from './session-workspace-types'

defineOptions({ name: 'ProjectFileTree' })

const props = defineProps<{
  entry: WorkspaceEntry
  depth: number
  activePath: string
  expanded: Set<string>
  listings: Map<string, WorkspaceEntry[]>
  loading: Set<string>
  dirty: Set<string>
  filter?: string
}>()

const emit = defineEmits<{
  open: [path: string]
  toggle: [path: string]
}>()

const { locale } = useI18n()
const CODE_EXTENSIONS = new Set(['ts', 'tsx', 'js', 'jsx', 'mjs', 'cjs', 'vue', 'svelte', 'json', 'jsonc', 'css', 'scss', 'less', 'html', 'py', 'java', 'go', 'rs', 'c', 'cpp', 'h', 'cs', 'php', 'rb', 'sql', 'sh', 'ps1'])
const query = computed(() => (props.filter ?? '').trim().toLowerCase())
function matches(entry: WorkspaceEntry): boolean {
  return entry.name.toLowerCase().includes(query.value) || entry.path.toLowerCase().includes(query.value)
}
function hasMatch(entry: WorkspaceEntry, depth = 0): boolean {
  if (matches(entry)) return true
  if (entry.kind !== 'directory' || depth > 8) return false
  return (props.listings.get(entry.path) ?? []).some(child => hasMatch(child, depth + 1))
}
const visible = computed(() => !query.value || hasMatch(props.entry))
const children = computed(() => props.listings.get(props.entry.path) ?? [])
const visibleChildren = computed(() => !query.value ? children.value : children.value.filter(child => hasMatch(child)))
const isOpen = computed(() => props.entry.kind === 'directory' && (query.value ? visibleChildren.value.length > 0 : props.expanded.has(props.entry.path)))
const isLoading = computed(() => props.loading.has(props.entry.path))
const isCode = computed(() => CODE_EXTENSIONS.has((props.entry.name.split('.').at(-1) ?? '').toLowerCase()))
const dirtyTitle = computed(() => locale.value.startsWith('zh') ? '未保存' : 'Unsaved')
</script>

<template>
  <li v-if="visible">
    <button
      type="button"
      class="tree-row"
      :class="{ 'is-active': activePath === entry.path, 'is-dir': entry.kind === 'directory' }"
      :style="{ paddingInlineStart: `${8 + depth * 13}px` }"
      :title="entry.path"
      :aria-expanded="entry.kind === 'directory' ? isOpen : undefined"
      :aria-current="activePath === entry.path ? 'true' : undefined"
      @click="entry.kind === 'directory' ? emit('toggle', entry.path) : emit('open', entry.path)"
    >
      <span
        v-if="entry.kind === 'directory'"
        class="tree-chevron"
        :class="{ 'is-open': isOpen }"
        aria-hidden="true"
      >
        <span class="i-tabler-chevron-right" />
      </span>
      <span
        :class="entry.kind === 'directory' ? (isOpen ? 'i-tabler-folder-open' : 'i-tabler-folder') : (isCode ? 'i-tabler-file-code' : 'i-tabler-file-text')"
        class="tree-icon"
        aria-hidden="true"
      />
      <span class="tree-name">{{ entry.name }}</span>
      <span
        v-if="dirty.has(entry.path)"
        class="tree-dirty"
        :title="dirtyTitle"
        aria-hidden="true"
      />
      <span
        v-if="isLoading"
        class="tree-loading"
        aria-hidden="true"
      >…</span>
    </button>
    <ul
      v-if="isOpen && visibleChildren.length"
      class="tree-children"
    >
      <ProjectFileTree
        v-for="child in visibleChildren"
        :key="child.path"
        :entry="child"
        :depth="depth + 1"
        :active-path="activePath"
        :expanded="expanded"
        :listings="listings"
        :loading="loading"
        :dirty="dirty"
        :filter="filter"
        @open="emit('open', $event)"
        @toggle="emit('toggle', $event)"
      />
    </ul>
  </li>
</template>

<style scoped>
li { list-style: none; }
.tree-children { padding: 0; margin: 0; }
.tree-row {
  display: flex;
  gap: 5px;
  align-items: center;
  width: 100%;
  min-height: 26px;
  padding-block: 2px;
  padding-inline-end: 8px;
  overflow: hidden;
  font: 12.5px/1.4 var(--font-body);
  color: var(--chat-ink-soft);
  text-align: start;
  cursor: pointer;
  background: transparent;
  border: 0;
  border-radius: 5px;
}
.tree-row:hover { color: var(--chat-ink); background: var(--ws-hover); }
.tree-row.is-active {
  color: var(--chat-ink);
  background: var(--ws-selected);
  box-shadow: inset 2px 0 0 var(--chat-accent);
}
.tree-row:focus-visible { outline: 2px solid var(--ws-focus); outline-offset: -2px; }
.tree-chevron { display: grid; flex: none; place-items: center; width: 12px; font-size: 12px; color: var(--chat-ink-faint); transition: transform .12s ease; }
.tree-chevron.is-open { transform: rotate(90deg); }
.tree-icon { flex: none; font-size: 14px; color: var(--chat-ink-faint); }
.tree-row.is-dir .tree-icon { color: var(--chat-accent); }
.tree-name { flex: 1 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.tree-dirty { flex: none; width: 6px; height: 6px; background: var(--chat-accent); border-radius: 50%; }
.tree-loading { flex: none; color: var(--chat-ink-faint); }
</style>
