/**
 * 打包回归：desktop/recovery.mjs 必须同时进 electron-builder 的 shell 清单与
 * npm tarball 的 files 清单。
 *
 * 实机：0.23.1 安装包启动报
 * `Cannot find module '...resources\\recovery.mjs' imported from main.mjs`，
 * 开发态（main.mjs 与 recovery.mjs 同目录）正常，打包后缺文件。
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
