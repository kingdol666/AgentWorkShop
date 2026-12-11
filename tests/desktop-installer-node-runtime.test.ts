import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readFileSync } from 'node:fs'

process.env.AGENTWORKSHOP_TEST = '1'

/**
 * 0.26.20 安装包缺陷回归：NSIS 载荷丢失 resources/node，sidecar 无运行时无法启动
 * （本机实机复现：安装后主进程卡死、无窗口）。根因=afterPack 内 moveTree 只落在
 * win-unpacked，不进 NSIS 载荷文件清单。修复=extraResources 声明式打包。
 * 守卫：build.mjs 必须以 extraResources 声明 backend+node，且不得再用 afterPack 搬树。
 */
test('desktop installer declares the staged backend and node runtime via extraResources', () => {
  const src = readFileSync(new URL('../desktop/build.mjs', import.meta.url), 'utf8')
  assert.match(src, /extraResources:\s*\[\s*\{\s*from:\s*stagedBackend,\s*to:\s*'backend'\s*\},\s*\{\s*from:\s*nodeDir,\s*to:\s*'node'\s*\},?\s*\]/)
  assert.doesNotMatch(src, /afterPack[\s\S]{0,200}moveTree\(/, 'afterPack must not move the staged trees (payload loses them)')
  // node runtime staging must still validate before packing
  assert.match(src, /validateNode\(join\(nodeDir, 'node\.exe'\)\)/)
})
