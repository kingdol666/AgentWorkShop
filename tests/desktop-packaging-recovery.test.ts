/**
 * 打包回归：desktop 壳引用的每个非 asar 文件必须同时进入 electron-builder 的
 * shell 清单与 npm tarball 的 files 清单；backend 侧被 main.mjs / sidecar.mjs
 * 引用的文件必须在 checkBackend 强制清单里。
 *
 * 实机 1：0.23.1 安装包启动报
 * `Cannot find module '...resources\\recovery.mjs' imported from main.mjs`，
 * 开发态（main.mjs 与 recovery.mjs 同目录）正常，打包后缺文件。
 *
 * 实机 2：同一残缺安装包修完 recovery.mjs 后，又先后卡在
 * `Cannot find module '...resources\\backend\\shared\\config\\home.mjs'` 与
 * `resources\\node\\node.exe ENOENT`——payload 被截断（缺 server/scripts/shared
 * 等 7 个目录）而 checkBackend 未覆盖 shared/config/home.mjs，未能拦截。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), 'utf8')

test('electron-builder shellModules 包含 recovery.mjs', () => {
  const build = read('../desktop/build.mjs')
  assert.match(build, /const shellModules = \[[^\]]*'recovery\.mjs'/s)
})

test('npm package files 包含 desktop/recovery.mjs', () => {
  const pkg = JSON.parse(read('../package.json')) as { files?: string[] }
  assert.ok(pkg.files?.includes('desktop/recovery.mjs'), 'package.json files 缺 desktop/recovery.mjs')
})

test('main.mjs 确实引用 recovery.mjs', () => {
  const main = read('../desktop/main.mjs')
  assert.match(main, /from '\.\/recovery\.mjs'/)
})

test('checkBackend 强制校验 shared/config/home.mjs', () => {
  const build = read('../desktop/build.mjs')
  assert.match(build, /'shared\/config\/home\.mjs'/, 'checkBackend 缺 shared/config/home.mjs')
})

test('npm package files 包含 desktop 壳依赖的 backend 目录', () => {
  const pkg = JSON.parse(read('../package.json')) as { files?: string[] }
  for (const dir of ['shared', 'scripts']) {
    assert.ok(pkg.files?.includes(dir), `package.json files 缺 ${dir}（desktop 壳/sidecar 运行时需要）`)
  }
})

test('main.mjs/sidecar.mjs 引用的 backend 文件全部在 checkBackend 清单中', () => {
  const build = read('../desktop/build.mjs')
  const main = read('../desktop/main.mjs')
  const sidecar = read('../desktop/sidecar.mjs')
  // 从壳源码提取 join(backend, ...) 形态的 backend 相对路径引用
  const refs = new Set<string>()
  for (const source of [main, sidecar]) {
    for (const m of source.matchAll(/join\(\s*backend\s*,\s*((?:'[^']+'\s*,?\s*)+)\)/g)) {
      const parts = [...m[1].matchAll(/'([^']+)'/g)].map(p => p[1])
      if (parts.length) refs.add(parts.join('/'))
    }
  }
  assert.ok(refs.has('shared/config/home.mjs'), '引用面提取应覆盖 main.mjs 的 home.mjs')
  assert.ok(refs.has('scripts/start.mjs'), '引用面提取应覆盖 sidecar 的 start.mjs')
  assert.ok(refs.has('scripts/home-bootstrap.mjs'), '引用面提取应覆盖 sidecar 的 home-bootstrap.mjs')
  for (const ref of refs) {
    assert.match(
      build,
      new RegExp(`'${ref.replaceAll('.', '\\.')}'`.replace(/\//g, '\\/')),
      `checkBackend 清单缺壳引用的 backend 文件：${ref}`,
    )
  }
})
