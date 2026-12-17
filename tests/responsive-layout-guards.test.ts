import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('..', import.meta.url))
const read = path => readFileSync(join(root, path), 'utf8')

test('town view adapts by its own container width (embedded in console stays usable)', () => {
  const town = read('app/components/workshop/town/TownView.vue')
  assert.match(town, /container:\s*town\s*\/\s*inline-size/)
  assert.match(town, /@container town \(max-width: 1023px\)/)
  assert.match(town, /position:\s*relative/)
  // container-type 使 flex 子项失去内容宽度：必须显式铺满父容器，否则宽度塌成 0
  assert.match(town, /flex:\s*1 1 auto/)
  assert.match(town, /width:\s*100%/)
  // 规则不能继续依赖视口宽度：控制台中心列在 1024 窗口下只有约 711px 宽。
  assert.doesNotMatch(town, /@media \(max-width: 1023px\)/)
  // 子组件多根节点拿不到父 scope id：底部坞显隐必须经 :deep() 命中 dock-card
  const stage = read('app/components/workshop/town/components/TownStage.vue')
  assert.match(stage, /\.dock :deep\(\.dock-card\)\s*\{\s*display:\s*none/s)
  assert.match(stage, /\.dock\.dock-open :deep\(\.dock-card\)\s*\{[^}]*display:\s*flex/s)
  const townComponents = join(root, 'app/components/workshop/town/components')
  const files = readdirSync(townComponents).filter(f => f.endsWith('.vue') && f !== 'AutoModeConfirmModal.vue')
  for (const file of files) {
    const source = readFileSync(join(townComponents, file), 'utf8')
    assert.doesNotMatch(source, /@media \(max-width: (?:1023|639)px\)/, `${file} 仍依赖视口媒体查询`)
  }
})

test('wide DCW tables scroll inside their card instead of being clipped', () => {
  const recipePanel = read('app/components/dcw/DcwRecipePanel.vue')
  assert.match(recipePanel, /\.runs\s*\{[^}]*overflow-x:\s*auto/s)
  assert.match(recipePanel, /minmax\(min\(320px,\s*100%\),\s*1fr\)/)
  const logsTable = read('app/components/logs/LogsEventTable.vue')
  assert.match(logsTable, /\.table-card\s*\{[^}]*overflow-x:\s*auto/s)
})

test('recipe edit modal grid columns can shrink below long select option labels', () => {
  const modal = read('app/components/dcw/DcwRecipeEditModal.vue')
  assert.match(modal, /\.param-row\s*\{[^}]*grid-template-columns:\s*minmax\(0,\s*2fr\)/s)
  assert.match(modal, /\.f \.inp\s*\{[^}]*min-width:\s*0/s)
})

test('console topbar stays inside a 320px viewport', () => {
  const topbar = read('app/components/workshop/console/Topbar.vue')
  assert.match(topbar, /@media \(max-width: 420px\)/)
  assert.match(topbar, /\.right > \.pane-toggle:not\(\.toggle-left-narrow\)\s*\{\s*display:\s*none/)
})

test('RSI beta panel wraps long contract strings on narrow screens', () => {
  const client = read('.AgentWorkShop/plugins/rsi-interface-beta/client.mjs')
  assert.match(client, /\.aw-rsi-beta-provenance-row > \*\s*\{[^}]*min-width:0;[^}]*overflow-wrap:anywhere/s)
  assert.match(client, /\.aw-rsi-beta-mono\s*\{[^}]*overflow-wrap:anywhere/s)
})
