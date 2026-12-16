/**
 * R58 回归：打包桌面布局（cwd=AW_HOME，非仓库检出根）也必须能发现随包分发的
 * project 作用域插件（<packageRoot>/.AgentWorkShop/plugins，如 rsi-interface-beta）。
 * 旧实现仅 isRepo 时返回 projectDir，导致桌面端 /plugins 缺失 RSI Beta 面板。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { modePaths, resolveProjectPluginDir } from '../server/services/workshop/plugins/host/config.mjs'
import { discoverPluginDirs } from '../server/services/workshop/plugins/host/state.mjs'

test('检出根模式：project 目录固定在 cwd/.AgentWorkShop/plugins', () => {
  assert.equal(resolveProjectPluginDir('/repo', '/repo', true), join('/repo', '.AgentWorkShop', 'plugins'))
})

test('打包布局(cwd=home)：回退 packageRoot/.AgentWorkShop/plugins', () => {
  const home = mkdtempSync(join(tmpdir(), 'aw-pkg-home-'))
  const backend = mkdtempSync(join(tmpdir(), 'aw-pkg-backend-'))
  assert.equal(resolveProjectPluginDir(home, backend, false), join(backend, '.AgentWorkShop', 'plugins'))
  assert.equal(resolveProjectPluginDir(home, null, false), null)

  // 端到端发现：packageRoot 下存在 project 插件，cwd=home 时 discover 能发现它
  const pluginDir = join(backend, '.AgentWorkShop', 'plugins', 'rsi-interface-beta')
  mkdirSync(pluginDir, { recursive: true })
  writeFileSync(join(pluginDir, 'index.mjs'), 'export default { name: "rsi-interface-beta" }\n')
  const prev = globalThis.__awPluginHost
  globalThis.__awPluginHost = { packageRoot: backend }
  try {
    const found = discoverPluginDirs(home)
    assert.ok(found.some(p => p.scope === 'project' && p.dir === pluginDir), JSON.stringify(found))
  }
  finally {
    globalThis.__awPluginHost = prev
  }
})

test('modePaths 对打包根返回 projectDir；builtin 目录不存在时为 null', () => {
  const home = mkdtempSync(join(tmpdir(), 'aw-pkg-home2-'))
  const backend = mkdtempSync(join(tmpdir(), 'aw-pkg-backend2-'))
  const prev = globalThis.__awPluginHost
  globalThis.__awPluginHost = { packageRoot: backend }
  try {
    const p = modePaths(home)
    assert.equal(p.projectDir, join(backend, '.AgentWorkShop', 'plugins'))
    assert.equal(p.builtinDir, null)
  }
  finally {
    globalThis.__awPluginHost = prev
  }
})
