<script setup lang="ts">
/**
 * XLSX 查看/编辑:使用成熟库 ExcelJS(浏览器构建)读取工作簿、编辑单元格并写回 .xlsx。
 * 只渲染前 100 行 × 30 列,其余单元格/样式/公式原样保留;只改写实际修改过的单元格。
 */
import { computed, onBeforeUnmount, ref, shallowRef, watch } from 'vue'
import {
  MAX_COLS,
  MAX_ROWS,
  MIN_COLS,
  MIN_ROWS,
  buildSheetModel,
  createSheetModel,
  markWorkbookSaved,
  sheetRowNumber,
  writeWorkbookChanges,
  type SheetModel,
  type WorkbookLike,
} from './spreadsheet-model'
import { documentLabels, formatDocumentLabel } from './document-labels'

const props = defineProps<{ bytes: Uint8Array, path: string, readOnly: boolean, locale?: string }>()
const emit = defineEmits<{ change: [], ready: [], error: [message: string] }>()
const labels = computed(() => documentLabels(props.locale))

const workbook = shallowRef<WorkbookLike | null>(null)
const sheets = ref<SheetModel[]>([])
const activeSheet = ref(0)
const loading = ref(true)
const error = ref('')
const selected = ref<{ row: number, col: number }>({ row: 0, col: 0 })
let disposed = false

async function load(bytes: Uint8Array): Promise<void> {
  loading.value = true
  error.value = ''
  try {
    const imported = await import('exceljs')
    const namespace = imported as unknown as { default?: { Workbook: new () => WorkbookLike }, Workbook?: new () => WorkbookLike }
    const WorkbookCtor = namespace.default?.Workbook ?? namespace.Workbook
    if (!WorkbookCtor) throw new Error(labels.value.xlsxUnavailable)
    const wb = new WorkbookCtor()
    const copy = new Uint8Array(bytes)
    await wb.xlsx.load(copy.buffer)
    if (disposed) return
    workbook.value = wb
    sheets.value = wb.worksheets.map(buildSheetModel)
    if (!sheets.value.length) throw new Error(labels.value.xlsxNoSheets)
    activeSheet.value = 0
    selected.value = { row: 0, col: 0 }
    emit('ready')
  }
  catch (err) {
    error.value = err instanceof Error ? err.message : labels.value.xlsxOpenError
    emit('error', error.value)
  }
  finally {
    if (!disposed) loading.value = false
  }
}

watch(() => props.bytes, (bytes) => {
  void load(bytes)
}, { immediate: true })
onBeforeUnmount(() => {
  disposed = true
})

const currentSheet = computed(() => sheets.value[activeSheet.value] ?? null)
const selectedCellName = computed(() => {
  const col = selected.value.col
  let name = ''
  let n = col + 1
  while (n > 0) {
    const rem = (n - 1) % 26
    name = String.fromCharCode(65 + rem) + name
    n = Math.floor((n - 1) / 26)
  }
  const sheet = currentSheet.value
  const rowNumber = sheet ? sheetRowNumber(sheet, selected.value.row) : selected.value.row + 1
  return `${name}${rowNumber}`
})
const selectedValue = computed(() => {
  const sheet = currentSheet.value
  if (!sheet) return ''
  return sheet.rows[selected.value.row]?.[selected.value.col] ?? ''
})

function select(row: number, col: number): void {
  selected.value = { row, col }
}

function updateCell(row: number, col: number, value: string): void {
  const sheet = currentSheet.value
  if (!sheet || props.readOnly) return
  if (sheet.rows[row]?.[col] === value) return
  const current = sheet.rows[row]!
  current[col] = value
  emit('change')
}

function updateSelected(value: string): void {
  updateCell(selected.value.row, selected.value.col, value)
}

function addRow(): void {
  const sheet = currentSheet.value
  if (!sheet || props.readOnly) return
  const cols = sheet.rows[0]?.length ?? MIN_COLS
  sheet.rows.push(Array.from({ length: cols }, () => ''))
  sheet.original.push(Array.from({ length: cols }, () => ''))
  sheet.kinds.push(Array.from({ length: cols }, () => undefined))
  emit('change')
}

function addSheet(): void {
  const wb = workbook.value
  if (!wb || props.readOnly) return
  const used = new Set(sheets.value.map(sheet => sheet.name))
  let index = sheets.value.length + 1
  while (used.has(`Sheet${index}`)) index += 1
  const ws = wb.addWorksheet(`Sheet${index}`)
  sheets.value.push(createSheetModel(ws.name, MIN_ROWS, MIN_COLS))
  activeSheet.value = sheets.value.length - 1
  selected.value = { row: 0, col: 0 }
  emit('change')
}

async function saveBytes(): Promise<Uint8Array> {
  const wb = workbook.value
  if (!wb) throw new Error(labels.value.xlsxNotReady)
  return await writeWorkbookChanges(wb, sheets.value)
}

function markSaved(): void {
  const wb = workbook.value
  if (wb) markWorkbookSaved(wb, sheets.value)
}

defineExpose({ saveBytes, markSaved })
</script>

<template>
  <div class="xlsx-editor">
    <div class="xlsx-toolbar">
      <button
        v-for="(sheet, index) in sheets"
        :key="sheet.name"
        type="button"
        class="xlsx-tab"
        :class="{ 'is-active': activeSheet === index }"
        @click="activeSheet = index"
      >
        {{ sheet.name }}
      </button>
      <button
        v-if="!readOnly"
        type="button"
        class="xlsx-add-tab"
        data-testid="xlsx-add-sheet"
        @click="addSheet"
      >
        {{ labels.addSheet }}
      </button>
      <span class="xlsx-spacer" />
      <button
        v-if="!readOnly"
        type="button"
        data-testid="xlsx-add-row"
        @click="addRow"
      >
        {{ labels.addRow }}
      </button>
      <span
        v-if="currentSheet?.truncatedRows || currentSheet?.truncatedCols"
        class="xlsx-hint"
      >{{ formatDocumentLabel(labels.xlsxTruncated, { rows: MAX_ROWS, cols: MAX_COLS }) }}</span>
    </div>
    <div class="xlsx-formula-bar">
      <span class="xlsx-cell-ref">{{ selectedCellName }}</span>
      <input
        type="text"
        :value="selectedValue"
        :readonly="readOnly"
        :aria-label="labels.currentCell"
        @input="updateSelected(($event.target as HTMLInputElement).value)"
      >
    </div>
    <div
      v-if="error"
      class="xlsx-state is-error"
      role="alert"
    >
      {{ error }}
    </div>
    <div
      v-else-if="loading"
      class="xlsx-state"
      role="status"
    >
      {{ labels.xlsxLoading }}
    </div>
    <div
      v-else-if="currentSheet"
      class="xlsx-grid-wrap"
    >
      <table class="xlsx-grid">
        <thead>
          <tr>
            <th class="xlsx-corner" />
            <th
              v-for="col in currentSheet.rows[0]?.length ?? 0"
              :key="col"
              class="xlsx-col-head"
              :class="{ 'is-selected': selected.col === col - 1 }"
            >
              {{ String.fromCharCode(64 + col) }}
            </th>
          </tr>
        </thead>
        <tbody>
          <tr
            v-for="(row, r) in currentSheet.rows"
            :key="r"
          >
            <th
              class="xlsx-row-head"
              :class="{ 'is-selected': selected.row === r }"
            >
              {{ currentSheet ? sheetRowNumber(currentSheet, r) : r + 1 }}
            </th>
            <td
              v-for="(value, c) in row"
              :key="c"
              :class="{ 'is-selected': selected.row === r && selected.col === c }"
            >
              <input
                type="text"
                :value="value"
                :readonly="readOnly"
                :aria-label="formatDocumentLabel(labels.cellAria, { row: currentSheet ? sheetRowNumber(currentSheet, r) : r + 1, col: c + 1 })"
                spellcheck="false"
                @focus="select(r, c)"
                @input="updateCell(r, c, ($event.target as HTMLInputElement).value)"
              >
            </td>
          </tr>
        </tbody>
      </table>
    </div>
  </div>
</template>

<style scoped>
.xlsx-editor { display: flex; flex-direction: column; width: 100%; height: 100%; min-height: 0; background: var(--chat-canvas); }
.xlsx-toolbar { display: flex; flex: none; flex-wrap: wrap; gap: 4px; align-items: center; min-height: 36px; padding: 4px 8px; background: var(--chat-surface); border-bottom: 1px solid var(--chat-line); }
.xlsx-tab, .xlsx-add-tab, .xlsx-toolbar > button { min-height: 26px; padding: 2px 10px; font-size: 12px; color: var(--chat-ink-soft); cursor: pointer; background: transparent; border: 1px solid transparent; border-radius: 6px; }
.xlsx-tab:hover, .xlsx-toolbar > button:hover { color: var(--chat-ink); background: var(--ws-hover); }
.xlsx-tab.is-active { color: var(--chat-ink); background: var(--chat-canvas); border-color: var(--chat-line); }
.xlsx-spacer { flex: 1 1 auto; }
.xlsx-hint { font-size: 11px; color: var(--chat-ink-faint); }
.xlsx-formula-bar { display: flex; flex: none; gap: 8px; align-items: center; padding: 4px 8px; background: var(--chat-surface); border-bottom: 1px solid var(--chat-line); }
.xlsx-cell-ref { min-width: 42px; padding: 2px 6px; font: 12px var(--font-mono); color: var(--chat-ink-soft); text-align: center; background: var(--chat-canvas); border: 1px solid var(--chat-line); border-radius: 4px; }
.xlsx-formula-bar input { flex: 1 1 auto; min-width: 0; height: 26px; padding: 2px 8px; font: 12px var(--font-mono); color: var(--chat-ink); background: var(--chat-canvas); border: 1px solid var(--chat-line); border-radius: 4px; }
.xlsx-state { display: grid; flex: 1 1 auto; place-items: center; padding: 24px; font-size: 13px; color: var(--chat-ink-soft); }
.xlsx-state.is-error { color: var(--tone-danger-dot); }
.xlsx-grid-wrap { flex: 1 1 auto; min-height: 0; overflow: auto; }
.xlsx-grid { min-width: 100%; font-size: 12px; border-collapse: separate; border-spacing: 0; table-layout: fixed; }
.xlsx-grid th, .xlsx-grid td { padding: 0; border-right: 1px solid var(--chat-line); border-bottom: 1px solid var(--chat-line); }
.xlsx-corner, .xlsx-col-head, .xlsx-row-head { position: sticky; z-index: 2; min-width: 64px; height: 24px; font-weight: 500; color: var(--chat-ink-soft); text-align: center; background: var(--ws-panel); }
.xlsx-col-head { top: 0; }
.xlsx-row-head { left: 0; z-index: 1; width: 36px; min-width: 36px; }
.xlsx-corner { top: 0; left: 0; z-index: 3; width: 36px; min-width: 36px; }
.xlsx-col-head.is-selected, .xlsx-row-head.is-selected { color: var(--chat-ink); background: var(--ws-selected); }
.xlsx-grid td { min-width: 110px; height: 24px; background: var(--chat-canvas); }
.xlsx-grid td.is-selected { box-shadow: inset 0 0 0 2px var(--chat-accent); }
.xlsx-grid td input { width: 100%; height: 24px; padding: 0 6px; font: inherit; color: var(--chat-ink); background: transparent; border: 0; outline: 0; }
.xlsx-grid td input:focus { background: color-mix(in srgb, var(--chat-accent) 7%, transparent); }
</style>
