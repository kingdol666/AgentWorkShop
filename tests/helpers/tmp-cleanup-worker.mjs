/**
 * tmp-cleanup.mjs 的清理子进程:按清单删除测试临时目录。
 *
 * 单独一个进程是因为句柄要等测试进程退出才释放;rmSync 的重试覆盖测试进程收尾期间的短暂占用。
 * 重试总量约 11 秒:仍被别的进程占用的目录就留着,不在退出路径上再补救。
 * 用法:node tmp-cleanup-worker.mjs <清单 json>
 */
import fs from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, resolve } from 'node:path'

const TMP = resolve(tmpdir())
const [listFile] = process.argv.slice(2)
let dirs = []
try {
  dirs = JSON.parse(fs.readFileSync(listFile, 'utf8'))
}
catch {
  process.exit(0)
}
for (const dir of dirs) {
  // 清单只能指向系统临时目录的直接子目录
  if (typeof dir !== 'string' || dirname(resolve(dir)) !== TMP) continue
  try {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })
  }
  catch {
    // 仍被占用:留着
  }
}
try {
  fs.unlinkSync(listFile)
}
catch {
  // 清单文件已不在
}
