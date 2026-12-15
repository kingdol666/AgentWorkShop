<script setup lang="ts">
import { indentWithTab, defaultKeymap, history, historyKeymap } from '@codemirror/commands'
import { bracketMatching, defaultHighlightStyle, foldGutter, foldKeymap, indentOnInput, syntaxHighlighting } from '@codemirror/language'
import { languages } from '@codemirror/language-data'
import { highlightSelectionMatches, search, searchKeymap, openSearchPanel } from '@codemirror/search'
import { Annotation, Compartment, EditorState, Transaction } from '@codemirror/state'
import { EditorView, drawSelection, highlightActiveLine, highlightActiveLineGutter, keymap, lineNumbers } from '@codemirror/view'

const props = defineProps<{ modelValue: string, path: string, readOnly: boolean, label: string, wrap: boolean }>()
const emit = defineEmits<{
  'update:modelValue': [content: string]
  'save': []
  'selection': [selection: { lineStart: number, lineEnd: number, empty: boolean }]
}>()
const host = useTemplateRef<HTMLDivElement>('host')
const readOnlyConfig = new Compartment()
const language = new Compartment()
const wrapping = new Compartment()
const accessibility = new Compartment()
const fromHost = Annotation.define<boolean>()
let view: EditorView | undefined
let languageGeneration = 0
let separator = '\n'

function readOnlyExtension() {
  return EditorState.readOnly.of(props.readOnly)
}

function contentAttributes() {
  return EditorView.contentAttributes.of({ 'aria-label': props.label, 'aria-readonly': String(props.readOnly) })
}

async function setLanguage() {
  const generation = ++languageGeneration
  const candidate = languages.find(item => item.filename?.test(props.path.split('/').at(-1) ?? ''))
    ?? languages.find(item => item.extensions.includes(props.path.split('.').at(-1)?.toLowerCase() ?? ''))
  try {
    const extension = candidate ? await candidate.load() : []
    if (view && generation === languageGeneration) view.dispatch({ effects: language.reconfigure(extension) })
  }
  catch { /* The file is still accessible as plain text. */ }
}

const theme = EditorView.theme({
  '&': { height: '100%', color: 'var(--chat-ink)', backgroundColor: 'var(--chat-canvas)' },
  '&.cm-focused': { outline: 'none' },
  '.cm-scroller': { fontFamily: 'var(--font-mono)', fontSize: '13px', lineHeight: '21px' },
  '.cm-content': { padding: '10px 0', caretColor: 'var(--chat-ink)' },
  '.cm-line': { padding: '0 10px' },
  '.cm-gutters': { color: 'var(--chat-ink-soft)', backgroundColor: 'var(--chat-canvas)', borderRight: '1px solid var(--ws-line)' },
  '.cm-activeLine, .cm-activeLineGutter': { backgroundColor: 'var(--ws-hover)' },
  '.cm-selectionBackground, &.cm-focused .cm-selectionBackground': { backgroundColor: 'color-mix(in srgb, var(--chat-accent) 25%, transparent)' },
  '.cm-selectionMatch': { backgroundColor: 'color-mix(in srgb, var(--chat-accent) 22%, transparent)' },
  '.cm-panels': { backgroundColor: 'var(--ws-panel)', color: 'var(--chat-ink)' },
  '.cm-panels-top': { borderBottom: '1px solid var(--ws-line)' },
  '.cm-search input, .cm-search button': { color: 'var(--chat-ink)', background: 'var(--chat-canvas)', border: '1px solid var(--ws-line)', borderRadius: '4px' },
})

function makeState(text: string) {
  separator = text.match(/\r\n|\n|\r/)?.[0] ?? '\n'
  return EditorState.create({
    doc: text,
    extensions: [
      EditorState.lineSeparator.of(separator), EditorState.tabSize.of(2),
      readOnlyConfig.of(readOnlyExtension()), wrapping.of(props.wrap ? EditorView.lineWrapping : []),
      language.of([]), accessibility.of(contentAttributes()), theme, lineNumbers(), foldGutter(), history(),
      drawSelection(), highlightActiveLine(), highlightActiveLineGutter(), indentOnInput(), bracketMatching(),
      syntaxHighlighting(defaultHighlightStyle, { fallback: true }), highlightSelectionMatches(), search({ top: true }),
      keymap.of([
        { key: 'Mod-s', run: () => {
          emit('save')
          return true
        } },
        ...searchKeymap, ...historyKeymap, ...foldKeymap, ...defaultKeymap, indentWithTab,
      ]),
      EditorView.updateListener.of((update) => {
        if (update.docChanged && !update.transactions.some(transaction => transaction.annotation(fromHost))) {
          emit('update:modelValue', update.state.sliceDoc())
        }
        if (update.selectionSet || update.docChanged) emitSelection()
      }),
    ],
  })
}

function emitSelection() {
  if (!view) return
  const selection = view.state.selection.main
  const lineStart = view.state.doc.lineAt(selection.from).number
  const lineEnd = view.state.doc.lineAt(selection.to).number
  emit('selection', { lineStart, lineEnd, empty: selection.empty })
}

function revealLine(line: number, endLine?: number) {
  if (!view) return
  const doc = view.state.doc
  const start = doc.line(Math.max(1, Math.min(doc.lines, Math.floor(line))))
  const end = doc.line(Math.max(start.number, Math.min(doc.lines, Math.floor(endLine ?? line))))
  view.dispatch({
    selection: { anchor: start.from, head: end.to },
    effects: EditorView.scrollIntoView(start.from, { y: 'center' }),
  })
  view.focus()
}

onMounted(() => {
  if (!host.value) return
  view = new EditorView({ state: makeState(props.modelValue), parent: host.value })
  void setLanguage()
  emitSelection()
})
watch(() => props.modelValue, (text) => {
  if (!view || text === view.state.sliceDoc()) return
  // A disk reload is not an undoable user edit. Reset the notebook only for a new line-ending convention.
  if ((text.match(/\r\n|\n|\r/)?.[0] ?? separator) !== separator) {
    view.setState(makeState(text))
    void setLanguage()
    return
  }
  view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: text }, annotations: [fromHost.of(true), Transaction.addToHistory.of(false)] })
})
watch([() => props.readOnly, () => props.label], () => view?.dispatch({ effects: [readOnlyConfig.reconfigure(readOnlyExtension()), accessibility.reconfigure(contentAttributes())] }))
watch(() => props.wrap, wrap => view?.dispatch({ effects: wrapping.reconfigure(wrap ? EditorView.lineWrapping : []) }))
onBeforeUnmount(() => {
  languageGeneration++
  view?.destroy()
  view = undefined
})

defineExpose({ find: () => view && openSearchPanel(view), revealLine })
</script>

<template>
  <div
    ref="host"
    class="workspace-code-editor"
  />
</template>

<style scoped>
.workspace-code-editor { width: 100%; min-width: 0; height: 100%; min-height: 0; }
</style>
