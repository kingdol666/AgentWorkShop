/**
 * Task 11：注册与平台面（registry 条目、工具面枚举、命令白名单、i18n）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  HARNESS_REGISTRY,
  createAgentImplByHarness,
  harnessContinuityMode,
  harnessMetas,
  harnessToolSurface,
  isKnownHarness,
  knownHarnesses,
  toolRefreshOf,
} from '../server/services/workshop/agents/registry'
import { assertSpawnConfigAllowed } from '../server/services/workshop/agents/harness-spawn-policy'

test('aw-pi 已注册且能力面如实', () => {
  assert.equal(isKnownHarness('aw-pi'), true)
  assert.equal(knownHarnesses().length >= 15, true)
  const def = HARNESS_REGISTRY['aw-pi']!
  assert.deepEqual(def.capabilities, { steer: true, supervise: true, hitl: false, terminal: false, contextStats: true, compact: true })
  assert.equal(def.continuityMode, 'persistent')
  assert.equal(def.probe?.inprocess, true)
  assert.equal(harnessContinuityMode('aw-pi'), 'persistent')
})

test('工具面：native + 原生热更；manual 集合不变', () => {
  assert.equal(harnessToolSurface('aw-pi'), 'native')
  assert.equal(toolRefreshOf('aw-pi'), 'native')
  const manual = harnessMetas().filter(m => m.toolSurface === 'manual').map(m => m.id).sort()
  assert.deepEqual(manual, ['dsh', 'hermes'])
})

test('进程内引擎不接受命令覆盖', () => {
  assert.throws(
    () => assertSpawnConfigAllowed('aw-pi', { command: 'C:/tmp/evil.exe' }, { id: 'admin', role: 'admin' } as never),
    (err: { code?: string }) => typeof err?.code === 'string',
  )
})

test('最小配置即可构造（契约测试同口径）', () => {
  const impl = createAgentImplByHarness({ id: 'a-1', channelId: 'ch-1', name: 'aw', harness: 'aw-pi', role: 'worker', config: {} } as never)
  assert.equal(typeof impl.run, 'function')
  assert.equal(typeof impl.steer, 'function')
  assert.equal(typeof impl.onTurnSettled, 'function')
  assert.equal(typeof impl.getContextStats, 'function')
})

test('中英文案都有 aw-pi 标签', () => {
  for (const file of ['i18n/locales/zh-CN.ts', 'i18n/locales/en.ts']) {
    const text = readFileSync(join(process.cwd(), file), 'utf8')
    assert.match(text, /hAwPi:/, `${file} 缺 hAwPi`)
  }
})
