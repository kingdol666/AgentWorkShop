/**
 * 打包分发契约：pi 不进 .output（构建期外置）、npm/桌面载荷经依赖树携带、
 * 主解析失败时 vendored 目录可接管加载。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { loadPiFromVendor, PI_PACKAGE_NAME, PI_PACKAGE_VERSION, piVendorRoot } from '../server/services/workshop/agents/aw-pi-agent/kernel/load'

test('打包契约：.output 内不包含 pi（运行期说明符外置的回归守卫）', () => {
  const outputDir = join(process.cwd(), '.output')
  if (!existsSync(outputDir)) return // 未构建的检出直接通过
  const offenders: string[] = []
  const walk = (dir: string, depth: number): void => {
    if (depth > 4) return
    let entries
    try {
      entries = readdirSync(dir, { withFileTypes: true })
    }
    catch {
      return
    }
    for (const entry of entries) {
      const full = join(dir, entry.name)
      if (entry.isDirectory()) {
        if (entry.name === 'earendil-works' || entry.name === 'pi-coding-agent') offenders.push(full)
        else walk(full, depth + 1)
      }
    }
  }
  walk(outputDir, 0)
  assert.deepEqual(offenders, [], `pi 不应被打进 .output: ${offenders.join(', ')}`)
})

test('vendored 根：受管路径位于配置根下', () => {
  const root = piVendorRoot()
  assert.ok(root.includes(join('harness', 'aw-pi', 'vendor', 'node_modules')), root)
})

test('loadPiFromVendor：缺失时给出可行动错误', async () => {
  const empty = mkdtempSync(join(tmpdir(), 'aw-pi-vendor-empty-'))
  try {
    await assert.rejects(loadPiFromVendor(empty), /没有 @earendil-works\/pi-coding-agent/)
  }
  finally {
    rmSync(empty, { recursive: true, force: true })
  }
})

test('loadPiFromVendor：exports 字符串与 {import} 两种形态都能加载', async () => {
  const pkg = { name: PI_PACKAGE_NAME, version: PI_PACKAGE_VERSION, type: 'module' }

  const makeVendor = (exportsShape: unknown, entryFile: string, marker: string): string => {
    const root = mkdtempSync(join(tmpdir(), 'aw-pi-vendor-'))
    const dir = join(root, PI_PACKAGE_NAME)
    mkdirSync(join(dir, entryFile, '..'), { recursive: true })
    writeFileSync(join(dir, 'package.json'), JSON.stringify({ ...pkg, exports: exportsShape }))
    writeFileSync(join(dir, entryFile), `export const vendorMarker = ${JSON.stringify(marker)}\n`)
    return root
  }

  const stringRoot = makeVendor('./index.js', 'index.js', 'string-form')
  const objectRoot = makeVendor({ '.': { import: './esm/index.js' } }, join('esm', 'index.js'), 'object-form')
  const arrayRoot = makeVendor(['./array.js'], 'array.js', 'array-form')

  try {
    const a = await loadPiFromVendor(stringRoot)
    assert.equal((a as unknown as { vendorMarker: string }).vendorMarker, 'string-form')
    const b = await loadPiFromVendor(objectRoot)
    assert.equal((b as unknown as { vendorMarker: string }).vendorMarker, 'object-form')
    const c = await loadPiFromVendor(arrayRoot)
    assert.equal((c as unknown as { vendorMarker: string }).vendorMarker, 'array-form')
  }
  finally {
    rmSync(stringRoot, { recursive: true, force: true })
    rmSync(objectRoot, { recursive: true, force: true })
    rmSync(arrayRoot, { recursive: true, force: true })
  }
})

test('外部 harness 更新隔离：pi SDK 精确锁版 1.7.0，aw-pi 不依赖 PATH CLI 探测', async () => {
  const pkg = JSON.parse(readFileSync(join(process.cwd(), 'package.json'), 'utf8')) as {
    dependencies?: Record<string, string>
    devDependencies?: Record<string, string>
    optionalDependencies?: Record<string, string>
  }
  const declared = pkg.dependencies?.[PI_PACKAGE_NAME] ?? pkg.devDependencies?.[PI_PACKAGE_NAME] ?? pkg.optionalDependencies?.[PI_PACKAGE_NAME]
  assert.equal(declared, PI_PACKAGE_VERSION, `${PI_PACKAGE_NAME} 必须精确锁版（无 ^/~ 范围）`)
  assert.equal(PI_PACKAGE_VERSION, '1.7.0')
  const registry = await import('../server/services/workshop/agents/registry') as { HARNESS_REGISTRY: Record<string, { probe?: { inprocess?: boolean, command?: unknown } }> }
  const awpi = registry.HARNESS_REGISTRY['aw-pi']
  assert.equal(awpi?.probe?.inprocess, true)
  assert.equal(awpi?.probe?.command, undefined, 'aw-pi 不应有 PATH/CLI 探测命令')
})
