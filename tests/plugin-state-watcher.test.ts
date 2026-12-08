/**
 * 插件状态监听:目录里的事件不能直接当成"插件启停"。
 *
 * 2026-12-08 实测(Windows,给运行中的实例挂同款监听复现):data/ 下仓库快照成批落盘,
 * 30ms 内几百个变更事件 → 变更通知缓冲溢出 → 先是一个 filename=null 的事件,紧接着目录里
 * 每个条目都被补报成"变了"(含 plugins-state.json 本身,而文件一个字节都没动)。
 * 旧逻辑见到无名事件或状态文件名就重载 —— 插件宿主被整宿主热重载,在线 Agent 的宿主工具名
 * 随之轮换、正在调度的回合工具调用全部失效(真实模型闭环 25 分钟零下发的直接原因)。
 */
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, renameSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'

const { createStateChangeDetector, createStateWatchCallback } = await import('../server/services/workshop/plugins/host/toggle.mjs')

function home(t: TestContext): string {
  const dir = mkdtempSync(join(tmpdir(), 'aw-plugin-state-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

test('监听回调:溢出补报的那批事件,状态文件没变就不重载', () => {
  let changed = false
  let reloads = 0
  const cb = createStateWatchCallback(() => changed, () => {
    reloads++
  })

  cb('change', 'data') // data/ 下的写入洪峰:有名字,且不是状态文件
  cb('change', null) // 溢出:无名事件
  cb('change', 'plugins-state.json') // 溢出后把状态文件也补报成"变了"
  cb('change', 'runtime-settings.json')
  cb('change', 'prompts')
  assert.equal(reloads, 0)

  changed = true // 状态文件确实变了
  cb('change', 'plugins-state.json')
  assert.equal(reloads, 1)
  cb('rename', null) // 真实的 tmp+rename 原子写在 Windows 上可能丢名字
  assert.equal(reloads, 2)
  cb('change', 'data') // 别的文件的事件仍然不触发
  assert.equal(reloads, 2)
})

test('变更探测:无关写入不算;状态文件被重写(哪怕内容相同)算一次', (t) => {
  const dir = home(t)
  const statePath = join(dir, 'plugins-state.json')
  writeFileSync(statePath, JSON.stringify({ disabled: ['line-sentinel'] }))
  const host = { lastDisabledSnapshot: new Set(['line-sentinel']) }
  const detector = createStateChangeDetector(host, dir, statePath)
  detector.reset()
  assert.equal(detector.changed(), false)

  // data/ 下写入洪峰(tmp + rename 成批落盘)
  mkdirSync(join(dir, 'data'))
  for (let i = 0; i < 60; i++) {
    const file = join(dir, 'data', `r-${i}.json`)
    writeFileSync(`${file}.tmp`, '{}')
    renameSync(`${file}.tmp`, file)
  }
  assert.equal(detector.changed(), false)

  writeFileSync(statePath, JSON.stringify({ disabled: ['line-sentinel'] }))
  assert.equal(detector.changed(), true, '状态文件被重写:如实当作变了(重载一次无害)')
  assert.equal(detector.changed(), false, '同一次变化只报一次')
})

test('变更探测:手工编辑保留了时间戳,靠停用集合比对发现', (t) => {
  const dir = home(t)
  const statePath = join(dir, 'plugins-state.json')
  const stamp = new Date(Date.UTC(2026, 0, 2, 3, 4, 5)) // 整毫秒:utimes 与 stat 往返不丢精度
  const snapshot = { lastDisabledSnapshot: new Set(['line-sentinel']) }
  const detector = createStateChangeDetector(snapshot, dir, statePath)

  writeFileSync(statePath, JSON.stringify({ disabled: ['line-sentinel'] }))
  utimesSync(statePath, stamp, stamp)
  detector.reset()
  assert.equal(detector.changed(), false)

  writeFileSync(statePath, JSON.stringify({ disabled: [] }))
  utimesSync(statePath, stamp, stamp)
  assert.equal(statSync(statePath).mtimeMs, stamp.getTime(), '前提:时间戳确实被保留了')
  assert.equal(detector.changed(), true, 'mtime 没变,但停用集合与上次装载的不一致')
})

test('变更探测:上次装载的快照不可用时,无名事件只认 mtime', (t) => {
  const dir = home(t)
  const statePath = join(dir, 'plugins-state.json')
  writeFileSync(statePath, JSON.stringify({ disabled: [] }))
  const detector = createStateChangeDetector({}, dir, statePath)
  detector.reset()
  writeFileSync(join(dir, 'other.json'), '{}')
  assert.equal(detector.changed(), false)
})
