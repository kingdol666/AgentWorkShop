/**
 * 数采依赖编排的服务端流程 —— ensureDaqInfrastructure(docker 模式)
 *
 * docker compose 一律注入假的执行器(不调 docker、不建容器);需要"端口被占"的场景由本测试
 * 自己监听端口制造。规划本身的单测见 tests/daq-infra-plan.test.ts。
 */
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer, type Server } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, test, type TestContext } from 'node:test'
import {
  daqInfraConfig,
  daqInfraSourceConfig,
  daqInfraStatus,
  daqUrls,
  ensureDaqInfrastructure,
  scheduleAutoReconnect,
  setDaqComposeRunnerForTests,
  setDaqReadinessProbesForTests,
  type DaqInfraConfig,
} from '../server/services/workshop/daq/infra'
import { LEGACY_STACK, parseInventory, planFilePath } from '../shared/daq/infra-plan.mjs'

const ROOT = process.cwd()
const SECRET = 'ts-secret-server-1'
const ENV_KEYS = ['AW_MODE', 'AW_HOME', 'AW_PACKAGE_ROOT', 'AW_DAQ_MODE', 'AW_DAQ_STARTINFRASTRUCTURE', 'AW_DAQ_MQTT_SECURE', 'DAQ_TSDB_URL', 'DAQ_MQTT_URL', 'DAQ_OS_URL'] as const
const savedEnv: Partial<Record<typeof ENV_KEYS[number], string | undefined>> = {}

type Call = { args: string[], env: NodeJS.ProcessEnv }

function cfg(policy: 'auto' | 'always' | 'never' = 'auto'): DaqInfraConfig {
  return {
    mode: 'auto',
    startInfrastructure: policy,
    mqtt: { host: '127.0.0.1', port: 1883 },
    timescale: { host: '127.0.0.1', port: 5432, user: 'postgres', password: '', database: 'awshop' },
    objectstore: { host: '127.0.0.1', port: 9000, accessKey: '', secretKey: '', bucket: 'daq' },
  }
}

/** 隔离 home(数据目录、凭据文件、规划文件都落在这里);环境变量测完还原 */
function home(t: TestContext): string {
  const dir = mkdtempSync(join(tmpdir(), 'aw-infra-srv-'))
  for (const key of ENV_KEYS) savedEnv[key] = process.env[key]
  process.env.AW_MODE = 'home'
  process.env.AW_HOME = dir
  process.env.AW_DAQ_MODE = 'auto'
  delete process.env.AW_DAQ_STARTINFRASTRUCTURE
  delete process.env.AW_DAQ_MQTT_SECURE
  delete process.env.DAQ_TSDB_URL
  delete process.env.DAQ_MQTT_URL
  delete process.env.DAQ_OS_URL
  mkdirSync(join(dir, 'data'), { recursive: true })
  writeFileSync(join(dir, 'data', 'daq-infra-credentials.json'), JSON.stringify({ tsSecret: SECRET, osAccessId: 'awshop-s1', osSecret: 'os-secret-server-1', origin: 'file' }))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

/** 占住端口制造"被别的服务占用":绑不上说明本来就有人占着,效果一样 */
async function occupy(t: TestContext, ports: number[]): Promise<void> {
  for (const port of ports) {
    const server = createServer()
    await new Promise<void>((resolve) => {
      server.once('error', () => resolve())
      server.listen(port, '127.0.0.1', () => resolve())
    })
    if (server.listening) t.after(() => new Promise<void>(resolve => server.close(() => resolve())))
    else server.close()
  }
}

/** 假的 compose:记录命令行;后台分离器返回一个可手动触发 exit 的假子进程 */
function fakeCompose(onRun: (calls: Call[], opened: Server[]) => Promise<{ ok: boolean, error?: string, timedOut?: boolean }>) {
  const calls: Call[] = []
  const opened: Server[] = []
  const detaches: Array<{ args: string[], env: NodeJS.ProcessEnv }> = []
  const child = new EventEmitter() as EventEmitter & { unref?: () => void }
  child.unref = () => {}
  const runner = async ({ args, env }: { args: string[], env: NodeJS.ProcessEnv }) => {
    calls.push({ args, env })
    return await onRun(calls, opened)
  }
  const detacher = ({ args, env }: { args: string[], env: NodeJS.ProcessEnv }) => {
    detaches.push({ args, env })
    return child as never
  }
  return { calls, opened, detaches, child, runner, detacher }
}

/** 按 compose 收到的规划端口"把容器拉起来"(开监听,让就绪探测通过) */
async function listenOn(opened: Server[], ports: Array<string | undefined>): Promise<void> {
  for (const raw of ports) {
    const server = createServer()
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject)
      server.listen(Number(raw), '127.0.0.1', () => resolve())
    })
    opened.push(server)
  }
}

/**
 * 假依赖只会"接受连接不回话",过不了真的就绪探测(真探测的行为见 daq-infra-readiness 与
 * 真 Docker 实测)。这里注入成"就绪",并记下探测过的地址,用来断言探测的是规划后的端口。
 */
function readyProbes(): { seen: string[] } {
  const seen: string[] = []
  setDaqReadinessProbesForTests({
    timescale: async (url) => {
      seen.push(url)
      return { ready: true }
    },
    minio: async (url) => {
      seen.push(url)
      return true
    },
  })
  return { seen }
}

/** 注入假的 Docker 清单 */
function useDocker(containers: Array<{ name: string, state?: string, project?: string | null, ports?: string, env?: Record<string, string> }>): void {
  const rows = containers.map(c => `${c.name}|${c.state ?? 'running'}|${c.project ?? ''}|${c.ports ?? ''}`).join('\n')
  daqInfraStatus()
  const g = globalThis as unknown as { __daqInfra: { docker?: unknown } }
  g.__daqInfra.docker = {
    inventory: async () => parseInventory(rows, ''),
    containerEnv: async (name: string) => containers.find(c => c.name === name)?.env ?? null,
  }
}

afterEach(() => {
  setDaqComposeRunnerForTests(null)
  setDaqReadinessProbesForTests(null)
  delete (globalThis as unknown as { __daqInfra?: unknown }).__daqInfra
  for (const key of ENV_KEYS) {
    if (savedEnv[key] === undefined) Reflect.deleteProperty(process.env, key)
    else process.env[key] = savedEnv[key]
  }
})

test('docker 模式:默认端口被占 → 改用空闲端口拉起 → 后端连新端口;重连仍以原始配置为基线', async (t) => {
  const HOME = home(t)
  await occupy(t, [1883, 5432, 9000])
  useDocker([{ name: 'timescaledb', project: 'timescaledb', ports: '0.0.0.0:5432->5432/tcp' }])
  const compose = fakeCompose(async (calls, opened) => {
    const env = calls[calls.length - 1].env
    await listenOn(opened, [env.AW_DAQ_MQTT_PORT, env.AW_DAQ_TIMESCALE_PORT, env.AW_DAQ_OBJECTSTORE_PORT])
    return { ok: true }
  })
  t.after(() => compose.opened.forEach(s => s.close()))
  setDaqComposeRunnerForTests(compose.runner, compose.detacher)
  const probes = readyProbes()

  const status = await ensureDaqInfrastructure(cfg(), ROOT)

  assert.equal(status.degraded, false)
  assert.equal(status.startedBy, 'docker')
  assert.equal(status.stack, LEGACY_STACK)
  assert.deepEqual(status.relocated?.map(r => r.dependency), ['mqtt', 'timescale', 'objectstore'])
  assert.equal(status.relocated?.[1].reason, '5432 已被 timescaledb 占用')
  assert.equal(compose.calls.length, 1)
  const call = compose.calls[0]
  assert.equal(call.env.AW_DAQ_STACK, 'awshop')
  assert.equal(status.endpoints?.timescale, `127.0.0.1:${call.env.AW_DAQ_TIMESCALE_PORT}`)
  // 显式项目名 + 凭据/规划 env 文件,全局开关都在子命令之前
  const nameAt = call.args.indexOf('--project-name')
  assert.ok(nameAt > 0 && nameAt < call.args.indexOf('up'))
  assert.deepEqual(call.args.slice(call.args.indexOf('-d') + 1), ['daq-mosquitto', 'daq-timescale', 'daq-minio'])
  // 连接用的是规划后的端口;重连的基线仍是原始配置
  assert.equal(daqInfraConfig().timescale.port, Number(call.env.AW_DAQ_TIMESCALE_PORT))
  assert.equal(daqInfraSourceConfig().timescale.port, 5432)
  const plan = JSON.parse(readFileSync(join(HOME, 'data', 'daq-infra-plan.json'), 'utf8'))
  assert.equal(plan.ports.timescale, Number(call.env.AW_DAQ_TIMESCALE_PORT))
  assert.equal(plan.stack, null)
  assert.ok(plan.compose.args.includes('--project-name'))
  // 就绪探测的是规划后的端点(不是配置里的默认端口)
  assert.ok(probes.seen.some(u => u.includes(`:${call.env.AW_DAQ_TIMESCALE_PORT}/awshop`)), probes.seen.join(' '))
  assert.ok(probes.seen.some(u => u.endsWith(`:${call.env.AW_DAQ_OBJECTSTORE_PORT}/daq`)), probes.seen.join(' '))
})

test('docker 模式:compose 报容器名冲突 → 换独立身份重试,规划随之落盘', async (t) => {
  const HOME = home(t)
  await occupy(t, [1883, 5432, 9000])
  useDocker([])
  const compose = fakeCompose(async (calls, opened) => {
    if (calls.length === 1) return { ok: false, error: 'Error response from daemon: Conflict. The container name "/awshop-daq-timescale" is already in use by container "abc". You have to remove (or rename) that container.' }
    const env = calls[1].env
    await listenOn(opened, [env.AW_DAQ_MQTT_PORT, env.AW_DAQ_TIMESCALE_PORT, env.AW_DAQ_OBJECTSTORE_PORT])
    return { ok: true }
  })
  t.after(() => compose.opened.forEach(s => s.close()))
  setDaqComposeRunnerForTests(compose.runner, compose.detacher)
  const probes = readyProbes()

  const status = await ensureDaqInfrastructure(cfg(), ROOT)

  assert.equal(status.degraded, false)
  assert.equal(compose.calls.length, 2)
  assert.equal(probes.seen.length, 2)
  const stack = compose.calls[1].env.AW_DAQ_STACK ?? ''
  assert.match(stack, /^awshop-[0-9a-f]{6}$/)
  assert.equal(compose.calls[1].args[compose.calls[1].args.indexOf('--project-name') + 1], stack)
  assert.equal(status.stack, stack)
  const plan = JSON.parse(readFileSync(join(HOME, 'data', 'daq-infra-plan.json'), 'utf8'))
  assert.equal(plan.stack, stack)
  assert.match(plan.identityReason, /容器名冲突/)
})

test('docker 模式:compose 报端口绑定失败 → 换一批端口重试', async (t) => {
  home(t)
  await occupy(t, [1883, 5432, 9000])
  useDocker([])
  const compose = fakeCompose(async (calls, opened) => {
    if (calls.length === 1) return { ok: false, error: `Bind for 127.0.0.1:${calls[0].env.AW_DAQ_MQTT_PORT} failed: port is already allocated` }
    const env = calls[1].env
    await listenOn(opened, [env.AW_DAQ_MQTT_PORT, env.AW_DAQ_TIMESCALE_PORT, env.AW_DAQ_OBJECTSTORE_PORT])
    return { ok: true }
  })
  t.after(() => compose.opened.forEach(s => s.close()))
  setDaqComposeRunnerForTests(compose.runner, compose.detacher)
  const probes = readyProbes()

  const status = await ensureDaqInfrastructure(cfg(), ROOT)

  assert.equal(status.degraded, false)
  assert.equal(compose.calls.length, 2)
  assert.equal(probes.seen.length, 2)
  // 报错信息里的端口号各平台措辞不一,不靠解析它:这一批用过的端口整体弃用,换一批
  const firstPorts = ['AW_DAQ_MQTT_PORT', 'AW_DAQ_TIMESCALE_PORT', 'AW_DAQ_OBJECTSTORE_PORT'].map(k => compose.calls[0].env[k])
  const secondPorts = ['AW_DAQ_MQTT_PORT', 'AW_DAQ_TIMESCALE_PORT', 'AW_DAQ_OBJECTSTORE_PORT'].map(k => compose.calls[1].env[k])
  assert.equal(secondPorts.some(p => firstPorts.includes(p)), false)
  assert.equal(new Set(secondPorts).size, 3)
  // 就绪探测的是重试后的那批端口
  assert.ok(probes.seen.every(u => secondPorts.some(p => u.includes(`:${p}/`))), probes.seen.join(' '))
})

test('docker 模式:拉起超时(多半在下载镜像)→ 转后台,标记拉起中,不重复起第二个', async (t) => {
  home(t)
  await occupy(t, [1883, 5432, 9000])
  useDocker([])
  const compose = fakeCompose(async () => ({ ok: false, timedOut: true }))
  setDaqComposeRunnerForTests(compose.runner, compose.detacher)

  const first = await ensureDaqInfrastructure(cfg(), ROOT)
  assert.equal(first.degraded, true)
  assert.equal(first.bringingUp, true)
  assert.match(first.warning, /后台拉起/)
  assert.equal(compose.detaches.length, 1)
  assert.deepEqual(compose.detaches[0].args, compose.calls[0].args)

  // 周期重连走到这里:后台 compose 还在跑,只等端口
  await ensureDaqInfrastructure(daqInfraSourceConfig(), ROOT)
  assert.equal(compose.calls.length, 1)
  assert.equal(compose.detaches.length, 1)

  compose.child.emit('exit', 0)
  assert.equal((await ensureDaqInfrastructure(daqInfraSourceConfig(), ROOT)).bringingUp, true)
  assert.equal(compose.calls.length, 2)
})

test('docker 模式:对象存储镜像拉不下来 → 只拉起 MQTT 与 Timescale;数采不降级,图像帧落本地磁盘并说明原因', async (t) => {
  home(t)
  await occupy(t, [1883, 5432, 9000])
  useDocker([])
  const compose = fakeCompose(async (calls, opened) => {
    // 本机实测(2026-12-08):minio/minio 已从 Docker Hub 下架
    if (calls.length === 1) return { ok: false, error: ' daq-minio Pulling \n daq-minio Error pull access denied for minio/minio, repository does not exist or may require \'docker login\'' }
    const env = calls[1].env
    await listenOn(opened, [env.AW_DAQ_MQTT_PORT, env.AW_DAQ_TIMESCALE_PORT])
    return { ok: true }
  })
  t.after(() => compose.opened.forEach(s => s.close()))
  setDaqComposeRunnerForTests(compose.runner, compose.detacher)
  const probes = readyProbes()

  const status = await ensureDaqInfrastructure(cfg(), ROOT)

  assert.equal(status.degraded, false)
  assert.equal(status.mqttOnline, true)
  assert.equal(status.tsdbOnline, true)
  assert.equal(status.objectStoreOnline, false)
  assert.match(status.objectStoreNote ?? '', /daq-minio Error pull access denied/)
  assert.match(status.warning, /对象存储.*本地磁盘.*daq-minio/)
  assert.equal(compose.calls.length, 2)
  assert.equal(compose.calls[0].args.filter(a => a === 'daq-minio').length, 1)
  assert.deepEqual(compose.calls[1].args.slice(compose.calls[1].args.indexOf('-d') + 1), ['daq-mosquitto', 'daq-timescale'])
  // 对象存储这次没拉起:不去探它(否则要白等一个预算)
  assert.equal(probes.seen.length, 1)
})

test('docker 模式:必需依赖的镜像拉不下来 → 如实失败,不假装可用', async (t) => {
  home(t)
  await occupy(t, [1883, 5432, 9000])
  useDocker([])
  const compose = fakeCompose(async () => ({ ok: false, error: ' daq-timescale Error pull access denied for timescale/timescaledb, repository does not exist' }))
  setDaqComposeRunnerForTests(compose.runner, compose.detacher)

  const status = await ensureDaqInfrastructure(cfg(), ROOT)
  assert.equal(status.degraded, true)
  assert.equal(status.tsdbOnline, false)
  assert.equal(compose.calls.length, 1)
  assert.match(status.lastError ?? '', /docker compose 拉起失败/)
  assert.equal(status.objectStoreNote, undefined)
})

test('docker 模式:端口通了但数据库还没就绪 → 等到就绪预算用尽,如实降级并带上原因(不拿占位实现冒充)', async (t) => {
  home(t)
  await occupy(t, [1883, 5432, 9000])
  useDocker([])
  const compose = fakeCompose(async (calls, opened) => {
    const env = calls[0].env
    await listenOn(opened, [env.AW_DAQ_MQTT_PORT, env.AW_DAQ_TIMESCALE_PORT, env.AW_DAQ_OBJECTSTORE_PORT])
    return { ok: true }
  })
  t.after(() => compose.opened.forEach(s => s.close()))
  setDaqComposeRunnerForTests(compose.runner, compose.detacher)
  setDaqReadinessProbesForTests({
    timescale: async () => ({ ready: false, reason: 'password authentication failed for user "postgres" (28P01)' }),
    minio: async () => true,
  })

  const status = await ensureDaqInfrastructure(cfg(), ROOT)

  assert.equal(status.degraded, true)
  assert.equal(status.tsdbOnline, false)
  assert.match(status.lastError ?? '', /Timescale 未就绪.*28P01/)
  assert.match(status.warning ?? '', /28P01/)
  assert.equal(compose.calls.length, 1)
})

test('docker 模式:其它拉起错误如实上报为降级,不重试', async (t) => {
  home(t)
  await occupy(t, [1883, 5432, 9000])
  useDocker([])
  const compose = fakeCompose(async () => ({ ok: false, error: 'network awshop_default declared as external, but could not be found' }))
  setDaqComposeRunnerForTests(compose.runner, compose.detacher)

  const status = await ensureDaqInfrastructure(cfg(), ROOT)
  assert.equal(status.degraded, true)
  assert.equal(compose.calls.length, 1)
  assert.match(status.lastError ?? '', /docker compose 拉起失败: network awshop_default/)
  assert.equal(status.bringingUp, undefined)
})

test('aw config set 写下的运行时覆盖对服务端生效:命令行与服务端是同一条有效配置链', async (t) => {
  const HOME = home(t)
  // 环境变量优先级最高;这个用例验的是没有环境变量时的配置链(afterEach 会还原)
  delete process.env.AW_DAQ_MODE
  await occupy(t, [1883, 5432, 9000])
  useDocker([])
  const compose = fakeCompose(async (calls, opened) => {
    const env = calls[calls.length - 1].env
    await listenOn(opened, [env.AW_DAQ_MQTT_PORT, env.AW_DAQ_TIMESCALE_PORT, env.AW_DAQ_OBJECTSTORE_PORT])
    return { ok: true }
  })
  t.after(() => compose.opened.forEach(s => s.close()))
  setDaqComposeRunnerForTests(compose.runner, compose.detacher)
  readyProbes()
  const settings = (overrides: Record<string, unknown>) =>
    writeFileSync(join(HOME, 'runtime-settings.json'), JSON.stringify({ version: 1, overrides }))

  // config.yml 还是 embedded;aw config set daq.mode auto 把覆盖写进配置根
  // (2026-12-08 安装包实测:此前服务端只认环境变量与 config.yml,命令行报 docker、服务端照旧内置)
  settings({ 'daq.mode': 'auto' })
  const docker = await ensureDaqInfrastructure({ ...cfg(), mode: 'embedded' }, ROOT)
  assert.equal(docker.mode, 'auto')
  assert.equal(docker.startedBy, 'docker')
  assert.equal(compose.calls.length, 1)

  // 反向:配置是 docker 模式,运行时覆盖切回内置 → 不规划、不再调 compose
  settings({ 'daq.mode': 'embedded' })
  const embedded = await ensureDaqInfrastructure(cfg(), ROOT)
  assert.equal(embedded.mode, 'embedded')
  assert.equal(embedded.startedBy, 'embedded')
  assert.equal(embedded.degraded, false)
  assert.equal(compose.calls.length, 1)

  // 端口也能经运行时覆盖改:以覆盖后的端口为"配置端口"基线去规划
  settings({ 'daq.mode': 'auto', 'daq.timescale.port': 15432 })
  const moved = await ensureDaqInfrastructure(cfg(), ROOT)
  assert.equal(moved.startedBy, 'docker')
  assert.equal(compose.calls[compose.calls.length - 1].env.AW_DAQ_TIMESCALE_PORT, '15432')
  assert.equal(moved.relocated?.some(r => r.dependency === 'timescale'), false)

  // 非法值忽略,不把编排带偏
  settings({ 'daq.mode': 'yolo', 'daq.timescale.port': 'not-a-port' })
  const ignored = await ensureDaqInfrastructure(cfg(), ROOT)
  assert.equal(ignored.startedBy, 'docker')
  assert.notEqual(compose.calls[compose.calls.length - 1].env.AW_DAQ_TIMESCALE_PORT, 'not-a-port')
})

test('只直连(never)与内置(embedded):不规划、不调 docker', async (t) => {
  home(t)
  readyProbes()
  const compose = fakeCompose(async () => ({ ok: true }))
  setDaqComposeRunnerForTests(compose.runner, compose.detacher)
  let inventories = 0
  daqInfraStatus()
  const g = globalThis as unknown as { __daqInfra: { docker?: unknown } }
  g.__daqInfra.docker = {
    inventory: async () => {
      inventories++
      return null
    },
    containerEnv: async () => null,
  }

  const never = await ensureDaqInfrastructure(cfg('never'), ROOT)
  assert.equal(never.stack, undefined)
  assert.equal(never.relocated, undefined)
  assert.equal(compose.calls.length, 0)
  assert.equal(inventories, 0)

  // 部署模式 env 最高优先(与生产一致):内置模式同样不规划、不调 docker
  process.env.AW_DAQ_MODE = 'embedded'
  const embedded = await ensureDaqInfrastructure(cfg(), ROOT)
  assert.equal(embedded.degraded, false)
  assert.equal(embedded.startedBy, 'embedded')
  assert.equal(inventories, 0)
})

test('auto 首启无 Docker 走内置,已有规划或强制 Docker 时不切库', async (t) => {
  const dir = home(t)
  daqInfraStatus()
  const g = globalThis as unknown as { __daqInfra: { docker?: unknown } }
  g.__daqInfra.docker = { inventory: async () => null }
  const first = await ensureDaqInfrastructure(cfg(), ROOT)
  assert.equal(first.mode, 'embedded')
  assert.equal(first.startedBy, 'embedded')
  assert.equal(first.fallbackReason, 'docker-unavailable')
  assert.equal(first.degraded, false)
  assert.match(first.warning, /Docker/)
  delete (globalThis as unknown as { __daqInfra?: unknown }).__daqInfra
  daqInfraStatus()
  g.__daqInfra.docker = { inventory: async () => assert.fail('重启后不应重新探测 Docker') }
  const restart = await ensureDaqInfrastructure(cfg(), ROOT)
  assert.equal(restart.mode, 'embedded')
  assert.equal(restart.fallbackReason, 'previous-fallback')
  g.__daqInfra.docker = { inventory: async () => null }
  const forced = await ensureDaqInfrastructure(cfg('always'), ROOT)
  assert.equal(forced.degraded, true)
  assert.equal(forced.fallbackReason, undefined)
  writeFileSync(planFilePath(join(dir, 'data')), '{}')
  const existing = await ensureDaqInfrastructure(cfg(), ROOT)
  assert.equal(existing.degraded, true)
  assert.equal(existing.startedBy, 'none')
  assert.equal(existing.fallbackReason, undefined)
})

test('缺少 compose 文件时 auto 保留 SQLite,用户明确选择 external 仍可切换', async (t) => {
  const dir = home(t)
  process.env.AW_PACKAGE_ROOT = dir
  const status = await ensureDaqInfrastructure(cfg(), dir)
  assert.equal(status.mode, 'embedded')
  assert.equal(status.fallbackReason, 'compose-missing')
  process.env.AW_DAQ_MODE = 'external'
  useDocker([])
  const compose = fakeCompose(async () => ({ ok: false, error: 'offline test' }))
  setDaqComposeRunnerForTests(compose.runner, compose.detacher)
  const external = await ensureDaqInfrastructure(cfg(), ROOT)
  assert.equal(external.mode, 'external')
  assert.equal(external.fallbackReason, undefined)
  assert.equal(external.degraded, true)
  assert.equal(compose.calls.length, 1)
})

test('显式 URL 不调 Docker,端点和真实探测一致,地址错误不泄露凭据或改用内置', async (t) => {
  home(t)
  daqInfraStatus()
  const g = globalThis as unknown as { __daqInfra: { docker?: unknown } }
  g.__daqInfra.docker = { inventory: async () => assert.fail('不应检查 Docker') }
  const server = createServer(socket => socket.destroy())
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  t.after(() => new Promise<void>(resolve => server.close(() => resolve())))
  const endpoint = `127.0.0.1:${(server.address() as { port: number }).port}`
  process.env.DAQ_MQTT_URL = `mqtt://user:secret@${endpoint}`
  process.env.DAQ_TSDB_URL = `postgres://user:secret@${endpoint}/db`
  process.env.DAQ_OS_URL = `https://user:secret@${endpoint}/bucket`
  const probes = readyProbes()
  const status = await ensureDaqInfrastructure(cfg(), ROOT)
  assert.equal(status.mode, 'external')
  assert.equal(status.startedBy, 'direct')
  assert.deepEqual(probes.seen, [process.env.DAQ_TSDB_URL])
  assert.deepEqual(status.endpoints, { mqtt: endpoint, timescale: endpoint, objectstore: endpoint })
  assert.doesNotMatch(JSON.stringify(status), /secret/)
  process.env.DAQ_TSDB_URL = 'http://user:secret@127.0.0.1'
  await assert.rejects(ensureDaqInfrastructure(cfg(), ROOT), { message: 'DAQ_TSDB_URL 地址或协议无效' })
  delete process.env.DAQ_TSDB_URL
  delete process.env.DAQ_MQTT_URL
  delete process.env.DAQ_OS_URL
  g.__daqInfra.docker = { inventory: async () => null }
  assert.equal((await ensureDaqInfrastructure(cfg(), ROOT)).degraded, true)
})

test('无效环境模式不能覆盖外置库切到内置', async (t) => {
  home(t)
  readyProbes()
  process.env.AW_DAQ_MODE = 'externla'
  await assert.rejects(ensureDaqInfrastructure({ ...cfg(), mode: 'external' }, ROOT), /daq.mode/)
  process.env.AW_DAQ_MODE = '   '
  process.env.AW_DAQ_STARTINFRASTRUCTURE = 'never'
  const g = globalThis as unknown as { __daqInfra: { docker?: unknown } }
  g.__daqInfra.docker = { inventory: async () => assert.fail('never 不应检查 Docker') }
  const external = await ensureDaqInfrastructure({ ...cfg(), mode: 'external' }, ROOT)
  assert.equal(external.mode, 'external')
  assert.equal(daqInfraConfig().startInfrastructure, 'never')
})

test('MQTT TLS 配置支持布尔环境变量和运行时覆盖,显式 URL 优先', async (t) => {
  const dir = home(t)
  readyProbes()
  writeFileSync(join(dir, 'runtime-settings.json'), JSON.stringify({ version: 1, overrides: { 'daq.mqtt.secure': true } }))
  await ensureDaqInfrastructure(cfg('never'), ROOT)
  assert.match(daqUrls().mqttUrl ?? '', /^mqtts:/)
  process.env.AW_DAQ_MQTT_SECURE = 'false'
  await ensureDaqInfrastructure(cfg('never'), ROOT)
  assert.match(daqUrls().mqttUrl ?? '', /^mqtt:/)
  process.env.AW_DAQ_MQTT_SECURE = 'yes'
  await ensureDaqInfrastructure(cfg('never'), ROOT)
  assert.match(daqUrls().mqttUrl ?? '', /^mqtts:/)
  process.env.DAQ_MQTT_URL = 'mqtt://127.0.0.1:18830'
  await ensureDaqInfrastructure(cfg(), ROOT)
  assert.equal(daqUrls().mqttUrl, process.env.DAQ_MQTT_URL)
})

test('scheduleAutoReconnect 幂等:重复调用不叠加定时器', () => {
  daqInfraStatus()
  scheduleAutoReconnect(() => {})
  const g = globalThis as unknown as { __daqInfra: { retryTimer?: NodeJS.Timeout } }
  const timer = g.__daqInfra.retryTimer
  scheduleAutoReconnect(() => {})
  assert.equal(g.__daqInfra.retryTimer, timer)
  timer?.unref?.()
})
