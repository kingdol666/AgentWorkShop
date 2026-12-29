import assert from 'node:assert/strict'
import { test } from 'node:test'
import { computed, ref } from 'vue'
import { useDaqAddNode } from '../app/pages/daq/composables/useDaqAddNode'
import type { DaqNodeView, DriverTestResult } from '../shared/daq-protocol'

function fixture() {
  const lines = ref([{ id: 'line-1' }])
  const writes: Record<string, unknown>[] = []
  const probes: ((result: DriverTestResult) => void)[] = []
  const wizard = useDaqAddNode(computed(() => []), key => key, computed(() => lines.value), {
    templates: [],
    testDriver: () => new Promise(resolve => probes.push(resolve)),
    createFromTemplate: async (_template, opts) => {
      writes.push(JSON.parse(JSON.stringify(opts)))
      return {} as DaqNodeView
    },
  })
  wizard.open.value = true
  wizard.form.scenario = 'real'
  wizard.form.cfg.host = '127.0.0.1'
  return { ...wizard, writes, lines, probes }
}

const pass = { ok: true, message: 'ok' }
const fail = { ok: false, message: 'offline' }

test('真实节点在未测、测试中、失败或改动配置后均不能提交', async () => {
  const w = fixture()
  await w.doAddNode()
  const pending = w.doTestConnection()
  await w.doAddNode()
  w.probes[0]!(fail)
  await pending
  await w.doAddNode()
  const retry = w.doTestConnection()
  w.probes[1]!(pass)
  await retry
  assert.equal(w.canSubmit.value, true)
  w.form.cfg.port = 15394
  await w.doAddNode()
  assert.equal(w.form.test, null)
  assert.equal(w.writes.length, 0)
})

test('旧连接响应不覆盖新请求状态，关闭后重开也必须重测', async () => {
  const w = fixture()
  const old = w.doTestConnection()
  w.form.driver = 'opcua'
  const current = w.doTestConnection()
  w.probes[0]!(pass)
  await old
  assert.equal(w.form.testing, true)
  assert.equal(w.form.test, null)
  w.form.lineId = 'line-1'
  w.open.value = false
  w.open.value = true
  w.probes[1]!(pass)
  await current
  assert.equal(w.canSubmit.value, false)
  assert.equal(w.form.lineId, '')
})

test('仅提交显式选定且仍可用的产线，禁用重复提交', async () => {
  const w = fixture()
  assert.equal(w.form.lineId, '')
  const pending = w.doTestConnection()
  w.probes[0]!(pass)
  await pending
  w.form.lineId = 'line-1'
  w.lines.value = []
  await w.doAddNode()
  assert.equal(w.writes.length, 0)
  w.lines.value = [{ id: 'line-1' }]
  await Promise.all([w.doAddNode(), w.doAddNode()])
  assert.equal(w.writes.length, 1)
  assert.equal(w.writes[0]?.lineId, 'line-1')
  assert.equal(w.writes[0]?.driver, 'modbus-tcp')
  assert.deepEqual(w.writes[0]?.driverConfig, { host: '127.0.0.1' })
})

test('未分配节点不默认挂线，切换到 mock 直接创建且不沿用产线', async () => {
  const w = fixture()
  const pending = w.doTestConnection()
  w.probes[0]!(pass)
  await pending
  await w.doAddNode()
  w.open.value = true
  w.form.lineId = 'line-1'
  w.form.scenario = 'mock'
  await w.doAddNode()
  assert.equal(w.writes.length, 2)
  assert.ok(w.writes.every(body => !('lineId' in body)))
  assert.ok(!('driverConfig' in w.writes[1]!))
})
