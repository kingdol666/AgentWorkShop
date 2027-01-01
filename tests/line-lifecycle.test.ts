import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { DcwNodeRuntime } from '../server/services/workshop/dcw/dcw-runtime'
import type { ModbusConn } from '../server/services/workshop/daq/drivers/modbus-tcp'

process.env.AGENTWORKSHOP_TEST = '1'
process.env.AW_MODE = 'home'
process.env.AW_HOME = mkdtempSync(join(tmpdir(), 'aw-lifecycle-'))
delete process.env.AW_BENCH_MODE
delete process.env.AW_LINE_RUN_COMMANDS
delete process.env.AW_LINE_RUN_COMMANDS_FILE
delete process.env.DAQ_TSDB_URL

const { openWorkshopDb } = await import('../server/services/workshop/db/database')
const { configureAmlRuntime } = await import('../server/services/workshop/aml/runtime')
const { userRepository } = await import('../server/repositories/user.repository')
const { getDcwController } = await import('../server/services/workshop/dcw/dcw-controller')
const { getDcwNodeRepo } = await import('../server/services/workshop/dcw/dcw-node.repo')
const { getDcwProductRepo } = await import('../server/services/workshop/dcw/dcw-product.repo')
const { getDcwLineRepo } = await import('../server/services/workshop/dcw/dcw-line.repo')
const { getDcwRecipeRepo } = await import('../server/services/workshop/dcw/dcw-recipe.repo')
const { DcwNode } = await import('../server/services/workshop/dcw/dcw-node')
const { lineRunCommands } = await import('../server/services/workshop/dcw/line-run-command')
const { __setLiveStateFetcherForTests, __resetLiveStateForTests } = await import('../server/services/workshop/dcw/recipe-write-guard')
const { getActiveLineRun, setActiveLineRun, clearActiveLineRun, bumpTaggedSamples } = await import('../server/services/workshop/dcw/line-run')
const { mockDcwDriver, mockState } = await import('../server/services/workshop/dcw/drivers/mock')
const { getToolApprovals } = await import('../server/services/workshop/agents/tool-approvals')
const { getAgentNodeBindingRepo } = await import('../server/services/workshop/agents/node-bindings.repo')
const { toolLineStop, toolLineStart } = await import('../server/services/workshop/agents/industrial/line-tools')
const { runWithExecutionScope } = await import('../server/services/workshop/agents/execution-scope')

const db = openWorkshopDb(':memory:')
configureAmlRuntime(db)
const ctrl = getDcwController()
const owner = userRepository.create({ name: 'Local', email: 'local@example.invalid', role: 'user', status: 'active', password: 'local-test-only' })
const agent = 'lead'
const channel = 'channel'
const approvals = getToolApprovals()
const deviceStop = () => toolLineStop(agent, { reason: 'local test', request_device_stop: true }, channel)

function fixture(t: TestContext) {
  const line = getDcwLineRepo().create({ name: 'Test', simulated: true })
  const lineId = line.id
  userRepository.setGrant(owner.id, lineId, 'operate', null)
  const ch = { id: channel, lineId, enabled: 1, ownerUserId: owner.id, leadAgentId: agent }
  const lead = { id: agent, channelId: channel, enabled: 1, role: 'lead' }
  const globals = globalThis as { __workshopManager?: unknown }
  globals.__workshopManager = { deps: { repos: { channels: { findById: () => ch }, channelAgents: { findById: () => lead } } } }
  const command = new DcwNode({
    id: 'command-' + lineId, lineId, name: 'K01', templateRef: 'dcw-temp-sp', driver: 'mock',
    min: 0, max: 1, driverConfig: { key: lineId, secret: 'never-on-card' }, readIntervalMs: 0,
  })
  const sp = new DcwNode({
    id: 'sp-' + lineId, lineId, name: 'run_cmd', semantics: '运行命令', templateRef: 'dcw-temp-sp', driver: 'mock',
    min: 0, max: 100, driverConfig: { key: 'sp-' + lineId }, readIntervalMs: 0,
  })
  getDcwNodeRepo().insert(command)
  getDcwNodeRepo().insert(sp)
  const binding = getAgentNodeBindingRepo().bind(agent, command.id, 'dcw', 'manual')
  const product = getDcwProductRepo().create({ name: 'Test', lineId })
  const recipe = getDcwRecipeRepo().create({ name: 'SP', productId: product.id, params: [{ nodeId: sp.id, value: 50 }] })
  const run = getDcwRecipeRepo().createRun(recipe)
  setActiveLineRun({ lineId, runId: run.id, startedAt: run.startedAt, recipeId: recipe.id, recipeName: recipe.name, productId: product.id, productName: product.name, taggedSamples: 0 })
  process.env.AW_LINE_RUN_COMMANDS = JSON.stringify({ [lineId]: command.id })
  mockState.__dcwMockPlc!.set(lineId, 1)
  t.after(() => {
    __resetLiveStateForTests()
    approvals.cancelAllForAgent(agent)
    ctrl.running = true
    clearActiveLineRun(lineId)
    delete globals.__workshopManager
    delete process.env.AW_LINE_RUN_COMMANDS
    delete process.env.AW_LINE_RUN_COMMANDS_FILE
  })
  return { lineId, command, binding, ch, lead, run, recipe, sp }
}

async function cardFor(pending: Promise<{ text: string }>) {
  let result: string | undefined
  void pending.then((r) => {
    result = r.text
  })
  for (let i = 0; i < 200; i++) {
    if (result) assert.fail('Ended before approval: ' + result)
    const card = approvals.listPending(agent)[0]
    if (card) return card
    await new Promise(resolve => setTimeout(resolve, 10))
  }
  assert.fail('Expected a pending approval')
}

test('default close uses the count at close, reports provisional, sends no command even with binding', async (t) => {
  const { lineId } = fixture(t)
  const write = t.mock.method(mockDcwDriver, 'write')
  const pending = toolLineStop(agent, { reason: 'close' }, channel)
  const card = await cardFor(pending)
  assert.match(card.detail, /不发送设备指令/)
  bumpTaggedSamples(lineId, 12)
  approvals.decide(card.id, true, '', owner.id)
  const result = await pending
  assert.match(result.text, /未发送设备指令，设备状态未知。样本暂计 12/)
  assert.equal(ctrl.lineState(lineId).active, false)
  assert.equal(write.mock.callCount(), 0)
})

test('explicit stop requires a separate card, a driver result and a new independent read, never closes', async (t) => {
  const { lineId, run, command } = fixture(t)
  const read = t.mock.method(mockDcwDriver, 'read')
  const write = t.mock.method(mockDcwDriver, 'write')
  const pending = deviceStop()
  const card = await cardFor(pending)
  assert.equal(card.nodeId, command.id)
  assert.deepEqual(card.payload, { schemaVersion: 1, kind: 'line-device-stop', lineId, lineName: 'Test', runId: run.id, nodeId: command.id, nodeName: 'K01', targetValue: 0, reason: 'local test' })
  assert.doesNotMatch(JSON.stringify(card), /never-on-card/)
  assert.equal(write.mock.callCount(), 0)
  approvals.decide(card.id, true, '', owner.id)
  const result = await pending
  assert.equal(result.isError, undefined, result.text)
  assert.match(result.text, /模拟.*独立回读为 0.*实际停稳须另查/)
  assert.equal(ctrl.lineState(lineId).runId, run.id)
  assert.deepEqual(write.mock.calls.map(c => c.arguments[0].eng), [0])
  assert.equal(read.mock.callCount(), 3)
  assert.equal(command.holdBlocked, true)
  assert.equal(mockState.__dcwMockPlc!.get(lineId), 0)
  const attempt = db.prepare('SELECT state, payload_json AS payload FROM dcw_write_attempts WHERE approval_id=?').get(card.id)!
  assert.equal(attempt.state, 'verified')
  assert.equal(JSON.parse(String(attempt.payload)).controlCommand, true)
})

for (const mode of ['deny', 'swap', 'register', 'binding', 'grant', 'pause', 'lease', 'batch', 'lead', 'observe', 'hot file']) {
  test('stop rejects without writing after ' + mode, async (t) => {
    const { lineId, command, binding, ch, lead } = fixture(t)
    const file = join(process.env.AW_HOME!, 'commands.json')
    if (mode === 'hot file') {
      writeFileSync(file, process.env.AW_LINE_RUN_COMMANDS!)
      delete process.env.AW_LINE_RUN_COMMANDS
      process.env.AW_LINE_RUN_COMMANDS_FILE = file
    }
    const write = t.mock.method(mockDcwDriver, 'write')
    let revoked = false
    const scope = { agentId: agent, channelId: channel, signal: new AbortController().signal, assertActive: () => {
      if (revoked) throw new Error('lease revoked')
    } }
    const pending = runWithExecutionScope(scope, deviceStop)
    const card = await cardFor(pending)
    if (mode === 'swap') process.env.AW_LINE_RUN_COMMANDS = '{}'
    if (mode === 'hot file') writeFileSync(file, '{}')
    if (mode === 'register') command.driverConfig.register = 40065
    if (mode === 'binding') getAgentNodeBindingRepo().setMode(binding.id, 'auto')
    if (mode === 'grant') userRepository.setGrant(owner.id, lineId, 'readonly', null)
    if (mode === 'pause') ctrl.stopAll()
    if (mode === 'batch') setActiveLineRun({ ...getActiveLineRun(lineId)!, runId: 'new-run' })
    if (mode === 'lead') lead.role = 'worker'
    if (mode === 'observe') getDcwLineRepo().update(ch.lineId, { controlMode: 'observe' })
    approvals.decide(card.id, mode !== 'deny', '', owner.id)
    if (mode === 'lease') revoked = true
    assert.equal((await pending).isError, true)
    assert.equal(write.mock.callCount(), 0)
    assert.equal(ctrl.lineState(lineId).active, true)
  })
}

for (const fault of ['driver', 'echo', 'stale', 'changed during read']) {
  test('stop leaves window active on ' + fault, async (t) => {
    const { command, lineId, run } = fixture(t)
    const events: unknown[] = []
    ctrl.setBroadcast((key, payload) => {
      if (key === 'dcw.written') events.push(payload)
    })
    t.after(() => ctrl.setBroadcast(null))
    const originalRead = ctrl.readNow.bind(ctrl)
    let writes = 0
    t.mock.method(mockDcwDriver, 'write', async () => {
      writes++
      if (fault === 'driver') throw new Error('simulated outage')
      if (fault !== 'echo') mockState.__dcwMockPlc!.set(lineId, 0)
      return { ok: true, ack: 'readback-verified', raw: 0, readback: 0, message: 'driver ack' }
    })
    t.mock.method(ctrl, 'readNow', async (id: string) => {
      const read = await originalRead(id)
      if (writes && fault === 'stale') read.at = new Date(0).toISOString()
      if (writes && fault === 'changed during read') command.driverConfig.key = 'changed'
      return read
    })
    const pending = deviceStop()
    approvals.decide((await cardFor(pending)).id, true, '', owner.id)
    const result = await pending
    assert.equal(result.isError, true)
    assert.match(result.text, /结果未证实.*未封批/)
    assert.equal(writes, 1)
    assert.equal(events.length, 1)
    assert.equal((events[0] as { ok: boolean }).ok, false)
    assert.equal(ctrl.listHistory().find(h => h.nodeId === command.id)?.ok, false)
    assert.equal(command.lastAckAt, null)
    assert.equal(command.value, null)
    assert.equal(ctrl.lineState(lineId).runId, run.id)
  })
}

test('malformed, ambiguous, missing and untrusted commands reject without fallback', async (t) => {
  const { lineId, command, ch } = fixture(t)
  const write = t.mock.method(mockDcwDriver, 'write')
  const valid = process.env.AW_LINE_RUN_COMMANDS
  for (const value of ['[]', '{', '{"a":"b","a":"c"}', '{"a":"b","c":"b"}', '{"a":2}']) {
    process.env.AW_LINE_RUN_COMMANDS = value
    assert.throws(lineRunCommands)
    assert.equal((await deviceStop()).isError, true)
  }
  delete process.env.AW_LINE_RUN_COMMANDS
  assert.equal((await deviceStop()).isError, true)
  process.env.AW_LINE_RUN_COMMANDS = valid
  ch.ownerUserId = ''
  assert.equal((await deviceStop()).isError, true)
  ch.ownerUserId = owner.id
  command.driver = 'mqtt'
  assert.throws(() => ctrl.runCommandSnapshot(lineId), /Modbus/)
  command.driver = 'mock'
  command.transform = { kind: 'linear', scale: -1, offset: 1 }
  assert.equal((await deviceStop()).isError, true)
  const result = await toolLineStop(agent, { reason: 'malformed', request_device_stop: 'true' as never }, channel)
  assert.equal(result.isError, true)
  assert.equal(approvals.listPending(agent).length, 0)
  assert.equal(ctrl.lineState(lineId).active, true)
  assert.equal(write.mock.callCount(), 0)
})

test('reserved commands reject direct, forged, recipe and rollback writes', async (t) => {
  const { command, run } = fixture(t)
  const write = t.mock.method(mockDcwDriver, 'write')
  for (const source of ['manual', 'agent', 'recipe', 'rollback'] as const)
    await assert.rejects(ctrl.write(command.id, 1, source === 'recipe' ? run.id : null, { source, actor: agent }), /运行命令/)
  await assert.rejects(ctrl.write(command.id, 0, null, { source: 'agent', actor: agent, controlCommand: true, approvalId: 'forged' }), /独立审批/)
  assert.equal(write.mock.callCount(), 0)
})

test('ordinary writes cannot use a Modbus alias or adjacent double-word to reach a reserved register', async (t) => {
  const { command, sp, lineId } = fixture(t)
  command.driver = 'modbus-tcp'
  command.driverConfig = { host: 'example.invalid', register: 40065, dataType: 'uint16' }
  assert.equal(ctrl.runCommandSnapshot(lineId)?.nodeId, command.id)
  sp.driver = command.driver
  const { modbusTcpDcwDriver } = await import('../server/services/workshop/dcw/drivers')
  const driver = t.mock.method(modbusTcpDcwDriver, 'write', async () => {
    throw new Error('must never reach driver')
  })
  for (const [register, dataType] of [[64, 'uint16'], [40064, 'float32']] as const) {
    sp.driverConfig = { host: 'example.invalid', register, dataType }
    assert.throws(() => ctrl.runCommandSnapshot(lineId), /重叠/)
    await assert.rejects(ctrl.write(sp.id, 1), /运行命令/)
  }
  assert.equal(driver.mock.callCount(), 0)
})

for (const mode of ['accepted', 'revoke', 'read timeout']) {
  test('Modbus TCP in-memory connection records delivery evidence after queuing: ' + mode, async (t) => {
    const revoke = mode === 'revoke'
    const { command, lineId, lead } = fixture(t)
    command.driver = 'modbus-tcp'
    command.driverConfig = { host: lineId + '.invalid', register: 40065, dataType: 'uint16' }
    const { modbusKey, modbusPool } = await import('../server/services/workshop/daq/drivers/modbus-tcp')
    const { modbusTcpDcwDriver } = await import('../server/services/workshop/dcw/drivers')
    const key = modbusKey(command.driverConfig)
    let value = 1
    const send = t.mock.fn(async (offset: number, words: number[]) => {
      assert.equal(offset, 64)
      assert.deepEqual(words, [0])
      value = words[0]!
    })
    const read = t.mock.fn(async () => {
      if (mode === 'read timeout' && value === 0) throw new Error('timeout after writeRegisters')
      return { data: [value] }
    })
    const conn = { client: { isOpen: true, writeRegisters: send, readHoldingRegisters: read }, tail: Promise.resolve(), pending: 0, errors: 0, lastUsed: Date.now() } as unknown as ModbusConn
    modbusPool.set(key, conn)
    t.after(() => {
      modbusPool.delete(key)
    })
    const driverWrite = modbusTcpDcwDriver.write
    t.mock.method(modbusTcpDcwDriver, 'write', async (input) => {
      // The connection's previous job settles after the controller has handed off the command.
      conn.tail = Promise.resolve().then(() => {
        if (revoke) lead.enabled = 0
      })
      return driverWrite(input)
    })
    const pending = deviceStop()
    const card = await cardFor(pending)
    approvals.decide(card.id, true, '', owner.id)
    const result = await pending
    assert.equal(!!result.isError, mode !== 'accepted', result.text)
    assert.equal(send.mock.callCount(), revoke ? 0 : 1)
    assert.equal(read.mock.callCount(), revoke ? 2 : mode === 'read timeout' ? 3 : 4)
    assert.equal(db.prepare('SELECT state FROM dcw_write_attempts WHERE approval_id=?').get(card.id)?.state, revoke ? 'not_sent' : mode === 'read timeout' ? 'unknown' : 'verified')
    assert.equal(ctrl.lineState(lineId).active, true)
  })
}

for (const matches of [true, false]) {
  test('hold waits for independent verification after a driver ACK, matching read: ' + matches, async (t) => {
    const { sp, run } = fixture(t)
    sp.driver = 'modbus-tcp'
    sp.driverConfig = { host: sp.id + '.invalid', register: 40091, dataType: 'uint16' }
    sp.holdIntervalMs = 3_600_000
    const { modbusTcpDcwDriver } = await import('../server/services/workshop/dcw/drivers')
    const write = t.mock.method(modbusTcpDcwDriver, 'write', async () => ({
      ok: true, raw: 50, readback: 50, ack: 'readback-verified' as const, message: 'driver ACK',
    }))
    const entered = Promise.withResolvers<undefined>()
    const release = Promise.withResolvers<undefined>()
    t.mock.method(modbusTcpDcwDriver, 'read', async () => {
      entered.resolve(undefined)
      await release.promise
      return { ok: true, raw: matches ? 50 : 51, eng: matches ? 50 : 51, message: 'independent read' }
    })
    const pending = ctrl.write(sp.id, 50, run.id, { source: 'recipe', actor: 'operator' })
    await Promise.race([entered.promise, pending.then(() => assert.fail('expected independent read'))])
    const rt = (ctrl as unknown as { runtimes: Map<string, DcwNodeRuntime> }).runtimes.get(sp.id)!
    try {
      rt.tick(Date.now() + 3_600_001)
      await new Promise(resolve => setImmediate(resolve))
      assert.equal(write.mock.callCount(), 1, 'heartbeat sent a write during independent verification')
      assert.equal(sp.holdBlocked, true)
    }
    finally { release.resolve(undefined) }
    const result = await pending
    assert.equal(result.ok, matches)
    assert.equal(sp.holdBlocked, !matches)
    assert.equal(sp.state, matches ? 'ok' : 'error')
    rt.tick(Date.now() + 7_200_002)
    await new Promise(resolve => setImmediate(resolve))
    assert.equal(write.mock.callCount(), matches ? 2 : 1, 'heartbeat must require successful independent verification')
  })
}

for (const change of ['none', 'trip', 'swap', 'close', 'takeover', 'new command']) {
  test('hold requires a verified write in the current batch and a fresh field gate: ' + change, async (t) => {
    const { sp, run, recipe, lineId } = fixture(t)
    sp.holdIntervalMs = 3_600_000
    const write = t.mock.method(mockDcwDriver, 'write', async input => ({
      ok: true, raw: input.eng, readback: input.eng, ack: 'readback-verified' as const, message: 'verified',
    }))
    assert.equal((await ctrl.write(sp.id, 50, run.id, { source: 'recipe', actor: 'operator' })).ok, true)
    const rt = (ctrl as unknown as { runtimes: Map<string, DcwNodeRuntime> }).runtimes.get(sp.id)!
    if (change === 'takeover') {
      ctrl.lineStop(lineId)
      const next = await ctrl.lineStart(lineId, recipe.id)
      assert.notEqual(next.id, run.id)
      assert.equal(next.results.length, 0)
    }
    const resume = Promise.withResolvers<undefined>()
    const check = t.mock.fn(async () => {
      await resume.promise
      return { snapshot: { ts: Date.now(), state: 3, link: { state: 'ok' }, tripCode: change === 'trip' ? 7 : 0 } }
    })
    __setLiveStateFetcherForTests(check)
    rt.tick(Date.now() + 3_600_001)
    if (change === 'swap') ctrl.patch(sp.id, { driverConfig: { key: 'changed' } })
    if (change === 'close') ctrl.lineStop(lineId)
    if (change === 'new command') process.env.AW_LINE_RUN_COMMANDS = JSON.stringify({ [lineId]: sp.id })
    resume.resolve(undefined)
    await new Promise(resolve => setImmediate(resolve))
    assert.equal(check.mock.callCount(), change === 'takeover' ? 0 : 1)
    assert.equal(write.mock.callCount(), change === 'none' ? 2 : 1)
  })
}

for (const change of ['register', 'parameter', 'none']) {
  test(`opening a batch keeps the approved targets while the first parameter is in flight: ${change}`, async (t) => {
    const { lineId, recipe, sp, command } = fixture(t)
    ctrl.lineStop(lineId)
    delete process.env.AW_LINE_RUN_COMMANDS
    const multi = getDcwRecipeRepo().create({
      name: 'Multi', productId: recipe.productId,
      params: [{ nodeId: sp.id, value: 50 }, { nodeId: command.id, value: 0 }],
    })
    const original = mockDcwDriver.write
    const write = t.mock.method(mockDcwDriver, 'write', async (input: Parameters<typeof original>[0]) => {
      const sent = original(input)
      if (input.driverConfig.key === sp.id) {
        if (change === 'register') ctrl.patch(command.id, { driverConfig: { key: 'unapproved-' + lineId } })
        if (change === 'parameter') multi.params[1]!.value = 1
      }
      return sent
    })
    const pending = toolLineStart(agent, { reason: 'approved targets', recipe_id: multi.id }, channel)
    const card = await cardFor(pending)
    approvals.decide(card.id, true, '', owner.id)
    const result = await pending
    assert.deepEqual(write.mock.calls.map(c => c.arguments[0].eng), change === 'none' ? [50, 0] : [50], result.text)
    assert.equal(mockState.__dcwMockPlc!.has('unapproved-' + lineId), false)
    if (change !== 'none') {
      assert.equal(result.isError, true)
      assert.match(result.text, /开批参数或节点绑定已变更/)
    }
  })
}

test('bound open only takes over sampling after reading 1 and never cold starts or resends', async (t) => {
  const { lineId, recipe } = fixture(t)
  ctrl.lineStop(lineId)
  const write = t.mock.method(mockDcwDriver, 'write')
  for (const value of [0, 2, undefined]) {
    if (value === undefined) mockState.__dcwMockPlc!.delete(lineId)
    else mockState.__dcwMockPlc!.set(lineId, value)
    await assert.rejects(ctrl.lineStart(lineId, recipe.id), /回读/)
    assert.equal(ctrl.lineState(lineId).active, false)
  }
  mockState.__dcwMockPlc!.set(lineId, 1)
  const pending = toolLineStart(agent, { reason: 'takeover', recipe_id: recipe.id }, channel)
  const card = await cardFor(pending)
  assert.match(card.detail, /仅接管采集.*不下发参数/)
  approvals.decide(card.id, true, '', owner.id)
  const result = await pending
  assert.equal(result.isError, undefined, result.text)
  assert.match(result.text, /接管采集.*未下发配方/)
  assert.equal(write.mock.callCount(), 0)
  assert.equal(ctrl.lineState(lineId).active, true)
})
