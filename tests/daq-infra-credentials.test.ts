/**
 * 数采基础设施凭据引导 —— server/services/workshop/daq/infra-credentials.ts
 *
 * 凭据文件丢失后要能从"本数据目录自己的栈"读回口令,否则重新生成的口令打不开已初始化的数据卷。
 * 默认名字的栈(awshop-daq-*)与按数据目录派生身份的栈都要认;docker 一律注入假的读取器。
 */
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, test, type TestContext } from 'node:test'
import { dataDirFor } from '../shared/config/home.mjs'
import { deriveStackId } from '../shared/daq/infra-plan.mjs'
import {
  credentialsWereGenerated,
  loadOrCreateCredentials,
  operatorSetCredentialKeys,
  publishCredentialsToEnv,
  setContainerEnvReaderForTests,
} from '../server/services/workshop/daq/infra-credentials'

const ENV_KEYS = ['AW_MODE', 'AW_HOME', 'AW_DAQ_TIMESCALE_PASSWORD', 'AW_DAQ_OBJECTSTORE_ACCESSKEY', 'AW_DAQ_OBJECTSTORE_SECRETKEY', 'AW_DAQ_MODE', 'DAQ_TSDB_URL', 'DAQ_MQTT_URL'] as const
const savedEnv: Partial<Record<typeof ENV_KEYS[number], string | undefined>> = {}

/** 隔离 home:凭据文件落在 <home>/data 下 */
function home(t: TestContext): string {
  const dir = mkdtempSync(join(tmpdir(), 'aw-infra-cred-'))
  for (const key of ENV_KEYS) savedEnv[key] = process.env[key]
  process.env.AW_MODE = 'home'
  process.env.AW_HOME = dir
  for (const key of ENV_KEYS.slice(2)) Reflect.deleteProperty(process.env, key)
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

/** 假的容器环境读取器:记录查过哪些容器名 */
function fakeDocker(envOf: Record<string, Record<string, string>>): string[] {
  const asked: string[] = []
  setContainerEnvReaderForTests((name) => {
    asked.push(name)
    return envOf[name] ?? null
  })
  return asked
}

const TS = { POSTGRES_PASSWORD: 'ts-adopt-me' }
const OS = { MINIO_ROOT_USER: 'awshop-adopt', MINIO_ROOT_PASSWORD: 'os-adopt-me' }

afterEach(() => {
  setContainerEnvReaderForTests(null)
  for (const key of ENV_KEYS) {
    if (savedEnv[key] === undefined) Reflect.deleteProperty(process.env, key)
    else process.env[key] = savedEnv[key]
  }
})

test('凭据启动插件:embedded 和显式 URL 均不访问 Docker、不生成本机栈凭据', async (t) => {
  const dir = home(t)
  const asked = fakeDocker({})
  const g = globalThis as unknown as { defineNitroPlugin?: (fn: () => void) => () => void }
  const original = g.defineNitroPlugin
  g.defineNitroPlugin = fn => fn
  t.after(() => {
    if (original) g.defineNitroPlugin = original
    else delete g.defineNitroPlugin
  })
  const { default: boot } = await import('../server/plugins/00-daq-credentials')
  process.env.AW_DAQ_MODE = 'embedded'
  await boot({} as never)
  process.env.AW_DAQ_MODE = 'auto'
  process.env.DAQ_MQTT_URL = 'mqtt://127.0.0.1:18830'
  await boot({} as never)
  assert.deepEqual(asked, [])
  assert.equal(existsSync(join(dir, 'data', 'daq-infra-credentials.json')), false)
})

test('默认名字的栈在:凭据文件缺失时从它采纳,不重新生成', (t) => {
  const dir = home(t)
  const asked = fakeDocker({ 'awshop-daq-timescale': TS, 'awshop-daq-minio': OS })
  const creds = loadOrCreateCredentials({ adopt: true })
  assert.equal(creds.origin, 'adopted')
  assert.equal(creds.tsSecret, 'ts-adopt-me')
  assert.equal(credentialsWereGenerated(), false)
  assert.ok(existsSync(join(dir, 'data', 'daq-infra-credentials.json')))
  // 第二次直接读文件,不再问 docker
  asked.length = 0
  assert.equal(loadOrCreateCredentials({ adopt: true }).origin, 'file')
  assert.deepEqual(asked, [])
})

test('独立身份的栈在(规划文件丢了也认得):按数据目录现算出同一个身份并采纳', (t) => {
  home(t)
  const stack = deriveStackId(dataDirFor())
  const asked = fakeDocker({ [`${stack}-daq-timescale`]: TS, [`${stack}-daq-minio`]: OS })
  const creds = loadOrCreateCredentials({ adopt: true })
  assert.equal(creds.origin, 'adopted')
  assert.equal(creds.osAccessId, 'awshop-adopt')
  assert.equal(credentialsWereGenerated(), false)
  // 先看默认名字(没有),再看派生身份
  assert.deepEqual(asked, ['awshop-daq-timescale', `${stack}-daq-timescale`, `${stack}-daq-minio`])
})

test('规划里已定下独立身份:默认名字的那套栈不是本数据目录的,不去问它', (t) => {
  const dir = home(t)
  const stack = deriveStackId(dataDirFor())
  mkdirSync(dataDirFor(), { recursive: true })
  writeFileSync(join(dataDirFor(), 'daq-infra-plan.json'), JSON.stringify({ version: 1, cfgPorts: { mqtt: 1883, timescale: 5432, objectstore: 9000 }, stack }))
  const asked = fakeDocker({ 'awshop-daq-timescale': TS, 'awshop-daq-minio': OS, [`${stack}-daq-timescale`]: TS, [`${stack}-daq-minio`]: OS })
  const creds = loadOrCreateCredentials({ adopt: true })
  assert.equal(creds.origin, 'adopted')
  assert.deepEqual(asked, [`${stack}-daq-timescale`, `${stack}-daq-minio`])
  assert.ok(dir)
})

test('什么栈都没有:生成随机凭据并落盘,标记为"本次新生成"', (t) => {
  const dir = home(t)
  fakeDocker({})
  const creds = loadOrCreateCredentials({ adopt: true })
  assert.equal(creds.origin, 'generated')
  assert.ok(creds.tsSecret.length >= 24 && creds.osSecret.length >= 24)
  assert.equal(credentialsWereGenerated(), true)
  assert.ok(existsSync(join(dir, 'data', 'daq-infra-credentials.json')))
  assert.ok(existsSync(join(dir, 'data', 'daq-infra-credentials.env')))
  const env = readFileSync(join(dir, 'data', 'daq-infra-credentials.env'), 'utf8')
  assert.ok(env.includes('AW_DAQ_TIMESCALE_PASSWORD=') && env.includes('AW_DAQ_OBJECTSTORE_SECRETKEY='))
})

test('只读到一半凭据不算采纳:不拿半套凭据去连库', (t) => {
  home(t)
  fakeDocker({ 'awshop-daq-timescale': TS })
  const creds = loadOrCreateCredentials({ adopt: true })
  assert.equal(creds.origin, 'generated')
})

test('运维显式给了凭据:注入环境变量时不覆盖;注入后仍能分清"运维给的"', (t) => {
  home(t)
  fakeDocker({})
  const creds = loadOrCreateCredentials({ adopt: true })
  process.env.AW_DAQ_TIMESCALE_PASSWORD = 'operator-value'
  publishCredentialsToEnv(creds)
  assert.equal(process.env.AW_DAQ_TIMESCALE_PASSWORD, 'operator-value')
  assert.equal(process.env.AW_DAQ_OBJECTSTORE_SECRETKEY, creds.osSecret)
  const owned = operatorSetCredentialKeys()
  assert.equal(owned.has('tsSecret'), true)
  assert.equal(owned.has('osSecret'), false)
})
