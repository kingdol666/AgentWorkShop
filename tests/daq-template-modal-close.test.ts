/**
 * 模板管理弹窗必须提供显式关闭入口(不能只靠点击遮罩离开)。
 * R50 桌面端交互巡检发现该弹窗原仅有 重置/保存,无取消/关闭按钮。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const modal = readFileSync(join(ROOT, 'app/components/daq/DaqTemplateModal.vue'), 'utf-8')
const page = readFileSync(join(ROOT, 'app/pages/daq/index.vue'), 'utf-8')

test('模板管理弹窗有显式关闭按钮并 emit close', () => {
  assert.match(modal, /data-test="daq-template-close"/)
  assert.match(modal, /@click="emit\('close'\)"[\s\S]*?\$t\('common\.close'\)/)
})

test('数采页面监听模板管理弹窗的 close 事件并关闭弹窗', () => {
  assert.match(page, /<DaqTemplateModal[\s\S]*?@close="tpl\.tplOpen\.value = false"[\s\S]*?\/>/)
})
