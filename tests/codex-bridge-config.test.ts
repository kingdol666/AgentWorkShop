import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { register } from 'node:module'

register(new URL('../scripts/_audit/ts-resolve-hook.mjs', import.meta.url))
process.env.AGENTWORKSHOP_TEST = '1'
process.env.AW_MODE = 'home'
const root = mkdtempSync(join(tmpdir(), 'aw-codex-config-test-'))
process.env.AW_HOME = root
process.env.HOME = root
const { CodexAgentImpl } = await import('../server/services/workshop/agents/codex-agent')
const { StdioJsonRpcClient } = await import('../server/services/workshop/agents/adapters/stdio-jsonrpc')
const { runWithExecutionScope } = await import('../server/services/workshop/agents/execution-scope')
const { openMcpDispatchTurn } = await import('../server/services/workshop/agents/mcp-dispatch-turn')

class CodexProbe extends CodexAgentImpl {
  configure() { return this.writeCodexHomeConfig() }
  get currentThread() { return this.threadId }
  async launch() {
    await this.startClient()
    return JSON.parse(this.threadId!) as Record<string, string>
  }
}

test('Codex app-server receives fresh bridge env every launch and migrates the static legacy section', async () => {
  const codexHome = mkdtempSync(join(root, 'specific-home-'))
  const path = join(codexHome, 'config.toml')
  const userConfig = 'model_provider = "my-provider"\r\n[mcp_servers.keep]\r\ncommand = "keep"\r\n'
  const nextTable = '[model_providers.my-provider]\r\nname = "Another provider"\r\n'
  writeFileSync(path, userConfig + [
    '[mcp_servers.aw]', 'command = "obsolete-node"', 'args = ["stale/aw-mcp-bridge.mjs"]',
    'required = true', '[mcp_servers.aw.env]', 'AW_AGENT_TOKEN = "old-static-secret"',
    'AW_BASE_URL = "http://127.0.0.1:9999"', 'AW_AGENT_ID = "old-id"', nextTable,
  ].join('\r\n'))

  // A stdio app-server probe echoes only the test process environment selected below.
  const commandFile = join(root, 'probe.cjs')
  writeFileSync(commandFile, [
    'const reader = require("node:readline").createInterface({ input: process.stdin })',
    'reader.on("line", line => {',
    '  const { id, method } = JSON.parse(line)',
    '  if (id == null) return',
    '  const keys = ["CODEX_HOME", "AW_AGENT_TOKEN", "AW_AGENT_ID", "AW_BASE_URL", "AW_MCP_DISPATCH_TURN"]',
    '  const env = Object.fromEntries(keys.map(k => [k, process.env[k]]))',
    '  const result = method === "thread/start" ? { thread: { id: JSON.stringify(env) } } : {}',
    '  process.stdout.write(JSON.stringify({ id, result }) + "\\n")',
    '})',
  ].join('\n'))
  const agentId = 'id-for-rotation'
  let lastTurn = ''
  for (const port of [5101, 5102]) {
    const token = 'rotated-token-' + port
    const baseUrl = 'http://127.0.0.1:' + port
    const mcpBridgePath = join(root, 'custom bridge ' + port + '.mjs')
    const agent = new CodexProbe({
      agentId, codexHome, token, baseUrl, mcpBridgePath, effort: 'high',
      command: process.execPath, args: [commandFile],
    })
    const controller = new AbortController()
    const scope = {
      agentId, channelId: 'channel', taskId: 'task', assignmentGeneration: 1, executionLeaseId: 'lease',
      signal: controller.signal, assertActive: () => {},
    }
    openMcpDispatchTurn(scope, 'session', 'worker', async () => ({ text: 'ok' }))
    try {
      const env = await runWithExecutionScope(scope, () => agent.launch())
      assert.equal(env.CODEX_HOME, codexHome)
      assert.equal(env.AW_AGENT_ID, agentId)
      assert.equal(env.AW_AGENT_TOKEN, token)
      assert.equal(env.AW_BASE_URL, baseUrl)
      assert.ok(env.AW_MCP_DISPATCH_TURN)
      assert.notEqual(env.AW_MCP_DISPATCH_TURN, lastTurn)
      lastTurn = env.AW_MCP_DISPATCH_TURN
      const config = readFileSync(path, 'utf8')
      assert.ok(config.includes(userConfig + nextTable))
      assert.ok(config.includes('args = [' + JSON.stringify(mcpBridgePath) + ']'))
      assert.equal(config.match(/\[mcp_servers\.aw\]/g)?.length, 1)
      assert.equal(config.match(/^model_reasoning_effort = "high"/gm)?.length, 1)
      assert.match(config, /^env_vars = .*"AW_BASE_URL".*"AW_AGENT_ID".*"AW_AGENT_TOKEN".*"AW_MCP_DISPATCH_TURN"/m)
      assert.doesNotMatch(config, /old-static-secret|old-id|obsolete-node|rotated-token|127\.0\.0\.1|id-for-rotation|mcp_servers\.aw\.env/)
      assert.ok(!config.includes(lastTurn))
      assert.equal(agent.configure().AW_MCP_DISPATCH_TURN, undefined)
      assert.equal(readFileSync(path, 'utf8'), config)
    }
    finally {
      controller.abort()
      await agent.dispose()
    }
    assert.ok(existsSync(path), 'explicit user home survives disposal')
  }
})

test('automatic homes isolate agents with a common prefix without modifying the seed', async () => {
  const seed = join(root, '.codex')
  mkdirSync(seed, { recursive: true })
  const original = 'model = "seed"\n'
  writeFileSync(join(seed, 'config.toml'), original)
  const first = new CodexProbe({ agentId: 'sameprefix-1' })
  const second = new CodexProbe({ agentId: 'sameprefix-2' })
  const home = first.configure().CODEX_HOME!
  assert.equal(first.configure().CODEX_HOME, home)
  const other = second.configure().CODEX_HOME!
  assert.notEqual(other, home)
  assert.ok(readFileSync(join(home, 'config.toml'), 'utf8').startsWith(original))
  await Promise.all([first.dispose(), second.dispose()])
  assert.ok(!existsSync(home) && !existsSync(other))
  assert.equal(readFileSync(join(seed, 'config.toml'), 'utf8'), original)
})

test('a user-managed server named aw is left intact and receives no automatic credentials', () => {
  const codexHome = mkdtempSync(join(root, 'foreign-home-'))
  const path = join(codexHome, 'config.toml')
  const original = '[mcp_servers.aw]\ncommand = "foreign-server"\n'
  writeFileSync(path, original)
  assert.throws(() => new CodexProbe({ agentId: 'worker', codexHome }).configure(), /其他名为 aw/)
  assert.equal(readFileSync(path, 'utf8'), original)
})

for (const failure of ['initialize', 'thread/start', 'missing-id']) {
  test(`Codex releases the process and credentials after ${failure} failure, then retries cleanly`, async (t) => {
    const script = join(root, 'retry.cjs')
    const pidFile = join(root, failure.replace('/', '-') + '.pid')
    writeFileSync(script, [
      'const fs = require("node:fs")',
      'const [stage, file] = process.argv.slice(2)',
      'const retry = fs.existsSync(file)',
      'fs.writeFileSync(file, String(process.pid))',
      'const reader = require("node:readline").createInterface({ input: process.stdin })',
      'reader.on("line", line => {',
      '  const { id, method } = JSON.parse(line)',
      '  if (id == null) return',
      '  const error = !retry && method === stage ? { code: -1, message: "rejected" } : undefined',
      '  const result = retry ? { thread: { id: "{}" } } : {}',
      '  process.stdout.write(JSON.stringify(error ? { id, error } : { id, result }) + "\\n")',
      '})',
    ].join('\n'))
    const seed = join(root, '.codex')
    mkdirSync(seed, { recursive: true })
    writeFileSync(join(seed, 'auth.json'), '{}')
    const agent = new CodexProbe({ agentId: 'retry', command: process.execPath, args: [script, failure, pidFile] })
    t.after(() => agent.dispose())
    const exits = t.mock.method(StdioJsonRpcClient.prototype, 'onExit')
    const oldHome = agent.configure().CODEX_HOME!
    assert.ok(existsSync(join(oldHome, 'auth.json')))
    await assert.rejects(agent.launch(), failure === 'missing-id' ? /未返回 thread id/ : /rejected/)
    const pid = Number(readFileSync(pidFile, 'utf8'))
    assert.throws(() => process.kill(pid, 0), { code: 'ESRCH' })
    assert.equal(agent.getProcessInfo(), null)
    assert.equal(agent.currentThread, null)
    assert.equal(existsSync(oldHome), false)
    const home = agent.configure().CODEX_HOME!
    assert.notEqual(home, oldHome)
    await agent.launch()
    exits.mock.calls[0]!.arguments[0](0)
    assert.equal(agent.currentThread, '{}')
    assert.ok(existsSync(join(home, 'auth.json')))
    await agent.dispose()
    assert.equal(existsSync(home), false)
    assert.ok(existsSync(join(seed, 'auth.json')))
  })
}

test('a failed preparation removes only the auto-created home', async () => {
  const agent = new CodexProbe({ agentId: 'preparation', command: process.execPath })
  const home = agent.configure().CODEX_HOME!
  writeFileSync(join(home, 'config.toml'), '[mcp_servers.aw]\ncommand = "foreign-server"\n')
  await assert.rejects(agent.launch(), /其他名为 aw/)
  assert.equal(existsSync(home), false)
})
