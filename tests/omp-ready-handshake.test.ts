import assert from 'node:assert/strict'
import type { ChildProcessWithoutNullStreams } from 'node:child_process'
import { EventEmitter, getEventListeners } from 'node:events'
import { PassThrough } from 'node:stream'
import { test, type TestContext } from 'node:test'
import { OmpRpcClient } from '../server/services/workshop/agents/adapters/omp-rpc-client'

class SimulatedClient extends OmpRpcClient {
  readonly process = Object.assign(new EventEmitter(), {
    stdin: new PassThrough(),
    stdout: new PassThrough(),
    stderr: new PassThrough(),
    pid: 42,
    kill: () => { this.kills++ },
  })

  starts = 0
  kills = 0

  override spawnChild() {
    this.starts++
    return this.process as unknown as ChildProcessWithoutNullStreams
  }

  get listeners() {
    return this.eventListeners.size
  }

  respond() {
    this.process.stdout.write('{"type":"ready"}\n')
  }
}

function fixture(t: TestContext) {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  return new SimulatedClient()
}

test('OMP 慢启动在 30 秒内就绪，并发与后续 start 共用同一进程', async (t) => {
  const client = fixture(t)
  const controller = new AbortController()
  const started = Promise.all([client.start(controller.signal), client.start()])
  t.mock.timers.tick(29_999)
  client.respond()
  await started
  assert.equal(getEventListeners(controller.signal, 'abort').length, 0)
  controller.abort()
  await client.start()
  t.mock.timers.tick(30_000)
  assert.equal(client.starts, 1)
  assert.equal(client.kills, 0)
  assert.equal(client.listeners, 0)
  assert.equal(client.alive, true)
  client.process.emit('exit', 0)
  assert.equal(client.alive, false)
  await assert.rejects(client.start())
  assert.equal(client.starts, 1)
})

test('OMP 超时只回收本次进程，迟到的 ready 和工具帧不能复活已失败的客户端', async (t) => {
  const client = fixture(t)
  const frames: string[] = []
  client.onRawFrame(frame => frames.push(String(frame.type)))
  const result = assert.rejects(client.start(), /ready 超时\(30s\)/)
  t.mock.timers.tick(30_000)
  await result
  client.respond()
  client.process.stdout.write('{"type":"host_tool_call"}\n')
  client.process.emit('exit', 1)
  assert.deepEqual(frames, [])
  assert.equal(client.kills, 1)
  assert.equal(client.listeners, 0)
  assert.equal(client.alive, false)
  await assert.rejects(client.start())
  assert.equal(client.starts, 1)
})

test('OMP 握手前退出保留诊断，不对已退出进程重复发终止信号', async (t) => {
  const client = fixture(t)
  const result = assert.rejects(client.start(), /ready 前退出.*\nstderr: early/)
  client.process.stderr.write('early')
  client.process.emit('exit', 2)
  await result
  t.mock.timers.tick(30_000)
  assert.equal(client.kills, 0)
  assert.equal(client.listeners, 0)
  assert.equal(client.alive, false)
})

test('OMP 握手错误和 dispose 均立即结束等待，不遗留超时处理', async (t) => {
  const client = fixture(t)
  const result = assert.rejects(client.start(), /spawn failed/)
  client.process.emit('error', new Error('spawn failed'))
  await result
  assert.equal(client.kills, 1)
  assert.equal(client.listeners, 0)

  const other = new SimulatedClient()
  const pending = assert.rejects(other.start(), /dispose/)
  await other.dispose()
  await pending
  t.mock.timers.tick(30_000)
  assert.equal(client.kills, 1)
  assert.equal(other.kills, 1)
  await assert.rejects(other.start(), /dispose/)
  assert.equal(other.starts, 1)
})

test('OMP 已取消回合不会启动子进程', async (t) => {
  const client = fixture(t)
  const start = client.start(AbortSignal.abort(new Error('already aborted')))
  client.respond()
  await assert.rejects(start, /already aborted/)
  assert.equal(client.starts, 0)
})

test('OMP 在握手中止时立即终止本次进程并移除监听器', async (t) => {
  const client = fixture(t)
  const controller = new AbortController()
  const result = assert.rejects(client.start(controller.signal), /turn cancelled/)
  controller.abort(new Error('turn cancelled'))
  client.respond()
  await result
  assert.equal(getEventListeners(controller.signal, 'abort').length, 0)
  assert.equal(client.process.listenerCount('exit'), 0)
  assert.equal(client.process.stdout.listenerCount('data'), 0)
  assert.equal(client.kills, 1)
  assert.equal(client.listeners, 0)
  assert.equal(client.alive, false)
})

test('OMP 缺少 pid 和 stdio 时保留下一轮上报的原始 EMFILE', async (t) => {
  const client = fixture(t)
  const error = Object.assign(new Error('spawn omp EMFILE'), { code: 'EMFILE' })
  const child = new EventEmitter()
  t.mock.method(client, 'spawnChild', () => child as unknown as ChildProcessWithoutNullStreams)
  const pending = client.start()
  process.nextTick(() => child.emit('error', error))
  await assert.rejects(pending, reason => reason === error)
  t.mock.timers.tick(30_000)
  assert.equal(client.alive, false)
  assert.equal(client.listeners, 0)
  assert.equal(child.listenerCount('exit'), 0)
})
