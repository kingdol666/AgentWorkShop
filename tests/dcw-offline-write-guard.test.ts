/**
 * R27-RES-2 断连/写失败不得假成功(硬要求:离线时工具层绝不把断链写报成 readback-verified,
 * 不落 verified 台账,SP 不变;回读必须基于本次新鲜重读,重读失败即失败)。
 *
 * 覆盖:
 *  1. 控制器层:驱动上报失败 outcome → 结果 ok=false、ack=unverified、节点确认值(SP)保持不变、
 *     台账尝试行 settled=rejected、无 intervention 已受理行;
 *  2. OPC-UA 写驱动:回读帧为 Bad/Uncertain 状态时,不得拿缓存/陈旧值拼成 readback-verified;
 *  3. Modbus TCP 驱动:对死端口(连接拒绝)显式失败,ack=unverified(既有路径锁定)。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { registerHooks } from 'node:module'

process.env.AGENTWORKSHOP_TEST = '1'
process.env.AW_MODE = 'home'
process.env.AW_HOME = mkdtempSync(join(tmpdir(), 'aw-dcw-offline-write-'))
delete process.env.AW_BENCH_MODE

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === '#imports') {
      return { url: 'data:text/javascript,export const useRuntimeConfig = () => ({ public: {} })', shortCircuit: true }
    }
    return nextResolve(specifier, context)
  },
})

const { openWorkshopDb } = await import('../server/services/workshop/db/database')
const { configureAmlRuntime, getAmlRuntime } = await import('../server/services/workshop/aml/runtime')
const { getDcwController } = await import('../server/services/workshop/dcw/dcw-controller')
const { getDcwNodeRepo } = await import('../server/services/workshop/dcw/dcw-node.repo')
const { DcwNode } = await import('../server/services/workshop/dcw/dcw-node')
const { setActiveLineRun, clearActiveLineRun } = await import('../server/services/workshop/dcw/line-run')
const { registerPluginWriteDriver, clearPluginWriteDrivers } = await import('../server/services/workshop/dcw/drivers/registry')
const { opcuaWriteOnce } = await import('../server/services/workshop/dcw/drivers/opcua')
const { modbusTcpDcwDriver } = await import('../server/services/workshop/dcw/drivers/modbus')

const db = openWorkshopDb(join(process.env.AW_HOME!, 'offline-write.sqlite'))
configureAmlRuntime(db)

const LINE = 'ln-test-offline-write'

function seedNode(): DcwNode {
  const node = new DcwNode({
    id: 'dw-offline-1',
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
  return node
}

test('驱动失败:结果明确失败,SP 不变,台账 rejected 且无已受理干预行', async () => {
  seedNode()
  setActiveLineRun({ lineId: LINE, runId: 'run-offline-write', recipeId: 'rec-x', productId: 'prod-x', recipeVersion: 1, startedAt: new Date().toISOString() })
  // 夹具注入一个断链失败驱动,覆盖内置 modbus-tcp
  registerPluginWriteDriver({
    kind: 'modbus-tcp',
    meta: { label: 'fixture-offline', replaces: ['modbus-tcp'] },
    available: async () => true,
    write: async () => ({ ok: false, message: '链路断开(夹具注入):无法建立连接', raw: null, readback: null, ack: 'unverified' }),
    test: async () => ({ ok: false, message: '链路断开' }),
  })
  const controller = getDcwController()
  const testStart = new Date().toISOString()

  const outcome = await controller.write('dw-offline-1', 60, null, { source: 'manual', actor: 'u1' })

  assert.equal(outcome.ok, false, '断链写不得报成功')
  assert.equal(outcome.ack, 'unverified')
  assert.equal(outcome.readback, null)
  const node = getDcwNodeRepo().byId('dw-offline-1')!
  assert.equal(node.value, 50, '失败写不得改写设备确认值(SP 保持不变)')
  assert.equal(node.state, 'error')

  const attempt = db.prepare(`SELECT state, intervention_id, detail FROM dcw_write_attempts WHERE node_id = ? ORDER BY created_at DESC LIMIT 1`)
    .get('dw-offline-1') as { state: string, intervention_id: string, detail: string }
  assert.equal(attempt.state, 'rejected', '失败写台账必须 settled=rejected,不得落 verified')
  assert.equal(attempt.intervention_id ?? '', '', '失败写不得关联已受理干预行')

  const intv = db.prepare(`SELECT COUNT(*) AS n FROM intervention_events WHERE node_id = ? AND created_at > ?`)
    .get('dw-offline-1', testStart) as { n: number }
  assert.equal(intv.n, 0, '断链写不得产生 intervention 已受理行')

  clearPluginWriteDrivers()
  clearActiveLineRun(LINE)
})

test('OPC-UA 回读 Bad 状态:不得拿缓存值拼成 readback-verified', async () => {
  const conn = {
    errors: 0,
    session: {
      async write() { return { statusCode: { value: 0 } } },
      // 回读帧状态码非 0(Bad/Uncertain),携带陈旧缓存值 197 —— 旧实现忽略状态码会误判一致
      async read() { return { statusCode: { value: 0x80ab0000 }, value: { value: 197 } } },
    },
  }
  const input = {
    eng: 197,
    tolerance: 0.5,
    domain: { min: 0, max: 300 },
    driverConfig: { endpoint: 'opc.tcp://127.0.0.1:4840', nodeId: 'ns=2;s=PLC.Bopet.sp_tdo_z3_temp_x10' },
  }
  await assert.rejects(
    () => opcuaWriteOnce(conn, input),
    /回读状态异常|Bad|0x80ab/,
  )
})

test('Modbus TCP 死端口:显式失败 + unverified(既有路径锁定)', async () => {
  const outcome = await modbusTcpDcwDriver.write({
    eng: 197,
    tolerance: 0.5,
    domain: { min: 0, max: 300 },
    driverConfig: { host: '127.0.0.1', port: 5999, register: 40083, dataType: 'int16', byteOrder: 'big' },
  })
  assert.equal(outcome.ok, false)
  assert.equal(outcome.ack, 'unverified')
  assert.equal(outcome.readback, null)
})
