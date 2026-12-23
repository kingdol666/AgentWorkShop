/**
 * CLI 模块装载守卫
 *
 * 2026-12-08 实测踩到:cli/infra.mjs 里一个 import 路径多写了一级,模块装载失败后指令注册表
 * 静默跳过它 —— `aw start` 直接变成"未知指令: start",而全部单测照样绿(没有一条测试
 * 导入过 CLI 模块)。这里把 cli/ 下的每个模块都真实 import 一遍,指令还要有 meta + run。
 */
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { createServer, type Server } from 'node:net'
import { test } from 'node:test'
import { daqPreflight } from '../cli/infra.mjs'
import { nodeRuntimeRange, supportsNodeRuntime } from '../cli/core/meta.mjs'

const ROOT = process.cwd()

/** 必须在册的核心指令:少一个用户就少一条入口 */
const CORE_COMMANDS = ['start', 'stop', 'build', 'dev', 'doctor', 'home', 'config', 'status']

function modulesUnder(dir: string): string[] {
  return readdirSync(join(ROOT, dir), { withFileTypes: true })
    .filter(e => e.isFile() && e.name.endsWith('.mjs'))
    .map(e => join(dir, e.name))
}

const CLI_MODULES = [
  ...modulesUnder('cli'),
  ...modulesUnder('cli/core'),
  ...modulesUnder('cli/commands'),
  ...modulesUnder('shared/daq'),
  'scripts/home-bootstrap.mjs',
  'shared/config/home.mjs',
]

test('cli/ 与 shared/daq/ 下的模块都能真实装载', async () => {
  assert.ok(CLI_MODULES.length > 20, `只找到 ${CLI_MODULES.length} 个模块`)
  const broken: string[] = []
  for (const rel of CLI_MODULES) {
    try {
      await import(new URL(`file://${join(ROOT, rel).replace(/\\/g, '/')}`).href)
    }
    catch (err) {
      broken.push(`${rel}: ${(err as Error).message.split('\n')[0]}`)
    }
  }
  assert.deepEqual(broken, [])
})

test('每条指令都有 meta 与 run;核心指令一个不少', async () => {
  const names: string[] = []
  for (const rel of modulesUnder('cli/commands')) {
    const mod = await import(new URL(`file://${join(ROOT, rel).replace(/\\/g, '/')}`).href) as { meta?: { name?: string }, run?: unknown }
    assert.ok(mod.meta?.name, `${rel} 缺 meta.name`)
    assert.equal(typeof mod.run, 'function', `${rel} 缺 run()`)
    names.push(mod.meta!.name!)
  }
  const missing = CORE_COMMANDS.filter(n => !names.includes(n))
  assert.deepEqual(missing, [], `核心指令不在册:${missing.join(', ')}`)
})

test('CLI 运行时版本门槛与 engines.node 一致', () => {
  const { engines } = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'))
  assert.equal(nodeRuntimeRange, engines.node)
  for (const version of ['22.19.0', '23.11.1', '24.0.0', '24.10.9', '24.11.0-rc.0', '25.0.0']) {
    assert.equal(supportsNodeRuntime(version), false, version)
  }
  for (const version of ['24.11.0', '24.19.0', '26.0.0']) {
    assert.equal(supportsNodeRuntime(version), true, version)
  }
})

// ─── aw start 的数采前置检查(只探测,不拉起) ────────────────────────────────

/**
 * 借用一个系统分配的空闲回环端口起监听夹具。
 * 不复用硬编码端口(18830 等):本机活服务可能已占用,硬编码监听会 EADDRINUSE 升级为
 * uncaughtException。listen 失败(占用/无权限)显式 reject 给断言,不挂成未捕获异常。
 */
async function withListener(fn: (port: number) => Promise<void>): Promise<void> {
  const server = createServer()
  const port = await new Promise<number>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      resolve((server.address() as { port: number }).port)
    })
  })
  try {
    await fn(port)
  }
  finally {
    await new Promise<void>(resolve => server.close(() => resolve()))
  }
}

test('内置模式:不探端口、不查 Docker,直接通过', async () => {
  const r = await daqPreflight({ daq: { 'daq.mode': 'embedded' }, configRoot: ROOT, dataDir: null })
  assert.equal(r.embedded, true)
  assert.equal(r.ok, true)
  assert.deepEqual(r.docker, { ok: false, version: null })
})

test('做过端口规划的实例:探的是规划后的端口;未全连通时交给服务端拉起,自己不起 compose', async (t) => {
  const dataDir = join(ROOT, '.runtime-test-plan-' + process.pid)
  const { mkdirSync, writeFileSync, rmSync } = await import('node:fs')
  mkdirSync(dataDir, { recursive: true })
  t.after(() => rmSync(dataDir, { recursive: true, force: true }))
  await withListener(async (mqttPort) => {
    // 规划:MQTT 落在系统分配的空闲回环端口(避免硬编码端口撞上本机活服务);Timescale 仍规划到另一端口
    writeFileSync(join(dataDir, 'daq-infra-plan.json'), JSON.stringify({ version: 1, cfgPorts: { mqtt: 1883, timescale: 5432, objectstore: 9000 }, ports: { mqtt: mqttPort, timescale: 15432, objectstore: 9000 } }))
    const r = await daqPreflight({ daq: { 'daq.mode': 'auto' }, configRoot: ROOT, dataDir })
    assert.equal(r.mqtt.port, mqttPort)
    assert.equal(r.mqtt.online, true)
    assert.equal(r.timescale.port, 15432)
    // 15432 上没人听(除非本机恰好有服务:那就当它在线,不影响下面的断言)
    assert.equal(r.ok, r.timescale.online)
    assert.equal(r.planned, true)
    assert.equal(r.persisted, true)
    // 没全连通 + 本机有 Docker + 策略允许 → 标记交棒,不再自己 compose up
    assert.equal(r.deferred, !r.ok && r.docker.ok)
  })
})

test('运维要求只直连(never):未连通也不交给服务端拉起', async () => {
  const r = await daqPreflight({ daq: { 'daq.mode': 'auto', 'daq.startInfrastructure': 'never' }, configRoot: ROOT, dataDir: null })
  assert.notEqual(r.deferred, true)
  assert.notEqual(r.pulled, true)
})

test('没有落盘的规划:端口通只算"地址可连通",不据此报依赖就绪(可能是本机自己的数据库或别的项目的容器)', async () => {
  // 2026-12-08 安装包实测:本机 5432 是别的项目的 Timescale、1883 是另一套 AgentWorkShop 的容器,
  // 预检照样打 ✔"数采依赖就绪",而服务端随后把它们让开、在别的端口拉起自己的栈
  const first = createServer()
  const second = createServer()
  await new Promise<void>(resolve => first.listen(0, '127.0.0.1', () => resolve()))
  await new Promise<void>(resolve => second.listen(0, '127.0.0.1', () => resolve()))
  try {
    const portOf = (s: Server) => (s.address() as { port: number }).port
    const daq = { 'daq.mode': 'auto', 'daq.mqtt.port': portOf(first), 'daq.timescale.port': portOf(second) }
    const r = await daqPreflight({ daq, configRoot: ROOT, dataDir: null })
    assert.equal(r.ok, true)
    assert.equal(r.persisted, false)
    assert.equal(r.planned, false)
  }
  finally {
    await new Promise<void>(resolve => first.close(() => resolve()))
    await new Promise<void>(resolve => second.close(() => resolve()))
  }
})
