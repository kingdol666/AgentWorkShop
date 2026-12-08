/**
 * 数采依赖(Docker)端口与身份规划 —— shared/daq/infra-plan.mjs
 *
 * 背景(2026-12-08 实测):本机有别的作用域的 Timescale 容器占着 5432、别的 compose 项目
 * 留着同名 awshop-daq-mosquitto。旧逻辑只做 TCP 探测,端口"通"就连到别人的库上,
 * 认证失败后永久降级;拉起时端口/容器名冲突则进 30 秒重试死循环。
 * 本文件用假的 Docker 清单与假的端口探测锁住规划行为,不需要 Docker。
 */
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer, type AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import {
  DAQ_DEPENDENCIES,
  LEGACY_STACK,
  applyPlanToConfig,
  buildOverrideYml,
  classifyComposeError,
  composeProjectName,
  composeUpArgs,
  containerName,
  deriveStackId,
  failedComposeService,
  parseInventory,
  parsePortMappings,
  planDaqInfrastructure,
  portIsFree,
  readPlanFile,
  supportsPlanInterpolation,
} from '../shared/daq/infra-plan.mjs'

const DEFAULT_CFG = Object.freeze({
  mqtt: { host: '127.0.0.1', port: 1883 },
  timescale: { host: '127.0.0.1', port: 5432, user: 'postgres', password: '', database: 'awshop' },
  objectstore: { host: '127.0.0.1', port: 9000, accessKey: '', secretKey: '', bucket: 'daq' },
})
const CREDS = { tsSecret: 'ts-secret-1', osAccessId: 'awshop-1', osSecret: 'os-secret-1', fresh: false }

type PortProbe = (host: string, port: number) => Promise<boolean>

/** 假 Docker:running/exited 容器清单 + 数据卷清单;可记录被 inspect 过的容器 */
function fakeDocker(containers: Array<{ name: string, state?: string, project?: string | null, ports?: string, env?: Record<string, string> }>, volumes: string[] = []) {
  const inspected: string[] = []
  const rows = containers.map(c => `${c.name}|${c.state ?? 'running'}|${c.project ?? ''}|${c.ports ?? ''}`)
  return {
    inspected,
    async inventory() {
      return parseInventory(rows.join('\n'), volumes.join('\n'))
    },
    async containerEnv(name: string) {
      inspected.push(name)
      return containers.find(c => c.name === name)?.env ?? null
    },
  }
}

/** 假端口探测:只认占用集合;bind 探测恒成功 */
function fakeProbe(busy: number[]): PortProbe {
  return async (_host, port) => !busy.includes(port)
}

const workdir = (t: TestContext): string => {
  const dir = mkdtempSync(join(tmpdir(), 'aw-infra-plan-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

/** 一旦被调用就失败的探测:用来断言"这种情形下不该再探测端口" */
const noProbe = (message: string): PortProbe => async () => {
  throw new Error(message)
}

const SECRET = 'ts-secret-1'
const OS = { MINIO_ROOT_USER: 'awshop-1', MINIO_ROOT_PASSWORD: 'os-secret-1' }
const tsPorts = '127.0.0.1:5432->5432/tcp'

async function plan(t: TestContext, extra: Record<string, unknown> = {}) {
  const dataDir = workdir(t)
  return planDaqInfrastructure({
    cfg: DEFAULT_CFG,
    policy: 'auto',
    dataDir,
    composeDir: join(dataDir, 'home'),
    composeFile: join(dataDir, 'home', 'docker-compose.yml'),
    creds: CREDS,
    ...extra,
  })
}

// ─── 纯函数 ────────────────────────────────────────────────────────────────

test('compose 默认项目名规则与 compose 2.39 实测一致;中文/纯符号目录推不出来', () => {
  // 路径字面量用 join 拼:basename 的分隔符随平台,断言的是"取末段"而非某个平台的写法
  assert.equal(composeProjectName(join('E:', 'codes', 'AgentWorkShop')), 'agentworkshop')
  assert.equal(composeProjectName('/home/u/.AgentWorkShop'), 'agentworkshop')
  assert.equal(composeProjectName(join('D:', '-lead')), 'lead')
  assert.equal(composeProjectName(join('D:', '_x')), 'x')
  assert.equal(composeProjectName(join('D:', 'A_B-C.d')), 'a_b-cd')
  assert.equal(composeProjectName(join('D:', '名字abc')), 'abc')
  assert.equal(composeProjectName(join('D:', '数采平台')), '')
  assert.equal(composeProjectName(join('D:', '__')), '')
})

test('派生身份按数据目录稳定派生,Windows 下大小写不敏感', () => {
  const a = deriveStackId('E:\\aw\\数据 甲')
  assert.match(a, /^awshop-[0-9a-f]{6}$/)
  assert.equal(deriveStackId('E:\\aw\\数据 甲'), a)
  const differs = deriveStackId('E:\\aw\\数据 乙')
  assert.notEqual(a, differs)
  if (process.platform === 'win32') assert.equal(deriveStackId('e:\\AW\\数据 甲'), a)
  assert.equal(containerName(null, 'daq-timescale'), 'awshop-daq-timescale')
  assert.equal(containerName(a, 'daq-timescale'), `${a}-daq-timescale`)
})

test('docker ps 输出解析:容器状态、compose 项目、端口映射、数据卷', () => {
  const inv = parseInventory(
    'awshop-daq-mosquitto|exited|agentworkshop|\n'
    + 'timescaledb|running|timescaledb|0.0.0.0:5432->5432/tcp, [::]:5432->5432/tcp\n'
    + 'plain|running||127.0.0.1:9000->9000/tcp\n'
    + 'multi|running|qdrant_kb|0.0.0.0:6333-6334->6333-6334/tcp\n',
    'agentworkshop_awshop-daq-tsdata\nother_vol\n',
  )
  assert.equal(inv.containers.length, 4)
  assert.deepEqual(inv.containers[1], { name: 'timescaledb', state: 'running', project: 'timescaledb', ports: [{ host: '0.0.0.0', published: 5432, target: 5432 }, { host: '[::]', published: 5432, target: 5432 }] })
  assert.equal(inv.containers[0].state, 'exited')
  assert.equal(inv.containers[2].project, null)
  assert.deepEqual(inv.volumes, new Set(['agentworkshop_awshop-daq-tsdata', 'other_vol']))
  assert.deepEqual(parsePortMappings('2888/tcp, 0.0.0.0:2181->2181/tcp, 3888/tcp'), [{ host: '0.0.0.0', published: 2181, target: 2181 }])
  assert.deepEqual(parsePortMappings(''), [])
})

test('compose 报错归类:容器名冲突 / 端口绑定失败 / 镜像拉取失败 / 缺变量 / 其它', () => {
  assert.equal(classifyComposeError('Error response from daemon: Conflict. The container name "/awshop-daq-timescale" is already in use by container "abc". You have to remove (or rename) that container.'), 'name-conflict')
  assert.equal(classifyComposeError('Bind for 127.0.0.1:5432 failed: port is already allocated'), 'port-bind')
  assert.equal(classifyComposeError('driver failed programming external connectivity: Error starting userland proxy: listen tcp4 127.0.0.1:9000: bind: An attempt was made to access a socket in a way forbidden by its access permissions.'), 'port-bind')
  // 本机实测(2026-12-08):minio/minio 已从 Docker Hub 下架
  assert.equal(classifyComposeError(' daq-minio Pulling \n daq-minio Error pull access denied for minio/minio, repository does not exist or may require \'docker login\''), 'image-pull')
  assert.equal(classifyComposeError('Error response from daemon: Get "https://registry-1.docker.io/v2/": dial tcp: lookup registry-1.docker.io: no such host'), 'image-pull')
  assert.equal(classifyComposeError('required variable AW_DAQ_TIMESCALE_PASSWORD is missing a value'), 'missing-variable')
  assert.equal(classifyComposeError('network awshop_default declared as external, but could not be found'), 'unknown')
  assert.equal(classifyComposeError(undefined), 'unknown')
  // 认得出出错的服务时用得上;认不出就是 null(不瞎猜)
  assert.equal(failedComposeService(' daq-timescale Pulling \n daq-minio Error pull access denied for minio/minio'), 'daq-minio')
  assert.equal(failedComposeService('something else broke'), null)
})

test('新版种子支持插值;旧版种子需要覆盖文件', () => {
  assert.equal(supportsPlanInterpolation(readFileSync(join(process.cwd(), 'docker-compose.yml'), 'utf8')), true)
  assert.equal(supportsPlanInterpolation('services:\n  daq-timescale:\n    ports:\n      - "127.0.0.1:5432:5432"\n'), false)
})

test('compose 命令行:显式项目名 + 凭据/规划 env 文件 + 覆盖文件', () => {
  const base = composeUpArgs({ composeFile: 'C:\\h\\docker-compose.yml', project: 'agentworkshop', envFiles: ['C:\\h\\data\\a.env'], services: ['daq-mosquitto', 'daq-timescale', 'daq-minio'] })
  assert.deepEqual(base, ['compose', '--env-file', 'C:\\h\\data\\a.env', '-f', 'C:\\h\\docker-compose.yml', '--project-name', 'agentworkshop', 'up', '-d', 'daq-mosquitto', 'daq-timescale', 'daq-minio'])
  const withOverride = composeUpArgs({ composeFile: 'f', overrideFile: 'o', project: 'p', envFiles: [], services: ['daq-timescale'] })
  assert.deepEqual(withOverride.slice(0, 7), ['compose', '-f', 'f', '-f', 'o', '--project-name', 'p'])
})

test('旧版种子的覆盖文件:改容器名(标量覆盖)与改端口(!override)', () => {
  const yml = buildOverrideYml({ stack: 'awshop-1a2b3c', ports: { mqtt: 1883, timescale: 15432, objectstore: 9000 }, cfgPorts: { mqtt: 1883, timescale: 5432, objectstore: 9000 } })
  assert.match(yml ?? '', /daq-timescale:\n {4}container_name: awshop-1a2b3c-daq-timescale\n {4}ports: !override\n {6}- "127\.0\.0\.1:15432:5432"/)
  // 未改端口的服务只改容器名;端口没变就不写 ports(不碰用户自定义的其它映射)
  assert.match(yml ?? '', /daq-minio:\n {4}container_name: awshop-1a2b3c-daq-minio\n(?! {4}ports)/)
  assert.equal(buildOverrideYml({ stack: null, ports: { mqtt: 1883, timescale: 5432, objectstore: 9000 }, cfgPorts: { mqtt: 1883, timescale: 5432, objectstore: 9000 } }), null)
})

test('规划后的配置只改端口,凭据与其它字段原样保留', () => {
  const out = applyPlanToConfig({ ...DEFAULT_CFG, mqtt: { ...DEFAULT_CFG.mqtt, username: 'u' } }, { managed: true, ports: { mqtt: 18830, timescale: 15432, objectstore: 9000 } })
  assert.equal(out.mqtt.port, 18830)
  assert.equal(out.mqtt.username, 'u')
  assert.equal(out.timescale.port, 15432)
  assert.equal(DEFAULT_CFG.timescale.port, 5432)
  assert.equal(applyPlanToConfig(DEFAULT_CFG, { managed: false }), DEFAULT_CFG)
})

test('portIsFree:有监听的端口不算空闲,释放后算空闲;localhost 按 127.0.0.1 探测', async (t) => {
  const server = createServer()
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address() as AddressInfo
  t.after(() => new Promise<void>(resolve => server.close(() => resolve())))
  assert.equal(await portIsFree('127.0.0.1', port), false)
  assert.equal(await portIsFree('localhost', port), false)
  await new Promise<void>(resolve => server.close(() => resolve()))
  assert.equal(await portIsFree('127.0.0.1', port), true)
})

// ─── 规划行为(假 Docker + 假探测) ───────────────────────────────────────────

test('全新机器:三个默认端口都空闲 → 默认身份、默认端口、需要拉起', async (t) => {
  const p = await plan(t, { docker: fakeDocker([]), isPortFree: fakeProbe([]) })
  assert.equal(p.managed, true)
  assert.equal(p.stack, null)
  assert.equal(p.project, 'home')
  assert.deepEqual(p.ports, { mqtt: 1883, timescale: 5432, objectstore: 9000 })
  assert.equal(p.needsUp, true)
  assert.deepEqual(p.upServices, ['daq-mosquitto', 'daq-timescale', 'daq-minio'])
  assert.deepEqual(p.relocated, [])
})

test('默认端口被别人的容器占用 → 改到空闲端口,并记下占用者', async (t) => {
  const p = await plan(t, { docker: fakeDocker([{ name: 'timescaledb', project: 'timescaledb', ports: tsPorts }]), isPortFree: fakeProbe([5432]) })
  assert.equal(p.ports.timescale, 5433)
  assert.deepEqual(p.relocated, [{ dependency: 'timescale', label: 'Timescale', from: 5432, to: 5433, reason: '5432 已被 timescaledb 占用' }])
  assert.equal(p.ports.mqtt, 1883)
  // 没有身份冲突:仍是默认身份
  assert.equal(p.stack, null)
})

test('端口被非容器进程占用 → 顺延到下一个空闲端口', async (t) => {
  const p = await plan(t, { docker: fakeDocker([]), isPortFree: fakeProbe([5432, 5433, 5434]) })
  assert.equal(p.ports.timescale, 5435)
  assert.equal(p.relocated[0].reason, '5432 已被 本机其它进程 占用')
})

test('自己的容器在跑 → 沿用容器实际发布的端口,不需要重新拉起', async (t) => {
  const p = await plan(t, {
    docker: fakeDocker([
      { name: 'awshop-daq-mosquitto', project: 'home', ports: '127.0.0.1:1883->1883/tcp' },
      { name: 'awshop-daq-timescale', project: 'home', env: { POSTGRES_PASSWORD: SECRET }, ports: '127.0.0.1:15432->5432/tcp' },
      { name: 'awshop-daq-minio', project: 'home', env: OS, ports: '127.0.0.1:9000->9000/tcp' },
    ]),
    isPortFree: noProbe('自己的容器在跑时不应再探测端口'),
  })
  assert.deepEqual(p.ports, { mqtt: 1883, timescale: 15432, objectstore: 9000 })
  assert.equal(p.needsUp, false)
  assert.equal(p.deps.timescale.state, 'ours')
  // 没有规划文件时不知道当初为什么改端口,但"相对配置端口改了什么"仍然要如实报出来
  assert.deepEqual(p.relocated, [{ dependency: 'timescale', label: 'Timescale', from: 5432, to: 15432, reason: '配置端口 5432 不可用,沿用容器已发布的端口' }])
})

test('重启沿用上次规划:不探测、不重新拉起,改端口的提示与原因都还在', async (t) => {
  const dataDir = workdir(t)
  const base = { dataDir, composeDir: join(dataDir, 'home'), composeFile: join(dataDir, 'home', 'docker-compose.yml'), creds: CREDS }
  const foreign = { name: 'timescaledb', project: 'timescaledb', ports: tsPorts }
  const first = await planDaqInfrastructure({ ...base, cfg: DEFAULT_CFG, policy: 'auto', docker: fakeDocker([foreign]), isPortFree: fakeProbe([5432]) })
  assert.equal(first.ports.timescale, 5433)

  const ours = fakeDocker([
    { name: 'awshop-daq-mosquitto', project: 'home', ports: '127.0.0.1:1883->1883/tcp' },
    { name: 'awshop-daq-timescale', project: 'home', env: { POSTGRES_PASSWORD: SECRET }, ports: '127.0.0.1:5433->5432/tcp' },
    { name: 'awshop-daq-minio', project: 'home', env: OS, ports: '127.0.0.1:9000->9000/tcp' },
  ])
  const second = await planDaqInfrastructure({ ...base, cfg: DEFAULT_CFG, policy: 'auto', docker: ours, isPortFree: noProbe('沿用规划时不应探测端口') })
  assert.equal(second.needsUp, false)
  assert.deepEqual(second.ports, first.ports)
  assert.deepEqual(second.relocated, first.relocated)
})

test('always 策略:自己的容器都在跑也要对账一次', async (t) => {
  const p = await plan(t, {
    policy: 'always',
    docker: fakeDocker([
      { name: 'awshop-daq-mosquitto', project: 'home', ports: '127.0.0.1:1883->1883/tcp' },
      { name: 'awshop-daq-timescale', project: 'home', env: { POSTGRES_PASSWORD: SECRET }, ports: tsPorts },
      { name: 'awshop-daq-minio', project: 'home', env: OS, ports: '127.0.0.1:9000->9000/tcp' },
    ]),
    isPortFree: fakeProbe([1883, 5432, 9000]),
  })
  assert.equal(p.needsUp, true)
  assert.deepEqual(p.upServices, ['daq-mosquitto', 'daq-timescale', 'daq-minio'])
})

test('同名容器属于别的 compose 项目 → 派生独立身份,不接管', async (t) => {
  const p = await plan(t, {
    docker: fakeDocker([{ name: 'awshop-daq-mosquitto', state: 'exited', project: 'agentworkshop', ports: '' }]),
    isPortFree: fakeProbe([]),
  })
  assert.equal(p.stack, deriveStackId(p.dataDir))
  assert.equal(p.project, p.stack)
  assert.match(p.identityReason ?? '', /awshop-daq-mosquitto.*其它 compose 项目.*agentworkshop/)
  assert.deepEqual(p.upServices, ['daq-mosquitto', 'daq-timescale', 'daq-minio'])
  assert.equal(p.ports.mqtt, 1883)
})

test('目录名推不出项目名(中文) → 按数据目录派生身份与项目名', async (t) => {
  const dataDir = workdir(t)
  const p = await planDaqInfrastructure({
    cfg: DEFAULT_CFG, policy: 'auto', dataDir, composeDir: join(dataDir, '数采平台'), composeFile: join(dataDir, '数采平台', 'docker-compose.yml'), creds: CREDS,
    docker: fakeDocker([]), isPortFree: fakeProbe([]),
  })
  assert.equal(p.stack, deriveStackId(dataDir))
  assert.equal(p.project, p.stack)
  assert.match(p.identityReason ?? '', /项目名/)
})

test('同名栈凭据与本数据目录不一致 → 派生独立身份,不动别人的栈', async (t) => {
  const docker = fakeDocker([
    { name: 'awshop-daq-timescale', project: 'home', env: { POSTGRES_PASSWORD: 'someone-elses' }, ports: tsPorts },
    { name: 'awshop-daq-minio', project: 'home', env: { MINIO_ROOT_USER: 'other', MINIO_ROOT_PASSWORD: 'other' }, ports: '127.0.0.1:9000->9000/tcp' },
  ])
  const p = await plan(t, { docker, isPortFree: fakeProbe([5432, 9000]) })
  assert.equal(p.stack, deriveStackId(p.dataDir))
  assert.match(p.identityReason ?? '', /awshop-daq-timescale.*凭据/)
  assert.equal(p.ports.timescale, 5433)
  assert.equal(p.ports.objectstore, 9001)
  // 凭据一致就不必再查 MinIO
  const okDocker = fakeDocker([{ name: 'awshop-daq-timescale', project: 'home', env: { POSTGRES_PASSWORD: SECRET }, ports: tsPorts }])
  const ok = await plan(t, { docker: okDocker, isPortFree: fakeProbe([]) })
  assert.equal(ok.stack, null)
})

test('本数据目录刚生成凭据,而同名数据卷已存在(口令未知)→ 不往旧卷上挂', async (t) => {
  const p = await plan(t, { docker: fakeDocker([], ['home_awshop-daq-tsdata']), isPortFree: fakeProbe([]), creds: { ...CREDS, fresh: true } })
  assert.equal(p.stack, deriveStackId(p.dataDir))
  assert.match(p.identityReason ?? '', /home_awshop-daq-tsdata/)
  // 凭据文件早已存在(上次就是这套栈)→ 沿用默认身份,数据卷续用
  const kept = await plan(t, { docker: fakeDocker([], ['home_awshop-daq-tsdata']), isPortFree: fakeProbe([]) })
  assert.equal(kept.stack, null)
})

test('运维显式配了凭据的依赖被别的服务占用 → 视为外部服务,直连不换端口', async (t) => {
  // 凭据是否"运维显式配置"由调用方在注入环境变量之前判定(本机生成的凭据也会进 env,
  // 事后从配置里分不出来),规划只认这份判定
  const p = await plan(t, {
    operatorOwned: { timescale: true },
    docker: fakeDocker([{ name: 'timescaledb', project: 'timescaledb', ports: tsPorts }]),
    isPortFree: fakeProbe([5432]),
  })
  assert.equal(p.ports.timescale, 5432)
  assert.equal(p.deps.timescale.state, 'external')
  assert.deepEqual(p.upServices, ['daq-mosquitto', 'daq-minio'])
  assert.deepEqual(p.relocated, [])
})

test('规划落盘:重启沿用上次端口;运维改了配置端口才重新规划,身份保留', async (t) => {
  const dataDir = workdir(t)
  const base = { dataDir, composeDir: join(dataDir, 'home'), composeFile: join(dataDir, 'home', 'docker-compose.yml'), creds: CREDS }
  const busy = [5432]
  const first = await planDaqInfrastructure({ ...base, cfg: DEFAULT_CFG, policy: 'auto', docker: fakeDocker([{ name: 'timescaledb', project: 'timescaledb', ports: tsPorts }]), isPortFree: fakeProbe(busy) })
  assert.equal(first.ports.timescale, 5433)
  const saved = readPlanFile(join(dataDir, 'daq-infra-plan.json'))
  assert.equal(saved?.ports.timescale, 5433)
  assert.equal(saved?.relocated[0].to, 5433)

  // 重启:5433 也被占了 → 顺延;之前的规划端口优先于配置端口
  busy.push(5433)
  const second = await planDaqInfrastructure({ ...base, cfg: DEFAULT_CFG, policy: 'auto', docker: fakeDocker([{ name: 'timescaledb', project: 'timescaledb', ports: tsPorts }]), isPortFree: fakeProbe(busy) })
  assert.equal(second.ports.timescale, 5434)

  // 运维把配置端口改到 25432 且空闲 → 以新配置为准
  const third = await planDaqInfrastructure({ ...base, cfg: { ...DEFAULT_CFG, timescale: { ...DEFAULT_CFG.timescale, port: 25432 } }, policy: 'auto', docker: fakeDocker([]), isPortFree: fakeProbe([]) })
  assert.equal(third.ports.timescale, 25432)
  assert.equal(third.stack, null)

  // 自己的容器正跑在 25432,运维又把配置改到 35432 → 搬到新端口(重建容器),而不是守着旧端口
  const fourth = await planDaqInfrastructure({
    ...base,
    cfg: { ...DEFAULT_CFG, timescale: { ...DEFAULT_CFG.timescale, port: 35432 } },
    policy: 'auto',
    docker: fakeDocker([{ name: 'awshop-daq-timescale', project: 'home', env: { POSTGRES_PASSWORD: SECRET }, ports: '127.0.0.1:25432->5432/tcp' }]),
    isPortFree: fakeProbe([25432]),
  })
  assert.equal(fourth.ports.timescale, 35432)
  assert.equal(fourth.deps.timescale.state, 'free')
  assert.ok(fourth.upServices.includes('daq-timescale'))
})

test('上次的规划端口后来被别人的服务占了 → 再找下一个空闲端口', async (t) => {
  const dataDir = workdir(t)
  const base = { dataDir, composeDir: join(dataDir, 'home'), composeFile: join(dataDir, 'home', 'docker-compose.yml'), creds: CREDS }
  const first = await planDaqInfrastructure({ ...base, cfg: DEFAULT_CFG, policy: 'auto', docker: fakeDocker([{ name: 'timescaledb', project: 'timescaledb', ports: tsPorts }]), isPortFree: fakeProbe([5432]) })
  assert.equal(first.ports.timescale, 5433)
  const second = await planDaqInfrastructure({ ...base, cfg: DEFAULT_CFG, policy: 'auto', docker: fakeDocker([{ name: 'timescaledb', project: 'timescaledb', ports: tsPorts }, { name: 'other', project: 'other', ports: '127.0.0.1:5433->5433/tcp' }]), isPortFree: fakeProbe([5432, 5433]) })
  assert.equal(second.ports.timescale, 5434)
})

test('规划落盘后身份固定:下次启动即使冲突消失也沿用派生身份(数据卷不换)', async (t) => {
  const dataDir = workdir(t)
  const base = { dataDir, composeDir: join(dataDir, 'home'), composeFile: join(dataDir, 'home', 'docker-compose.yml'), creds: CREDS }
  const first = await planDaqInfrastructure({ ...base, cfg: DEFAULT_CFG, policy: 'auto', docker: fakeDocker([{ name: 'awshop-daq-mosquitto', project: 'agentworkshop', state: 'exited' }]), isPortFree: fakeProbe([]) })
  assert.ok(first.stack)
  const second = await planDaqInfrastructure({ ...base, cfg: DEFAULT_CFG, policy: 'auto', docker: fakeDocker([]), isPortFree: fakeProbe([]) })
  assert.equal(second.stack, first.stack)
})

test('规划文件损坏时不影响启动:按全新规划', async (t) => {
  const dataDir = workdir(t)
  writeFileSync(join(dataDir, 'daq-infra-plan.json'), '{ not json')
  const p = await planDaqInfrastructure({ cfg: DEFAULT_CFG, policy: 'auto', dataDir, composeDir: join(dataDir, 'home'), composeFile: join(dataDir, 'home', 'docker-compose.yml'), creds: CREDS, docker: fakeDocker([]), isPortFree: fakeProbe([]) })
  assert.equal(p.managed, true)
  assert.deepEqual(p.ports, { mqtt: 1883, timescale: 5432, objectstore: 9000 })
})

test('不规划的情形:策略 never / 地址不是回环 / 没有 compose 文件 / Docker 清单取不到', async (t) => {
  const never = await plan(t, { policy: 'never', docker: fakeDocker([]), isPortFree: fakeProbe([]) })
  assert.equal(never.managed, false)
  const remote = await plan(t, { cfg: { ...DEFAULT_CFG, timescale: { ...DEFAULT_CFG.timescale, host: '10.0.0.9' } }, docker: fakeDocker([]), isPortFree: fakeProbe([]) })
  assert.equal(remote.managed, false)
  const noFile = await plan(t, { composeFile: null, docker: fakeDocker([]), isPortFree: fakeProbe([]) })
  assert.equal(noFile.managed, false)
  const daemonDown = await plan(t, { docker: { inventory: async () => null, containerEnv: async () => null }, isPortFree: fakeProbe([]) })
  assert.equal(daemonDown.managed, false)
})

test('强制项:拉起时报容器名冲突 → 派生身份;报端口绑定失败 → 换端口', async (t) => {
  const p = await plan(t, {
    docker: fakeDocker([]), isPortFree: fakeProbe([]),
    forced: { stack: deriveStackId('x'), rejectPorts: new Set([1883]) },
  })
  assert.equal(p.stack, deriveStackId('x'))
  assert.equal(p.project, p.stack)
  assert.equal(p.ports.mqtt, 1884)
  assert.match(p.identityReason ?? '', /容器名冲突/)
})

test('默认端口都被占且顺延段也满了 → 落到系统分配的空闲端口', async (t) => {
  const busy = [1883, ...Array.from({ length: 60 }, (_, i) => 1884 + i)]
  const p = await plan(t, { docker: fakeDocker([]), isPortFree: fakeProbe(busy) })
  assert.ok(!busy.includes(p.ports.mqtt), `实际选到 ${p.ports.mqtt}`)
})

test('避让端口(应用自己的监听端口)不会被选走;三个依赖不会选到同一个端口', async (t) => {
  const p = await plan(t, { docker: fakeDocker([]), isPortFree: fakeProbe([5432, 5434]), avoid: [5433] })
  assert.equal(p.ports.timescale, 5435)
  assert.equal(new Set(Object.values(p.ports)).size, 3)
})

test('拉起后记录 compose 命令行,运维可照此手动复现同一套栈', async (t) => {
  const p = await plan(t, { docker: fakeDocker([]), isPortFree: fakeProbe([]) })
  assert.deepEqual(p.compose.project, 'home')
  assert.ok(p.compose.args.includes('--project-name'))
})

test('依赖表与 compose 种子、环境变量名一一对应', () => {
  assert.deepEqual(DAQ_DEPENDENCIES.map(d => d.key), ['mqtt', 'timescale', 'objectstore'])
  const seed = readFileSync(join(process.cwd(), 'docker-compose.yml'), 'utf8').replace(/\r\n/g, '\n')
  for (const d of DAQ_DEPENDENCIES) {
    assert.ok(seed.includes(`  ${d.service}:`), `compose 种子缺服务 ${d.service}`)
    assert.ok(seed.includes(`\${${d.env}:-${d.defaultPort}}`), `compose 种子的 ${d.service} 端口应可由 ${d.env} 覆盖`)
    assert.ok(seed.includes(`\${AW_DAQ_STACK:-${LEGACY_STACK}}-${d.service}`), `compose 种子的 ${d.service} 容器名应可由 AW_DAQ_STACK 覆盖`)
  }
  // minio/minio 已从 Docker Hub 下架(2026-12-08 实测 404):种子不许再指向它,新机器上永远拉不下来
  assert.ok(!/^\s*image:\s*minio\/minio\b/m.test(seed), 'compose 种子不得使用已下架的 minio/minio 镜像')
  assert.match(seed, /image: \$\{AW_DAQ_OBJECTSTORE_IMAGE:-[\w./:-]+\}/, '对象存储镜像应可由 AW_DAQ_OBJECTSTORE_IMAGE 覆盖且缺省值可用')
  assert.match(seed, /awshop-daq-objdata:\/bitnami\/minio\/data/, '具名数据卷按替代镜像的约定挂载(卷名不变,老数据续用)')
})
