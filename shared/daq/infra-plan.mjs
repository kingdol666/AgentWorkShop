// ============================================================
// 数采依赖(Docker)的端口与身份规划 —— 服务端与 CLI 共用,零依赖
// ------------------------------------------------------------
// docker 模式下,平台经 docker compose 拉起三个依赖:MQTT(1883)、Timescale(5432)、
// MinIO(9000),容器名固定为 awshop-daq-*。固定的端口与名字在这几类机器上会撞:
//   · 别的项目自己起的 Timescale / MQTT / MinIO;
//   · 本机原生安装的 PostgreSQL / Mosquitto 服务;
//   · 同机另一套 AgentWorkShop(另一个数据目录)先起过的同名容器。
// 此前只做 TCP 探测:端口"通"就当作依赖就绪,连到别人的库上必然认证失败并永久降级;
// 拉起时端口或容器名冲突则 compose 报错,进入 30 秒重试的死循环。
//
// 现在启动时先规划,再决定怎么拉起、连哪里:
//   1) 逐个依赖判定端口状态 —— ours(自己的容器在跑)/ free / 被别人占用;
//   2) 被别人占用 → 改到空闲端口(上次规划的端口 → 配置端口 +1 起顺延 → 系统分配);
//   3) 容器名已被别的 compose 项目占用、同名栈凭据对不上、或同名数据卷口令未知
//      → 按数据目录派生一套独立身份(容器名 / 项目名 / 数据卷),不接管、不改动别人的;
//   4) 结果写入数据目录 daq-infra-plan.json,重启沿用;后端按规划后的端口连接。
// 只管"平台自己的栈":三个地址都是本机回环、策略允许拉起、Docker 可用时才规划;
// 运维显式给了凭据的依赖视为外部服务,照旧直连,不换端口。
// ============================================================
import { createHash } from 'node:crypto'
import { execFile, spawn } from 'node:child_process'
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { createConnection, createServer } from 'node:net'
import { basename, dirname, join, resolve } from 'node:path'
import { promisify } from 'node:util'

const execFileAsync = promisify(execFile)

export const PLAN_FILE = 'daq-infra-plan.json'
export const PLAN_ENV_FILE = 'daq-infra-plan.env'
const OVERRIDE_FILE = 'daq-infra.compose-override.yml'
/** compose 插值变量:容器名前缀 */
export const STACK_ENV = 'AW_DAQ_STACK'
/** 默认身份:容器 awshop-daq-*,与 0.26.13 及之前的部署一致(数据卷不换) */
export const LEGACY_STACK = 'awshop'
/** compose 文件里声明的具名数据卷(项目名作前缀) */
const STACK_VOLUMES = ['awshop-daq-tsdata', 'awshop-daq-objdata']
/** 容器环境变量里存凭据的键(镜像自带的变量名) */
const CONTAINER_SECRET = {
  'daq-timescale': ['POSTGRES_PASSWORD'],
  'daq-minio': ['MINIO_ROOT_USER', 'MINIO_ROOT_PASSWORD'],
}
/** 配置端口起顺延扫描的端口个数;用完再请系统分配 */
const SCAN_COUNT = 40
const EPHEMERAL_TRIES = 5
const LOOPBACK = new Set(['127.0.0.1', 'localhost', '::1', '[::1]', '0:0:0:0:0:0:0:1'])

/** 三个依赖:配置段 → compose 服务 → 容器内端口 → compose 插值变量 */
export const DAQ_DEPENDENCIES = Object.freeze([
  Object.freeze({ key: 'mqtt', label: 'MQTT', service: 'daq-mosquitto', containerPort: 1883, defaultPort: 1883, env: 'AW_DAQ_MQTT_PORT' }),
  Object.freeze({ key: 'timescale', label: 'Timescale', service: 'daq-timescale', containerPort: 5432, defaultPort: 5432, env: 'AW_DAQ_TIMESCALE_PORT' }),
  Object.freeze({ key: 'objectstore', label: 'MinIO', service: 'daq-minio', containerPort: 9000, defaultPort: 9000, env: 'AW_DAQ_OBJECTSTORE_PORT' }),
])

const DEP_KEYS = DAQ_DEPENDENCIES.map(d => d.key)
const toPort = (value, fallback) => (Number.isInteger(Number(value)) && Number(value) > 0 && Number(value) <= 65535 ? Number(value) : fallback)

// ─── 纯函数 ────────────────────────────────────────────────────────────────

export function isLoopbackHost(host) {
  return LOOPBACK.has(String(host ?? '').trim().toLowerCase())
}

/**
 * docker compose 默认项目名的推导规则(实测 compose 2.39):小写、去掉 [a-z0-9_-] 以外的
 * 字符、再去掉开头的非字母数字。全中文或纯符号的目录名推不出来 —— compose 直接报
 * "project name must not be empty",这种目录下旧版根本拉不起来。
 */
export function composeProjectName(dir) {
  return basename(resolve(dir)).toLowerCase().replace(/[^a-z0-9_-]+/g, '').replace(/^[^a-z0-9]+/, '')
}

/** 独立身份:按数据目录派生,同一数据目录稳定不变(Windows 下大小写不敏感) */
export function deriveStackId(dataDir) {
  let key = resolve(String(dataDir))
  if (process.platform === 'win32') key = key.toLowerCase()
  return `${LEGACY_STACK}-${createHash('sha256').update(key).digest('hex').slice(0, 6)}`
}

/** 容器名:默认 awshop-daq-<服务>;派生身份 <stack>-daq-<服务> */
export function containerName(stack, service) {
  return `${stack ?? LEGACY_STACK}-${service}`
}

/**
 * docker ps 的 Ports 列 → 发布映射。形如
 * "0.0.0.0:5432->5432/tcp, [::]:5432->5432/tcp, 2888/tcp, 0.0.0.0:6333-6334->6333-6334/tcp"
 * (只 expose 未 publish 的端口不带宿主机地址,不算发布)。
 */
export function parsePortMappings(text) {
  const out = []
  for (const part of String(text ?? '').split(',')) {
    const m = /^\s*(?:(\S+):)?(\d+)(?:-\d+)?->(\d+)(?:-\d+)?\/(?:tcp|udp)\s*$/.exec(part)
    if (m) out.push({ host: m[1] ?? '', published: Number(m[2]), target: Number(m[3]) })
  }
  return out
}

/** docker ps -a 与 docker volume ls 的输出 → 容器与数据卷清单 */
export function parseInventory(psText, volumeText) {
  const containers = []
  for (const line of String(psText ?? '').split(/\r?\n/)) {
    if (!line.trim()) continue
    const [name, state = '', project = '', ports = ''] = line.split('|')
    if (!name) continue
    containers.push({ name, state: state.toLowerCase(), project: project || null, ports: parsePortMappings(ports) })
  }
  const volumes = new Set(String(volumeText ?? '').split(/\r?\n/).map(s => s.trim()).filter(Boolean))
  return { containers, volumes }
}

/** compose 报错归类:决定是换身份、换端口重试、放下可选依赖,还是如实失败 */
export function classifyComposeError(text) {
  const s = String(text ?? '')
  if (/container name\s+"?\/?[\w.-]+"?\s+is already in use/i.test(s)) return 'name-conflict'
  if (/already allocated|address already in use|forbidden by its access permissions|An attempt was made to access a socket|Only one usage of each socket address|cannot assign requested address|port is (?:still )?(?:in use|occupied)/i.test(s)) return 'port-bind'
  // 镜像拉不下来:仓库不存在或无权限(如已下架的 minio/minio)、清单不存在、连不上仓库
  if (/pull access denied|repository does not exist|manifest unknown|no such manifest|failed to resolve reference|not found: manifest|Error response from daemon: Get \S+: (?:dial tcp|context deadline|net\/http|TLS|timeout|EOF|unexpected|lookup)/i.test(s)) return 'image-pull'
  if (/required variable\s+\S+\s+is missing a value/i.test(s)) return 'missing-variable'
  return 'unknown'
}

/**
 * 从 compose 的报错输出里认出是哪个服务出了错(行形如 " daq-minio Error …");认不出返回 null。
 * 各平台措辞不一,只用于"能不能放下可选依赖"的判断。
 */
export function failedComposeService(text) {
  return /\b(daq-[a-z]+)\s+(?:Error|Pulling\s+(?:failed|error))\b/i.exec(String(text ?? ''))?.[1] ?? null
}

/** 可选依赖:镜像拉不下来时可以先不拉起,平台按既有语义降级(图像帧落本地磁盘) */
export const OPTIONAL_SERVICES = Object.freeze(['daq-minio'])

/** compose 文件是否已支持端口/容器名插值(0.26.14 起的种子);旧版种子靠覆盖文件 */
export function supportsPlanInterpolation(text) {
  const s = String(text ?? '')
  return s.includes(`\${${STACK_ENV}:-`) && DAQ_DEPENDENCIES.every(d => s.includes(`\${${d.env}:-`))
}

/**
 * 旧版种子的覆盖文件:容器名是标量,直接覆盖;端口是列表,compose 合并时是追加而不是
 * 替换,必须用 !override(compose ≥ 2.24.4)。只写有变化的服务。
 */
export function buildOverrideYml({ stack, ports, cfgPorts }) {
  const lines = [
    '# AgentWorkShop 自动生成,请勿手改:数采依赖的容器名与宿主机端口规划。',
    '# 手动复现同一套栈:docker compose --env-file <数据目录>/daq-infra-credentials.env',
    '#   --env-file <数据目录>/daq-infra-plan.env -f docker-compose.yml -f <本文件> --project-name <项目名> up -d',
    'services:',
  ]
  for (const d of DAQ_DEPENDENCIES) {
    const renamed = stack !== null
    const rebind = ports[d.key] !== cfgPorts[d.key]
    if (!renamed && !rebind) continue
    lines.push(`  ${d.service}:`)
    if (renamed) lines.push(`    container_name: ${containerName(stack, d.service)}`)
    if (rebind) lines.push('    ports: !override', `      - "127.0.0.1:${ports[d.key]}:${d.containerPort}"`)
  }
  return lines.length > 4 ? `${lines.join('\n')}\n` : null
}

/** docker compose up 的命令行(全局开关一律放在子命令之前) */
export function composeUpArgs({ composeFile, overrideFile, project, envFiles = [], services }) {
  return [
    'compose',
    ...envFiles.flatMap(f => ['--env-file', f]),
    '-f', composeFile,
    ...(overrideFile ? ['-f', overrideFile] : []),
    '--project-name', project,
    'up', '-d',
    ...services,
  ]
}

/** 把规划后的端口写回配置副本;不规划时原样返回 */
export function applyPlanToConfig(cfg, plan) {
  if (!plan?.managed) return cfg
  const out = { ...cfg }
  for (const key of DEP_KEYS) {
    if (plan.ports?.[key] !== undefined) out[key] = { ...cfg[key], port: plan.ports[key] }
  }
  return out
}

/**
 * 上次规划过、且之后配置没变 → 规划后的端口(默认端口被占用时依赖实际在别的端口上);
 * 否则就是配置端口。aw start 预检与 aw doctor 只读这个,自己不规划。
 */
export function plannedConfig(cfg, dataDir) {
  const plan = dataDir ? readPlanFile(planFilePath(dataDir)) : null
  const applies = Boolean(plan) && DAQ_DEPENDENCIES.every(d => plan.cfgPorts[d.key] === toPort(cfg?.[d.key]?.port, d.defaultPort))
  return { cfg: applies ? applyPlanToConfig(cfg, { managed: true, ports: plan.ports }) : cfg, plan: applies ? plan : null }
}

// ─── 端口探测 ──────────────────────────────────────────────────────────────

const bindHostOf = host => (String(host).toLowerCase() === 'localhost' ? '127.0.0.1' : String(host))

function canConnect(host, port, timeoutMs) {
  return new Promise((resolve) => {
    const sock = createConnection({ host: bindHostOf(host), port })
    const done = (ok) => {
      sock.destroy()
      resolve(ok)
    }
    sock.setTimeout(timeoutMs, () => done(false))
    sock.once('connect', () => done(true))
    sock.once('error', () => done(false))
  })
}

function canBind(host, port) {
  return new Promise((resolve) => {
    const server = createServer()
    let settled = false
    const done = (ok) => {
      if (settled) return
      settled = true
      resolve(ok)
    }
    server.once('error', () => done(false))
    server.listen({ port, host: bindHostOf(host), exclusive: true }, () => {
      // 等端口真正释放再返回,否则紧接着的 docker 绑定会撞上这次探测
      server.close(() => done(true))
    })
  })
}

/**
 * 端口是否可用。两条探测互补:连得上说明有服务在听;绑不上说明被占或系统保留 ——
 * Linux 上关掉 userland-proxy 后已发布的端口没有监听者、只有 iptables 规则,单靠 bind 会误判;
 * Windows 的保留端口段连不上但绑不上,单靠 connect 会误判。
 */
export async function portIsFree(host, port, timeoutMs = 800) {
  if (await canConnect(host, port, timeoutMs)) return false
  return await canBind(host, port)
}

/** 请系统分配一个空闲端口(绑 0 号端口取号后立即释放) */
function osFreePort(host) {
  return new Promise((resolve) => {
    const server = createServer()
    server.once('error', () => resolve(null))
    server.listen({ port: 0, host: bindHostOf(host), exclusive: true }, () => {
      const { port } = server.address()
      server.close(() => resolve(port))
    })
  })
}

const isPort = n => Number.isInteger(n) && n > 0 && n <= 65535

async function pickFreePort({ host, origin, blocked, isPortFree }) {
  for (let i = 1; i <= SCAN_COUNT; i++) {
    const p = origin + i
    if (!isPort(p)) break
    if (blocked.has(p)) continue
    if (await isPortFree(host, p)) return p
  }
  for (let i = 0; i < EPHEMERAL_TRIES; i++) {
    const p = await osFreePort(host)
    if (isPort(p) && !blocked.has(p) && await isPortFree(host, p)) return p
  }
  return null
}

function hostPortOf(container, targetPort) {
  const mapping = container.ports.find(p => p.target === targetPort)
  return mapping ? mapping.published : null
}

function whoOccupies(inv, port) {
  const names = inv.containers.filter(c => c.state === 'running' && c.ports.some(p => p.published === port)).map(c => c.name)
  return names.length ? [...new Set(names)].join('、') : '本机其它进程'
}

// ─── Docker 命令行 ─────────────────────────────────────────────────────────

const PS_FORMAT = '{{.Names}}|{{.State}}|{{.Label "com.docker.compose.project"}}|{{.Ports}}'

/** Docker 命令行适配(可注入,单测用假的替代) */
export function createDockerCli({ exec = execFileAsync } = {}) {
  const run = (args, timeout) => exec('docker', args, { timeout, killSignal: 'SIGKILL', windowsHide: true, maxBuffer: 16 * 1024 * 1024 })
  const cli = {
    lastError: null,
    /** 一次 ps + 一次 volume ls 取全量清单;守护进程没起来等失败时返回 null */
    async inventory() {
      try {
        const [ps, volumes] = await Promise.all([
          run(['ps', '-a', '--format', PS_FORMAT], 4000),
          run(['volume', 'ls', '--format', '{{.Name}}'], 4000),
        ])
        return parseInventory(ps.stdout, volumes.stdout)
      }
      catch (err) {
        cli.lastError = err instanceof Error ? err.message : String(err)
        return null
      }
    },
    /** 读容器的环境变量(停止的容器也读得到);读不到返回 null */
    async containerEnv(name) {
      try {
        const { stdout } = await run(['inspect', name, '--format', '{{json .Config.Env}}'], 3000)
        const env = {}
        for (const kv of JSON.parse(stdout)) {
          const i = kv.indexOf('=')
          env[i > 0 ? kv.slice(0, i) : kv] = i > 0 ? kv.slice(i + 1) : ''
        }
        return env
      }
      catch {
        return null
      }
    },
  }
  return cli
}

/** 前台执行 compose;超时不算失败,由调用方交棒给后台进程 */
export async function runCompose({ args, cwd, env, timeoutMs }) {
  try {
    const { stdout, stderr } = await execFileAsync('docker', args, { cwd, env, timeout: timeoutMs, windowsHide: true, maxBuffer: 16 * 1024 * 1024 })
    return { ok: true, stdout, stderr }
  }
  catch (err) {
    if (err?.killed || err?.signal) return { ok: false, timedOut: true }
    return { ok: false, error: [err?.stderr, err?.stdout, err?.message].filter(Boolean).join('\n') }
  }
}

/** 后台分离执行 compose:服务进程退出也不打断(镜像下载动辄几分钟) */
export function startComposeDetached({ args, cwd, env, logFile }) {
  const fd = openSync(logFile, 'a')
  const child = spawn('docker', args, { cwd, env, detached: true, stdio: ['ignore', fd, fd], windowsHide: true })
  closeSync(fd)
  // docker 不存在等情况下后台进程起不来:只记日志,不能抛成未捕获异常
  child.once('error', err => console.warn(`[daq-infra] 后台 compose 启动失败: ${err?.message ?? err}`))
  child.unref()
  return child
}

// ─── 规划文件 ───────────────────────────────────────────────────────────────

export function planFilePath(dataDir) {
  return join(dataDir, PLAN_FILE)
}

export function embeddedFallbackPath(dataDir) {
  return join(dataDir, 'daq-embedded-fallback.json')
}

/** 自动回退后保留本机采集历史。已明确规划外置栈时以外置规划为准。 */
export function hasEmbeddedFallback(dataDir) {
  return existsSync(embeddedFallbackPath(dataDir)) && !existsSync(planFilePath(dataDir))
}

/** 读上次的规划;不存在、损坏或版本不符都按"没有"处理,不影响启动 */
export function readPlanFile(file) {
  try {
    const raw = JSON.parse(readFileSync(file, 'utf8'))
    if (!raw || typeof raw !== 'object' || raw.version !== 1) return null
    if (!raw.cfgPorts || !DEP_KEYS.every(k => isPort(raw.cfgPorts[k]) || raw.cfgPorts[k] === undefined)) return null
    if (raw.stack !== null && raw.stack !== undefined && !/^awshop-[0-9a-f]{6}$/.test(raw.stack)) return null
    return raw
  }
  catch {
    return null
  }
}

export function writePlanFile(file, plan) {
  mkdirSync(dirname(file), { recursive: true })
  const tmp = `${file}.${process.pid}.tmp`
  writeFileSync(tmp, `${JSON.stringify(plan, null, 2)}\n`)
  renameSync(tmp, file)
}

/** 规划里的 compose 插值变量(容器名前缀 + 三个端口),供 --env-file 手动复现 */
export function planEnvContent(env) {
  return `${Object.entries(env).map(([k, v]) => `${k}=${v}`).join('\n')}\n`
}

/** 找 compose 文件:启动目录(与 0.26.13 及之前同一位置)> 包内种子 */
export function locateComposeFile({ cwd = process.cwd(), packageRoot = process.env.AW_PACKAGE_ROOT } = {}) {
  for (const dir of [cwd, packageRoot]) {
    if (!dir) continue
    const file = join(dir, 'docker-compose.yml')
    if (existsSync(file)) return file
  }
  return null
}

// ─── 规划主流程 ─────────────────────────────────────────────────────────────

/**
 * 规划三个依赖的身份与端口。只读 Docker(清单与环境变量),不创建、不改动任何容器。
 *
 * @param {object} o
 * @param {object} o.cfg 配置 daq 段(mqtt / timescale / objectstore 的 host、port)
 * @param {'auto'|'always'|'never'} o.policy daq.startInfrastructure
 * @param {string} o.dataDir 数据目录:规划文件落在这里,也是派生身份的来源
 * @param {string|null} [o.composeFile] compose 文件;缺省按启动目录 → 包内种子查找
 * @param {{ inventory(): Promise<object|null>, containerEnv(name: string): Promise<Record<string,string>|null> }} o.docker
 * @param {(host: string, port: number) => Promise<boolean>} [o.isPortFree]
 * @param {{ tsSecret: string, osAccessId: string, osSecret: string, fresh?: boolean }} [o.creds] 本机凭据;
 *   fresh=本次启动刚生成(此前没有凭据文件)
 * @param {Partial<Record<'mqtt'|'timescale'|'objectstore', boolean>>} [o.operatorOwned]
 *   运维显式配置了凭据的依赖(须在把本机凭据注入环境变量之前判定);这类依赖被占用时直连,不换端口
 * @param {number[]} [o.avoid] 不能选的端口(应用自己的监听端口)
 * @param {string[]} [o.credentialEnvFiles] 本机凭据的 env 文件(与规划变量一起交给 compose --env-file)
 * @param {{ stack?: string|null, rejectPorts?: Iterable<number> }} [o.forced]
 *   拉起失败后的重试依据:容器名冲突 → 指定派生身份;端口绑定失败 → 排除这批端口
 */
export async function planDaqInfrastructure(o) {
  const { cfg, policy = 'auto', dataDir, docker, creds, forced = {} } = o
  const isPortFree = o.isPortFree ?? portIsFree
  const composeFile = o.composeFile === undefined ? locateComposeFile(o) : o.composeFile
  const deps = DAQ_DEPENDENCIES.map(d => ({
    key: d.key,
    label: d.label,
    service: d.service,
    containerPort: d.containerPort,
    host: String(cfg?.[d.key]?.host ?? '127.0.0.1').trim() || '127.0.0.1',
    configuredPort: toPort(cfg?.[d.key]?.port, d.defaultPort),
  }))
  const cfgPorts = Object.fromEntries(deps.map(d => [d.key, d.configuredPort]))
  const base = {
    version: 1,
    managed: false,
    dataDir,
    planFile: planFilePath(dataDir),
    composeFile,
    project: null,
    stack: null,
    identityReason: null,
    cfgPorts,
    ports: { ...cfgPorts },
    deps: {},
    relocated: [],
    needsUp: false,
    upServices: [],
    startedBy: 'direct',
  }
  const bail = reason => ({ ...base, reason })

  // 不规划的四类:运维要求只直连 / 没有 compose 文件 / 地址不是本机回环 / Docker 不可用
  if (policy === 'never') return bail('daq.startInfrastructure=never:只按配置直连')
  if (!composeFile) return bail('未找到 docker-compose.yml')
  if (!deps.every(d => isLoopbackHost(d.host))) return bail('依赖地址不是本机回环:按外部服务直连')
  if (!docker) return bail('本机没有 Docker')
  const inv = await docker.inventory()
  if (!inv) return bail('Docker 守护进程不可达')

  const saved = readPlanFile(base.planFile)
  // 运维改过配置端口 → 以新配置为准重新规划(身份保留,数据卷不换)
  const configUnchanged = Boolean(saved) && DEP_KEYS.every(k => saved.cfgPorts[k] === cfgPorts[k])
  const ports = configUnchanged ? { ...cfgPorts, ...Object.fromEntries(DEP_KEYS.filter(k => isPort(saved.ports?.[k])).map(k => [k, saved.ports[k]])) } : { ...cfgPorts }

  // 1) 身份:默认沿用 awshop-daq-*;只有确实撞上了才派生独立身份
  const fallbackId = deriveStackId(dataDir)
  const defaultProject = composeProjectName(dirname(composeFile))
  let stack = forced.stack ?? saved?.stack ?? null
  let identityReason = forced.stack ? '拉起时报容器名冲突' : saved?.identityReason ?? null
  if (!stack && !defaultProject) {
    stack = fallbackId
    identityReason = '目录名推不出 compose 项目名'
  }
  else if (!stack) {
    const legacy = inv.containers.filter(c => DAQ_DEPENDENCIES.some(d => c.name === containerName(null, d.service)))
    const foreign = legacy.filter(c => c.project !== defaultProject)
    if (foreign.length) {
      stack = fallbackId
      identityReason = `容器名 ${foreign.map(c => c.name).join('、')} 已属于其它 compose 项目(${[...new Set(foreign.map(c => c.project || '非 compose 管理'))].join('、')})`
    }
    else if (creds) {
      const mine = { POSTGRES_PASSWORD: creds.tsSecret, MINIO_ROOT_USER: creds.osAccessId, MINIO_ROOT_PASSWORD: creds.osSecret }
      for (const [service, keys] of Object.entries(CONTAINER_SECRET)) {
        const same = legacy.find(c => c.name === containerName(null, service))
        if (!same) continue
        const env = await docker.containerEnv(same.name)
        // 读不到环境变量(权限/驱动不支持)时不据此判定
        if (env && keys.some(k => env[k] !== mine[k])) {
          stack = fallbackId
          identityReason = `同名容器 ${same.name} 的凭据与本数据目录不一致`
          break
        }
      }
      if (!stack && creds.fresh) {
        // 刚生成的口令不可能打开旧数据卷:原容器已不在(如 compose down 留下的卷),不往上面挂
        const orphan = STACK_VOLUMES.find(v => inv.volumes.has(`${defaultProject}_${v}`))
        if (orphan && !legacy.some(c => c.name === containerName(null, 'daq-timescale'))) {
          stack = fallbackId
          identityReason = `数据卷 ${defaultProject}_${orphan} 已存在但口令未知(原容器已不在)`
        }
      }
    }
  }
  const project = stack ?? defaultProject

  // 2) 端口:逐个依赖判定
  const blocked = new Set([...(o.avoid ?? []), ...(forced.rejectPorts ?? [])])
  const out = { ...base, managed: true, project, stack, identityReason, ports: {}, compose: null }
  const movedNow = new Map()
  for (const d of deps) {
    const name = containerName(stack, d.service)
    const mine = inv.containers.find(c => c.name === name) ?? null
    const published = mine ? hostPortOf(mine, d.containerPort) : null
    const oursRunning = Boolean(mine) && mine.state === 'running' && published !== null
    // 没有规划文件时,自己容器实际发布的端口就是上次规划的唯一记录;运维改过配置端口则以配置为准
    const preferPublished = saved === null || configUnchanged
    const desired = published !== null && preferPublished ? published : ports[d.key]
    // 目标端口可用就直接用;被占则:运维指名的外部服务照旧直连,自己的依赖改到空闲端口
    const settle = async (want) => {
      if (!blocked.has(want) && await isPortFree(d.host, want)) return { port: want, state: 'free' }
      const occupant = whoOccupies(inv, want)
      if (o.operatorOwned?.[d.key]) return { port: want, state: 'external', reason: `${want} 已被 ${occupant} 占用` }
      const next = await pickFreePort({ host: d.host, origin: d.configuredPort, blocked, isPortFree })
      if (next === null) return { port: want, state: 'unavailable', reason: `${want} 已被 ${occupant} 占用,且找不到空闲端口` }
      return { port: next, state: 'relocated', from: want, reason: `${want} 已被 ${occupant} 占用` }
    }
    // 自己的容器在跑:沿用其实际端口,不探测;运维改了配置端口才搬过去(重建容器,数据卷不变)
    const result = oursRunning && desired === published
      ? { port: published, state: 'ours' }
      : await settle(desired)
    const { port, state, from = null, reason = null } = result
    out.ports[d.key] = port
    out.deps[d.key] = { host: d.host, port, configuredPort: d.configuredPort, state, container: mine ? name : null, reason }
    if (state === 'relocated') movedNow.set(d.key, { from, reason })
    if (state === 'free' || state === 'relocated' || (policy === 'always' && state === 'ours')) out.upServices.push(d.service)
    // 本轮已选走的端口,后面的依赖不再选
    blocked.add(port)
  }
  out.needsUp = out.upServices.length > 0
  // relocated 说明"当前规划相对配置端口改了什么",重启之后仍然可见:本轮刚改的用本轮的原因,
  // 沿用上次规划的沿用上次的原因 —— 不能只在改端口的那一刻出现一次
  out.relocated = deps.flatMap((d) => {
    if (out.ports[d.key] === d.configuredPort || out.deps[d.key].state === 'external') return []
    const now = movedNow.get(d.key)
    const before = Array.isArray(saved?.relocated) ? saved.relocated.find(r => r.dependency === d.key) : null
    return [{
      dependency: d.key,
      label: d.label,
      from: d.configuredPort,
      to: out.ports[d.key],
      reason: now?.reason ?? before?.reason ?? `配置端口 ${d.configuredPort} 不可用,沿用容器已发布的端口`,
    }]
  })
  out.startedBy = Object.values(out.deps).every(x => x.state === 'external') ? 'direct' : 'docker'

  // 3) compose 怎么拉:新版种子靠插值变量;旧版种子另加覆盖文件
  const env = { [STACK_ENV]: stack ?? LEGACY_STACK }
  for (const d of DAQ_DEPENDENCIES) env[d.env] = String(out.ports[d.key])
  const seedInterpolates = supportsPlanInterpolation(readFileSafe(composeFile))
  const overrideYml = seedInterpolates ? null : buildOverrideYml({ stack, ports: out.ports, cfgPorts })
  const overrideFile = overrideYml ? join(dataDir, OVERRIDE_FILE) : null
  const planEnvFile = join(dataDir, PLAN_ENV_FILE)
  const allServices = DAQ_DEPENDENCIES.map(d => d.service)
  out.compose = {
    project,
    composeFile,
    overrideFile,
    overrideYml,
    planEnvFile,
    env,
    /** 运维照此可手动复现同一套栈 */
    args: composeUpArgs({
      composeFile,
      overrideFile,
      project,
      envFiles: [...(o.credentialEnvFiles ?? []), planEnvFile].filter(existsSync),
      services: allServices,
    }),
  }

  // 4) 落盘:规划文件、compose 插值变量、(旧版种子的)覆盖文件。失败不阻断 —— 本次仍按规划连接
  const snapshot = {
    version: 1,
    updatedAt: new Date().toISOString(),
    project,
    stack,
    identityReason,
    cfgPorts,
    ports: out.ports,
    relocated: out.relocated,
    compose: { project, composeFile, overrideFile, args: out.compose.args },
  }
  try {
    mkdirSync(dataDir, { recursive: true })
    if (overrideYml) writeFileSync(overrideFile, overrideYml)
    writeFileSync(planEnvFile, planEnvContent(env))
    if (!saved || JSON.stringify({ ...saved, updatedAt: '' }) !== JSON.stringify({ ...snapshot, updatedAt: '' })) {
      writePlanFile(base.planFile, snapshot)
    }
  }
  catch (err) {
    out.persistError = err instanceof Error ? err.message : String(err)
  }
  return out
}

const readFileSafe = (file) => {
  try {
    return readFileSync(file, 'utf8')
  }
  catch {
    return ''
  }
}

export default planDaqInfrastructure
