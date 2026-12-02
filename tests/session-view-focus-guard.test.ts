/**
 * 会话页焦点/快捷键回归（2026-12-02 实机缺陷）：
 * 会话内提交任务后焦点落在 body，用户敲数字会被全局视图快捷键（1=时间线）吞掉，
 * 页面从会话详情跳到时间线。修复 = 输入面焦点守卫 + 提交/切会话后回焦 composer。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = dirname(dirname(fileURLToPath(import.meta.url)))
const read = (path: string): string => readFileSync(join(root, path), 'utf8')

test('视图数字快捷键在输入面聚焦/IME 组合时不得切换', () => {
  const src = read('app/pages/workshop/composables/useWorkspaceShell.ts')
  assert.match(src, /ev\.isComposing/)
  assert.match(src, /document\.activeElement/)
  assert.match(src, /active !== document\.body/)
  assert.match(src, /active\.tagName === 'TEXTAREA'/)
})

test('会话 composer 提交/切换会话后把焦点交还输入面', () => {
  const src = read('app/components/workshop/SessionManageView.vue')
  assert.match(src, /ref="composerTa"/)
  assert.match(src, /composerTa\.value\?\.focus\(\)/)
  const composer = read('app/components/workshop/Composer.vue')
  assert.match(composer, /taEl\.value\?\.focus\(\)/)
})

test('会话 composer 提供消息/任务两种提交语义', () => {
  const src = read('app/components/workshop/SessionManageView.vue')
  assert.match(src, /composerKind = ref<'message' \| 'task'>/)
  assert.match(src, /api\.submitSessionTask\(props\.channelId, session\.id/)
  assert.match(src, /session-compose-task/)
})

test('宿主挂载/频道瞬时抖动不得清空已选中会话', () => {
  const host = read('app/components/workshop/ChatSessionHost.vue')
  assert.match(host, /if \(prev !== undefined\) sessionId\.value = null/)
  const page = read('app/pages/workshop/w/[wsId].vue')
  assert.match(page, /watch\(channelId, \(next, prev\) => \{/)
  assert.match(page, /if \(!next \|\| next === prev\) return/)
})
