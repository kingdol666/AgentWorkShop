import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const { readDataset } = await import('../server/services/workshop/process-model/trainers/dataset-reader')
const { trainLinearArx } = await import('../server/services/workshop/process-model/trainers/linear-arx')
const { trainStaticResponse } = await import('../server/services/workshop/process-model/trainers/static-response')

function writeLinearDataset(): string {
  const dir = mkdtempSync(join(tmpdir(), 'aw-r64-standardize-arx-'))
  mkdirSync(join(dir, 'arrays'), { recursive: true })
  const H = 5, P = 1
  const series: Array<{ y: number, u: number }> = []
  let y = 10
  for (let t = 0; t < 400; t++) {
    const u = 50 + 20 * Math.sin(t / 7) + 8 * Math.sin(t / 3 + 1)
    series.push({ y, u })
    y = 0.8 * y + 0.2 * u + 5
  }
  const xRows: number[] = [], uRows: number[] = [], yRows: number[] = []
  let windows = 0
  for (let s = 0; s + H < series.length; s++) {
    for (let i = 0; i < H; i++) xRows.push(series[s + i]!.y, series[s + i]!.u)
    uRows.push(series[s + H]!.u)
    yRows.push(series[s + H]!.y)
    windows++
  }
  writeFileSync(join(dir, 'arrays', 'x.f32'), Buffer.from(new Float32Array(xRows).buffer))
  writeFileSync(join(dir, 'arrays', 'u.f32'), Buffer.from(new Float32Array(uRows).buffer))
  writeFileSync(join(dir, 'arrays', 'y.f32'), Buffer.from(new Float32Array(yRows).buffer))
  const nVal = 40, nTest = 40
  writeFileSync(join(dir, 'manifest.json'), JSON.stringify({
    version: 2, allNodes: ['n-cv', 'n-mv'], controlNodes: ['n-mv'], targetNodes: ['n-cv'], featureNodes: [],
    shapes: { x: [windows, H, 2], u: [windows, P, 1], y: [windows, P, 1] },
    split: { train: windows - nVal - nTest, val: nVal, test: nTest, trainRunIds: [], valRunIds: [], testRunIds: [] },
    norm: { x: { mean: [0, 0], std: [1, 1] }, u: { mean: [0], std: [1] }, y: { mean: [0], std: [1] } },
    beatMs: 1000,
  }))
  return dir
}

function writeStaticDataset(): string {
  const dir = mkdtempSync(join(tmpdir(), 'aw-r64-standardize-static-'))
  mkdirSync(join(dir, 'arrays'), { recursive: true })
  const H = 4, P = 1
  const xRows: number[] = [], uRows: number[] = [], yRows: number[] = []
  let windows = 0
  for (let n = 0; n < 300; n++) {
    const u1 = 20 + (n % 20) * 3
    const u2 = 10 + (n % 7) * 2
    const y = 10 + 2 * u1 - 0.5 * u2 + 0.1 * u1 * u1
    for (let i = 0; i < H; i++) xRows.push(y, u1, u2)
    uRows.push(u1, u2)
    yRows.push(y)
    windows++
  }
  writeFileSync(join(dir, 'arrays', 'x.f32'), Buffer.from(new Float32Array(xRows).buffer))
  writeFileSync(join(dir, 'arrays', 'u.f32'), Buffer.from(new Float32Array(uRows).buffer))
  writeFileSync(join(dir, 'arrays', 'y.f32'), Buffer.from(new Float32Array(yRows).buffer))
  const nVal = 20, nTest = 20
  writeFileSync(join(dir, 'manifest.json'), JSON.stringify({
    version: 2, allNodes: ['n-cv', 'n-mv1', 'n-mv2'], controlNodes: ['n-mv1', 'n-mv2'], targetNodes: ['n-cv'], featureNodes: [],
    shapes: { x: [windows, H, 3], u: [windows, P, 2], y: [windows, P, 1] },
    split: { train: windows - nVal - nTest, val: nVal, test: nTest, trainRunIds: [], valRunIds: [], testRunIds: [] },
    norm: { x: { mean: [0, 0, 0], std: [1, 1, 1] }, u: { mean: [0, 0], std: [1, 1] }, y: { mean: [0], std: [1] } },
    beatMs: 1000,
  }))
  return dir
}

test('R64-5: linear_arx standardize=true 反变换与 standardize=false 等价（lambda=0）', () => {
  const ds = readDataset(writeLinearDataset())
  const spec = {
    variables: [
      { id: 'mv1', nodeId: 'n-mv', role: 'mv', delayMs: 1000 },
      { id: 'cv1', nodeId: 'n-cv', role: 'cv' },
    ],
    beatMs: 1000,
  }
  const stdOn = trainLinearArx(ds, { arOrder: 1, inputOrder: 1, ridgeLambda: 0, standardize: true }, spec)
  const stdOff = trainLinearArx(ds, { arOrder: 1, inputOrder: 1, ridgeLambda: 0, standardize: false }, spec)
  const uOff = stdOn.layout.uOffset
  assert.ok(Math.abs(stdOn.A[0]![0]! - stdOff.A[0]![0]!) < 1e-6)
  assert.ok(Math.abs(stdOn.A[0]![uOff]! - stdOff.A[0]![uOff]!) < 1e-6)
  assert.ok(Math.abs(stdOn.bias[0]! - stdOff.bias[0]!) < 1e-6)
  assert.ok(Math.abs(stdOn.A[0]![0]! - 0.8) < 0.02)
  assert.ok(Math.abs(stdOn.A[0]![uOff]! - 0.2) < 0.02)
})

test('R64-5: static_response standardize=true 在大量纲特征上恢复响应面', () => {
  const ds = readDataset(writeStaticDataset())
  const spec = {
    variables: [
      { id: 'mv1', nodeId: 'n-mv1', role: 'mv', delayMs: 0 },
      { id: 'mv2', nodeId: 'n-mv2', role: 'mv', delayMs: 0 },
      { id: 'cv1', nodeId: 'n-cv', role: 'cv' },
    ],
    beatMs: 1000,
  }
  const on = trainStaticResponse(ds, { order: 2, ridgeLambda: 0.01, standardize: true }, spec)
  const exactOn = trainStaticResponse(ds, { order: 2, ridgeLambda: 0, standardize: true }, spec)
  const exactOff = trainStaticResponse(ds, { order: 2, ridgeLambda: 0, standardize: false }, spec)
  const onCoef = exactOn.coefficients.cv1!
  const offCoef = exactOff.coefficients.cv1!
  for (let i = 0; i < onCoef.length; i++) {
    assert.ok(Math.abs(onCoef[i]! - offCoef[i]!) < 1e-5, `coef[${i}] standardized=${onCoef[i]} raw=${offCoef[i]}`)
  }
  assert.ok(on.metrics.holdoutNrmse < 0.05, `standardized holdout=${on.metrics.holdoutNrmse}`)
})
