/**
 * 配置根路径规范化(Windows 8.3 短名 → 长路径)+ fs.watch 短路径崩溃回归。
 *
 * 背景(2026-12-08 发布冒烟实测):Node 24 内置 libuv 1.52.1 起不再把被监听目录转成长路径,
 * 但事件路径仍对变化文件做 GetLongPathNameW 并断言以其为前缀 —— 被监听目录含 8.3 短名分量
 * (如 C:\Users\ADMINI~1\...\Temp\aw-ci-boot-xxxx)时,首个新建子目录/修改事件直接 abort 进程
 * (Assertion failed: !_wcsnicmp(filename, dir, dirlen), src\win\fs-event.c:72)。
 * os.tmpdir() 在部分 Windows 上就是短路径形式,隔离实例全部中招。
 */
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { awHome, canonicalHomeEnv, canonicalPath, dataDirFor, desktopHome } from '../shared/config/home.mjs'

const win32 = process.platform === 'win32'
const tmpLong = realpathSync.native(tmpdir())
const HOME_MJS = fileURLToPath(new URL('../shared/config/home.mjs', import.meta.url))

/** 取 tmpdir 的 8.3 短路径形式(FileSystemObject.ShortPath);本机未生成短名时返回 null */
function shortForm(dir: string): string | null {
  if (!win32) return null
  // 不用 cmd 的 %~s:经 Node spawn 传参时引号会被原样带进展开结果
  const ps = `(New-Object -ComObject Scripting.FileSystemObject).GetFolder('${dir.replace(/'/g, '\'\'')}').ShortPath`
  const r = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps], { encoding: 'utf8', windowsHide: true })
  if (r.status !== 0) return null
  const short = r.stdout.trim()
  return short && short.toLowerCase() !== dir.toLowerCase() && /~\d/i.test(short) ? short : null
}
const shortTmp = shortForm(tmpLong)
const noShortName = shortTmp ? false : '本机 tmpdir 无 8.3 短名(或非 Windows),无可复现的短路径形态'

function rm(path: string) {
  rmSync(path, { recursive: true, force: true, maxRetries: 5 })
}

test('canonicalPath:已存在的短路径目录展开为长路径', { skip: noShortName }, () => {
  assert.equal(canonicalPath(shortTmp!).toLowerCase(), tmpLong.toLowerCase())
})

test('canonicalPath:尚不存在的目录按最近存在的祖先规范化(全新 home 首次启动形态)', { skip: noShortName }, () => {
  const name = `aw-canonical-not-created-${process.pid}`
  const expected = join(tmpLong, name).toLowerCase()
  assert.equal(canonicalPath(join(shortTmp!, name)).toLowerCase(), expected)
  // 同一输入重复解析结果稳定
  assert.equal(canonicalPath(join(shortTmp!, name)).toLowerCase(), expected)
})

test('canonicalPath:长路径幂等,不改变已是长路径的输入', () => {
  const dir = mkdtempSync(join(tmpdir(), 'aw-canonical-'))
  try {
    const long = realpathSync.native(dir)
    assert.equal(canonicalPath(long), long)
    // 不存在的任意路径:解析不出祖先信息时原样返回(绝不因规范化失败抛错)
    assert.equal(canonicalPath(join(long, 'no-such-dir', 'deeper')), join(long, 'no-such-dir', 'deeper'))
  }
  finally {
    rm(dir)
  }
})

test('awHome / desktopHome / dataDirFor:短路径 AW_HOME 一律解析为长路径', { skip: noShortName }, () => {
  const home = join(shortTmp!, `aw-canonical-home-${process.pid}`)
  mkdirSync(home)
  try {
    const expected = realpathSync.native(home)
    assert.equal(awHome({ AW_HOME: home }), expected)
    assert.equal(desktopHome({ AW_HOME: home }), expected)
    assert.equal(dataDirFor(tmpLong, { AW_DATA_DIR: home }), expected)
  }
  finally {
    rm(home)
  }
})

test('canonicalHomeEnv:就地规范化 AW_HOME / AW_DESKTOP_HOME / AW_DATA_DIR,未设置的键不新增', { skip: noShortName }, () => {
  const base = `aw-canonical-env-${process.pid}`
  mkdirSync(join(shortTmp!, base))
  try {
    const env = { AW_HOME: join(shortTmp!, base), AW_DESKTOP_HOME: join(shortTmp!, base), AW_DATA_DIR: join(shortTmp!, base) } as NodeJS.ProcessEnv
    const out = canonicalHomeEnv(env)
    assert.equal(out, env)
    const expected = join(tmpLong, base).toLowerCase()
    assert.equal(env.AW_HOME!.toLowerCase(), expected)
    assert.equal(env.AW_DESKTOP_HOME!.toLowerCase(), expected)
    assert.equal(env.AW_DATA_DIR!.toLowerCase(), expected)
    const bare = {} as NodeJS.ProcessEnv
    canonicalHomeEnv(bare)
    assert.deepEqual(Object.keys(bare), [])
  }
  finally {
    rm(join(shortTmp!, base))
  }
})

test('fs.watch 短路径目录:规范化后新建子目录不再 abort 进程(回归)', { skip: noShortName }, (t) => {
  // 真正的崩溃回归必须用子进程:断言失败时 abort 会直接杀掉进程,不能在本测试进程内复现
  const homeMjs = JSON.stringify(HOME_MJS)
  const script = `
const { watch, mkdirSync } = require('node:fs')
const { join } = require('node:path')
const [raw, canonicalFlag] = process.argv.slice(1) // node -e 的 argv 不含脚本路径,参数从下标 1 起
const dir = canonicalFlag ? require(${homeMjs}).canonicalPath(raw) : raw
const w = watch(dir, () => {})
setTimeout(() => mkdirSync(join(dir, 'prompts')), 200)
setTimeout(() => { w.close(); process.exit(0) }, 1500)
`
  const run = (canonical: boolean) => {
    const dir = join(shortTmp!, `aw-canonical-watch-${process.pid}-${Number(canonical)}`)
    mkdirSync(dir)
    try {
      return { dir, r: spawnSync(process.execPath, ['-e', script, dir, canonical ? '1' : ''], { encoding: 'utf8', timeout: 20_000 }) }
    }
    finally {
      rm(dir)
    }
  }
  const fixed = run(true)
  assert.equal(fixed.r.status, 0, `规范化后的 watch 子进程应正常退出 status=${fixed.r.status} stderr=${fixed.r.stderr}`)
  // 诊断信息(不作断言:旧 Node/libuv 会先转长路径,原始短路径本就不崩)
  const raw = run(false)
  t.diagnostic(`原始短路径 watch 子进程退出码=${raw.r.status}(3221226505=libuv 断言 abort;0=本 Node 无此缺陷)`)
})
