/**
 * 打包回归：desktop 壳引用的每个非 asar 文件必须同时进入 electron-builder 的
 * shell 清单与 npm tarball 的 files 清单；backend 侧被 main.mjs / sidecar.mjs
 * 引用的文件必须在 checkBackend 强制清单里。
 *
 * 实机 1：0.23.1 安装包启动报
 * `Cannot find module '...resources\\recovery.mjs' imported from main.mjs`，
 * 开发态（main.mjs 与 recovery.mjs 同目录）正常，打包后缺文件。
 *
 * 实机 2：同一安装包在解压未完成时启动，先后卡在
 * `Cannot find module '...resources\\backend\\shared\\config\\home.mjs'` 与
 * `resources\\node\\node.exe ENOENT`——boot.mjs 预检（PR D）在打包态先确认
 * 关键文件齐，缺则弹「安装未完成」而非未捕获异常。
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

test('boot.mjs 启动预检：打包态缺关键文件 → 优雅提示而非未捕获异常', () => {
  const boot = read('../desktop/boot.mjs')
  // 预检面 = 壳模块 + sidecar 入口 + 后端 home 契约 + start.mjs + 独立 Node 运行时
  for (const needle of ['recovery.mjs', 'sidecar.mjs', 'home.mjs', 'start.mjs', 'node.exe']) {
    assert.match(boot, new RegExp(needle.replace('.', '\\.')), `boot.mjs 预检缺 ${needle}`)
  }
  assert.match(boot, /showErrorBox/)
  assert.match(boot, /安装未完成/)
  assert.match(boot, /isPackaged/, 'dev 态不得被预检拦截')
  const pkg = JSON.parse(read('../desktop/package.json')) as { main?: string }
  assert.equal(pkg.main, 'boot.mjs', '桌面壳入口必须是 boot.mjs(预检)')
})
