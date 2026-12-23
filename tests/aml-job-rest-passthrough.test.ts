/**
 * L5(AML REST 透传回归):POST /api/workshop/aml/jobs 路由必须把
 * `trainerRef` / `processModelSpec` 从请求体转发给 submitJob,
 * 二者随不可变 budget_json 冻结落库(内置训练器分支据此选 trainer / 读规格)。
 *
 * 缺陷:submit.ts 已接收并落 budget(127-128 行),但 jobs/index.post.ts 路由
 * 未透传这两个字段 → 内置 trainerRef/processModelSpec 在 REST 路径被静默丢弃,
 * 作业退回内联 code / 报 train.py 不存在。
 *
 * 边界契约:路由是薄映射层;这里用源码契约断言锁定映射(与 api-auth-order /
 * api-write-schema-guard 同类),另附 submitJob 服务层落库守卫。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

process.env.AGENTWORKSHOP_TEST = '1'
process.env.AW_MODE = 'home'
process.env.AW_HOME = mkdtempSync(join(tmpdir(), 'aw-aml-rest-passthrough-'))

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const ROUTE = join(ROOT, 'server/api/workshop/aml/jobs/index.post.ts')

test('L5:路由 body 类型声明 trainerRef / processModelSpec 并转发给 submitJob', () => {
  const src = readFileSync(ROUTE, 'utf-8')
  assert.match(src, /trainerRef/, 'body 类型必须声明 trainerRef')
  assert.match(src, /processModelSpec/, 'body 类型必须声明 processModelSpec')
  assert.match(
    src,
    /trainerRef:\s*body\.trainerRef/,
    'submitJob 调用必须透传 trainerRef: body.trainerRef',
  )
  assert.match(
    src,
    /processModelSpec:\s*body\.processModelSpec/,
    'submitJob 调用必须透传 processModelSpec: body.processModelSpec',
  )
})

test('L5:submitJob 把 trainerRef / processModelSpec 冻结进 budget_json(落库腿守卫)', async () => {
  const { openWorkshopDb } = await import('../server/services/workshop/db/database/open')
  const { configureAmlRuntime, getAmlRuntime } = await import('../server/services/workshop/aml/runtime')
  const { submitJob } = await import('../server/services/workshop/aml/job-orchestrator/submit')

  const db = openWorkshopDb(join(process.env.AW_HOME!, 'aml-passthrough.sqlite'))
  configureAmlRuntime(db)
  const rt = getAmlRuntime()
  const now = new Date().toISOString()
  rt.repo.dataset.insert({
    id: 'ds-l5', lineId: 'ln-l5', productId: 'pd-l5', recipeId: 'rc-l5', runIds: ['r1'],
    specJson: '{}', sha256: 'x', rowCount: 100, fromMs: 0, toMs: 1,
    path: join(rt.datasetsDir, 'ds-l5'), createdBy: 't', createdByKind: 'user', note: '', createdAt: now,
  })

  const job = submitJob({
    datasetId: 'ds-l5',
    purpose: 'quality_predict',
    trainerRef: 'linear_arx@1',
    processModelSpec: { arOrder: 1, mvOrder: ['mv1'], cvOrder: ['cv1'] },
    agent: { id: 'u-l5' },
    byKind: 'user',
  })

  const row = rt.repo.job.get(job.id)!
  assert.equal(row.budget.trainerRef, 'linear_arx@1', 'trainerRef 必须落进 budget_json')
  assert.deepEqual(
    row.budget.processModelSpec,
    { arOrder: 1, mvOrder: ['mv1'], cvOrder: ['cv1'] },
    'processModelSpec 必须原样冻结进 budget_json',
  )
})
