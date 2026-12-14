import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import ts from 'typescript'
import * as Vue from 'vue'
import { compileScript, parse } from 'vue/compiler-sfc'
import type { SpaceDto } from '../app/composables/workshop/useSpacesApi'

type HostNode = {
  tag: string
  text: string
  props: Record<string, unknown>
  children: HostNode[]
  parent: HostNode | null
}

function hostNode(tag: string, text = ''): HostNode {
  return { tag, text, props: {}, children: [], parent: null }
}

function remove(child: HostNode) {
  const siblings = child.parent?.children
  if (siblings) siblings.splice(siblings.indexOf(child), 1)
  child.parent = null
}

const renderer = Vue.createRenderer<HostNode, HostNode>({
  createElement: tag => hostNode(tag),
  createText: text => hostNode('#text', text),
  createComment: () => hostNode('#comment'),
  insert(child, parent, anchor) {
    remove(child)
    child.parent = parent
    parent.children.splice(anchor ? parent.children.indexOf(anchor) : parent.children.length, 0, child)
  },
  remove,
  parentNode: node => node.parent,
  nextSibling: node => node.parent?.children[node.parent.children.indexOf(node) + 1] ?? null,
  patchProp: (node, key, _previous, value) => { node.props[key] = value },
  setText: (node, text) => { node.text = text },
  setElementText(node, text) {
    node.text = text
    node.children = []
  },
})

function find(node: HostNode, predicate: (node: HostNode) => boolean): HostNode | undefined {
  if (predicate(node)) return node
  for (const child of node.children) {
    const match = find(child, predicate)
    if (match) return match
  }
}

const text = (node: HostNode): string => node.text + node.children.map(text).join('')
const settle = () => new Promise<void>(resolve => setImmediate(resolve))
const translate = (key: string) => key === 'common.stateRetry' ? '重试' : key

function loadComponent(path: string, imports: Record<string, unknown> = {}): Vue.Component {
  const source = readFileSync(new URL(path, import.meta.url), 'utf8')
  const { descriptor } = parse(source, { filename: path })
  const compiled = compileScript(descriptor, { id: path, inlineTemplate: true, templateOptions: { compilerOptions: { hoistStatic: false } } })
  const { outputText } = ts.transpileModule(compiled.content, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  })
  const globals = {
    ref: Vue.ref, computed: Vue.computed, reactive: Vue.reactive, onMounted: Vue.onMounted,
    definePageMeta: () => {}, useHead: () => {}, useI18n: () => ({ t: translate }),
  }
  const exports: { default?: Vue.Component } = {}
  new Function('require', 'exports', ...Object.keys(globals), outputText)(
    (id: string) => id === 'vue' ? Vue : imports[id], exports, ...Object.values(globals),
  )
  assert.ok(exports.default)
  return exports.default
}

test('spaces shows retry after workspace or spaces load fails, and welcomes only after a successful empty response', async (t) => {
  let workspaceRequests = 0
  let spaceRequests = 0
  const retryResponse = Promise.withResolvers<{ data: { spaces: SpaceDto[] } }>()
  const workspaceStore = {
    loaded: false,
    workspaces: [{ id: 'sample', name: 'Sample' }],
    async load() {
      if (++workspaceRequests === 1) throw new Error('Workspace request failed')
      this.loaded = true
    },
  }
  const page = loadComponent('../app/pages/spaces/index.vue', {
    'ant-design-vue': { message: {} },
    '@/app/stores/workshop/workspaces': { useWorkspacesStore: () => workspaceStore },
    '@/app/composables/workshop/useSpacesApi': {
      useSpacesApi: () => ({
        async listSpaces() {
          if (++spaceRequests === 1) throw new Error('Spaces request failed')
          return retryResponse.promise
        },
      }),
    },
  })
  const root = hostNode('root')
  const app = renderer.createApp(page)
  const unhandled: unknown[] = []
  app.config.errorHandler = (error) => {
    unhandled.push(error)
  }
  app.config.globalProperties.$t = translate
  app.component('AwStateBlock', loadComponent('../app/components/AwStateBlock.vue'))
  app.component('a-button', (_props, { attrs, slots }) => Vue.h('button', attrs, slots.default?.()))
  app.component('a-skeleton', () => Vue.h('a-skeleton'))
  for (const name of ['a-modal', 'a-menu-item', 'a-menu', 'a-dropdown', 'a-input', 'a-select', 'a-empty', 'NuxtLink', 'a-popconfirm', 'a-radio', 'a-radio-group']) {
    app.component(name, () => null)
  }
  app.mount(root)
  t.after(() => app.unmount())

  const skeleton = () => find(root, node => node.tag === 'a-skeleton')
  const welcome = () => find(root, node => node.tag === 'h2' && text(node) === '欢迎来到资料空间')
  const button = (label: string) => find(root, node => node.tag === 'button' && text(node).trim() === label)
  function retry() {
    const error = find(root, node => node.props.role === 'status' && text(node).includes('资料空间加载失败'))
    assert.ok(error, 'a failed load must render an error state')
    assert.equal(welcome(), undefined)
    assert.equal(button('新建资料空间'), undefined)
    const click = button('重试')?.props.onClick
    assert.ok(typeof click === 'function', 'the error state must provide a retry action')
    click()
  }

  assert.ok(skeleton())
  assert.equal(welcome(), undefined)
  await settle()
  assert.equal(spaceRequests, 0)
  retry()
  await settle()
  assert.equal(workspaceRequests, 2)
  assert.equal(spaceRequests, 1)
  retry()
  await settle()
  assert.equal(spaceRequests, 2)
  assert.ok(skeleton())
  assert.equal(welcome(), undefined)
  assert.equal(button('重试'), undefined)

  retryResponse.resolve({ data: { spaces: [] } })
  await settle()
  assert.ok(welcome())
  assert.ok(button('新建资料空间'))
  assert.equal(button('重试'), undefined)
  assert.equal(skeleton(), undefined)
  assert.deepEqual(unhandled, [])
})
