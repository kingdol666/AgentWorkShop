<script setup lang="ts">
/**
 * Console IDE 视图：文件资源管理器 + 编辑器（树与编辑逻辑复用 SessionProjectFiles）。
 * 通过 expose 向页面编排层提供 openPath / hasUnsavedFiles，供工具调用跳转与离开守卫使用。
 */
import SessionProjectFiles from './SessionProjectFiles.vue'
import type { IdeFileContext, IdeSource, SessionMetaLite } from '@/app/composables/workshop/ide-types'

defineProps<{
  channelId?: string
  sessionId?: string | null
  visible: boolean
  sessionMeta?: SessionMetaLite | null
  workProjectId?: string | null
}>()

const emit = defineEmits<{
  (e: 'activeFile', context: IdeFileContext | null): void
  (e: 'sourceChange', source: IdeSource | null): void
}>()

const filesRef = ref<InstanceType<typeof SessionProjectFiles> | null>(null)

defineExpose({
  openPath: (path: string, options?: { lineStart?: number, lineEnd?: number }) =>
    filesRef.value?.openPath(path, options) ?? Promise.resolve(false),
  openSessionPath: (path: string, options?: { lineStart?: number, lineEnd?: number }) =>
    filesRef.value?.openSessionPath(path, options) ?? Promise.resolve(false),
  hasUnsavedFiles: () => filesRef.value?.hasUnsavedFiles() ?? false,
})
</script>

<template>
  <div class="ide-workspace-view">
    <SessionProjectFiles
      ref="filesRef"
      mode="ide"
      :visible="visible"
      :channel-id="channelId"
      :session-id="sessionId"
      :session-meta="sessionMeta"
      :work-project-id="workProjectId"
      @active-file="emit('activeFile', $event)"
      @source-change="emit('sourceChange', $event)"
    />
  </div>
</template>

<style scoped>
.ide-workspace-view {
  display: flex;
  flex: 1 1 auto;
  min-width: 0;
  min-height: 0;
  overflow: hidden;
  background: var(--chat-canvas);
}
</style>
