/**
 * 数控节点的按需读(readNow)遇上在飞的读:先等它结束再读,而不是立刻 409。
 *
 * 2026-12-08 集成流水线实测:优化任务两轮下发后的设定值回读撞上周期读,REST 读回 409,
 * 基准脚本拿不到回读值,"目标达成"被误判失败。真实设备一次读上百毫秒,撞上的比例只会更高;
 * Agent 回读、写后补验、经验采集器都走这条路。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { DcwNode } from '../server/services/workshop/dcw/dcw-node'
import { DcwNodeRuntime, type DcwRuntimeHost } from '../server/services/workshop/dcw/dcw-runtime'

type Read = { ok: boolean, value: number | null, raw: number | null, message: string, at: string }
const read = (value: number): Read => ({ ok: true, value, raw: value, message: 'read', at: new Date().toISOString() })
const sleep = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms))

function node() {
  return new DcwNode({ id: 'dw-read-wait', templateRef: 'temp-read-wait', name: '加热区1SP', driver: 'mock', decimals: 1, min: 0, max: 300 })
}

/** 假网关:按调用方打的标记返回;记录调用序列与同时在飞的最大读数 */
function harness(readImpl: (tag: string) => Promise<Read>) {
  let inFlight = 0
  const h = {
    tag: '',
    calls: [] as string[],
    maxInFlight: 0,
  }
  const host: DcwRuntimeHost = {
    running: () => true,
    defaults: () => ({ holdIntervalMs: 0, readIntervalMs: 1000 }),
    lineActive: () => false,
    executeWrite: async () => {
      throw new Error('本用例不写')
    },
    executeRead: async () => {
      inFlight++
      h.maxInFlight = Math.max(h.maxInFlight, inFlight)
      h.calls.push(h.tag)
      try {
        return await readImpl(h.tag)
      }
      finally {
        inFlight--
      }
    },
  }
  return { h, host }
}

test('周期读在飞时按需读:等它读完后读自己的新值,不 409,同节点读始终串行', async () => {
  let finishTick: (r: Read) => void = () => {}
  const { h, host } = harness(tag => (tag === 'tick'
    ? new Promise<Read>((resolve) => {
        finishTick = resolve
      })
    : Promise.resolve(read(204.7))))
  const rt = new DcwNodeRuntime(node(), host)

  h.tag = 'tick'
  rt.tick(5000) // 读间隔 1000ms,此刻到点 → 周期读开跑,卡住不回
  await Promise.resolve() // 让周期读真正进入 executeRead
  assert.deepEqual(h.calls, ['tick'])

  h.tag = 'now'
  const pending = rt.readNow()
  let settled = false
  pending.then(() => {
    settled = true
  }, () => {
    settled = true
  })
  await sleep(30)
  assert.equal(settled, false, '周期读还没回来:按需读在等,没有立刻 409')

  finishTick(read(203.1))
  const out = await pending
  assert.equal(out.value, 204.7, '读到的是按需读自己的新值,不是周期读那次的旧结果')
  assert.deepEqual(h.calls, ['tick', 'now'])
  assert.equal(h.maxInFlight, 1, '同节点读串行')
})

test('等过上限仍在飞:如实 409(设备读卡死时不无限等)', async () => {
  let finishTick: (r: Read) => void = () => {}
  const { h, host } = harness(tag => (tag === 'tick'
    ? new Promise<Read>((resolve) => {
        finishTick = resolve
      })
    : Promise.resolve(read(1))))
  const rt = new DcwNodeRuntime(node(), host)
  h.tag = 'tick'
  rt.tick(5000)
  await Promise.resolve()
  h.tag = 'now'

  await assert.rejects(rt.readNow(40), (err: unknown) => {
    assert.ok(err instanceof Error)
    return (err as { status?: number }).status === 409 && /读取进行中/.test(err.message)
  })
  assert.deepEqual(h.calls, ['tick'], '按需读没有挤进去')

  // 在飞的那次结束后闸门放开:下一次按需读正常
  finishTick(read(2))
  await sleep(0)
  assert.equal((await rt.readNow(40)).value, 1)
})

test('两个按需读同时到:排队串行,都读到值', async () => {
  let finishFirst: (r: Read) => void = () => {}
  let count = 0
  const { h, host } = harness(() => {
    count++
    return count === 1
      ? new Promise<Read>((resolve) => {
          finishFirst = resolve
        })
      : Promise.resolve(read(7))
  })
  const rt = new DcwNodeRuntime(node(), host)
  h.tag = 'now'
  const first = rt.readNow()
  await Promise.resolve()
  const second = rt.readNow()
  let secondSettled = false
  second.then(() => {
    secondSettled = true
  }, () => {
    secondSettled = true
  })
  await sleep(30)
  assert.equal(secondSettled, false, '第二个读在排队,没有被 409 打回')

  finishFirst(read(6))
  assert.equal((await first).value, 6)
  assert.equal((await second).value, 7)
  assert.equal(h.maxInFlight, 1, '同节点读串行')
})

test('按需读在飞时周期读照旧跳过本拍(闸门语义不变)', async () => {
  let finishNow: (r: Read) => void = () => {}
  const { h, host } = harness(tag => (tag === 'now'
    ? new Promise<Read>((resolve) => {
        finishNow = resolve
      })
    : Promise.resolve(read(3))))
  const rt = new DcwNodeRuntime(node(), host)

  h.tag = 'now'
  const pending = rt.readNow()
  await Promise.resolve()
  h.tag = 'tick'
  rt.tick(5000)
  await sleep(20)
  assert.deepEqual(h.calls, ['now'], '按需读在飞:周期读跳过本拍')

  finishNow(read(4))
  assert.equal((await pending).value, 4)
  rt.tick(6000)
  await sleep(0)
  assert.deepEqual(h.calls, ['now', 'tick'], '按需读结束后周期读恢复')
})
