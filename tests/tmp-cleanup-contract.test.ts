/**
 * 单测临时目录清理钩子的契约:package.json 的 test:unit / test:unit-mjs 必须经 `--import` 装入
 * tests/helpers/tmp-cleanup.mjs,且钩子行为符合约定 —— 成功退出后临时目录被删(含没关的 sqlite 句柄),
 * 失败时保留现场。
 *
 * 背景:244 个用 mkdtempSync 的测试文件里 243 个不删临时 home,每跑一遍全量单测泄漏约 246 个目录;
 * 2026-12-08 发布验收时本机 %TEMP% 积压到 3,844 个。钩子不在 CI 脚本里就等于没装,所以锁死接线。
 */
import type { TestContext } from 'node:test'
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'

const ROOT = fileURLToPath(new URL('..', import.meta.url))
const HOOK = join(ROOT, 'tests', 'helpers', 'tmp-cleanup.mjs')
const WORKER = join(ROOT, 'tests', 'helpers', 'tmp-cleanup-worker.mjs')
const FIXTURES = join(ROOT, 'tests', 'fixtures', 'tmp-cleanup')
const HOOK_REL = './tests/helpers/tmp-cleanup.mjs'

/**
 * 拉起一个夹具测试文件(带钩子),回传退出码与夹具回传的临时目录清单。
 * 子进程不能继承本进程的 NODE_TEST_CONTEXT:否则子进程里的 `--test` 会认为自己被递归调用而跳过执行。
 */
function fixtureEnv(marker: string, extra: NodeJS.ProcessEnv = {}) {
  const env = { ...process.env, AW_CLEANUP_FIXTURE_MARKER: marker, ...extra }
  delete env.AW_TEST_KEEP_TMP
  if (extra.AW_TEST_KEEP_TMP) env.AW_TEST_KEEP_TMP = extra.AW_TEST_KEEP_TMP
  delete env.NODE_TEST_CONTEXT
  return env
}

function runFixture(t: TestContext, name: string) {
  const work = mkdtempSync(join(tmpdir(), 'aw-cleanup-contract-'))
  t.after(() => rmSync(work, { recursive: true, force: true }))
  const marker = join(work, 'marker.txt')
  writeFileSync(marker, '')
  const res = spawnSync(process.execPath, ['--import', HOOK_REL, '--test', '--test-force-exit', join(FIXTURES, name)], {
    cwd: ROOT,
    env: fixtureEnv(marker),
    encoding: 'utf8',
  })
  const dirs = readFileSync(marker, 'utf8').split(/\r?\n/).map(s => s.trim()).filter(Boolean)
  return { status: res.status, stderr: res.stderr, dirs }
}

describe('单测临时目录清理钩子', () => {
  it('test:unit 与 test:unit-mjs 都经 --import 装入钩子', () => {
    const scripts = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')).scripts as Record<string, string>
    for (const name of ['test:unit', 'test:unit-mjs']) {
      assert.ok(scripts[name]?.includes(`--import ${HOOK_REL}`), `${name} 应包含 --import ${HOOK_REL}`)
    }
    assert.ok(existsSync(HOOK) && existsSync(WORKER))
  })

  it('进程成功退出后删除临时目录(含没关的 sqlite 句柄)', async (t) => {
    const { status, stderr, dirs } = runFixture(t, 'pass.mjs')
    assert.equal(status, 0, stderr)
    assert.equal(dirs.length, 2, '夹具应回传两个临时目录')
    // 清理子进程是脱离的:测试进程退出后才开始删,等它一下
    const deadline = Date.now() + 20_000
    while (dirs.some(dir => existsSync(dir)) && Date.now() < deadline) await delay(200)
    assert.deepEqual(dirs.filter(dir => existsSync(dir)), [], '成功退出后临时目录应被删除')
  })

  it('进程失败时保留临时目录以便排障', async (t) => {
    const { status, dirs } = runFixture(t, 'fail.mjs')
    assert.equal(status, 1, '夹具应以退出码 1 结束')
    assert.equal(dirs.length, 1, '夹具应回传一个临时目录')
    // 子进程退出时写到 stderr 的提示不保证能经测试运行器带回,这里只断言目录仍在
    await delay(1500)
    for (const dir of dirs) {
      assert.ok(existsSync(dir), `失败时临时目录应保留: ${dir}`)
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('AW_TEST_KEEP_TMP=1 关闭清理', async (t) => {
    const work = mkdtempSync(join(tmpdir(), 'aw-cleanup-contract-'))
    t.after(() => rmSync(work, { recursive: true, force: true }))
    const marker = join(work, 'marker.txt')
    writeFileSync(marker, '')
    const res = spawnSync(process.execPath, ['--import', HOOK_REL, '--test', '--test-force-exit', join(FIXTURES, 'pass.mjs')], {
      cwd: ROOT,
      env: fixtureEnv(marker, { AW_TEST_KEEP_TMP: '1' }),
      encoding: 'utf8',
    })
    assert.equal(res.status, 0, res.stderr)
    const dirs = readFileSync(marker, 'utf8').split(/\r?\n/).map(s => s.trim()).filter(Boolean)
    assert.equal(dirs.length, 2)
    await delay(1500)
    for (const dir of dirs) {
      assert.ok(existsSync(dir), `关闭清理时临时目录应保留: ${dir}`)
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
