/**
 * PR3: 桌面 sidecar 端口稳定 + 渲染恢复策略。
 * 复现（2026-11-29）：每次 startSidecar 用 listen(0) 随机端口，日志出现
 * 59307/61631/55120 三个 origin；重启后渲染层停 chrome-error。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { persistDesktopPort, readPersistedDesktopPort, resolveStablePort } from '../desktop/sidecar.mjs'
import { recoveryDelayMs, shouldRebuildAfterFailures, shouldRecoverLoad } from '../desktop/recovery.mjs'
import { shouldRestartAfterHealthFailures } from '../scripts/health-policy.mjs'

test('sidecar 端口持久化后复用（同 home 第二次启动同端口）', async () => {
  const home = mkdtempSync(join(tmpdir(), 'aw-desktop-port-'))
  const first = await resolveStablePort(home, {})
  assert.ok(first > 0 && first <= 65535)
  assert.equal(persistDesktopPort(home, first), true)
  assert.equal(readPersistedDesktopPort(home), first)
  const second = await resolveStablePort(home, {})
  assert.equal(second, first)
})

test('持久化端口被占用时顺延，不回退到旧端口', async () => {
  const home = mkdtempSync(join(tmpdir(), 'aw-desktop-port-busy-'))
  const blocker = createServer()
  await new Promise((res, rej) => {
    blocker.once('error', rej)
    blocker.listen(0, '127.0.0.1', res)
  })
  const occupied = blocker.address().port
  try {
    persistDesktopPort(home, occupied)
    const picked = await resolveStablePort(home, {})
    assert.notEqual(picked, occupied)
  }
  finally {
    await new Promise(res => blocker.close(() => res(undefined)))
  }
})

test('AW_DESKTOP_PORT 优先于持久化端口', async () => {
  const home = mkdtempSync(join(tmpdir(), 'aw-desktop-port-env-'))
  // 显式端口由系统分配，持久化值与其错开顺延扫描范围。
  const override = await resolveStablePort(home, {})
  const persisted = override > 4000 ? 3000 : 5000
  assert.equal(persistDesktopPort(home, persisted), true)
  const picked = await resolveStablePort(home, { AW_DESKTOP_PORT: String(override) })
  assert.equal(picked, override)
})

test('did-fail-load 策略：只接管主 frame、非 -3、本 origin', () => {
  const origin = 'http://127.0.0.1:4321'
  assert.equal(shouldRecoverLoad({ errorCode: -105, isMainFrame: true, validatedURL: `${origin}/x`, origin }), true)
  assert.equal(shouldRecoverLoad({ errorCode: -3, isMainFrame: true, validatedURL: `${origin}/x`, origin }), false)
  assert.equal(shouldRecoverLoad({ errorCode: -105, isMainFrame: false, validatedURL: `${origin}/x`, origin }), false)
  assert.equal(shouldRecoverLoad({ errorCode: -105, isMainFrame: true, validatedURL: 'http://127.0.0.1:9999/x', origin }), false)
  assert.equal(shouldRecoverLoad({ errorCode: -105, isMainFrame: true, validatedURL: 'not a url', origin }), false)
})

test('恢复退避与重建阈值', () => {
  assert.equal(recoveryDelayMs(0), 1_000)
  assert.equal(recoveryDelayMs(1), 2_000)
  assert.equal(recoveryDelayMs(99), 30_000)
  assert.equal(recoveryDelayMs(-1), 1_000)
  assert.equal(shouldRebuildAfterFailures(2), false)
  assert.equal(shouldRebuildAfterFailures(3), true)
})

test('健康探针：3 次失败进入 degraded，从进入 degraded 起算 60s 后仍失败才重启', () => {
  const t0 = 1_700_000_000_000
  assert.equal(shouldRestartAfterHealthFailures({ failStreak: 2, degradedAt: t0, now: t0 + 120_000 }), false)
  assert.equal(shouldRestartAfterHealthFailures({ failStreak: 3, degradedAt: 0, now: t0 + 120_000 }), false)
  assert.equal(shouldRestartAfterHealthFailures({ failStreak: 3, degradedAt: t0, now: t0 + 59_999 }), false)
  assert.equal(shouldRestartAfterHealthFailures({ failStreak: 4, degradedAt: t0, now: t0 + 60_000 }), true)
  assert.equal(shouldRestartAfterHealthFailures({ failStreak: 0, degradedAt: 0, now: t0 }), false)
})

test('健康探针：有在跑任务/待审批时，重启宽限延长到 10 分钟', () => {
  const t0 = 1_700_000_000_000
  assert.equal(shouldRestartAfterHealthFailures({ failStreak: 4, degradedAt: t0, now: t0 + 60_000, busyWork: true }), false)
  assert.equal(shouldRestartAfterHealthFailures({ failStreak: 4, degradedAt: t0, now: t0 + 10 * 60_000 - 1, busyWork: true }), false)
  assert.equal(shouldRestartAfterHealthFailures({ failStreak: 4, degradedAt: t0, now: t0 + 10 * 60_000, busyWork: true }), true)
  // 无敌对证据时仍按 60s，不能被 busyWork=false 意外延长
  assert.equal(shouldRestartAfterHealthFailures({ failStreak: 4, degradedAt: t0, now: t0 + 60_000, busyWork: false }), true)
})

test('桌面接线：sidecar 用稳定端口，main 注册失败/崩溃/无响应恢复', () => {
  const sidecar = readFileSync(new URL('../desktop/sidecar.mjs', import.meta.url), 'utf8')
  assert.match(sidecar, /resolveStablePort/)
  assert.match(sidecar, /persistDesktopPort\(home, msg\.port\)/)
  const main = readFileSync(new URL('../desktop/main.mjs', import.meta.url), 'utf8')
  for (const ev of ['did-fail-load', 'render-process-gone', 'unresponsive']) {
    assert.match(main, new RegExp(ev), `main.mjs 未注册 ${ev}`)
  }
  assert.match(main, /rebuildContentView/)
  assert.match(main, /scheduleContentLoad/)
})
