/**
 * 生产构建子进程的堆上限(2026-12-08 干净检出实测):
 *  冷缓存的 Nitro 服务端打包峰值堆超过 Node 默认上限(64 GB 内存机器上约 4.1 GB),
 *  `aw build` 与首次启动的自动构建都会以 exit 134 崩溃。buildChildEnv 只在没有显式
 *  max-old-space-size 时补一个更高的上限;回环代理豁免(NO_PROXY)照旧生效。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

const { buildChildEnv } = await import('../cli/core/context.mjs')

test('未指定堆上限时补 --max-old-space-size=8192(只抬上限)', () => {
  // extra 里显式置空 → 覆盖运行器自身可能带入的 NODE_OPTIONS,只看本函数补的那一项
  const env = buildChildEnv({ NODE_OPTIONS: undefined })
  assert.equal(env.NODE_OPTIONS, '--max-old-space-size=8192')
})

test('环境里已有 NODE_OPTIONS 时追加,不覆盖原选项', () => {
  const env = buildChildEnv({ NODE_OPTIONS: '--disable-warning=DEP0155 --trace-warnings' })
  assert.equal(env.NODE_OPTIONS, '--disable-warning=DEP0155 --trace-warnings --max-old-space-size=8192')
})

test('调用方显式给出的 max-old-space-size 原样尊重', () => {
  for (const given of ['--max-old-space-size=4096', '--max-old-space-size 16384 --inspect']) {
    const env = buildChildEnv({ NODE_OPTIONS: given })
    assert.equal(env.NODE_OPTIONS, given)
  }
})

test('回环代理豁免照常注入(与 localBypassEnv 同口径)', () => {
  const saved = { NO_PROXY: process.env.NO_PROXY, no_proxy: process.env.no_proxy }
  // Windows 的 process.env 键不区分大小写:先清再设,顺序反了会把刚设的值一起删掉
  delete process.env.NO_PROXY
  delete process.env.no_proxy
  process.env.NO_PROXY = 'example.com'
  try {
    const env = buildChildEnv({})
    const list = String(env.NO_PROXY).split(',').map(s => s.trim())
    assert.ok(list.includes('example.com') && list.includes('127.0.0.1') && list.includes('localhost') && list.includes('::1'))
  }
  finally {
    if (saved.NO_PROXY === undefined) delete process.env.NO_PROXY
    else process.env.NO_PROXY = saved.NO_PROXY
    if (saved.no_proxy === undefined) delete process.env.no_proxy
    else process.env.no_proxy = saved.no_proxy
  }
})

test('不修改传入的 extra 对象,也不改动 process.env', () => {
  const before = process.env.NODE_OPTIONS
  const extra = { NODE_OPTIONS: '--trace-warnings' }
  const env = buildChildEnv(extra)
  assert.equal(extra.NODE_OPTIONS, '--trace-warnings')
  assert.equal(env.NODE_OPTIONS, '--trace-warnings --max-old-space-size=8192')
  assert.equal(process.env.NODE_OPTIONS, before)
})
