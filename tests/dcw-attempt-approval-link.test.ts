/**
 * R30 L4: 批准写入路径产生的 attempt 行必须回填 approval_id。
 *
 * 设计口径（shared/dcw-protocol/closed-loop.ts DcwWriteMeta.approvalId 注释）：
 * 「精确关联触发本次 Agent 写入的人工审批记录」。attempt 行登记在驱动下发前，
 * 审批 id 随 meta 进入写咽喉，必须落库到 dcw_write_attempts.approval_id，
 * 与既有 intervention_id 外键保留双通路；老行不回溯。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

process.env.AGENTWORKSHOP_TEST = '1'
process.env.AW_MODE = 'home'
process.env.AW_HOME = mkdtempSync(join(tmpdir(), 'aw-attempt-appr-'))
delete process.env.AW_BENCH_MODE

const { openWorkshopDb } = await import('../server/services/workshop/db/database')
const { configureAmlRuntime } = await import('../server/services/workshop/aml/runtime')
const { getDcwController } = await import('../server/services/workshop/dcw/dcw-controller')
const { getDcwLineRepo } = await import('../server/services/workshop/dcw/dcw-line.repo')
const { interventionEnvironment } = await import('../server/services/workshop/experience/parameter-environment')
const { getDcwNodeRepo } = await import('../server/services/workshop/dcw/dcw-node.repo')
const { DcwNode } = await import('../server/services/workshop/dcw/dcw-node')
const { setActiveLineRun, clearActiveLineRun } = await import('../server/services/workshop/dcw/line-run')
const { registerPluginWriteDriver, clearPluginWriteDrivers } = await import('../server/services/workshop/dcw/drivers/registry')

const db = openWorkshopDb(join(process.env.AW_HOME!, 'attempt-appr.sqlite'))
configureAmlRuntime(db)
const LINE = getDcwLineRepo().create({ name: 'SIL', simulated: true }).id

test('批准写入路径产生的 attempt 行回填 approval_id，与审批 id 一致', async () => {
  const node = new DcwNode({
    id: 'dw-appr-1',
    templateRef: 'dcw-temp-sp',
    driver: 'modbus-tcp',
    min: 0,
    max: 300,
    unit: 'C',
    decimals: 1,
    lineId: LINE,
    stepLimit: 100,
    driverConfig: { host: '127.0.0.1', port: 502, register: 40083, dataType: 'int16' },
  })
  node.value = 50
  getDcwNodeRepo().insert(node)
  setActiveLineRun({ lineId: LINE, runId: 'run-appr', recipeId: 'rec-x', productId: 'prod-x', recipeVersion: 1, startedAt: new Date().toISOString() })
  registerPluginWriteDriver({
    kind: 'modbus-tcp',
    meta: { label: 'fixture-appr', replaces: ['modbus-tcp'] },
    available: async () => true,
    write: async () => ({ ok: true, message: 'ok', raw: 199, readback: 199, ack: 'readback-verified' }),
    test: async () => ({ ok: true, message: 'ok' }),
  })

  const controller = getDcwController()
  // R42: 写后鉴定改为独立 readNow 新鲜回读；此用例只验证 approval_id 回填，
  // 故固定回读为本次写入目标值，避免测试依赖本机 502 上真实 OpenPLC 的读数。
  controller.readNow = async () => ({ ok: true, value: 60, raw: 600, message: 'ok', at: new Date().toISOString() })
  const outcome = await controller.write('dw-appr-1', 60, null, { source: 'agent', actor: 'u1', approvalId: 'ap-123' })

  assert.equal(outcome.ok, true)
  const row = db.prepare(
    `SELECT approval_id AS a, intervention_id AS eventId, payload_json AS payload
       FROM dcw_write_attempts WHERE node_id = ? ORDER BY created_at DESC LIMIT 1`,
  ).get('dw-appr-1') as { a: string, eventId: string, payload: string }
  assert.equal(row.a, 'ap-123', 'attempt.approval_id 必须回填为本次审批 id')
  assert.equal(JSON.parse(row.payload).simulated, true)
  getDcwLineRepo().update(LINE, { simulated: false })
  assert.equal(interventionEnvironment(db, row.eventId, LINE), 'simulation')

  clearPluginWriteDrivers()
  clearActiveLineRun(LINE)
})
