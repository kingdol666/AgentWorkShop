<script setup lang="ts">
/**
 * Channel 模板中心(v10):场景 + 工作目录 + 团队组合的可复用模板。
 * - 用户隔离:私有仅本人;公开全员可实例化(仅属主可改删);内置(锁)公开只读。
 * - 创建:手写组合(lead + 成员模板引用 + 场景 + 工作目录 + 可见性)。
 * - 实例化:一键按模板新建 Channel(成员自动装配);workspace 挂载入口见左侧会话栏。
 * - admin:全量视图(含他人私有),附创建者。
 */
import { message } from 'ant-design-vue'
import { useWorkshopApi, type ChannelMode, type ChannelTemplateDto, type AgentTemplateDto, type ChannelTemplateMemberDto } from '../../composables/workshop/useWorkshopApi'
import { useUserStore } from '../../stores/workshop/user'

const { t: tt } = useI18n()

/** 内置 Channel 模板的描述/场景预览按稳定 id 翻译;自建回退原文 */
const seedDesc = (t: { id: string, description: string }): string =>
  SEED_EXTRA_KEYS[t.id]?.desc ? tt(SEED_EXTRA_KEYS[t.id]!.desc!) : t.description
const seedScenario = (t: { id: string, scenarioPrompt: string }): string =>
  SEED_EXTRA_KEYS[t.id]?.scenario ? tt(SEED_EXTRA_KEYS[t.id]!.scenario!) : t.scenarioPrompt

definePageMeta({ layout: 'default' })

const api = useWorkshopApi()
const mounted = useMounted()
const userStore = useUserStore()
const templates = ref<ChannelTemplateDto[]>([])
const agentTemplates = ref<AgentTemplateDto[]>([])
const loading = ref(false)

const load = async (): Promise<void> => {
  loading.value = true
  try {
    const [t, a] = await Promise.all([api.listChannelTemplates(), api.listTemplates()])
    templates.value = (t as unknown as { data?: ChannelTemplateDto[] })?.data ?? []
    agentTemplates.value = (a as unknown as { data?: AgentTemplateDto[] })?.data ?? []
  }
  finally {
    loading.value = false
  }
}
// SSR 安全:setup 期 $http(axios)无法在服务端发相对地址请求(同 agents 页注释)
onMounted(() => {
  void load().catch(err => message.error(apiErrorMessage(err)))
})

type Filter = 'all' | 'mine' | 'public' | 'builtin'
const filter = ref<Filter>('all')
const shown = computed(() => {
  const uid = userStore.user?.id
  switch (filter.value) {
    case 'mine': return templates.value.filter(t => t.ownerUserId === uid)
    case 'public': return templates.value.filter(t => t.visibility === 'public')
    case 'builtin': return templates.value.filter(t => t.isBuiltin)
    default: return templates.value
  }
})

const canWrite = (t: ChannelTemplateDto): boolean =>
  !t.isBuiltin && (t.ownerUserId === userStore.user?.id || userStore.isAdmin)

const visTag = (t: ChannelTemplateDto): { text: string, color: string, icon?: string } => {
  if (t.isBuiltin) return { text: tt('ctpl.k3x23c021'), color: 'default', icon: 'i-tabler-lock' }
  if (t.visibility === 'public') return { text: tt('ctpl.k3wv1t022'), color: 'green' }
  return { text: tt('ctpl.k447jj023'), color: 'default' }
}

/** 成员预览名(引用模板 → 当前名,内置模板按稳定 id 翻译;内联 → 快照名) */
const memberLabel = (m: ChannelTemplateMemberDto): string =>
  'templateId' in m
    ? seedName(tt, agentTemplates.value.find(a => a.id === m.templateId)
    ?? { id: m.templateId, name: m.templateId.slice(0, 8) })
    : m.inline.name

const createOpen = ref(false)
const createForm = reactive({
  name: '',
  description: '',
  scenarioPrompt: '',
  workspace: '',
  visibility: 'private' as 'private' | 'public',
  leadId: '' as string,
  memberIds: [] as string[],
})
const openCreate = (): void => {
  createForm.name = ''
  createForm.description = ''
  createForm.scenarioPrompt = ''
  createForm.workspace = ''
  createForm.visibility = 'private'
  createForm.leadId = ''
  createForm.memberIds = []
  createOpen.value = true
}
const create = async (): Promise<void> => {
  if (!createForm.name.trim()) {
    message.warning(tt('ctpl.k1i0ji0y024'))
    return
  }
  const leadTpl = createForm.leadId ? agentTemplates.value.find(a => a.id === createForm.leadId) : undefined
  const members: ChannelTemplateMemberDto[] = createForm.memberIds
    .filter(id => id !== createForm.leadId)
    .map(id => ({ templateId: id, role: 'worker' as const }))
  try {
    await api.createChannelTemplate({
      name: createForm.name.trim(),
      description: createForm.description || undefined,
      scenarioPrompt: createForm.scenarioPrompt || undefined,
      workspace: createForm.workspace || undefined,
      lead: leadTpl ? { name: leadTpl.name, harness: leadTpl.harness, config: leadTpl.config } : null,
      members,
      visibility: createForm.visibility,
    })
    message.success(tt('ctpl.kyppebc025'))
    createOpen.value = false
    void load()
  }
  catch (e) {
    message.error(apiErrorMessage(e))
  }
}

/** 一键切换可见性 */
const toggleVisibility = async (t: ChannelTemplateDto, pub: boolean): Promise<void> => {
  try {
    await api.updateChannelTemplate(t.id, { visibility: pub ? 'public' : 'private' })
    message.success(pub ? tt('ctpl.kkziya3026') : tt('ctpl.k1xxabaf027'))
    void load()
  }
  catch (e) {
    message.error(apiErrorMessage(e))
  }
}

/** 实例化(不挂载;工作区内挂载走会话栏):选择频道模式及可选知识库集成 */
const instantiating = ref<string | null>(null)
const instOpen = ref(false)
const instTarget = ref<ChannelTemplateDto | null>(null)
const instKb = ref(true)
const instMode = ref<ChannelMode>('generic')
const openInstantiate = (t: ChannelTemplateDto): void => {
  instTarget.value = t
  instKb.value = true
  instMode.value = 'generic'
  instOpen.value = true
}
const confirmInstantiate = async (): Promise<void> => {
  const t = instTarget.value
  if (!t) return
  instantiating.value = t.id
  instOpen.value = false
  try {
    const options = { channelMode: instMode.value, ...(t.knowledgeBaseCapable ? { enableKnowledgeBase: instKb.value } : {}) }
    const res = await api.instantiateChannelTemplate(t.id, undefined, options)
    const data = (res as unknown as { data?: { channelId: string, agentCount: number } })?.data
    message.success(tt('ctpl.kefkfnl030', { p0: t.name, p1: data?.agentCount ?? 0 }))
  }
  catch (e) {
    message.error(apiErrorMessage(e))
  }
  finally {
    instantiating.value = null
  }
}

const remove = async (t: ChannelTemplateDto): Promise<void> => {
  await api.deleteChannelTemplate(t.id)
  message.success(tt('ctpl.k1oxfuqj028'))
  void load()
}

/** 复制模板 → 新私有副本(场景/工作目录/lead/成员含 Prefab 绑定全量照搬;属主=操作者) */
const cloning = ref<string | null>(null)
const cloneTpl = async (t: ChannelTemplateDto): Promise<void> => {
  cloning.value = t.id
  try {
    await api.cloneChannelTemplate(t.id)
    message.success(tt('ctpl.cloneOk', { p0: t.name }))
    void load()
  }
  catch (e) {
    message.error(apiErrorMessage(e))
  }
  finally {
    cloning.value = null
  }
}

useHead({ title: () => tt('titles.ctpl') })
</script>

<template>
  <div class="page">
    <header class="head">
      <div>
        <h1>Channel {{ $t('ctpl.k1f54iqd029') }}</h1>
        <p class="sub">
          {{ $t('ctpl.k18gglgp011') }}
        </p>
      </div>
      <a-space>
        <a-button @click="navigateTo('/workshop')">
          {{ $t('ctpl.krpx6qa012') }}
        </a-button>
        <a-button
          type="primary"
          @click="openCreate"
        >
          {{ $t('ctpl.k1efixrj013') }}
        </a-button>
      </a-space>
    </header>

    <div class="toolbar">
      <a-segmented
        v-model:value="filter"
        size="small"
        :options="[
          { value: 'all', label: $t('chips.chipAll', { n: templates.length }) },
          { value: 'mine', label: $t('chips.mine') },
          { value: 'public', label: $t('chips.public') },
          { value: 'builtin', label: $t('chips.builtin') },
        ]"
      />
      <ClientOnly>
        <span
          v-if="mounted && userStore.isAdmin"
          class="admin-note"
        ><span class="i-tabler-shield-check" /> {{ $t('ctpl.ka1gpdj014') }}</span>
      </ClientOnly>
    </div>

    <a-spin :spinning="loading">
      <div class="grid">
        <div
          v-for="t in shown"
          :key="t.id"
          class="card"
        >
          <div class="card-head">
            <span class="name">{{ seedName(tt, t) }}</span>
            <a-tag
              :color="visTag(t).color"
              class="vis-tag"
            >
              <span
                v-if="visTag(t).icon"
                :class="visTag(t).icon"
              />{{ visTag(t).text }}
            </a-tag>
            <a-switch
              v-if="!t.isBuiltin && canWrite(t)"
              :checked="t.visibility === 'public'"
              size="small"
              :checked-children="$t('ctpl.visPublic')"
              :un-checked-children="$t('ctpl.visPrivate')"
              @change="(v: unknown) => toggleVisibility(t, v === true)"
            />
            <span class="owner">{{ t.ownerName ?? '-' }}</span>
          </div>
          <p
            v-if="t.description"
            class="desc"
          >
            {{ seedDesc(t) }}
          </p>
          <div class="member-line">
            <span class="i-tabler-users-group" />
            <template v-if="t.lead || t.members.length > 0">
              <a-tag color="gold">
                lead
              </a-tag>
              <span class="lead-name">{{ t.lead?.name ?? memberLabel(t.members.find(m => m.role === 'lead') ?? t.members[0]!) }}</span>
              <span
                v-if="t.members.filter(m => m.role !== 'lead').length > 0"
                class="count"
              >+ {{ t.members.filter(m => m.role !== 'lead').length }} worker</span>
            </template>
            <span
              v-else
              class="count"
            >{{ $t('ctpl.k3rx4ps015') }}</span>
          </div>
          <div
            v-if="t.scenarioPrompt"
            class="scenario"
            role="group"
            tabindex="0"
            :aria-label="$t('ctpl.k1q87yho008')"
            :title="seedScenario(t)"
          >
            {{ seedScenario(t) }}
          </div>
          <div class="card-foot">
            <span
              v-if="t.workspace"
              class="ws"
              :title="t.workspace"
            ><span class="i-tabler-folder" /> {{ t.workspace }}</span>
            <span class="spacer" />
            <a-button
              size="small"
              type="text"
              :loading="cloning === t.id"
              :title="$t('ctpl.cloneTitle')"
              @click="cloneTpl(t)"
            >
              {{ $t('ctpl.cloneBtn') }}
            </a-button>
            <a-popconfirm
              v-if="canWrite(t)"
              :title="$t('ctpl.k117jag9001')"
              :ok-button-props="{ danger: true }"
              @confirm="remove(t)"
            >
              <a-button
                size="small"
                type="text"
                danger
              >
                {{ $t('ctpl.k3xakp016') }}
              </a-button>
            </a-popconfirm>
            <a-button
              size="small"
              type="primary"
              ghost
              :loading="instantiating === t.id"
              :title="$t('ctpl.knjomku002')"
              @click="openInstantiate(t)"
            >
              {{ $t('ctpl.k3mr1fo017') }}
            </a-button>
          </div>
        </div>
        <div
          v-if="shown.length === 0"
          class="card placeholder"
          @click="openCreate"
        >
          <span class="i-tabler-layout-grid-add big" />
          <span>{{ $t('ctpl.k19fglby018') }}</span>
        </div>
      </div>
    </a-spin>

    <a-modal
      v-model:open="createOpen"
      :title="$t('ctpl.newTplTitle')"
      :ok-text="$t('common.create')"
      :cancel-text="$t('common.cancel')"
      @ok="create"
    >
      <a-form layout="vertical">
        <a-form-item :label="$t('ctpl.k1f55q76003')">
          <a-input v-model:value="createForm.name" />
        </a-form-item>
        <a-form-item :label="$t('ctpl.k40gkk004')">
          <a-input v-model:value="createForm.description" />
        </a-form-item>
        <a-form-item :label="$t('ctpl.leadTplLabel')">
          <a-select
            v-model:value="createForm.leadId"
            allow-clear
            :placeholder="$t('ctpl.k1ju32o7005')"
            :options="agentTemplates.map(a => ({ value: a.id, label: `${a.name}(${a.harness})` }))"
          />
        </a-form-item>
        <a-form-item :label="$t('ctpl.k5uq1js006')">
          <a-select
            v-model:value="createForm.memberIds"
            mode="multiple"
            :placeholder="$t('ctpl.kqmdkc9007')"
            :options="agentTemplates.filter(a => a.id !== createForm.leadId).map(a => ({ value: a.id, label: `${a.name}(${a.harness})` }))"
          />
        </a-form-item>
        <a-form-item :label="$t('ctpl.k1q87yho008')">
          <a-textarea
            v-model:value="createForm.scenarioPrompt"
            :rows="3"
          />
        </a-form-item>
        <a-form-item :label="$t('ctpl.kk4u5cr009')">
          <a-input
            v-model:value="createForm.workspace"
            placeholder="data/workspaces/<channelId>"
          />
        </a-form-item>
        <a-form-item :label="$t('ctpl.k3lrqn0010')">
          <a-radio-group v-model:value="createForm.visibility">
            <a-radio value="private">
              {{ $t('ctpl.k17jfge3019') }}
            </a-radio>
            <a-radio value="public">
              {{ $t('ctpl.k191u0u5020') }}
            </a-radio>
          </a-radio-group>
        </a-form-item>
      </a-form>
    </a-modal>

    <a-modal
      v-model:open="instOpen"
      :title="tt('ctpl.kbInstTitle', { p0: instTarget?.name ?? '' })"
      :ok-text="$t('ctpl.k3mr1fo017')"
      :cancel-text="$t('common.cancel')"
      :confirm-loading="instantiating === instTarget?.id"
      @ok="confirmInstantiate"
    >
      <a-form layout="vertical">
        <a-form-item :label="$t('channelSessionList.channelMode')">
          <a-radio-group v-model:value="instMode">
            <a-radio value="generic">
              {{ $t('channelSessionList.modeGeneric') }}
            </a-radio>
            <a-radio value="production_line_integrated">
              {{ $t('channelSessionList.modeIntegrated') }}
            </a-radio>
          </a-radio-group>
        </a-form-item>
        <template v-if="instTarget?.knowledgeBaseCapable">
          <a-form-item :label="$t('ctpl.kbOption')">
            <a-switch
              v-model:checked="instKb"
              :checked-children="$t('ctpl.kbOn')"
              :un-checked-children="$t('ctpl.kbOff')"
            />
          </a-form-item>
          <p class="kb-hint">
            {{ $t('ctpl.kbHint') }}
          </p>
        </template>
      </a-form>
    </a-modal>
  </div>
</template>

<style scoped>
.page { max-width: 1240px; min-width: 0; margin: 0 auto; }
.head {
  display: flex;
  flex-wrap: wrap;
  gap: 12px 20px;
  align-items: flex-end;
  justify-content: space-between;
  padding-block: 8px 16px;
  margin-bottom: 16px;
  border-bottom: 1px solid var(--line);
}
.head > div { min-width: 0; }
.head h1 { margin: 0 0 6px; font-size: 26px; font-weight: 600; line-height: 1.2; overflow-wrap: anywhere; }
.sub { margin: 0; font-size: 13px; line-height: 1.55; color: var(--ink-faint); }
.head :deep(.ant-space) { flex-wrap: wrap; }

.toolbar {
  display: flex;
  flex-wrap: wrap;
  gap: 8px 14px;
  align-items: center;
  padding: 8px 12px;
  margin-bottom: 16px;
  background: var(--surface-sunken);
  border: 1px solid var(--line);
  border-radius: var(--radius-control);
}
.toolbar :deep(.ant-segmented) { max-width: 100%; overflow-x: auto; }
.admin-note { display: inline-flex; gap: 5px; align-items: center; font-size: 12px; color: var(--ink-faint); }

.grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(min(100%, 320px), 1fr)); gap: 14px; }
.card {
  display: flex;
  flex-direction: column;
  gap: 10px;
  min-width: 0;
  padding: 16px;
  background: var(--surface-card);
  border: 1px solid var(--line);
  border-radius: var(--radius-shell);
}
.card:hover, .card:focus-within { border-color: var(--line-strong); }
.card-head, .member-line, .card-foot { display: flex; flex-wrap: wrap; gap: 6px 8px; align-items: center; }
.name { flex: 1 1 120px; min-width: 0; font-size: 15px; font-weight: 650; color: var(--ink); overflow-wrap: anywhere; }
.vis-tag { margin-right: 0; }
.owner, .count, .ws { font: 11.5px/1.45 var(--font-mono); color: var(--ink-faint); overflow-wrap: anywhere; }
.desc { margin: 0; font-size: 13px; line-height: 1.55; color: var(--ink-soft); overflow-wrap: anywhere; }
.member-line { font-size: 12px; }
.lead-name { font-weight: 550; overflow-wrap: anywhere; }
.scenario {
  max-height: 6lh;
  padding: 8px 10px;
  overflow: auto;
  font: 11.5px/1.55 var(--font-mono);
  color: var(--ink-faint);
  overflow-wrap: anywhere;
  white-space: pre-line;
  background: var(--surface-sunken);
  border-radius: var(--radius-control);
}
.scenario:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: 2px; }
.card-foot { padding-top: 10px; margin-top: auto; border-top: 1px solid var(--line); }
.ws { display: inline-flex; gap: 5px; align-items: center; flex: 0 1 auto; min-width: 0; max-width: 100%; }
.spacer { flex: 1 1 auto; }
.kb-hint { margin: 0; padding: 8px 10px; font-size: 12px; line-height: 1.6; color: var(--ink-faint); background: var(--surface-sunken); border-radius: var(--radius-control); }

.card.placeholder {
  display: flex;
  grid-column: 1 / -1;
  flex-direction: column;
  gap: 10px;
  align-items: center;
  justify-content: center;
  min-height: 180px;
  padding: 22px;
  font-size: 13px;
  color: var(--ink-soft);
  text-align: center;
  cursor: pointer;
  background: var(--surface-sunken);
  border: 1px dashed var(--line-strong);
  border-radius: var(--radius-shell);
}
.card.placeholder:hover { background: var(--hover-tint); border-color: var(--ink-faint); }
.big { font-size: 24px; }

@media (max-width: 640px) {
  .head { flex-direction: column; align-items: stretch; padding-block: 4px 12px; }
  .head :deep(.ant-space) { display: flex; }
  .head :deep(.ant-space-item) { flex: 1 1 120px; }
  .head :deep(.ant-btn) { width: 100%; min-height: 40px; }
}
</style>
