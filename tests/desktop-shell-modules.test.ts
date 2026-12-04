import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'

const desktop = new URL('../desktop/', import.meta.url)
const build = readFileSync(new URL('build.mjs', desktop), 'utf8')

function shippedModules(source: string): string[] {
  const start = source.indexOf('const shellModules = [')
  assert.ok(start >= 0, 'build.mjs must declare shellModules')
  const end = source.indexOf(']', start)
  const block = source.slice(start, end)
  return block.split('\'').filter((_, index) => index % 2 === 1).filter(name => name.endsWith('.mjs'))
}

function localImports(source: string): string[] {
  const found: string[] = []
  for (const line of source.split('\n')) {
    const marker = 'from \'./'
    const at = line.indexOf(marker)
    if (at < 0) continue
    const rest = line.slice(at + marker.length)
    const quote = rest.indexOf('\'')
    if (quote < 0) continue
    const name = rest.slice(0, quote)
    if (name.endsWith('.mjs')) found.push(name)
  }
  return found
}

const shipped = shippedModules(build)
const entrypoints = [
  'boot.mjs',
  'main.mjs',
  'sidecar.mjs',
  'recovery.mjs',
  'update.mjs',
  'update-network.mjs',
  'install-update.mjs',
  'install-wait.mjs',
  'update-stage.mjs',
]

test('every electron shell module is listed for packaging', () => {
  assert.ok(shipped.length >= entrypoints.length)
  for (const file of entrypoints) {
    assert.ok(shipped.includes(file), `${file} missing from build.mjs shellModules`)
    assert.ok(existsSync(fileURLToPath(new URL(file, desktop))), `${file} does not exist on disk`)
  }
})

test('a shell module imported at runtime is always packaged too', () => {
  // 0.26.2 的损坏安装包就是因为新增模块没有进入 shellModules：运行时 ERR_MODULE_NOT_FOUND。
  // chrome/ 子目录由 files 里的 'chrome/**/*' 单独覆盖，不属于 shellModules。
  assert.ok(build.includes('\'chrome/**/*\''), 'build.mjs must ship the chrome directory')
  for (const file of entrypoints) {
    const source = readFileSync(new URL(file, desktop), 'utf8')
    for (const imported of localImports(source)) {
      if (imported.includes('/')) continue
      assert.ok(shipped.includes(imported), `${file} imports ./${imported} but build.mjs does not ship it`)
    }
  }
})
