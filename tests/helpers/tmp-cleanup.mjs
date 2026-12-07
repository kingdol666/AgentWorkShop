/**
 * 单元测试临时目录清理(经 `--import` 装进每个测试进程,见 package.json 的 test:unit / test:unit-mjs)。
 *
 * 测试用 `mkdtempSync(join(tmpdir(), 'aw-…-'))` 建隔离 home,除少数自行 rmSync 的以外都不删:
 * 每跑一遍全量单测就在系统临时目录里留下约 246 个目录(2026-12-08 实测,本机当时积压 3,844 个)。
 * 这里统一兜底:记下本进程经 mkdtemp 建在系统临时目录下的目录,进程以退出码 0 结束时整棵删除;
 * 失败时保留现场便于排障。设 `AW_TEST_KEEP_TMP=1` 可关闭。
 *
 * 退出时没法在进程内删完:多数 home 里的 sqlite 句柄此时还开着(Windows 上删除直接 EPERM),
 * 句柄要等进程真正结束才释放。所以目录清单先落盘,再交给一个脱离的子进程靠重试等句柄释放后删除;
 * 子进程不拖住测试进程退出。只管系统临时目录的直接子目录,测试自己指定位置的数据目录不归这里管。
 */
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import { syncBuiltinESMExports } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const TMP = resolve(tmpdir())
const created = new Set()

function track(dir) {
  if (typeof dir === 'string' && dirname(resolve(dir)) === TMP) created.add(dir)
  return dir
}

const originalSync = fs.mkdtempSync
fs.mkdtempSync = function (prefix, options) {
  return track(originalSync.call(fs, prefix, options))
}
const originalAsync = fs.promises.mkdtemp
fs.promises.mkdtemp = function (prefix, options) {
  return originalAsync.call(fs.promises, prefix, options).then(track)
}
// 测试文件用的是 `import { mkdtempSync } from 'node:fs'` 具名导入:同步一次让 ESM 侧看到替换后的函数
syncBuiltinESMExports()

process.on('exit', (code) => {
  if (created.size === 0 || process.env.AW_TEST_KEEP_TMP === '1') return
  if (code !== 0) {
    process.stderr.write(`[tmp-cleanup] 测试进程非零退出,保留 ${created.size} 个临时目录以便排障\n`)
    return
  }
  const listFile = join(TMP, `aw-test-cleanup-${process.pid}.json`)
  try {
    fs.writeFileSync(listFile, JSON.stringify([...created]))
  }
  catch {
    return
  }
  const child = spawn(process.execPath, [fileURLToPath(new URL('./tmp-cleanup-worker.mjs', import.meta.url)), listFile], {
    stdio: 'ignore',
    detached: true,
    windowsHide: true,
  })
  child.unref()
})
