/**
 * Moving a configured AW home must keep AML metadata pointing at the moved entities,
 * and retention must never touch the old location left behind in copied SQLite rows.
 */
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

const base = mkdtempSync(join(tmpdir(), 'aw-aml-portability-'))
const oldRoot = join(base, 'old', 'aml')
const newHome = join(base, 'new-home')
mkdirSync(oldRoot, { recursive: true })
mkdirSync(newHome, { recursive: true })
process.env.AGENTWORKSHOP_TEST = '1'
process.env.AW_MODE = 'home'
process.env.AW_HOME = newHome
delete process.env.AW_AML_DIR

const { openWorkshopDb } = await import('../server/services/workshop/db/database/open')
const { createAmlRepo } = await import('../server/services/workshop/aml/aml.repo')
const { configureAmlRuntime } = await import('../server/services/workshop/aml/runtime')
const { sweepAmlRetention } = await import('../server/services/workshop/aml/retention')
const { resolveArtifactKind } = await import('../server/services/workshop/aml/predictor')

test('configureAmlRuntime rebases copied dataset/model/job paths and retention stays inside the new root', () => {
  const db = openWorkshopDb(join(newHome, 'portable.sqlite'))
  const repo = createAmlRepo(db)
  const old = '2020-01-01T00:00:00.000Z'
  repo.dataset.insert({
    id: 'ds-keep', lineId: 'l', productId: 'p', recipeId: 'r', runIds: [], specJson: '{}', sha256: 'x', rowCount: 1,
    fromMs: 0, toMs: 1, path: join(oldRoot, 'datasets', 'ds-keep'), createdBy: 't', createdByKind: 'user', note: '', createdAt: old,
  })
  repo.dataset.insert({
    id: 'ds-gc', lineId: 'l', productId: 'p', recipeId: 'r', runIds: [], specJson: '{}', sha256: 'x', rowCount: 1,
    fromMs: 0, toMs: 1, path: join(oldRoot, 'datasets', 'ds-gc'), createdBy: 't', createdByKind: 'user', note: '', createdAt: old,
  })
  repo.job.insert({ id: 'job-keep', datasetId: 'ds-keep', purpose: 'mpc_surrogate', budget: {}, createdAt: old })
  db.prepare('UPDATE aml_jobs SET artifacts_path = ? WHERE id = ?').run(join(oldRoot, 'jobs', 'job-keep', 'artifacts'), 'job-keep')
  repo.experiment.insert({ id: 'exp-keep', jobId: 'job-keep', datasetId: 'ds-keep', changeNote: 'move', configJson: '{}', createdAt: old })
  repo.model.insert({
    id: 'mdl-keep', experimentId: 'exp-keep', datasetId: 'ds-keep', productId: 'p', recipeId: 'r', purpose: 'mpc_surrogate',
    ioSpecJson: '{}', metricsJson: '{}', path: join(oldRoot, 'models', 'mdl-keep'), createdBy: 't', note: '', createdAt: old,
  })

  const oldSentinel = join(oldRoot, 'datasets', 'ds-gc', 'sentinel.txt')
  mkdirSync(join(oldRoot, 'datasets', 'ds-gc'), { recursive: true })
  writeFileSync(oldSentinel, 'old home must survive')
  const oldModelSentinel = join(oldRoot, 'models', 'mdl-keep', 'sentinel.txt')
  mkdirSync(join(oldRoot, 'models', 'mdl-keep'), { recursive: true })
  writeFileSync(oldModelSentinel, 'old home model must survive')

  const rt = configureAmlRuntime(db)
  try {
    assert.equal(rt.root, join(newHome, 'aml'))
    assert.equal(repo.dataset.get('ds-keep')!.path, join(rt.datasetsDir, 'ds-keep'))
    assert.equal(repo.dataset.get('ds-gc')!.path, join(rt.datasetsDir, 'ds-gc'))
    assert.equal(repo.model.get('mdl-keep')!.path, join(rt.modelsDir, 'mdl-keep'))
    assert.equal(repo.job.get('job-keep')!.artifactsPath, join(rt.jobsDir, 'job-keep', 'artifacts'))
    mkdirSync(join(rt.modelsDir, 'mdl-keep'), { recursive: true })
    writeFileSync(join(rt.modelsDir, 'mdl-keep', 'hybrid_manifest.json'), '{}')
    const staleRow = { ...repo.model.get('mdl-keep')!, path: join(oldRoot, 'models', 'mdl-keep'), artifactKind: '' }
    assert.equal(resolveArtifactKind(staleRow), 'hybrid_manifest@1', 'model loader resolves through the current root, not a stale DB path')

    mkdirSync(join(rt.datasetsDir, 'ds-gc'), { recursive: true })
    writeFileSync(join(rt.datasetsDir, 'ds-gc', 'current.txt'), 'current')
    const result = sweepAmlRetention(Date.parse('2030-01-01T00:00:00.000Z'))
    assert.equal(result.datasets, 1)
    assert.equal(repo.dataset.get('ds-gc'), undefined)
    assert.equal(existsSync(join(rt.datasetsDir, 'ds-gc')), false, 'current stale dataset entity is removed')
    assert.equal(existsSync(oldSentinel), true, 'old root dataset must never be deleted by retention')
    assert.equal(existsSync(oldModelSentinel), true, 'old root model must never be deleted by retention')
  }
  finally {
    db.close()
    rmSync(base, { recursive: true, force: true })
  }
})
