<script setup lang="ts">
import { computed, inject } from 'vue'
import FileContextChip from '@/app/components/workshop/ide/FileContextChip.vue'

const props = defineProps<{ metadata?: Record<string, unknown> | null }>()
const scope = inject<{ channelId?: string, sessionId?: string } | null>('aw:session-scope', null)
const openIdeFile = inject<((target: { path: string, lineStart?: number, lineEnd?: number, channelId?: string, sessionId?: string }) => void) | null>('aw:open-ide-file', null)

const context = computed(() => {
  const raw = props.metadata?.['x-aw-workspace-context']
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const row = raw as { path?: unknown, lineStart?: unknown, lineEnd?: unknown }
  if (typeof row.path !== 'string' || !row.path || row.path.length > 1024 || row.path.startsWith('/') || row.path.includes('..')) return null
  const lineStart = typeof row.lineStart === 'number' && Number.isSafeInteger(row.lineStart) && row.lineStart >= 1 ? row.lineStart : undefined
  const lineEnd = typeof row.lineEnd === 'number' && Number.isSafeInteger(row.lineEnd) && row.lineEnd >= 1 ? row.lineEnd : undefined
  return {
    path: row.path,
    fileName: row.path.split('/').at(-1) ?? row.path,
    ...(lineStart ? { lineStart } : {}),
    ...(lineEnd ? { lineEnd } : {}),
  }
})

function open(): void {
  const value = context.value
  if (!value || !openIdeFile) return
  openIdeFile({
    path: value.path,
    lineStart: value.lineStart,
    lineEnd: value.lineEnd,
    channelId: scope?.channelId,
    sessionId: scope?.sessionId,
  })
}
</script>

<template>
  <FileContextChip
    v-if="context"
    :context="context"
    clickable
    compact
    @click="open"
  />
</template>
