<script setup lang="ts">
/**
 * MountChannelModal —— 「新建 Channel 并挂载(空团队)」弹窗。
 * 表单字段/成功与失败提示/提交后字段重置语义保持不变;
 * 挂载成功后 emit('mounted'),由父组件刷新 channel 列表。
 */
import { message } from 'ant-design-vue'
import { useWorkspacesStore } from '@/app/stores/workshop/workspaces'
import { useWorkshopApi, type ChannelMode } from '@/app/composables/workshop/useWorkshopApi'

const { t } = useI18n()

const props = defineProps<{ wsId: string }>()
const open = defineModel<boolean>('open', { default: false })
const emit = defineEmits<{
  (e: 'mounted'): void
  /** 挂载成功后的频道聚焦走页面守卫路径(selectWorkspaceChannel),不直接写 store */
  (e: 'selectChannel', channelId: string): void
}>()

const wsStore = useWorkspacesStore()
const api = useWorkshopApi()

// ===== 新建 Channel 并挂载(空团队) =====
const mountForm = reactive({ name: '', description: '', workspace: '', scenarioPrompt: '', channelMode: 'generic' as ChannelMode })
const mountSubmitting = ref(false)
/** FileSelector 弹窗(选择服务器目录作为 workspace) */
const fileSelectorOpen = ref(false)
const lineId = ref<string>()
const lines = ref<Array<{ value: string, label: string }>>([])
const loadingLines = ref(false)
const lineError = ref('')
const integrated = computed(() => mountForm.channelMode === 'production_line_integrated')
let requestId = 0

async function loadLines(): Promise<void> {
  const request = ++requestId
  lineError.value = ''
  loadingLines.value = true
  try {
    const result = await api.listDcwLines()
    if (request !== requestId) return
    lines.value = result.data.lines.map(line => ({ value: line.id, label: line.name }))
  }
  catch (error) {
    if (request === requestId) lineError.value = apiErrorMessage(error)
  }
  finally {
    if (request === requestId) loadingLines.value = false
  }
}

watch([open, integrated, () => props.wsId], () => {
  requestId++
  lineId.value = undefined
  lines.value = []
  loadingLines.value = false
  lineError.value = ''
  if (open.value && integrated.value) void loadLines()
})
onBeforeUnmount(() => {
  requestId++
})

const createAndMount = async (): Promise<void> => {
  if (mountSubmitting.value) return
  if (!mountForm.name.trim()) {
    message.warning(t('channelSessionList.nameRequired'))
    return
  }
  mountSubmitting.value = true
  try {
    const res = await api.createChannel({
      name: mountForm.name.trim(),
      channelMode: mountForm.channelMode,
      lineId: integrated.value ? lineId.value : undefined,
      description: mountForm.description || undefined,
      scenarioPrompt: mountForm.scenarioPrompt.trim() || undefined,
      workspace: mountForm.workspace.trim() || undefined,
      // 挂载目标随创建请求一起提交,由服务端原子校验并挂载。缺省时服务端会把频道
      // 挂到 owner 的默认工作区,再补一次挂载就会让频道同时出现在两个工作区。
      workspaceId: props.wsId,
    })
    const created = (res as unknown as { data?: { channelId?: string } })?.data
    const channelId = created?.channelId
    if (!channelId) throw new Error(t('channelSessionList.k1bg6shc027'))
    let listLoaded = true
    try {
      await wsStore.load()
    }
    catch {
      // 频道已创建并挂载,只是清单刷新失败;下次加载即与服务端一致
      listLoaded = false
    }
    const workspace = wsStore.workspaces.find(w => w.id === props.wsId)
    // 清单刷新失败时本地补一行挂载清单,否则页面守卫会把这个"未知频道"拒之门外;
    // 聚焦新频道走 emit selectChannel 的守卫路径(清单拿到且已有 active 时不抢焦点)。
    if (!listLoaded && workspace && !workspace.channelIds.includes(channelId)) workspace.channelIds.push(channelId)
    if (!listLoaded || !workspace?.activeChannelId) emit('selectChannel', channelId)
    open.value = false
    mountForm.name = ''
    mountForm.description = ''
    mountForm.workspace = ''
    mountForm.scenarioPrompt = ''
    mountForm.channelMode = 'generic'
    emit('mounted')
    message.success(t('channelSessionList.kn89jvs028'))
  }
  catch (e) {
    message.error(t('channelSessionList.k1x2th9e041', { p0: apiErrorMessage(e) }))
  }
  finally {
    mountSubmitting.value = false
  }
}
</script>

<template>
  <a-modal
    v-model:open="open"
    :title="$t('channelSessionList.k1qjyl6l002')"
    :confirm-loading="mountSubmitting"
    :mask-closable="!mountSubmitting"
    :closable="!mountSubmitting"
    :keyboard="!mountSubmitting"
    :cancel-button-props="{ disabled: mountSubmitting }"
    :ok-text="$t('common.create')"
    :cancel-text="$t('common.cancel')"
    @ok="createAndMount"
  >
    <a-form
      class="mount-form"
      layout="vertical"
      :disabled="mountSubmitting"
    >
      <a-form-item :label="$t('channelSessionList.channelMode')">
        <a-select
          v-model:value="mountForm.channelMode"
          :options="[
            { value: 'generic', label: $t('channelSessionList.modeGeneric') },
            { value: 'production_line_integrated', label: $t('channelSessionList.modeIntegrated') },
          ]"
        />
      </a-form-item>
      <a-form-item :label="$t('channelSessionList.nameLabel')">
        <a-input
          v-model:value="mountForm.name"
          :aria-label="$t('channelSessionList.nameLabel')"
        />
      </a-form-item>
      <a-form-item
        v-if="integrated"
        :label="$t('channelSessionList.createLineLabel')"
      >
        <a-select
          v-model:value="lineId"
          allow-clear
          show-search
          option-filter-prop="label"
          :aria-label="$t('channelSessionList.createLineLabel')"
          :placeholder="$t('channelSessionList.createLinePlaceholder')"
          :options="lines"
          :loading="loadingLines"
          :disabled="mountSubmitting || loadingLines || !!lineError"
        />
        <div
          v-if="lineError"
          role="alert"
          class="ws-hint"
        >
          {{ lineError }}
          <a-button
            type="link"
            @click="loadLines"
          >
            {{ $t('channelSessionList.retryLines') }}
          </a-button>
        </div>
        <div
          v-else-if="!loadingLines && !lines.length"
          class="ws-hint"
        >
          {{ $t('channelSessionList.emptyLines') }}
        </div>
      </a-form-item>
      <a-form-item :label="$t('channelSessionList.k40gkk003')">
        <a-input v-model:value="mountForm.description" />
      </a-form-item>
      <a-form-item :label="$t('channelSessionList.k1wj4f38004')">
        <a-textarea
          v-model:value="mountForm.scenarioPrompt"
          :rows="3"
          :placeholder="$t('channelSessionList.k1098zie005')"
        />
        <template #extra>
          <span class="ws-hint">{{ $t('channelSessionList.k1u3zsr5017') }}</span>
        </template>
      </a-form-item>
      <a-form-item :label="$t('channelSessionList.kmgv4h5006')">
        <a-input-group compact>
          <a-input
            v-model:value="mountForm.workspace"
            style="width: 70%"
            :placeholder="$t('channelSessionList.wsPh1')"
            allow-clear
            @press-enter="createAndMount"
          />
          <a-button
            style="width: 30%"
            @click="fileSelectorOpen = true"
          >
            {{ $t('channelSessionList.k3pz0ma018') }}
          </a-button>
        </a-input-group>
        <template #extra>
          <span class="ws-hint">{{ $t('channelSessionList.kucq30k019') }}</span>
        </template>
      </a-form-item>
      <a-form-item>
        <span class="ws-hint">{{ $t('channelSessionList.k1ful761020') }}</span>
      </a-form-item>
    </a-form>
  </a-modal>

  <!-- FileSelector:服务器目录选择 -> 回填工作目录 -->
  <workshop-file-selector-modal
    v-model:open="fileSelectorOpen"
    :title="$t('channelSessionList.kbdp56k013')"
    :initial-path="mountForm.workspace || undefined"
    @select="(p) => { mountForm.workspace = p }"
  />
</template>

<style scoped>
.mount-form :deep(.ant-form-item) { margin-bottom: 16px; }
.mount-form :deep(.ant-form-item:last-child) { margin-bottom: 0; }
.ws-hint { line-height: 1.5; font-size: 13px; color: var(--ink-faint); }
</style>
