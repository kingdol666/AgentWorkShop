import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createServer } from 'node:net'
import { test } from 'node:test'
import { daqPreflight, probeTcp } from '../cli/infra.mjs'

const base = { configRoot: process.cwd(), dataDir: null }

test('preflight defaults to embedded and ignores an empty mode override', async () => {
  const result = await daqPreflight({ ...base, env: { AW_DAQ_MODE: ' ' }, daq: {} })
  assert.ok('embedded' in result && result.embedded)
  assert.equal(result.ok, true)
  assert.equal(result.deferred, false)
  assert.equal(result.pulled, false)
})

test('explicit external URLs take precedence and bypass container planning without exposing credentials', async (t) => {
  const server = createServer(s => s.end())
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })
  t.after(() => server.close())
  const addr = server.address()
  assert.ok(addr && typeof addr === 'object')
  const url = '127.0.0.1:' + addr.port
  const result = await daqPreflight({
    ...base,
    env: { DAQ_MQTT_URL: 'mqtt://user:fixture-only@' + url, DAQ_TSDB_URL: 'postgres://user:fixture-only@' + url + '/aw' },
    daq: { 'daq.mode': 'embedded' },
  })
  assert.ok('mode' in result && result.mqtt && result.timescale)
  assert.equal(result.mqtt.port, addr.port)
  assert.equal(result.timescale.port, addr.port)
  assert.equal(result.ok, true)
  assert.equal(result.deferred, false)
  assert.equal(result.persisted, false)
  assert.equal(JSON.stringify(result).includes('fixture-only'), false)
})

test('invalid external endpoints fail closed without attempting Docker or leaking the supplied URL', async () => {
  const result = await daqPreflight({
    ...base, env: { DAQ_TSDB_URL: 'invalid-fixture-only', DAQ_MQTT_URL: 'mqtt://bad:70001' },
    daq: { 'daq.mode': 'auto' },
  })
  assert.equal(result.ok, false)
  assert.equal(result.deferred, false)
  assert.equal(result.docker.ok, false)
  assert.ok('timescale' in result && result.timescale && 'online' in result.timescale)
  assert.equal(result.timescale.online, false)
  assert.equal(JSON.stringify(result).includes('fixture-only'), false)
  assert.equal(await probeTcp(70000), 'offline')
})

test('auto preflight honours a previous fallback without overriding explicit external endpoints', async (t) => {
  const dataDir = mkdtempSync(join(tmpdir(), 'aw-auto-test-'))
  t.after(() => rmSync(dataDir, { recursive: true, force: true }))
  writeFileSync(join(dataDir, 'daq-embedded-fallback.json'), '{}')
  const options = { ...base, dataDir, daq: { 'daq.mode': 'auto' } }
  const local = await daqPreflight({ ...options, env: {} })
  assert.ok('embedded' in local && local.embedded)
  const explicit = await daqPreflight({ ...options, env: { DAQ_MQTT_URL: 'invalid', DAQ_TSDB_URL: 'invalid' } })
  assert.equal(explicit.ok, false)
  assert.ok('mode' in explicit && explicit.mode === 'external')
})
