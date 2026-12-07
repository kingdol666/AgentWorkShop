// tmp-cleanup 钩子的夹具:建两个临时目录(同步 + 异步),其中一个留着没关的 sqlite 句柄。
// 由 tests/tmp-cleanup-contract.test.ts 用 `node --import <钩子> --test` 拉起;路径经 AW_CLEANUP_FIXTURE_MARKER 回传。
import test from 'node:test'
import { mkdtemp } from 'node:fs/promises'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'

test('夹具:留下带未关闭 sqlite 句柄的临时目录', async () => {
  const sync = mkdtempSync(join(tmpdir(), 'aw-cleanup-fixture-sync-'))
  const async = await mkdtemp(join(tmpdir(), 'aw-cleanup-fixture-async-'))
  const db = new DatabaseSync(join(sync, 'workshop.sqlite'))
  db.exec('create table t(x)')
  writeFileSync(join(async, 'note.txt'), 'x')
  writeFileSync(process.env.AW_CLEANUP_FIXTURE_MARKER, `${sync}\n${async}\n`)
})
