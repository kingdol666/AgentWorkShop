/**
 * R71:工作目录直出与关键统计单测。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

process.env.AGENTWORKSHOP_TEST = '1'
process.env.AW_MODE = 'home'
process.env.AW_HOME = mkdtempSync(join(tmpdir(), 'aw-daq-ws-test-'))

const { resolveWorkspaceExportDir } = await import('../server/services/workshop/sessions/workspace-export')
const { exportDaqDataset } = await import('../server/services/workshop/agents/industrial/daq-export')
const { toolDaqExport } = await import('../server/services/workshop/agents/industrial/daq-export')
const { createMesController } = await import('../server/services/workshop/mes/mes-controller')

test('resolveWorkspaceExportDir:相对子目录可建,绝对/穿越/根/空拒绝', () => {
  const ws = mkdtempSync(join(tmpdir(), 'aw-ws-root-'))
  const ok = resolveWorkspaceExportDir(ws, 'analysis/run-1')
  assert.equal(ok.ok, true)
  if (ok.ok) assert.equal(ok.dir, join(ws, 'analysis', 'run-1'))
  assert.equal(existsSync(join(ws, 'analysis', 'run-1')), true)
  for (const bad of ['', '   ', '.', '..', '../escape', '..\\escape', 'a/../../escape', '/abs', 'C:\\abs', 'bad\0name']) {
    const r = resolveWorkspaceExportDir(ws, bad)
    assert.equal(r.ok, false, `应拒绝 folder=${JSON.stringify(bad)}`)
  }
  assert.equal(resolveWorkspaceExportDir('', 'analysis').ok, false)
})

test('toolDaqExport:folder 无 workspaceRoot 上下文时 fail-closed', async () => {
  const r = await toolDaqExport('agent-no-ws', { folder: 'analysis/run-1' })
  assert.equal(r.isError, true)
  assert.match(r.text, /工作目录/)
})

test('exportDaqDataset destDir:工作目录直出 + 标量关键统计(均值/样本标准差)', async () => {
  const ws = mkdtempSync(join(tmpdir(), 'aw-ws-daq-'))
  const out = join(ws, 'analysis', 'raw')
  const t0 = 1_700_000_000_000
  const points = [10, 20, 30, 40].map((value, i) => ({ at: t0 + i * 1000, value, state: i === 2 ? 'alarm' : 'ok' }))
  const r = await exportDaqDataset({
    targets: ['n1'],
    nodeOf: id => ({ id, name: '熔体压力', unit: 'MPa', lineId: 'ln-1', min: 0, max: 100 }),
    readPoints: async () => points,
    fromMs: t0 - 1,
    toMs: t0 + 5000,
    destDir: out,
    now: () => t0 + 10_000,
  })
  assert.equal(r.dir, out)
  assert.equal(existsSync(join(out, 'manifest.json')), true)
  assert.equal(existsSync(join(out, 'nodes', 'n1.csv')), true)
  const manifest = JSON.parse(readFileSync(join(out, 'manifest.json'), 'utf8'))
  assert.equal(manifest.destination, 'workspace')
  const stats = manifest.nodes[0].stats
  assert.equal(stats.count, 4)
  assert.equal(stats.first_at, t0)
  assert.equal(stats.last_at, t0 + 3000)
  assert.equal(stats.value.count, 4)
  assert.equal(stats.value.min, 10)
  assert.equal(stats.value.max, 40)
  assert.equal(stats.value.mean, 25)
  assert.equal(stats.value.stddev, 12.909944)
  assert.deepEqual(stats.state_summary, { ok: 3, alarm: 1 })
})

test('exportDaqDataset destDir:向量/图像帧导出 + 关键统计与指标汇总', async () => {
  const ws = mkdtempSync(join(tmpdir(), 'aw-ws-frames-'))
  const out = join(ws, 'frames-out')
  const base = 1_700_000_000_000
  const png = Buffer.from('fake-png-frame')
  await exportDaqDataset({
    targets: ['vec', 'img'],
    nodeOf: id => id === 'vec'
      ? { id, name: '测厚仪', unit: 'um', lineId: 'ln-1', signalKind: 'vector', semantics: '膜厚断面' }
      : { id, name: 'CCD', unit: '', lineId: 'ln-1', signalKind: 'image', semantics: '表面图像' },
    readPoints: async () => [],
    readFrames: async id => id === 'vec'
      ? [
          { at: base + 1000, kind: 'vector', points: [1, 2], metrics: { avg: 1.5 } },
          { at: base + 2000, kind: 'vector', points: [3, 4, 5], metrics: { avg: 4 } },
        ]
      : [
          { at: base + 1500, kind: 'image', metrics: { brightness: 10 } },
          { at: base + 2500, kind: 'image', metrics: { brightness: 20 } },
          { at: base + 3500, kind: 'image', metrics: { brightness: 30 } },
        ],
    readFrameContent: async () => ({ data: png, mime: 'image/png' }),
    fromMs: base,
    toMs: base + 10_000,
    destDir: out,
    now: () => base + 20_000,
  })
  const manifest = JSON.parse(readFileSync(join(out, 'manifest.json'), 'utf8'))
  assert.equal(manifest.destination, 'workspace')
  const v = manifest.nodes.find((n: { id: string }) => n.id === 'vec')
  assert.equal(v.kind, 'vector')
  assert.equal(v.frames, 2)
  assert.equal(v.points, 5)
  assert.equal(v.stats.points_total, 5)
  assert.deepEqual(v.stats.points_per_frame, { min: 2, max: 3, mean: 2.5 })
  assert.equal(v.stats.point_values.count, 5)
  assert.equal(v.stats.point_values.mean, 3)
  assert.equal(v.stats.point_values.stddev, 1.581139)
  assert.equal(v.metrics_summary.avg.count, 2)
  assert.equal(v.metrics_summary.avg.min, 1.5)
  assert.equal(v.metrics_summary.avg.max, 4)
  assert.equal(v.metrics_summary.avg.mean, 2.75)
  assert.equal(v.metrics_summary.avg.stddev, 1.767767)
  assert.equal(v.metrics_summary.avg.last, 4)
  const im = manifest.nodes.find((n: { id: string }) => n.id === 'img')
  assert.equal(im.kind, 'image')
  assert.equal(im.frames, 3)
  assert.equal(im.saved, 3)
  assert.equal(im.missing, 0)
  assert.equal(im.files.length, 3)
  assert.equal(im.total_bytes, png.length * 3)
  assert.deepEqual(im.stats, { frames: 3, saved: 3, missing: 0, total_bytes: png.length * 3 })
  assert.equal(im.metrics_summary.brightness.count, 3)
  assert.equal(im.metrics_summary.brightness.mean, 20)
  assert.equal(im.metrics_summary.brightness.min, 10)
  assert.equal(im.metrics_summary.brightness.max, 30)
  assert.equal(im.metrics_summary.brightness.stddev, 10)
})

test('mes_export in_workspace:直出工作目录;无 cwd 与越界拒绝', async () => {
  const ws = mkdtempSync(join(tmpdir(), 'aw-ws-mes-'))
  const mesNode = {
    id: 'mes-s', name: '熔体压力', driver: 'mes-rest', lineId: 'line-1', unit: 'MPa', min: 0, max: 10, enabled: true,
    driverConfig: {
      historyMap: JSON.stringify({ path: '/api/scalar', response: { rowsPath: 'data.rows[*]', tsPath: 'ts', valuePath: 'value' } }),
    },
  }
  const fakeDriver = {
    kind: 'mes-rest',
    available: async () => true,
    write: async () => ({ ok: false, message: 'not used', raw: null, readback: null }),
    test: async () => ({ ok: true, message: 'ok' }),
    read: async () => ({ ok: true, message: 'ok', eng: 1, raw: 1 }),
    fetchHistory: async (input: { onRows: (rows: Array<{ ts: string, value: number }>) => Promise<void> | void }) => {
      await input.onRows([
        { ts: '2026-10-19T00:00:00.000Z', value: 1.5 },
        { ts: '2026-10-19T00:00:01.000Z', value: 2.5 },
      ])
      return { rows: 2, complete: true }
    },
  }
  const c = createMesController({
    nodes: () => [mesNode],
    boundNodeIds: () => new Set(['mes-s']),
    resolveDriver: () => fakeDriver as never,
    nowMs: () => Date.parse('2026-10-19T00:30:00.000Z'),
    store: { createFetchJob: () => ({ jobId: 'j', datasetId: 'd' }) },
  })
  const baseArgs = {
    ids: ['mes-s'],
    from: '2026-10-19T00:00:00.000Z',
    to: '2026-10-19T01:00:00.000Z',
    max_rows: 100,
    in_workspace: true,
    folder: 'mes-data/batch1',
  }
  const r = await c.exportData('a1', baseArgs, ws)
  assert.ok(!r.isError, r.text)
  assert.equal(r.dir, join(ws, 'mes-data', 'batch1'))
  const manifest = JSON.parse(readFileSync(join(r.dir!, 'manifest.json'), 'utf8'))
  assert.equal(manifest.destination, 'workspace')
  assert.equal(existsSync(join(r.dir!, 'mes-s', 'data.csv')), true)
  const noCwd = await c.exportData('a1', baseArgs)
  assert.equal(noCwd.isError, true)
  assert.match(noCwd.text, /工作目录/)
  const esc = await c.exportData('a1', { ...baseArgs, folder: '../escape' }, ws)
  assert.equal(esc.isError, true)
  assert.equal(existsSync(join(ws, 'escape')), false)
})

test('exportDaqDataset 帧分页:超过单页 500 帧按时间向过去取全,max_frames 可提高', async () => {
  const ws = mkdtempSync(join(tmpdir(), 'aw-ws-page-'))
  const out = join(ws, 'frames-page')
  const base = 1_700_000_000_000
  const all = Array.from({ length: 600 }, (_, i) => ({ at: base + (i + 1) * 1000, kind: 'vector' as const, points: [i + 1], metrics: { avg: i + 1 } }))
  const readFrames = async (_id: string, win: { fromMs: number, toMs: number, limit: number }) =>
    all.filter(f => f.at >= win.fromMs && f.at <= win.toMs).sort((a, b) => b.at - a.at).slice(0, win.limit)
  await exportDaqDataset({
    targets: ['vec'],
    nodeOf: id => ({ id, name: '测厚仪', unit: 'um', lineId: 'ln-1', signalKind: 'vector' }),
    readPoints: async () => [],
    readFrames,
    fromMs: base,
    toMs: base + 1_000_000,
    destDir: out,
    caps: { framesPerNode: 600 },
  })
  const manifest = JSON.parse(readFileSync(join(out, 'manifest.json'), 'utf8'))
  const v = manifest.nodes[0]
  assert.equal(v.frames, 600)
  assert.equal(v.points, 600)
  assert.equal(manifest.truncated_nodes.length, 0, '600 帧恰好等于上限且窗口取尽,不应误标截断')
  assert.equal(v.time_range.first_at, base + 1000)
  assert.equal(v.time_range.last_at, base + 600_000)
})
