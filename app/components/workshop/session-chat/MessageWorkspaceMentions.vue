<script setup lang="ts">
import { computed, inject } from 'vue'
import { parseWorkspaceMentionsMeta } from '@/app/composables/workshop/workspace-mentions'
import WorkspacePathBubble from './WorkspacePathBubble.vue'

const props = defineProps<{
  metadata?: Record<string, unknown> | null
}>()

const scope = inject<{ channelId?: string, sessionId?: string } | null>('aw:session-scope', null)
const openIdeFile = inject<((target: { path: string, lineStart?: number, lineEnd?: number, channelId?: string, sessionId?: string }) => void) | null>('aw:open-ide-file', null)

const mentions = computed(() => parseWorkspaceMentionsMeta(props.metadata?.['x-aw-workspace-mentions']))

function open(path: string): void {
  if (!openIdeFile) return
  openIdeFile({ path, channelId: scope?.channelId, sessionId: scope?.sessionId })
}
</script>

<template>
  <div
    v-if="mentions.length"
    class="message-workspace-refs"
    :aria-label="$t('sessionComposer.workspace.selected')"
  >
    <WorkspacePathBubble
      v-for="mention in mentions"
      :key="`${mention.kind}:${mention.path}`"
      :mention="mention"
      :clickable="mention.kind === 'file' && !!openIdeFile"
      variant="message"
      compact
      @open="open(mention.path)"
    />
  </div>
</template>

<style scoped>
.message-workspace-refs {
  display: flex;
  flex-wrap: wrap;
  gap: 5px;
  margin-block-end: 7px;
}
</style>
