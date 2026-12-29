import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

process.env.AGENTWORKSHOP_TEST = '1'
process.env.AW_MODE = 'home'
process.env.AW_HOME = mkdtempSync(join(tmpdir(), 'aw-line-start-'))
delete process.env.AW_BENCH_MODE

const { DcwNode } = await import('../server/services/workshop/dcw/dcw-node')
const { getDcwNodeRepo } = await import('../server/services/workshop/dcw/dcw-node.repo')
const { getDcwProductRepo } = await import('../server/services/workshop/dcw/dcw-product.repo')
const { getDcwRecipeRepo } = await import('../server/services/workshop/dcw/dcw-recipe.repo')
const { getDcwLineRepo } = await import('../server/services/workshop/dcw/dcw-line.repo')
const { getDcwController } = await import('../server/services/workshop/dcw/dcw-controller')
const { getActiveLineRun, clearActiveLineRun } = await import('../server/services/workshop/dcw/line-run')
const { mockDcwDriver } = await import('../server/services/workshop/dcw/drivers/mock')
const { getDaqHostPorts } = await import('../server/services/workshop/daq/host-ports')
const { bindDaqHost } = await import('../server/services/workshop/daq/host-bindings')
bindDaqHost(null)

for (const accepted of [false, true]) {
  test(`开线下发期间不采样、不落活动窗，${accepted ? '成功后才开放' : '全失败后自动收窗'}`, { timeout: 10_000 }, async (t) => {
    const line = getDcwLineRepo().create({ name: '启动测试线 ' + accepted })
    t.after(() => {
      clearActiveLineRun(line.id)
    })
    const product = getDcwProductRepo().create({ name: '产品 ' + accepted, lineId: line.id })
    const node = new DcwNode({
      id: 'start-' + accepted, templateRef: 'dcw-temp-sp', driver: 'mock', min: 0, max: 100,
      lineId: line.id, readIntervalMs: 0, holdIntervalMs: 0,
    })
    getDcwNodeRepo().insert(node)
    const recipe = getDcwRecipeRepo().create({
      name: '开线配方 ' + accepted, productId: product.id, params: [{ nodeId: node.id, value: 50 }],
    })
    const entered = Promise.withResolvers<undefined>()
    const resume = Promise.withResolvers<undefined>()
    t.mock.method(mockDcwDriver, 'write', async (input: Parameters<typeof mockDcwDriver.write>[0]) => {
      entered.resolve(undefined)
      await resume.promise
      if (!accepted) throw new Error('模拟上位机不可用')
      return { ok: true, message: 'ack', raw: input.eng, readback: input.eng, ack: 'readback-verified' as const }
    })
    const daq = getDaqHostPorts()!.lineRun
    const persisted = () => readFileSync(join(process.env.AW_HOME!, 'data', 'line-runs.json'), 'utf8')
    const pending = getDcwController().lineStart(line.id, recipe.id)
    await Promise.race([entered.promise, pending.then(() => assert.fail('下发未到达模拟驱动'))])
    const runId = getActiveLineRun(line.id)!.runId
    try {
      assert.equal(daq.hasAnyActiveRun(), false)
      assert.equal(daq.activeRun(line.id), null)
      assert.ok(!persisted().includes(runId))
      await assert.rejects(getDcwController().lineStart(line.id, recipe.id), /已在运行/)
    }
    finally {
      resume.resolve(undefined)
    }
    const run = await pending
    assert.equal(run.results[0]?.ok, accepted)
    assert.equal(daq.hasAnyActiveRun(), accepted)
    assert.equal(daq.activeRun(line.id)?.runId, accepted ? run.id : undefined)
    assert.equal(persisted().includes(run.id), accepted)
    assert.equal(getActiveLineRun(line.id)?.runId, accepted ? run.id : undefined)
    assert.equal(!!run.endedAt, !accepted)
  })
}
