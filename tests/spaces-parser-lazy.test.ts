import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import { test } from 'node:test'

test('资料服务与文本路径不加载富文档依赖，按实际文档格式载入解析器', async (t) => {
  const loaded = new Set<string>()
  const richParsers = new Set(['exceljs', 'mammoth', 'fflate', 'node-html-parser', 'unpdf'])
  const hooks = registerHooks({
    resolve(specifier, context, nextResolve) {
      if (context.parentURL?.includes('/workshop/spaces/parse/') && richParsers.has(specifier)) loaded.add(specifier)
      return nextResolve(specifier, context)
    },
  })
  t.after(() => hooks.deregister())

  await import('../server/services/workshop/spaces/service')
  const { parseDocument } = await import('../server/services/workshop/spaces/parse')
  const text = new TextEncoder()
  const plain = await parseDocument('txt', text.encode('line speed'))
  assert.equal(plain.sections[0]?.text, 'line speed')
  assert.deepEqual([...loaded], [])

  const { zipSync } = await import('fflate')
  const slides = zipSync({ 'ppt/slides/slide1.xml': text.encode('<a:t>speed</a:t>') })
  assert.equal((await parseDocument('pptx', slides)).sections[0]?.text, 'speed')
  assert.deepEqual([...loaded], ['fflate'])

  assert.equal((await parseDocument('html', text.encode('<p>speed</p>'))).sections[0]?.text, 'speed')
  assert.deepEqual([...loaded], ['fflate', 'node-html-parser'])
})
