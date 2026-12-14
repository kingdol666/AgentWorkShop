import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readFileSync } from 'node:fs'

process.env.AGENTWORKSHOP_TEST = '1'

/**
 * 0.26.20 安装包缺陷回归：NSIS 载荷丢失 resources/node，sidecar 无运行时无法启动
 * （本机实机复现：安装后主进程卡死、无窗口）。根因=afterPack 内 moveTree 只落在
 * win-unpacked，不进 NSIS 载荷文件清单。两棵树走互补机制（各自经安装树审计验证）：
 *  - backend：afterPack 物理搬移（NSIS 载荷全量含 node_modules 1.5GB 实证）
 *  - node：extraResources 声明式（extraResources 实证进载荷；afterPack 版实证丢失）
 * 守卫：两机制必须同时在，backend 不得经 extraResources（会被剥 node_modules）。
 */
test('desktop installer packs the node runtime via extraResources and the backend via afterPack', () => {
  const src = readFileSync(new URL('../desktop/build.mjs', import.meta.url), 'utf8')
  assert.match(src, /extraResources:\s*\[\s*\{\s*from:\s*nodeDir,\s*to:\s*'node'\s*\},?\s*\]/)
  assert.match(src, /async afterPack\([\s\S]{0,400}?moveTree\(stagedBackend, join\(resources, 'backend'\)\)/)
  assert.doesNotMatch(src, /\{\s*from:\s*stagedBackend,\s*to:\s*'backend'\s*\}/, 'backend must not go through extraResources (node_modules gets stripped)')
  // node runtime staging must still validate before packing
  assert.match(src, /validateNode\(join\(nodeDir, nodeBinary\)\)/)
})

test('desktop installer stages the app-local VC++ runtime next to onnxruntime', () => {
  const src = readFileSync(new URL('../desktop/build.mjs', import.meta.url), 'utf8')
  for (const dll of ['msvcp140.dll', 'msvcp140_1.dll', 'msvcp140_atomic_wait.dll', 'vcruntime140.dll', 'vcruntime140_1.dll']) {
    assert.ok(src.includes(`'${dll}'`), `VC runtime staging missing ${dll}`)
  }
  assert.match(src, /if \(vcRuntimeDir\) await stageVcRuntime\(stagedBackend, vcRuntimeDir\)/)
})
