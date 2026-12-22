/**
 * 停线守卫(2026-12-22 R27 验收):产线停止(无活动批次窗口)后,Agent/人工的参数设定
 * 一律不再落设备写;控制命令(启停 controlCommand)除外。
 *
 * 背景:咽喉层 write.ts 此前只拦截 meta.source==='agent' 的停线写,manual 来源漏守 ——
 * 停线后手动 REST 写仍 200 受理、readback-verified 并落有效台账(场景 A 实证)。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { registerHooks } from 'node:module'

process.env.AGENTWORKSHOP_TEST = '1'
process.env.AW_MODE = 'home'
process.env.AW_HOME = mkdtempSync(join(tmpdir(), 'aw-stopped-line-guard-'))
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
const { configureAmlRuntime } = await import('../server/services/workshop/aml/runtime')
const { getDcwController } = await import('../server/services/workshop/dcw/dcw-controller')
const { getDcwNodeRepo } = await import('../server/services/workshop/dcw/dcw-node.repo')
const { DcwNode } = await import('../server/services/workshop/dcw/dcw-node')
const { getActiveLineRun } = await import('../server/services/workshop/dcw/line-run')

const db = openWorkshopDb(join(process.env.AW_HOME!, 'stopped-line-guard.sqlite'))
configureAmlRuntime(db)

const LINE = 'ln-test-stopped-guard'

function seedNode(): DcwNode {
  const node = new DcwNode({
    id: 'dw-guard-1',
    templateRef: 'dcw-temp-sp',
    driver: 'mock',
    min: 0,
    max: 100,
    unit: 'C',
    decimals: 1,
    lineId: LINE,
    stepLimit: 100,
  })
  node.value = 50
  getDcwNodeRepo().insert(node)
  return node
}

test('停线后手动参数设定被拒(409,不落设备写/不产有效台账)', async () => {
  seedNode()
  assert.equal(getActiveLineRun(LINE), null, '夹具未登记活动批次 = 产线停止态')
  const controller = getDcwController()

  await assert.rejects(
    () => controller.write('dw-guard-1', 60, null, { source: 'manual', actor: 'u1' }),
    (err: unknown) => {
      assert.ok(err instanceof Error)
      assert.equal((err as { status?: number }).status, 409)
      assert.match(err.message, /未在运行|停线/)
      return true
    },
  )
})

test('控制命令(启停)在停线状态不被停线守卫拦截', async () => {
  seedNode()
  const controller = getDcwController()
  // controlCommand 旁路停线守卫;mock 驱动 in-process 内存态,无副作用
  await assert.doesNotReject(
    () => controller.write('dw-guard-1', 1, null, { source: 'manual', actor: 'u1', controlCommand: true }),
  )
})
