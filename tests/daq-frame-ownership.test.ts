import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import type { DaqFrameRow } from '../server/services/workshop/daq/storage/tsdb-port'

process.env.AGENTWORKSHOP_TEST = '1'
process.env.AW_MODE = 'home'
process.env.AW_HOME = mkdtempSync(join(tmpdir(), 'aw-frame-ownership-'))
delete process.env.DAQ_TSDB_URL
const { DaqNode } = await import('../server/services/workshop/daq/daq-node')
const { DaqControllerFrames } = await import('../server/services/workshop/daq/daq-controller/frames')
const { getObjectStore } = await import('../server/services/workshop/daq/objectstore')
const { getTsdb } = await import('../server/services/workshop/daq/storage')
const { getDcwNodeRepo } = await import('../server/services/workshop/dcw/dcw-node.repo')

class Gateway extends DaqControllerFrames {
  lineId = 'b'
  constructor() {
    super()
    Object.assign(this, { repo: { byId: (id: string) => id === 'mes' ? null : { lineId: this.lineId } } })
  }

  protected override ensureLoop() {}
  async capture(id: string, ts: number, bytes: string) {
    const node = new DaqNode({ id, templateRef: 'daq-temp-tc', lineId: this.lineId })
    const sample = await this.processFrameSample(node, { kind: 'image', blob: Buffer.from(bytes), mime: 'image/png', width: 1, height: 1 }, ts)
    assert.ok(sample?.frame.kind === 'image' && sample.frame.objectKey)
    return frame(id, ts, this.lineId, sample.frame.objectKey)
  }

  buffer(row: DaqFrameRow) { this.pushFrame(row) }
}

function frame(nodeId: string, tsMs: number, lineId: string | null, key = 'image.png'): DaqFrameRow {
  return { nodeId, tsMs, lineId, kind: 'image', points: 0, metrics: {}, meta: { objectKey: key, mime: 'image/png' } }
}

test('帧历史先按产线筛选，再合并排序去重、限制条数，重复帧以落盘值为准', async () => {
  const g = new Gateway()
  await getTsdb().writeFrames([frame('cam', 30, 'b'), frame('cam', 40, 'b'), frame('cam', 60, 'a'), frame('cam', 70, 'a')])
  g.buffer(frame('cam', 40, 'b', 'duplicate'))
  g.buffer(frame('cam', 50, 'b'))
  g.buffer(frame('cam', 50, 'b'))
  g.buffer(frame('cam', 80, 'a'))
  const rows = await g.frames('cam', { limit: 2 })
  assert.deepEqual(rows.map(r => r.at), [50, 40])
  assert.equal(rows[1]?.meta.objectKey, 'image.png')
  assert.deepEqual((await g.frames('cam', {})).map(r => r.at), [50, 40, 30])
  assert.deepEqual(await g.frames('cam', { kind: 'vector' }), [])
  assert.equal((await getTsdb().queryFrames('cam', {})).length, 4)
})

test('未绑线仅返回 NULL / 空串，不得读取历史产线帧', async () => {
  const g = new Gateway()
  g.lineId = ''
  await getTsdb().writeFrames([frame('free', 10, null), frame('free', 15, ''), frame('free', 20, 'a')])
  g.buffer(frame('free', 30, null))
  g.buffer(frame('free', 40, 'a'))
  assert.deepEqual((await g.frames('free', {})).map(r => r.at), [30, 15, 10])
})

test('SQLite 缓冲图像首次读取成功时，该帧元数据必须已提交', async () => {
  const g = new Gateway()
  const db = getTsdb()
  assert.equal(db.backend, 'sqlite-emulated')
  const row = { ...frame('live-cam', 55, g.lineId, 'live.png'), runId: 'live-run' }
  const query = () => db.queryFrames(row.nodeId, { lineId: g.lineId, kind: 'image', fromMs: row.tsMs, toMs: row.tsMs })
  await getObjectStore().put('live.png', Buffer.from('live-image'), 'image/png')
  g.buffer(row)
  assert.deepEqual(await query(), [])
  const content = await g.frameContent(row.nodeId, row.tsMs, false)
  assert.equal(content.data.toString(), 'live-image')
  const stored = await query()
  assert.equal(stored.length, 1, '成功读取图像后 SQLite 中仍然缺少该帧')
  assert.equal(stored[0]?.runId, row.runId)
  assert.equal(stored[0]?.meta.objectKey, 'live.png')
})

test('换线后缓冲及落盘图像均不可访问，读取途中换线也返回 404', async () => {
  const g = new Gateway()
  await getTsdb().writeFrames([frame('ccd', 10, 'a'), frame('ccd', 30, 'b')])
  g.buffer(frame('ccd', 20, 'a'))
  await assert.rejects(g.frameContent('ccd', 10, false), { status: 404 })
  await assert.rejects(g.frameContent('ccd', 20, true), { status: 404 })
  const reading = g.frameContent('ccd', 30, false)
  g.lineId = 'a'
  await assert.rejects(reading, { status: 404 })
})

test('MES 桥接节点沿用来源产线，缺缩略图时允许回退到本线主图', async (t) => {
  const g = new Gateway()
  t.mock.method(getDcwNodeRepo(), 'byId', () => ({ driver: 'mes-rest', lineId: 'mes-line' }))
  await getTsdb().writeFrames([frame('mes', 10, 'a'), frame('mes', 20, 'mes-line')])
  await getObjectStore().put('image.png', Buffer.from('mes-image'), 'image/png')
  assert.deepEqual((await g.frames('mes', {})).map(r => r.at), [20])
  assert.equal((await g.frameContent('mes', 20, true)).data.toString(), 'mes-image')
  await assert.rejects(g.frameContent('mes', 10, true), { status: 404 })
})

test('同一节点同毫秒的重传不能覆盖历史图像或跨线读回', async () => {
  const g = new Gateway()
  const db = getTsdb()
  const first = await g.capture('cam-retry', 77, 'first')
  assert.equal(await db.writeFrames([first]), 1)
  g.lineId = 'c'
  const duplicate = await g.capture('cam-retry', 77, 'replacement')
  assert.notEqual(duplicate.meta.objectKey, first.meta.objectKey)
  assert.equal(await db.writeFrames([duplicate]), 0)
  await assert.rejects(g.frameContent('cam-retry', 77, false), { status: 404 })
  g.lineId = 'b'
  assert.equal((await g.frameContent('cam-retry', 77, false)).data.toString(), 'first')
})
