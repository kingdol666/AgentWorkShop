import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import ts from 'typescript'
import * as Vue from 'vue'
import { compileScript, parse } from 'vue/compiler-sfc'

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

const text = (node: HostNode): string => node.text + node.children.map(text).join('')

function loadRightPane(): Vue.Component {
  const path = '../app/components/workshop/console/RightPane.vue'
  const source = readFileSync(new URL(path, import.meta.url), 'utf8')
  const { descriptor } = parse(source, { filename: path })
  const compiled = compileScript(descriptor, {
    id: path,
    inlineTemplate: true,
    templateOptions: { compilerOptions: { hoistStatic: false } },
  })
  const { outputText } = ts.transpileModule(compiled.content, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  })
  const stub = { render: () => null }
  const globals = {
    ref: Vue.ref,
    computed: Vue.computed,
    watch: Vue.watch,
    useI18n: () => ({ locale: Vue.ref('zh-CN') }),
  }
  const imports: Record<string, unknown> = {
    './LineOperationsPanel.vue': stub,
    './SessionProjectFiles.vue': stub,
  }
  const exports: { default?: Vue.Component } = {}
  const vueModule = { ...Vue, vShow: {} }
  new Function('require', 'exports', ...Object.keys(globals), outputText)(
    (id: string) => id === 'vue' ? vueModule : imports[id] ?? stub,
    exports,
    ...Object.values(globals),
  )
  assert.ok(exports.default)
  return exports.default
}

test('View Files opens the IDE view; the legacy right-pane files tab still forces itself when requested', async (t) => {
  const page = readFileSync(new URL('../app/pages/workshop/w/[wsId].vue', import.meta.url), 'utf8')
  // 页面接线:查看文件切到一等 IDE 视图并展开 Agent dock;右栏文件面板保留原有 showFiles 语义。
  assert.match(page, /view\.value = 'ide'\s*\n\s*rightOpen\.value = true/)
  assert.match(page, /ref="rightPaneRef"/)

  const component = loadRightPane()
  const root = hostNode('root')
  const app = renderer.createApp(component)
  // v-show 依赖 DOM 样式补丁;测试渲染器只关心 aria-pressed 状态。
  app.directive('show', {})
  app.component('workshop-inspector-panel', { render: () => null })
  app.component('workshop-chat-member-panel', { render: () => null })
  app.config.globalProperties.$t = (key: string) => key
  t.after(() => app.unmount())
  const proxy = app.mount(root) as unknown as { showFiles: () => void }
  await Vue.nextTick()

  const buttons = (() => {
    const found: HostNode[] = []
    const walk = (node: HostNode) => {
      if (node.tag === 'button') found.push(node)
      node.children.forEach(walk)
    }
    walk(root)
    return found
  })()
  const files = buttons.find(button => text(button).includes('文件'))
  const inspector = buttons.find(button => text(button).includes('检查器'))
  assert.ok(files, 'file tab button missing')
  assert.ok(inspector, 'inspector tab button missing')
  assert.equal(files.props['aria-pressed'], true)

  ;(inspector.props.onClick as () => void)()
  await Vue.nextTick()
  assert.equal(files.props['aria-pressed'], false)
  assert.equal(inspector.props['aria-pressed'], true)

  proxy.showFiles()
  await Vue.nextTick()
  assert.equal(files.props['aria-pressed'], true)
  assert.equal(inspector.props['aria-pressed'], false)
})
