// MCP 适配插件安全核心纯函数单测:不启动真实模拟器、不杀任何进程、不碰真实插件目录。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync, existsSync, readFileSync, rmSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { SimManager } from '../mcp/sim-manager.mjs'
import {
  validateSimPort,
  brokerPortFor,
  causalHook,
  fromBlueprintSpec,
  buildNodePayloads,
  evaluateLiveness,
} from '../mcp/sim-twin.mjs'
import {
  writePluginFile,
  readPluginFile,
  scaffoldPluginFiles,
  touchPluginsState,
} from '../mcp/plugin-dev.mjs'
import { createHostBag } from '../mcp/host-bag.mjs'

function tmpDir(prefix: string): string {
  return mkdtempSync(join(tmpdir(), prefix))
}

test('影子模拟器端口数学窗口:4006..4056 且排除共享 4010', () => {
  assert.equal(validateSimPort(4005).ok, false)
  assert.equal(validateSimPort(4006).ok, true)
  assert.equal(brokerPortFor(4006), 14830)
  assert.equal(validateSimPort(4010).ok, false, '共享 4010 绝不作为托管影子端口')
  assert.equal(validateSimPort(4056).ok, true)
  assert.equal(brokerPortFor(4056), 64830)
  assert.equal(validateSimPort(4057).ok, false, '4057 broker=65830 溢出 65535')
  assert.equal(validateSimPort(4060).ok, false)
})

test('SimManager.stop 对非托管与 nonce/pid 不符目标绝不执行杀进程', async () => {
  const root = tmpDir('aw-sim-reg-')
  try {
    const fakeFetch: typeof fetch = (async (_url: string) => ({
      ok: true,
      status: 200,
      headers: { get: () => 'application/json' },
      json: async () => ({ code: 0, message: 'ok', data: { nonce: 'other-nonce', pid: 999999, simPort: 4020 } }),
    })) as unknown as typeof fetch

    const mgr = new SimManager({ shadowRoot: root, fetchImpl: fakeFetch }) as unknown as {
      stop: (o: { port: number }) => Promise<{ stopped: boolean, reason?: string, alreadyDown?: boolean }>
    }
    // 直接预写注册表项(模拟曾拉起过 pid=12345 的实例)
    writeFileSync(join(root, 'registry.json'), JSON.stringify({
      4020: { port: 4020, brokerPort: brokerPortFor(4020), pid: 12345, nonce: 'expected-nonce', simBase: 'http://127.0.0.1:4020', shadowDir: join(root, 'sim-4020') },
    }))

    const nonManaged = await mgr.stop({ port: 4010 })
    assert.equal(nonManaged.stopped, false)
    assert.equal(nonManaged.reason, 'not-managed')

    const mismatch = await mgr.stop({ port: 4020 })
    assert.equal(mismatch.stopped, false)
    assert.equal(mismatch.reason, 'nonce-or-pid-mismatch')
  }
  finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('sim-twin 纯函数:引号信号名 hook 可编译、首拍无 NaN、预检先于写入拦截坏蓝图', () => {
  const tricky = 'it\'s-sp\\x'
  const h = causalHook({ base: 10, tau: 5, noise: 0.2, follows: [{ sp: 'ref', gain: 0.5 }] }, 10, { ref: 20 }, { [tricky]: 'ref' })
  assert.deepEqual(h.unresolved, [])
  const fn = new Function('now', 'dt', 'prev', 'state', 'vars', 'min', 'max', 'rand', `"use strict";\n${h.code}`) as (...a: unknown[]) => number
  const st: Record<string, unknown> = {}
  const first = fn(0, 0, 0, st, { ref: 22 }, 0, 100, Math.random)
  assert.ok(Number.isFinite(first), '首拍 state.v undefined 不得产 NaN')

  assert.throws(() => fromBlueprintSpec({ devices: [{ protocol: 'modbus-tcp', signals: [{ id: 'a', min: 10, max: 10 }] }] }), /min|max|量程/)

  const bp = fromBlueprintSpec({
    devices: [{
      protocol: 'mqtt',
      signals: [
        { id: 'p-sp', name: '功率SP', kind: 'sp', min: 0, max: 100, initial: 50 },
        { id: 'p-pv', name: '功率PV', kind: 'pv', min: 0, max: 120, dynamics: { base: 10, follows: [{ sp: '不存在的SP', gain: 1 }] } },
      ],
    }],
  })
  assert.throws(() => buildNodePayloads(bp.devices, { mqttPort: 42830 }), /未解析|不存在的SP|follows/i)

  const okBp = fromBlueprintSpec({
    devices: [{
      protocol: 'mqtt',
      signals: [
        { id: 'p-sp', name: '功率SP', kind: 'sp', min: 0, max: 100, initial: 50 },
        { id: 'p-pv', name: '功率PV', kind: 'pv', min: 0, max: 120, dynamics: { base: 20, tau: 6, noise: 0.5, follows: [{ sp: '功率SP', gain: 0.4 }] } },
      ],
    }],
  })
  const built = buildNodePayloads(okBp.devices, { mqttPort: 42830 })
  assert.equal(built.payloads.length, 1)
  const mqttNode = built.payloads[0] as { config: { topics: Array<{ payloadTemplate: string }> }, signals: Array<{ strategy: { kind: string, code?: string } }> }
  assert.ok(mqttNode.config.topics[0].payloadTemplate.includes('${value}'), 'MQTT payloadTemplate 必须保留字面量 ${value}')

  const before = [{ id: 'd1', signals: [{ id: 'pv1', value: 1, strategy: { kind: 'hook' } }] }]
  const after = [{ id: 'd1', signals: [{ id: 'pv1', value: 2, strategy: { kind: 'hook' } }] }]
  assert.equal(evaluateLiveness(before, after, ['d1']).pass, true)
  assert.equal(evaluateLiveness(before, before, ['d1']).pass, false)
})

test('plugin-dev 受控写入:目录逃逸/坏语法/自保护零落盘,合法 scaffold 可装载并注册工具路由', async () => {
  const root = tmpDir('aw-pdev-root-')
  const outside = tmpDir('aw-pdev-outside-')
  try {
    // 预种 symlink 目录指向外部目录
    mkdirSync(join(root, 'sym-link'), { recursive: true })
    rmSync(join(root, 'sym-link'), { recursive: true, force: true })
    symlinkSync(outside, join(root, 'sym-link'), process.platform === 'win32' ? 'junction' : 'dir')

    assert.throws(() => writePluginFile({ projectDir: root, name: '../evil', file: 'index.mjs', content: 'export default {}' }))
    assert.throws(() => writePluginFile({ projectDir: root, name: 'ok-name', file: '../evil.mjs', content: 'x' }))
    assert.throws(() => writePluginFile({ projectDir: root, name: 'ok-name', file: 'evil.ts', content: 'x' }))
    assert.throws(() => writePluginFile({ projectDir: root, name: 'mcp-adapter', file: 'index.mjs', content: 'export default { name: "mcp-adapter" }' }))
    assert.throws(() => writePluginFile({ projectDir: root, name: 'sym-link', file: 'index.mjs', content: 'export default { name: "sym-link" }' }))
    assert.throws(() => writePluginFile({ projectDir: root, name: 'bad-js', file: 'index.mjs', content: 'export default { broken: ;;; (' }))

    assert.equal(existsSync(join(root, 'bad-js', 'index.mjs')), false, '坏语法文件绝不写入目标目录')
    assert.equal(existsSync(join(outside, 'index.mjs')), false, 'symlink 逃逸目标目录零写入')

    const files = scaffoldPluginFiles({ name: 'demo-probe', title: '探针', description: '测试插件' }) as Record<string, string>
    for (const [fname, content] of Object.entries(files)) {
      writePluginFile({ projectDir: root, name: 'demo-probe', file: fname, content })
    }
    const mod = await import(`file:///${join(root, 'demo-probe', 'index.mjs').replace(/\\/g, '/')}?t=${Date.now()}`)
    assert.equal(mod.default.name, 'demo-probe')
    const routes: string[] = []
    const tools: Array<{ name: string, handler: (a: unknown, c: unknown) => { text: string } }> = []
    await mod.default.setup({
      logger: { info() {}, warn() {}, error() {} },
      route: (m: string, p: string, _h: unknown) => {
        routes.push(`${m} ${p}`)
        return true
      },
      omp: {
        registerTool: (t: typeof tools[number]) => {
          tools.push(t)
        },
      },
      config: { get: () => undefined },
      onDispose: () => {},
      kv: { get: () => null, set: () => {} },
    })
    assert.ok(routes.some(r => r.includes('/ping')), `scaffold 应注册 /ping 路由,实际 ${routes}`)
    assert.ok(tools.length >= 1, 'scaffold 应注册示例 omp 工具')
    assert.equal(typeof tools[0].handler({}, {}).text, 'string', '工具 handler 必须返回 { text }')
    assert.ok(readPluginFile({ projectDir: root, name: 'demo-probe', file: 'index.mjs' }).includes('demo-probe'))

    const statePath = join(root, 'plugins-state.json')
    writeFileSync(statePath, JSON.stringify({ version: 1, disabled: ['keep-me'] }))
    touchPluginsState(statePath)
    const stAfter = JSON.parse(readFileSync(statePath, 'utf8'))
    assert.deepEqual(stAfter.disabled, ['keep-me'], 'touch 热重载绝不改动 disabled 启停数组')
  }
  finally {
    rmSync(root, { recursive: true, force: true })
    rmSync(outside, { recursive: true, force: true })
  }
})

test('createHostBag 统一工厂:simManager getter 正常返回且开关闭包动态生效', () => {
  const root = tmpDir('aw-hostbag-')
  try {
    let writeFlag = false
    const bag = createHostBag({
      dataDir: root,
      canWritePluginFiles: () => writeFlag,
      allowSharedSimWrite: false,
      simDefaultBase: () => 'http://127.0.0.1:4099',
    })
    assert.ok(bag.simManager instanceof SimManager)
    assert.equal(bag.canWritePluginFiles(), false)
    writeFlag = true
    assert.equal(bag.canWritePluginFiles(), true)
    assert.equal(bag.allowSharedSimWrite(), false)
    assert.equal(bag.simDefaultBase(), 'http://127.0.0.1:4099')
    assert.ok(typeof bag.projectPluginsDir() === 'string' && bag.projectPluginsDir().endsWith('plugins'))
    assert.ok(bag.pluginsStatePath().endsWith('plugins-state.json'))
  }
  finally {
    rmSync(root, { recursive: true, force: true })
  }
})
