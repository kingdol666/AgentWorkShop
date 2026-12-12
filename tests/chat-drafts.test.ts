import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test, type TestContext } from 'node:test'
import ts from 'typescript'
import { effectScope, ref } from 'vue'
import * as Vue from 'vue'
import { compileScript, parse } from 'vue/compiler-sfc'
import { chatDraftKey, consumeChatDraftFocus, requestChatDraftFocus, useScopedChatDraft } from '../app/composables/workshop/useScopedChatDraft'
import * as draftModule from '../app/composables/workshop/useScopedChatDraft'
import * as commands from '../app/utils/session-commands'
import type { SessionComposerSend } from '../app/composables/workshop/useSessionComposerTools'

const base = { userId: 'alice', path: '/workshop/w/one', workspaceId: 'one', channelId: 'channel-a' }
const defaults = { text: '', intent: 'message' }

test('New Chat keeps exact text on channel changes in the same composer', () => {
  const key = ref(chatDraftKey(base))
  const editor = useScopedChatDraft({}, key, defaults).field('text')
  editor.value = '  @Worker\ncheck the readings  '
  key.value = chatDraftKey({ ...base, channelId: 'channel-b' })
  assert.equal(editor.value, '')
  editor.value = 'draft for B'
  key.value = chatDraftKey(base)
  assert.equal(editor.value, '  @Worker\ncheck the readings  ')
  key.value = chatDraftKey({ ...base, channelId: 'channel-b' })
  assert.equal(editor.value, 'draft for B')
})

test('an unmounted session composer restores its text and command intent only for the same scope', () => {
  const app = {}
  const session = { ...base, sessionId: 'session-a' }
  const mounted = effectScope()
  mounted.run(() => {
    const draft = useScopedChatDraft(app, ref(chatDraftKey(session)), defaults)
    draft.field('text').value = 'Inspect the latest run'
    draft.field('intent').value = '/workflow @Worker'
  })
  mounted.stop()

  for (const other of [
    { ...session, userId: 'bob' },
    { ...session, path: '/elsewhere' },
    { ...session, workspaceId: 'two' },
    { ...session, channelId: 'channel-b' },
    { ...session, sessionId: 'session-b' },
    base,
  ]) {
    const draft = useScopedChatDraft(app, ref(chatDraftKey(other)), defaults)
    assert.equal(draft.field('text').value, '')
    assert.equal(draft.field('intent').value, 'message')
  }
  const restored = useScopedChatDraft(app, ref(chatDraftKey(session)), defaults)
  assert.equal(restored.field('text').value, 'Inspect the latest run')
  assert.equal(restored.field('intent').value, '/workflow @Worker')
})

test('unresolved identity cannot pick up or write a draft; a new app does not restore it', () => {
  const app = {}
  const key = ref(chatDraftKey(base))
  const text = useScopedChatDraft(app, key, defaults).field('text')
  text.value = 'private text'
  for (const missing of [{ userId: undefined }, { workspaceId: undefined }, { channelId: '' }]) {
    key.value = chatDraftKey({ ...base, ...missing })
    assert.equal(text.value, '')
    text.value = 'unscopeable input'
    assert.equal(text.value, '')
  }
  key.value = chatDraftKey(base)
  assert.equal(text.value, 'private text')
  assert.equal(useScopedChatDraft({}, key, defaults).field('text').value, '')
})

test('a successful send clears its originating draft after navigation without touching the new draft', () => {
  const key = ref(chatDraftKey(base))
  const draft = useScopedChatDraft({}, key, defaults)
  const text = draft.field('text')
  text.value = 'message for A'
  const sent = draft.captureClear({ text: '' })
  key.value = chatDraftKey({ ...base, channelId: 'channel-b' })
  text.value = 'message for B'
  sent()
  assert.equal(text.value, 'message for B')
  key.value = chatDraftKey(base)
  assert.equal(text.value, '')
})

test('an in-flight send cannot delete a later edit, even when the text returns to its original value', () => {
  const app = {}
  const key = ref(chatDraftKey({ ...base, sessionId: 'session-a' }))
  const draft = useScopedChatDraft(app, key, defaults)
  draft.field('text').value = 'message for A'
  const sent = draft.captureClear({ text: '' })
  const reopened = useScopedChatDraft(app, key, defaults).field('text')
  reopened.value = 'an intermediate edit'
  reopened.value = 'message for A'
  sent()
  assert.equal(reopened.value, 'message for A')
})

test('history opens without a focus request; a matching successful first send requests focus once', () => {
  const app = {}
  const first = chatDraftKey({ ...base, sessionId: 'newly-created' })!
  const history = chatDraftKey({ ...base, sessionId: 'history' })
  assert.equal(consumeChatDraftFocus(app, history), false)
  requestChatDraftFocus(app, first)
  assert.equal(consumeChatDraftFocus(app, history), false)
  assert.equal(consumeChatDraftFocus(app, first), false, 'do not replay focus after an intervening history open')
  requestChatDraftFocus(app, first)
  assert.equal(consumeChatDraftFocus(app, first), true)
  assert.equal(consumeChatDraftFocus(app, first), false)
})

const skill: commands.CommandItem = {
  id: 'skill:inspect', label: '/inspect', description: 'Inspect a report', group: 'skills', skill: { name: 'inspect', source: 'managed' },
}
const workflow: commands.CommandItem = { id: 'workflow', label: '/workflow', description: 'Workflow task', group: 'commands' }

// Mount the real setup so Vue runs the composer lifecycle, with only catalog and
// upload transport replaced. Expose the script's UI handlers without a DOM.
function mountSessionComposer(t: TestContext) {
  const nuxtApp = {}
  const source = readFileSync(new URL('../app/components/workshop/session-chat/SessionComposer.vue', import.meta.url), 'utf8')
  const { descriptor } = parse(source, { filename: 'SessionComposer.vue' })
  const { outputText } = ts.transpileModule(compileScript(descriptor, { id: 'session-composer' }).content, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  })
  const agent = { agentId: 'worker-a', name: 'Worker', enabled: 1 }
  const imports: Record<string, unknown> = {
    'vue': Vue,
    '@/app/composables/workshop/useScopedChatDraft': draftModule,
    '@/app/stores/workshop/user': { useUserStore: () => ({ user: { id: 'alice' } }) },
    '@/app/composables/workshop/useSessionComposerTools': {
      useSessionComposerTools: ({ channelId, sessionId, target }: { channelId: string, sessionId: string, target: Vue.Ref<string> }) => ({
        base: `${channelId}/${sessionId}`,
        agent: Vue.computed(() => target.value === agent.agentId ? agent : undefined),
        entries: ref([skill, workflow]),
        commands: ref([workflow]),
        error: ref(''),
        loadSkills: () => {},
      }),
      uploadChatAttachment: async (base: string, file: File) => ({ id: `${base}/${file.name}`, name: file.name, size: file.size, mimeType: file.type }),
    },
    '@/app/utils/api-error': { apiErrorMessage: String },
    '@/app/utils/session-commands': commands,
  }
  const mod = { exports: {} as { default: Vue.ComponentOptions } }
  const load = (specifier: string) => {
    if (specifier.endsWith('.vue')) return {}
    assert.ok(specifier in imports, `Unexpected dependency: ${specifier}`)
    return imports[specifier]
  }
  new Function('require', 'exports', 'useNuxtApp', 'useI18n', 'useId', outputText)(load, mod.exports, () => nuxtApp, () => ({ t: String }), () => Vue.useId())
  const component = mod.exports.default
  const setup = component.setup!
  interface ComposerControls {
    text: Vue.Ref<string>
    selectedCommand: Vue.Ref<{ item: commands.CommandItem } | undefined>
    addAttachments: (files: File[]) => Promise<void>
    canLeaveDraft: () => boolean
    pickCommand: (item: commands.CommandItem) => void
    submit: () => void
  }
  let controls!: ComposerControls
  component.setup = (props, context) => {
    controls = setup(props, context) as unknown as ComposerControls
    return () => null
  }
  const session = ref('session-a')
  const sends: SessionComposerSend[] = []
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
  const mounted = renderer.createApp({ render: () => Vue.h(component, {
    key: session.value,
    sessionId: session.value,
    channelId: base.channelId,
    draftScope: chatDraftKey({ ...base, sessionId: session.value }),
    canPost: true,
    canManage: false,
    canJoin: false,
    closed: false,
    sending: false,
    taskSending: false,
    agents: [agent],
    humans: [],
    onSend: (payload: SessionComposerSend) => sends.push(payload),
  }) })
  mounted.mount({})
  t.after(() => mounted.unmount())
  return {
    editor: () => controls,
    sends,
    async open(id: string) {
      session.value = id
      await Vue.nextTick()
    },
  }
}

test('restored @skill and @workflow drafts still send to the picked agent with the original semantics', async (t) => {
  const { editor, open, sends } = mountSessionComposer(t)
  editor().text.value = '@Worker /inspect'
  editor().pickCommand(skill)
  editor().text.value = 'verify the totals'
  await open('session-b')
  assert.equal(editor().text.value, '')
  assert.equal(editor().selectedCommand.value, undefined)
  editor().text.value = '@Worker /workflow'
  editor().pickCommand(workflow)
  editor().text.value = 'Inspect\nCompare batches'

  await open('session-a')
  assert.equal(editor().text.value, 'verify the totals')
  editor().submit()
  await open('session-b')
  assert.equal(editor().text.value, 'Inspect\nCompare batches')
  editor().submit()
  assert.deepEqual(sends, [
    { kind: 'message', text: '/skill inspect\nverify the totals', targetAgentId: 'worker-a', attachmentIds: [] },
    { kind: 'task', text: 'Inspect\nCompare batches', targetAgentId: 'worker-a', taskMode: 'pipeline' },
  ])
})

test('session attachments block leaving but never travel with a restored text draft', async (t) => {
  const { editor, open, sends } = mountSessionComposer(t)
  editor().text.value = 'session A draft'
  await editor().addAttachments([new File(['sample'], 'report.txt')])
  assert.equal(editor().canLeaveDraft(), false)

  // Simulate a forced unmount (e.g. a session becoming unavailable); only text survives.
  await open('session-b')
  assert.equal(editor().canLeaveDraft(), true)
  await open('session-a')
  assert.equal(editor().text.value, 'session A draft')
  assert.equal(editor().canLeaveDraft(), true)
  editor().submit()
  assert.deepEqual(sends, [{ kind: 'message', text: 'session A draft', targetAgentId: undefined, attachmentIds: [] }])
})
