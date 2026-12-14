<script setup lang="ts">
/**
 * 插件管理 —— 查看配置根 plugins/ 下全部插件(双作用域)、详情、启停开关。
 * 启停写 plugins-state.json,服务端 fs.watch 热重载(≈1s),浏览器侧 loader
 * 经 WS plugins.reloaded 事件 + 轮询双通道热注入/卸载客户端增强。
 */
import { computed, onMounted, ref } from 'vue'
import { message, Modal } from 'ant-design-vue'
import { useUserStore } from '~/stores/workshop/user'
import { narrowFetch } from '~/stores/workshop/narrow-fetch'

const { t } = useI18n()

/** 插件 manifest 描述按插件名翻译(服务端文件数据);未知插件回退原文 */
const pluginDesc = (p: { name: string, description: string }): string => {
  const key = PLUGIN_DESC_KEYS[p.name]
  return key ? t(key) : p.description
}
const userStore = useUserStore()

interface PluginRoute { method: string, path: string }
interface PluginInfo {
  name: string
  version: string
  description: string
  scope: 'project' | 'user'
  /** 内置示例插件(随项目检出提供);false/undefined = 用户级扩展 */
  builtin?: boolean
  enabled: boolean
  hasClient: boolean
  routes: PluginRoute[]
  error?: string | null
  /** 当前注册的工具数/已知工具数(来自 tool_registry) */
  toolCount?: number
  knownToolCount?: number
  tools?: Array<{ name: string, label: string }>
}

const plugins = ref<PluginInfo[]>([])
const failures = ref<Array<{ source: string, error: string }>>([])
const loading = ref(false)
const busyName = ref('')
const drawerOpen = ref(false)
const current = ref<PluginInfo | null>(null)

/** 平台 API 鉴权:Bearer token(与全局 $http 拦截器同源) */
function authHeaders(): Record<string, string> {
  const token = (userStore as { token?: string }).token
  return token ? { authorization: `Bearer ${token}` } : {}
}

async function load() {
  loading.value = true
  try {
    // 统一信封(narrowFetch 不解包):{ code, message, data: { plugins, failures } }
    const d = await narrowFetch<{ code: number, message: string, data: { plugins: PluginInfo[], failures: Array<{ source: string, error: string }> } }>('/api/workshop/plugins', { headers: authHeaders() })
    plugins.value = d.data?.plugins ?? []
    failures.value = d.data?.failures ?? []
  }
  catch (err) {
    message.error(apiErrorMessage(err, t('plugins.loadFail')))
  }
  finally {
    loading.value = false
  }
}

// 热重载后的延时刷新:连续切换时去重,避免两个 800ms 定时器叠出并发 load(竞态修复)
let reloadTimer: ReturnType<typeof setTimeout> | null = null
function scheduleReload(): void {
  if (reloadTimer) clearTimeout(reloadTimer)
  reloadTimer = setTimeout(() => {
    reloadTimer = null
    void load()
  }, 800)
}

function toggle(p: PluginInfo) {
  // 停用 = 在跑 Agent 立即失去该插件的工具与路由,先确认;启用是恢复方向,直接执行
  if (p.enabled) {
    Modal.confirm({
      title: t('plugins.disableConfirmTitle', { name: p.name }),
      content: t('plugins.disableConfirmBody'),
      okText: t('plugins.disabled'),
      cancelText: t('common.cancel'),
      okButtonProps: { danger: true },
      onOk: () => doToggle(p),
    })
    return
  }
  void doToggle(p)
}

async function doToggle(p: PluginInfo) {
  busyName.value = p.name
  try {
    const d = await narrowFetch<{ code: number, data?: { enabled: boolean } }>(`/api/workshop/plugins/${p.name}/${p.enabled ? 'disable' : 'enable'}`, { method: 'POST', headers: authHeaders() })
    if (d.code !== 0 || !d.data) throw new Error(t('plugins.enableFail'))
    p.enabled = d.data.enabled
    message.success(`${p.name} · ${d.data.enabled ? t('plugins.enabled') : t('plugins.disabled')}`)
    scheduleReload() // 热重载完成后刷新路由/客户端状态
  }
  catch (err) {
    // 403 权限不足/404 插件不存在等:信封 message 直出人话,不再渲染码式文本
    message.error(apiErrorMessage(err, t('plugins.enableFail')))
  }
  finally {
    busyName.value = ''
  }
}

const enabledCount = computed(() => plugins.value.filter(p => p.enabled).length)
const clientCount = computed(() => plugins.value.filter(p => p.hasClient).length)

function scopeLabel(scope: string) {
  return scope === 'project' ? t('plugins.scopeProject') : t('plugins.scopeUser')
}

function openDetail(p: PluginInfo) {
  current.value = p
  drawerOpen.value = true
}

onMounted(load)
</script>

<template>
  <div class="plugins-page">
    <header class="aw-page-head">
      <div>
        <p class="aw-kicker">
          agentworkshop / plugins
        </p>
        <h1>
          {{ $t('plugins.title') }}
        </h1>
        <p class="pg-sub">
          {{ $t('plugins.subtitle') }}
        </p>
      </div>
      <div class="pg-stats">
        <span class="stat">{{ $t('plugins.enabled') }} <b>{{ enabledCount }}</b></span>
        <span class="stat">{{ $t('plugins.hasClient') }} <b>{{ clientCount }}</b></span>
        <span class="stat">{{ $t('toolsPage.total') }} <b>{{ plugins.reduce((s, p) => s + (p.toolCount ?? 0), 0) }}</b></span>
        <span class="stat">{{ $t('plugins.routes') }} <b>{{ plugins.reduce((s, p) => s + p.routes.length, 0) }}</b></span>
        <a-button
          size="small"
          :loading="loading"
          @click="load"
        >
          {{ $t('plugins.refresh') }}
        </a-button>
      </div>
    </header>

    <a-alert
      v-if="failures.length"
      type="error"
      show-icon
      class="pg-failures"
      :message="$t('plugins.loadFailures', { n: failures.length })"
    >
      <template #description>
        <div
          v-for="f in failures"
          :key="f.source"
          class="fail-line"
        >
          {{ f.source }} — {{ f.error }}
        </div>
      </template>
    </a-alert>

    <div
      v-if="!plugins.length && !loading"
      class="pg-empty"
    >
      <span class="i-tabler-puzzle pg-empty-ico" />
      <p class="pg-empty-t">
        {{ $t('plugins.empty') }}
      </p>
    </div>

    <!-- 插件 UI 注入区:client 面板经 ctx.ui.registerPanel({slot:'plugins.page'}) 注入 -->
    <workshop-plugin-slot
      v-if="plugins.length"
      slot-name="plugins.page"
    />

    <div class="pg-grid aw-stagger">
      <article
        v-for="p in plugins"
        :key="`${p.scope}:${p.name}`"
        class="pg-card aw-liftable"
        :class="{ 'is-off': !p.enabled }"
        @click="openDetail(p)"
      >
        <div class="card-head">
          <button
            type="button"
            class="card-name"
            @click.stop="openDetail(p)"
          >
            {{ p.name }}
          </button>
          <span class="card-ver">{{ p.version }}</span>
          <a-switch
            :checked="p.enabled"
            :aria-label="p.name"
            :loading="busyName === p.name"
            size="small"
            @click.stop
            @change="toggle(p)"
          />
        </div>
        <p class="card-desc">
          {{ pluginDesc(p) || '—' }}
        </p>
        <div class="card-tags">
          <span
            class="tag"
            :class="p.scope"
          >{{ scopeLabel(p.scope) }}</span>
          <span
            class="tag"
            :class="p.enabled ? 'on' : 'off'"
          >{{ p.enabled ? $t('plugins.enabled') : $t('plugins.disabled') }}</span>
          <span
            v-if="p.hasClient"
            class="tag client"
          >{{ $t('plugins.hasClient') }}</span>
          <span
            v-if="p.toolCount"
            class="tag client"
          >{{ p.toolCount }} {{ $t('toolsPage.name') }}</span>
        </div>
        <div
          v-if="p.routes.length"
          class="card-routes"
        >
          <code
            v-for="r in p.routes"
            :key="r.method + r.path"
          >{{ r.method }} {{ r.path }}</code>
        </div>
      </article>
    </div>

    <a-drawer
      v-model:open="drawerOpen"
      :title="current?.name"
      width="460"
    >
      <template v-if="current">
        <dl class="detail">
          <dt>version</dt><dd>{{ current.version }}</dd>
          <dt>scope</dt><dd>{{ scopeLabel(current.scope) }}</dd>
          <dd class="scope-hint">
            {{ current.scope === 'project' ? $t('plugins.scopeBuiltinHint') : $t('plugins.scopeUserHint') }}
          </dd>
          <dt>enabled</dt><dd>{{ current.enabled }}</dd>
          <dt>client</dt><dd>{{ current.hasClient ? '✓' : '—' }}</dd>
          <dt>{{ $t('toolsPage.name') }}</dt>
          <dd>{{ current.toolCount ?? 0 }} / {{ current.knownToolCount ?? 0 }}</dd>
          <dt v-if="current.error">
            error
          </dt>
          <dd
            v-if="current.error"
            style="color:#ff6b6b"
          >
            {{ current.error }}
          </dd>
        </dl>
        <h4>{{ $t('toolsPage.name') }}</h4>
        <div
          v-if="current.tools?.length"
          class="pg-tool-list"
        >
          <code
            v-for="tool in current.tools"
            :key="tool.name"
          >{{ tool.name }}</code>
        </div>
        <p
          v-else
          class="dim"
        >
          —
        </p>
        <h4>{{ $t('plugins.routes') }}</h4>
        <code
          v-for="r in current.routes"
          :key="r.method + r.path"
          class="detail-route"
        >
          {{ r.method }} /api/plugins/{{ current.name }}{{ r.path }}
        </code>
        <p
          v-if="!current.routes.length"
          class="dim"
        >
          —
        </p>
      </template>
    </a-drawer>
  </div>
</template>

<style scoped lang="css">
.plugins-page { max-width: 1240px; min-width: 0; margin: 0 auto; }
.pg-sub { margin: 8px 0 0; font-size: 13px; line-height: 1.55; color: var(--ink-faint); }
.pg-stats { display: flex; flex-wrap: wrap; gap: 6px; align-items: center; min-width: 0; }
.pg-stats .stat { display: inline-flex; gap: 6px; align-items: baseline; padding: 4px 8px; font-size: 12px; color: var(--ink-faint); background: var(--surface-card); border: 1px solid var(--line); border-radius: var(--radius-chip); }
.pg-stats b { font: 650 14px/1.3 var(--font-mono); color: var(--ink); font-variant-numeric: tabular-nums; }
.pg-failures { margin-bottom: 16px; }
.fail-line { font: 12px/1.55 var(--font-mono); overflow-wrap: anywhere; }
.pg-empty { display: grid; justify-items: center; gap: 12px; padding: 54px 20px; text-align: center; border: 1px dashed var(--line-strong); border-radius: var(--radius-shell); background: var(--surface-sunken); }
.pg-empty-ico { font-size: 30px; color: var(--ink-soft); }
.pg-empty-t { margin: 0; font-size: 13px; color: var(--ink-faint); }
.pg-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(min(100%, 310px), 1fr)); gap: 14px; }
.pg-card { display: flex; flex-direction: column; gap: 10px; min-width: 0; padding: 16px; cursor: pointer; background: var(--surface-card); border: 1px solid var(--line); border-radius: var(--radius-shell); }
.pg-card:hover, .pg-card:focus-within { border-color: var(--line-strong); }
.pg-card.is-off { background: var(--surface-sunken); }
.card-head { display: flex; flex-wrap: wrap; gap: 6px 10px; align-items: center; }
.card-name { flex: 1 1 100px; min-width: 0; padding: 0; font-size: 15px; font-weight: 650; color: var(--ink); text-align: start; overflow-wrap: anywhere; cursor: pointer; background: transparent; border: 0; }
.card-name:hover { text-decoration: underline; }
.card-name:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: 2px; }
.card-ver { font: 11.5px/1.4 var(--font-mono); color: var(--ink-faint); overflow-wrap: anywhere; }
.card-head :deep(.ant-switch) { flex: none; }
.card-desc { flex: 1; min-height: 18px; margin: 0; font-size: 13px; line-height: 1.55; color: var(--ink-soft); overflow-wrap: anywhere; }
.card-tags { display: flex; flex-wrap: wrap; gap: 4px; }
.tag { padding: 2px 7px; font-size: 11.5px; color: var(--ink-soft); background: var(--tone-neutral-bg); border-radius: var(--radius-chip); }
.tag.user, .tag.client { color: var(--tone-info-dot); background: var(--tone-info-bg); }
.tag.on { color: var(--tone-success-dot); background: var(--tone-success-bg); }
.card-routes { display: grid; gap: 4px; min-width: 0; padding-top: 10px; border-top: 1px solid var(--line); }
.card-routes code, .detail-route { font: 11.5px/1.5 var(--font-mono); color: var(--ink-faint); overflow-wrap: anywhere; }
.detail { padding: 12px; background: var(--surface-sunken); border-radius: var(--radius-control); }
.detail dt { margin-top: 8px; font-size: 12px; color: var(--ink-faint); }
.detail dt:first-child { margin-top: 0; }
.detail dd { margin: 2px 0 0; font: 12px/1.55 var(--font-mono); overflow-wrap: anywhere; }
.detail .scope-hint { font-family: var(--font-body); color: var(--ink-faint); }
.detail-route { display: block; margin-bottom: 4px; }
h4 { margin: 16px 0 8px; font-size: 14px; }
.dim { color: var(--ink-faint); }
.pg-tool-list { display: flex; flex-wrap: wrap; gap: 6px; margin-bottom: 12px; }
.pg-tool-list code { padding: 3px 6px; font: 11.5px/1.4 var(--font-mono); overflow-wrap: anywhere; background: var(--paper-deep); border-radius: var(--radius-chip); }

@media (max-width: 640px) {
  .pg-stats :deep(.ant-btn) { min-height: 36px; }
}
</style>
