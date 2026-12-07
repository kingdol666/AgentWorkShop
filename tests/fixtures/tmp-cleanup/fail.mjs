// tmp-cleanup 钩子的夹具:建一个临时目录后让测试失败(进程退出码 1),用来验证失败时保留现场。
import test from 'node:test'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

test('夹具:留下临时目录', () => {
  const dir = mkdtempSync(join(tmpdir(), 'aw-cleanup-fixture-fail-'))
  writeFileSync(process.env.AW_CLEANUP_FIXTURE_MARKER, `${dir}\n`)
})

test('夹具:故意失败', () => {
  throw new Error('fixture failure')
})
