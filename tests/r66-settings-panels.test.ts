import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

test('R66 settings: RuntimePane 显式引入 settings/ 下的提示词与存储维护面板（避免目录前缀导致组件未注册）', () => {
  const src = readFileSync('app/components/settings/RuntimePane.vue', 'utf8')
  assert.match(src, /import PromptEditorPanel from '\.\/PromptEditorPanel\.vue'/)
  assert.match(src, /import StorageMaintenancePanel from '\.\/StorageMaintenancePanel\.vue'/)
  assert.match(src, /<PromptEditorPanel\s*\/>/)
  assert.match(src, /<StorageMaintenancePanel\s*\/>/)
  assert.match(readFileSync('app/components/settings/PromptEditorPanel.vue', 'utf8'), /模式提示词管理/)
  assert.match(readFileSync('app/components/settings/StorageMaintenancePanel.vue', 'utf8'), /数据存储与归档\/清理/)
})
