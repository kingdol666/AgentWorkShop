/**
 * 对话页合并会话 + 位置化删除确认 源码契约（2026-11-26）。
 *
 * 这些断言锁定用户可感知的交互结构：
 *  - 多会话不再单开页面，chat 视图由 ChatSessionHost 承载群聊/会话切换；
 *  - 删除/移除入口必须包在 ConfirmPopover（a-popconfirm）里，确认后才调用动作；
 *  - 侧栏会话列表回到群聊/高亮当前会话。
 *
 * 逻辑行为由 tests/session-*.test.ts 与真实 UI E2E 覆盖；这里防的是"结构被改回去"。
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { test, type TestContext } from 'node:test'
import { createRequire } from 'node:module'
import ts from 'typescript'
import * as Vue from 'vue'
import { compileScript, parse } from 'vue/compiler-sfc'
import { createMemoryHistory, createRouter, useRoute } from 'vue-router'

const root = dirname(dirname(fileURLToPath(import.meta.url)))
const read = (path: string): string => readFileSync(join(root, path), 'utf8')

// Mount the real console selection components with Vue's scheduler and an in-memory
// router. Stub only the leaf views, Nuxt context, and data/transport boundaries.
async function mountConsole(t: TestContext, query: Record<string, string> = {}, realSidebar = false) {
  const router = createRouter({ history: createMemoryHistory(), routes: [{ path: '/workshop/w/:wsId', component: {} }] })
  const path = '/workshop/w/workspace'
  await router.push({ path, query })
  const workspace = Vue.reactive({ id: 'workspace', name: 'Workshop', channelIds: ['ordinary', 'empty'], activeChannelId: 'ordinary' })
  const workspaces = Vue.shallowRef([workspace])
  const b = { id: 'session-b', channelId: 'ordinary', title: 'Session B', status: 'active', visibility: 'private', canRead: true, isMember: true, createdAt: '2026-12-10', projectId: 'project-1', workDirectoryMode: 'managed' }
  const older = { ...b, id: 'older-session', title: 'Older session' }
  const c = { ...b, id: 'session-c', channelId: 'empty', title: 'Session C', workDirectoryMode: 'legacy' }
  const legacy = { ...c, id: 'legacy-session', title: 'Legacy session', projectId: null }
  const managed = { ...b, id: 'managed-session', title: 'Managed session', projectId: null }
  const publicSession = { ...legacy, id: 'public-session', isMember: false, visibility: 'channel' }
  const hidden = { ...b, id: 'hidden-session', canRead: false }
  const listed = realSidebar ? [b, c, legacy, managed, publicSession, hidden] : [b]
  const detailRequests: string[] = []
  const renderedThreads: string[] = []
  const externalSessions: typeof b[] = []
  const document = Object.assign(new EventTarget(), { hidden: false })
  const api = {
    async listChannelSessionsPaged(channel: string) {
      const items = [...externalSessions, ...listed].filter(session => session.channelId === channel)
      return { data: { items, total: items.length, active: items.length, hasMore: false, nextCursor: null } }
    },
    async listSessionInvites() {
      return { data: { invites: [] } }
    },
    async getChannelSessionStats(channel: string) {
      const count = channel === 'ordinary' ? 1 : 0
      return { data: { total: count, active: count } }
    },
    async getChannelSession(channel: string, sid: string) {
      detailRequests.push(`${channel}/${sid}`)
      const session = [...listed, older].find(s => s.canRead && s.channelId === channel && s.id === sid)
      if (!session) throw Object.assign(new Error('Session not found'), { response: { status: 404 } })
      return { data: session }
    },
  }
  const revision = Vue.ref(0)
  const globals = {
    ref: Vue.ref,
    shallowRef: Vue.shallowRef,
    computed: Vue.computed,
    watch: Vue.watch,
    onMounted: Vue.onMounted,
    onBeforeUnmount: Vue.onBeforeUnmount,
    onBeforeRouteLeave: () => {},
    onBeforeRouteUpdate: router.beforeEach,
    provide: Vue.provide,
    nextTick: Vue.nextTick,
    document,
    definePageMeta: () => {},
    useRoute,
    useRouter: () => router,
    useHead: () => {},
    useI18n: () => ({ t: (key: string) => key }),
    useState: () => revision,
    apiErrorMessage: String,
  }
  const empty = () => null
  let allowLeave = true
  const side = Vue.defineComponent({
    emits: ['openSession', 'selectChannel'],
    setup: (_props, { emit }) => () => Vue.h('div', [
      Vue.h('button', { id: 'pick-b', onClick: () => void router.push({ path, query: { ...router.currentRoute.value.query, session: b.id } }) }),
      Vue.h('button', { id: 'pick-new', onClick: () => emit('openSession', null) }),
      Vue.h('button', { id: 'pick-empty', onClick: () => emit('selectChannel', 'empty') }),
    ]),
  })
  const thread = Vue.defineComponent({
    props: { channelId: String, sessionId: String },
    setup(props, { expose }) {
      expose({ canLeaveDraft: () => allowLeave })
      renderedThreads.push(`${props.channelId}/${props.sessionId}`)
      return () => Vue.h('article', { id: 'thread', session: props.sessionId })
    },
  })
  const nativeRequire = createRequire(import.meta.url)
  function load(file: string, sfc = true) {
    const source = sfc
      ? compileScript(parse(read(file), { filename: file }).descriptor, { id: file, inlineTemplate: true }).content
      : read(file)
    const { outputText } = ts.transpileModule(source, {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
    })
    const mod = { exports: {} as { default: Vue.Component } }
    const imports: Record<string, unknown> = {
      '@/app/composables/useResponsive': { useResponsive: () => ({ isDesktop: Vue.computed(() => true) }) },
      '@/app/composables/workshop/useWorkshopApi': { useWorkshopApi: () => api },
      // 与真实 useVisiblePolling 同语义（仅可见性触发；不打真实定时器）：
      '@/app/composables/workshop/useVisiblePolling': {
        useVisiblePolling: (refresh: () => void) => {
          document.addEventListener('visibilitychange', () => {
            if (!document.hidden) refresh()
          })
        },
      },
      '@/app/composables/workshop/useWorkshopWs': { useWorkshopWs: () => ({ subscribe: empty, unsubscribe: empty, conn: { cursors: {} } }) },
      '@/app/stores/workshop/workspaces': { useWorkspacesStore: () => ({
        get workspaces() { return workspaces.value },
        setActiveChannel: (_workspaceId: string, channelId: string) => { workspace.activeChannelId = channelId },
      }) },
      '../composables/useWorkspaceAuth': { useWorkspaceAuth: empty },
      '../composables/useWorkspaceShell': { useWorkspaceShell: () => ({ view: Vue.ref('chat'), leftOpen: Vue.ref(true), narrowUI: Vue.ref(false) }) },
      '../composables/useWorkspacePanels': {
        useWorkspacePanels: () => ({ agentDrawerOpen: Vue.ref(false), agentDrawerId: Vue.ref(null), taskDrawerOpen: Vue.ref(false), taskDrawerId: Vue.ref(null), paletteOpen: Vue.ref(false), a2aDebugOpen: Vue.ref(false) }),
      },
      '@/app/components/workshop/console/LeftPane.vue': { default: side, __esModule: true },
      './session-chat/SessionChatView.vue': { default: thread, __esModule: true },
      './session-chat/SessionWelcome.vue': {
        default: (_props: unknown, { slots }: { slots: Vue.Slots }) => Vue.h('section', slots.default?.()),
        __esModule: true,
      },
      '../Composer.vue': {
        default: Vue.defineComponent({
          setup(_, { expose }) {
            expose({ canLeaveDraft: () => allowLeave })
            return () => Vue.h('workshop-composer')
          },
        }),
        __esModule: true,
      },
    }
    function require(specifier: string): unknown {
      if (specifier in imports) return imports[specifier]
      if (specifier === '../composables/useWorkspaceChannels') return load('app/pages/workshop/composables/useWorkspaceChannels.ts', false)
      if (specifier === '../ChatSessionHost.vue') return load('app/components/workshop/ChatSessionHost.vue')
      if (/\/(CenterPane|Dock|DraftComposer)\.vue$/.test(specifier)) return load(specifier.replace(/^@\//, ''))
      if (specifier.endsWith('.vue')) return empty
      return nativeRequire(specifier)
    }
    new Function('require', 'module', 'exports', ...Object.keys(globals), outputText)(require, mod, mod.exports, ...Object.values(globals))
    return mod.exports
  }
  type NodeProps = {
    [key: string]: unknown
    id?: string
    onClick?: () => void
    session?: string
    value?: string
    options?: { value: string }[]
  }
  type Node = { tag: string, props: NodeProps, children: Node[], parent: Node | null }
  const node = (tag: string): Node => ({ tag, props: {}, children: [], parent: null })
  const remove = (child: Node) => {
    const children = child.parent?.children
    if (children) children.splice(children.indexOf(child), 1)
    child.parent = null
  }
  const renderer = Vue.createRenderer<Node, Node>({
    createElement: node,
    createText: () => node('#text'),
    createComment: () => node('#comment'),
    insert(child, parent, anchor) {
      remove(child)
      child.parent = parent
      parent.children.splice(anchor ? parent.children.indexOf(anchor) : parent.children.length, 0, child)
    },
    remove,
    parentNode: child => child.parent,
    nextSibling: child => child.parent?.children[child.parent.children.indexOf(child) + 1] ?? null,
    patchProp: (child, key, _old, value) => { child.props[key] = value },
    setText: () => {},
    setElementText: () => {},
  })
  const container = node('root')
  const app = renderer.createApp(load('app/pages/workshop/w/[wsId].vue').default)
  app.use(router)
  app.config.globalProperties.$t = (key: string) => key
  app.component('workshop-chat-session-host', load('app/components/workshop/ChatSessionHost.vue').default)
  app.component('a-select', (_props, { attrs }) => Vue.h('a-select', attrs))
  app.component('workshop-composer', (_props, { attrs }) => Vue.h('workshop-composer', attrs))
  for (const name of [
    'a-tag', 'a-button', 'workshop-mention-hover-card', 'workshop-pane-splitter',
    'workshop-transcript-timeline', 'workshop-agent-lanes-view', 'workshop-task-board-view',
    'workshop-multi-channel-view', 'workshop-town-view', 'workshop-inspector-panel',
    'workshop-agent-inspector-drawer', 'workshop-task-inspector-drawer', 'workshop-a2a-rpc-debugger', 'workshop-command-palette',
  ]) app.component(name, empty)
  app.mount(container)
  t.after(() => app.unmount())
  const settle = async () => {
    await new Promise<void>(resolve => setImmediate(resolve))
    await Vue.nextTick()
  }
  await settle()
  function find(tag: string, from = container): Node | undefined {
    if (from.tag === tag || from.props.id === tag) return from
    for (const child of from.children) {
      const match = find(tag, child)
      if (match) return match
    }
  }
  return {
    find, router, workspace, workspaces, detailRequests, renderedThreads, settle, path, externalSessions, document,
    blockDraftLeave: () => { allowLeave = false },
  }
}

test('an externally created session appears when the open console becomes visible with no selection', async (t) => {
  const { find, router, externalSessions, document, settle } = await mountConsole(t, { view: 'chat', channel: 'empty' })
  assert.ok(!find('a-select')?.props.options?.some(option => option.value === 'script-session'))
  externalSessions.push({ id: 'script-session', channelId: 'empty', title: 'Created by script', status: 'active', visibility: 'private' })
  document.dispatchEvent(new Event('visibilitychange'))
  await settle()
  assert.ok(find('a-select')?.props.options?.some(option => option.value === 'script-session'))
  assert.equal(router.currentRoute.value.query.session, undefined)
})

test('switching to an empty channel while the old session query is still present restores New Chat', async (t) => {
  const { find, router, workspace, detailRequests, renderedThreads, settle } = await mountConsole(t, { view: 'chat' })
  const pickSession = find('pick-b')?.props.onClick
  assert.ok(pickSession)
  pickSession()
  await settle()
  assert.equal(router.currentRoute.value.query.session, 'session-b')
  assert.equal(find('thread')?.props.session, 'session-b')

  const detailRequestsBeforeSwitch = [...detailRequests]
  let finishNavigation = () => {}
  const pending = new Promise<void>((resolve) => {
    finishNavigation = resolve
  })
  router.beforeEach(to => to.query.session ? undefined : pending)
  try {
    workspace.activeChannelId = 'empty'
    await settle()
    assert.equal(router.currentRoute.value.query.session, 'session-b', 'query replacement is still pending')
    assert.deepEqual(detailRequests, detailRequestsBeforeSwitch, 'the old session must not be fetched under the new channel')
    assert.deepEqual(renderedThreads, ['ordinary/session-b'])
    assert.ok(find('workshop-composer'), 'the empty channel needs its New Chat composer')
    assert.deepEqual(find('a-select')?.props.options.map((option: { value: string }) => option.value), ['__new_conversation__'])
  }
  finally {
    finishNavigation()
    await settle()
  }
  assert.deepEqual(router.currentRoute.value.query, { view: 'chat' })
})

test('sidebar channel selection supersedes an existing channel and session deep link', async (t) => {
  const { find, router, detailRequests, settle } = await mountConsole(t, { channel: 'ordinary', session: 'session-b', view: 'chat' })
  assert.equal(find('thread')?.props.session, 'session-b')
  const pickEmpty = find('pick-empty')?.props.onClick
  assert.ok(pickEmpty)
  pickEmpty()
  await settle()
  assert.deepEqual(router.currentRoute.value.query, { channel: 'empty', view: 'chat' })
  assert.equal(find('thread'), undefined)
  assert.ok(find('workshop-composer'))
  assert.ok(!detailRequests.includes('empty/session-b'))
})

test('an active composer can block New Chat, channel changes, and history navigation', async (t) => {
  const { find, router, path, workspace, settle, blockDraftLeave } = await mountConsole(t, { channel: 'ordinary', session: 'session-b' })
  blockDraftLeave()
  find('pick-new')?.props.onClick?.()
  find('pick-empty')?.props.onClick?.()
  await router.push({ path, query: { channel: 'ordinary', session: 'older-session' } })
  await settle()
  assert.equal(router.currentRoute.value.query.session, 'session-b')
  assert.equal(router.currentRoute.value.query.channel, 'ordinary')
  assert.equal(find('thread')?.props.session, 'session-b')
  // 被守卫拒绝的切换不得绕过页面直接改 store(否则 URL/store 脱节,深链语义被破坏)
  assert.equal(workspace.activeChannelId, 'ordinary')
})

test('a channel+session deep link can select a session beyond the first page', async (t) => {
  const { find, renderedThreads } = await mountConsole(t, { channel: 'ordinary', session: 'older-session', view: 'chat' })
  assert.deepEqual(renderedThreads, ['ordinary/older-session'])
  assert.equal(find('a-select')?.props.value, 'older-session')
  assert.ok(find('a-select')?.props.options.some((option: { value: string }) => option.value === 'older-session'))
})

test('a channel+session deep link can follow a store focus change from New Chat', async (t) => {
  const { find, router, path, workspace, settle } = await mountConsole(t)
  workspace.activeChannelId = 'empty'
  await settle()

  workspace.activeChannelId = 'ordinary'
  await router.push({ path, query: { channel: 'ordinary', session: 'session-b' } })
  await settle()
  assert.equal(find('thread')?.props.session, 'session-b')
})

test('a temporary workspace reload preserves the selected session', async (t) => {
  const { find, router, workspace, workspaces, settle } = await mountConsole(t, { channel: 'ordinary', session: 'session-b' })
  workspaces.value = []
  await settle()
  workspaces.value = [workspace]
  await settle()
  assert.equal(find('thread')?.props.session, 'session-b')
  assert.equal(router.currentRoute.value.query.session, 'session-b')
})

test('a foreign session in a new channel deep link never mounts a thread', async (t) => {
  const { find, router, path, renderedThreads, settle } = await mountConsole(t, { channel: 'ordinary', session: 'session-b' })
  assert.equal(find('thread')?.props.session, 'session-b')
  await router.push({ path, query: { channel: 'empty', session: 'session-b' } })
  await settle()
  assert.deepEqual(renderedThreads, ['ordinary/session-b'])
  assert.equal(find('thread'), undefined)
  assert.ok(find('workshop-composer'))
  assert.deepEqual(router.currentRoute.value.query, { channel: 'empty' })
})

test('session switches discard stale list and detail responses', () => {
  const detail = read('app/components/workshop/SessionManageView.vue')
  assert.match(detail, /messagesSeq/)
  assert.match(detail, /seq !== messagesSeq[\s\S]*activeSessionId\.value !== s\.id/)
  assert.match(detail, /seq !== contextSeq[\s\S]*activeSessionId\.value !== s\.id/)
  assert.match(detail, /const seq = \+\+loadAllSeq[\s\S]*seq !== loadAllSeq[\s\S]*channelId !== props\.channelId/)
  assert.match(detail, /const seq = \+\+productsSeq[\s\S]*seq !== productsSeq/)

  const host = read('app/components/workshop/ChatSessionHost.vue')
  assert.match(host, /listSeq/)
  assert.match(host, /seq !== listSeq[\s\S]*channelId !== props\.channelId/)

  const mini = read('app/components/workshop/console/SessionMiniList.vue')
  assert.match(mini, /useWorkspaceSessionPages/)
  // 侧栏列表改由分页 composable 统一持有；频道/工作区切换时用代次丢弃迟到响应。
  const pages = read('app/composables/workshop/useWorkspaceSessionPages.ts')
  assert.match(pages, /generation\+\+/)
  assert.match(pages, /currentGeneration !== generation[\s\S]*return/)

  const project = read('app/pages/projects/[id].vue')
  assert.match(project, /openSessionConsole\(channelId: string, sessionId\?: string \| null\)/)
  assert.match(project, /session=\$\{encodeURIComponent\(sessionId\)\}/)
})

test('chat view is session-driven: welcome or SessionChatView, no group-chat timeline', () => {
  const host = read('app/components/workshop/ChatSessionHost.vue')
  assert.match(host, /SessionWelcome/)
  assert.match(host, /SessionChatView/)
  assert.match(host, /:key="sessionId"/)
  assert.doesNotMatch(host, /workshop-session-manage-view/)
  assert.doesNotMatch(host, /workshop-chat-timeline/)
  assert.match(host, /chat-session-select/)
  assert.match(host, /chat-session-create/)
  assert.match(host, /chatSessions\.newChat/)

  const welcome = read('app/components/workshop/session-chat/SessionWelcome.vue')
  assert.match(welcome, /t\('sessionWelcome\.description'\)/)
  assert.match(welcome, /useComposerBus/)
  assert.match(read('i18n/locales/zh-CN.ts'), /sessionWelcome: \{[^}]*发送第一条消息/)

  const center = read('app/components/workshop/console/CenterPane.vue')
  assert.match(center, /<ChatSessionHost/)
  assert.doesNotMatch(center, /view === 'sessions'/)
  assert.match(center, /<slot name="draft-composer"/)
  assert.match(host, /<SessionWelcome v-if="!sessionId">\s*<slot name="draft-composer"/)
  assert.match(welcome, /<slot\s*\/>/)
})

test('sessions view is removed from navigation and legacy deep links fall back to chat', () => {
  const shell = read('app/pages/workshop/composables/useWorkspaceShell.ts')
  assert.doesNotMatch(shell, /\{ value: 'sessions'/)
  assert.doesNotMatch(shell, /7: 'sessions'/)
  assert.match(shell, /initView === 'sessions'[\s\S]*?'chat'/)

  const rail = read('app/components/workshop/console/Rail.vue')
  assert.doesNotMatch(rail, /value: 'sessions'/)

  const page = read('app/pages/workshop/w/[wsId].vue')
  assert.match(page, /@open-session="openNewChat"/)
  assert.match(page, /v-model:chat-session-id="chatSessionId"/)
  assert.match(page, /<template #draft-composer>\s*<DraftComposer/)
})

test('sidebar session list supports group chat and active session highlight', () => {
  const mini = read('app/components/workshop/console/SessionMiniList.vue')
  assert.match(mini, /session-mini-group/)
  assert.match(mini, /activeSessionId === s\.id/)
  assert.match(mini, /emit\('open', null\)/)
})

test('dangerous delete/remove entry points are wrapped in ConfirmPopover', () => {
  const checks: Array<[string, RegExp[]]> = [
    ['app/components/workshop/ChannelSessionList.vue', [/unmountConfirmTitle/, /@confirm="unmount\(ch\.id\)"/]],
    ['app/components/workshop/workbench/WorkspaceCard.vue', [/delWsConfirmTitle/, /@confirm="emit\('remove', workspace\.id\)"/]],
    ['app/components/workshop/teams/TeamCard.vue', [/removeTeamConfirmTitle/, /removeMemberConfirmTitle/, /@confirm="emit\('remove', team\)"/]],
    ['app/components/settings/ArchivedSessionsPane.vue', [/removeNow\(record\)/, /archived-delete-/]],
    ['app/components/settings/SkillsPane.vue', [/removeNow\(record\)/]],
    ['app/components/settings/McpServersPane.vue', [/removeNow\(record\)/]],
    ['app/components/settings/AgentPrefabsPane.vue', [/removePrefabNow\(record\)/, /@confirm="unbind"/]],
    ['app/components/settings/RuntimeGroupSection.vue', [/deleteConfirmTitle/, /@confirm="removeGroup\(group\)"/]],
    ['app/components/settings/RuntimePane.vue', [/resetAllConfirmTitle/, /@confirm="resetAllRuntime"/]],
    ['app/components/workshop/DaqNodeRow.vue', [/unbindConfirmTitle/, /@confirm="removeNodeDevice\(did\)"/]],
    ['app/components/workshop/device-twin/DeviceTwinCard.vue', [/deleteConfirmTitle/, /@confirm="\$emit\('remove', true\)"/]],
    ['app/components/workshop/town/components/TownDeviceTransform.vue', [/common\.confirmDeleteTitle/, /removeSelectedDevice\(true\)/]],
    ['app/components/workshop/town/components/TownBoundaryPanel.vue', [/removeChannelConfirmTitle/, /@confirm="removeChannelFromScene"/]],
    ['app/components/workshop/town/components/TownAgentBindings.vue', [/unbindConfirmTitle/]],
    ['app/components/workshop/town/components/TownDeviceBindings.vue', [/unbindConfirmTitle/]],
    ['app/components/workshop/town/components/TownDcwBindSection.vue', [/unbindConfirmTitle/]],
    ['app/components/dcw/DcwRecipePanel.vue', [/removeProductConfirmTitle/, /removeRecipeConfirmTitle/]],
    ['app/components/dcw/DcwTemplateModal.vue', [/removeTemplateConfirmTitle/]],
    ['app/components/daq/DaqTemplateModal.vue', [/removeTemplateConfirmTitle/, /@confirm="emit\('remove', t\)"/]],
    ['app/components/aml/AmlEnvPanel.vue', [/pruneConfirmTitle/]],
    ['app/components/workshop/AssetLibrary.vue', [/removeConfirmTitle/, /@confirm="doRemove\(m\.id\)"/]],
  ]
  for (const [path, patterns] of checks) {
    const source = read(path)
    assert.match(source, /ConfirmPopover/, `${path} must use ConfirmPopover`)
    for (const pattern of patterns) assert.match(source, pattern, `${path} missing ${pattern}`)
  }
})

test('settings delete actions no longer open a distant Modal.confirm', () => {
  const archived = read('app/components/settings/ArchivedSessionsPane.vue')
  assert.doesNotMatch(archived, /Modal\.confirm/)
  const skills = read('app/components/settings/SkillsPane.vue')
  assert.doesNotMatch(skills, /function remove\(item: ManagedRevision\)/)
  const mcp = read('app/components/settings/McpServersPane.vue')
  assert.doesNotMatch(mcp, /function remove\(server: McpServer\)/)
})

test('AML row deletes use in-place confirmation, not a distant dialog', () => {
  for (const path of ['app/components/aml/AmlDatasetTable.vue', 'app/components/aml/AmlModelsTable.vue', 'app/components/aml/AmlJobsTable.vue']) {
    const source = read(path)
    assert.match(source, /ConfirmPopover/, `${path} must use ConfirmPopover`)
    assert.match(source, /@confirm="\$emit\('remove'/)
  }
  const aml = read('app/pages/aml/composables/useAmlEntities.ts')
  assert.doesNotMatch(aml, /confirmDialog/)
})

test('every channel switch inside the workbench routes through the guarded page path', () => {
  // ⌘K 面板:emit selectChannel,由 Dock 转发给页面的 selectWorkspaceChannel
  const palette = read('app/components/workshop/CommandPalette.vue')
  assert.doesNotMatch(palette, /setActiveChannel/, 'the palette must not write the store directly')
  assert.match(palette, /emit\('selectChannel', id\)/)
  const dock = read('app/components/workshop/console/Dock.vue')
  assert.match(dock, /select-channel="emit\('selectChannel', \$event\)"/)
  const page = read('app/pages/workshop/w/[wsId].vue')
  assert.match(page, /@select-channel="selectWorkspaceChannel"/)
  // 模板挂载后的自动聚焦:本地清单补齐后 emit,不直接写 store
  const list = read('app/components/workshop/ChannelSessionList.vue')
  assert.match(list, /emit\('selectChannel', data\.channelId\)/)
  const modal = read('app/components/workshop/session-list/MountChannelModal.vue')
  assert.doesNotMatch(modal, /setActiveChannel/)
  assert.match(modal, /emit\('selectChannel', channelId\)/)
  // 通知中心:URL 深链就是聚焦事实源,不得先写 store 再导航
  const bell = read('app/components/workshop/NotificationCenter.vue')
  assert.doesNotMatch(bell, /setActiveChannel/)
  assert.match(bell, /query: \{ view: 'chat', channel: acceptedChannelId/)
  // 面板抽屉的跨频道入口吃页面注入的守卫,拒绝时中止打开
  assert.match(page, /useWorkspacePanels\(selectWorkspaceChannel\)/)
  const panels = read('app/pages/workshop/composables/useWorkspacePanels.ts')
  assert.match(panels, /if \(!switchChannel\(target\.channelId\)\) return/)
  assert.doesNotMatch(panels, /setActiveChannel/)
  // 档位回切(inspector → timeline)与数字快捷键共用同一守卫
  const shell = read('app/pages/workshop/composables/useWorkspaceShell.ts')
  assert.match(shell, /view\.value === 'inspector' && canSwitchView\(\)/)
})

test('notification bell and message-search targets reach a session only through the guarded page path', () => {
  // 两个新组件只上抛目标:不写 store、不自行导航
  const bell = read('app/components/workshop/console/WorkbenchNotificationBell.vue')
  assert.doesNotMatch(bell, /setActiveChannel|navigateTo\(/)
  assert.match(bell, /if \(payload\) emit\('open', payload\)/)
  const search = read('app/components/workshop/MessageSearchResults.vue')
  assert.doesNotMatch(search, /setActiveChannel|navigateTo\(/)
  assert.match(search, /emit\('open', \{ channelId: hit\.channel\?\.id \?\? '', sessionId: hit\.sessionId \}\)/)
  // 标题条与 Dock 只做转发
  const topbar = read('app/components/workshop/console/Topbar.vue')
  assert.match(topbar, /@open="emit\('openNotification', \$event\)"/)
  const palette = read('app/components/workshop/CommandPalette.vue')
  assert.doesNotMatch(palette, /setActiveChannel/)
  assert.match(palette, /if \(!hit\.channelId \|\| !hit\.sessionId\) return/)
  assert.match(palette, /emit\('openSession', hit\)/)
  const dock = read('app/components/workshop/console/Dock.vue')
  assert.match(dock, /@open-session="emit\('openSession', \$event\)"/)
  // 页面:同工作区经 selectWorkspaceChannel(频道与会话写进同一次 URL 替换,会话交给深链校验);
  // 跨工作区只做 URL 导航(路由离开守卫即草稿守卫),不预先写 store
  const page = read('app/pages/workshop/w/[wsId].vue')
  assert.match(page, /@open-session="openSessionTarget"/)
  assert.match(page, /@open-notification="openSessionTarget"/)
  assert.match(page, /selectWorkspaceChannel\(target\.channelId, target\.sessionId \?\? null\)/)
  assert.match(page, /if \(id === channelId\.value\) \{\s*if \(sessionId\) chatSessionId\.value = sessionId/)
  assert.match(page, /if \(sessionId\) query\.session = sessionId\s*else delete query\.session/)
  assert.match(page, /if \(workspaceId !== wsId\.value\) \{[\s\S]*?navigateTo\(\{ path: `\/workshop\/w\/\$\{workspaceId\}`, query \}\)/)
})

test('drawer channel targets use the guarded switch and abort when it is refused', async (t) => {
  const panelsModule = await import('../app/pages/workshop/composables/useWorkspacePanels')
  const renderer = Vue.createRenderer({
    createElement: () => ({}),
    createText: () => ({}),
    createComment: () => ({}),
    parentNode: () => null,
    nextSibling: () => null,
    insert: () => {},
    remove: () => {},
    patchProp: () => {},
    setText: () => {},
    setElementText: () => {},
  })
  const switched: string[] = []
  let allowSwitch = false
  const switchChannel = (channelId: string): boolean => {
    switched.push(channelId)
    return allowSwitch
  }
  let panels!: ReturnType<typeof panelsModule.useWorkspacePanels>
  const host = Vue.defineComponent({
    setup() {
      panels = panelsModule.useWorkspacePanels(switchChannel)
      return () => null
    },
  })
  const app = renderer.createApp(host)
  app.mount({})
  t.after(() => app.unmount())

  panels.openTask({ channelId: 'channel-b', taskId: 'task-1' })
  assert.deepEqual(switched, ['channel-b'])
  assert.equal(panels.taskDrawerOpen.value, false, 'a refused switch must not open the task drawer')
  panels.openAgentInChannel({ channelId: 'channel-c', agentId: 'agent-1' })
  assert.equal(panels.agentDrawerOpen.value, false, 'a refused switch must not open the agent drawer')

  allowSwitch = true
  panels.openTask({ channelId: 'channel-b', taskId: 'task-2' })
  assert.equal(panels.taskDrawerOpen.value, true)
  assert.equal(panels.taskDrawerId.value, 'task-2')
  panels.openAgentInChannel({ channelId: 'channel-c', agentId: 'agent-2' })
  assert.equal(panels.agentDrawerOpen.value, true)
  assert.equal(panels.agentDrawerId.value, 'agent-2')
})

test('focusComposer targets the composer textareas, not any textarea', () => {
  const page = read('app/pages/workshop/w/[wsId].vue')
  assert.doesNotMatch(page, /querySelector<HTMLTextAreaElement>\('textarea:not\(:disabled\)'\)/)
  assert.match(page, /textarea\.composer-input:not\(:disabled\), textarea\.sc-input:not\(:disabled\)/)
})

test('session start and session message posts carry the workspace scope', () => {
  const api = read('app/composables/workshop/useWorkshopApi.ts')
  assert.match(api, /StartSessionInput \{[\s\S]*?workspaceId\?: string/)
  assert.match(api, /clientMessageId: string, toAgentId\?: string, resumeOf\?: string, attachmentIds\?: string\[\], workspaceId\?: string/)

  const composer = read('app/components/workshop/Composer.vue')
  // 三种 startSession 形态(chat/task/message)与附件首条消息 POST 都随带 workspaceId
  assert.ok((composer.match(/api\.startSession\(/g) ?? []).length >= 3, 'the three startSession call shapes must stay')
  const workspaceArgs = composer.match(/workspaceId: workspaceScope\(\)/g) ?? []
  assert.ok(workspaceArgs.length >= 4, `start x3 + first-message POST must carry workspaceId, found ${workspaceArgs.length}`)
  assert.match(composer, /workspaceId: workspaceScope\(\),\s*\n\s*\}\)\s*\n\s*return \{ sessionId, toAgentName/)

  const sessionChat = read('app/composables/workshop/useSessionChat.ts')
  assert.match(sessionChat, /workspaceId: route\.params\.wsId/)
})
