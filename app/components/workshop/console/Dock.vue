<script setup lang="ts">
/** 控制台覆盖层；抽屉与命令面板共用页面持有的状态。 */
import type { CenterView } from '@/app/pages/workshop/composables/useWorkspaceShell'

defineProps<{
  wsId: string
  channelId: string
}>()

const view = defineModel<CenterView>('view', { required: true })
const agentOpen = defineModel<boolean>('agentOpen', { required: true })
const agentId = defineModel<string | null>('agentId', { required: true })
const taskOpen = defineModel<boolean>('taskOpen', { required: true })
const taskId = defineModel<string | null>('taskId', { required: true })
const paletteOpen = defineModel<boolean>('paletteOpen', { required: true })
const a2aOpen = defineModel<boolean>('a2aOpen', { required: true })
const emit = defineEmits<{ compose: [] }>()
</script>

<template>
  <workshop-agent-inspector-drawer
    v-model:open="agentOpen"
    :channel-id="channelId"
    :agent-id="agentId"
  />
  <workshop-task-inspector-drawer
    v-model:open="taskOpen"
    :channel-id="channelId"
    :task-id="taskId"
  />
  <workshop-a2a-rpc-debugger
    v-model:open="a2aOpen"
    :channel-id="channelId"
  />
  <workshop-command-palette
    v-model:open="paletteOpen"
    :ws-id="wsId"
    @set-view="view = $event"
    @open-a2a-debug="a2aOpen = true"
    @compose="emit('compose')"
  />
</template>
