/**
 * PR10: 乱码护栏覆盖所有会进入模型上下文的名称/描述/标题。
 *
 * 复现（2026-11-29）：workspace 名 `������ʵ��ҵ��ʾ`（10 个 U+FFFD）被平台接受；
 * workspace 路由没有 assertNotMojibake，而任务/群聊路由已有。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { assertNotMojibakeFields } from '../server/utils/mojibake-guard'

test('assertNotMojibakeFields: 3 个 U+FFFD 拒绝，2 个容忍，正常中文通过', () => {
  assert.throws(
    () => assertNotMojibakeFields({ name: '坏\uFFFD\uFFFD\uFFFD名' }, { sourcePrefix: '工作区' }),
    (err: unknown) => (err as { code?: string }).code === 'INVALID_TEXT' && /工作区\.name/.test((err as Error).message),
  )
  assert.doesNotThrow(() => assertNotMojibakeFields({ name: '坏\uFFFD\uFFFD名' }))
  assert.doesNotThrow(() => assertNotMojibakeFields({ name: 'B3 吹瓶线·默认产品', description: '' }))
  assert.doesNotThrow(() => assertNotMojibakeFields({ name: null, description: undefined }))
})

test('接线契约：workspace/channel/template/recipe/product/session 入口都调用护栏', () => {
  const routes = [
    'server/api/workshop/workspaces/index.post.ts',
    'server/api/workshop/channels.post.ts',
    'server/api/workshop/channels/[id]/index.patch.ts',
    'server/api/workshop/channel-templates/[id]/instantiate.post.ts',
    'server/api/workshop/channel-templates/index.post.ts',
    'server/api/workshop/channel-templates/from-channel.post.ts',
    'server/api/workshop/channels/[id]/sessions/index.post.ts',
    'server/api/workshop/dcw/recipes/index.post.ts',
    'server/api/workshop/dcw/recipes/[id]/index.patch.ts',
    'server/api/workshop/dcw/products/index.post.ts',
    'server/api/workshop/dcw/products/[id].patch.ts',
  ]
  for (const route of routes) {
    const src = readFileSync(new URL(`../${route}`, import.meta.url), 'utf8')
    assert.match(src, /assertNotMojibake(Fields)?/, `${route} 未接乱码护栏`)
  }
})

test('既有任务/群聊护栏未回退', () => {
  const task = readFileSync(new URL('../server/api/workshop/channels/[id]/tasks/index.post.ts', import.meta.url), 'utf8')
  assert.match(task, /assertNotMojibake/)
  const chat = readFileSync(new URL('../server/api/workshop/channels/[id]/chat/messages/index.post.ts', import.meta.url), 'utf8')
  assert.match(chat, /assertNotMojibake/)
})
