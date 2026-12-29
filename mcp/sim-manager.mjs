/**
 * mcp/sim-manager.mjs —— 托管影子模拟器进程管理器(纯 Node ESM,零 @/ 别名、零 bench 依赖)。
 *
 * 安全红线:
 * - 托管窗口 [4006, 4056] 整数且 !== 4010(4010 共享实例永不作为托管目标);
 * - 归属自证 = /api/attestation 返回的 nonce(启动时注入随机 128bit nonce)与 pid 双重匹配;
 * - 停止只接受注册表内且实时 nonce+pid 匹配的实例;绝不按端口杀非托管进程;
 * - 目标端口或偏移后的内置 MQTT broker 端口被他人占用时直接报错退出,不抢占不强杀。
 */
import {
  existsSync, readFileSync, writeFileSync, mkdirSync, renameSync, rmSync, cpSync,
  readdirSync, statSync, lstatSync, realpathSync, symlinkSync, openSync, closeSync,
} from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { randomBytes } from 'node:crypto'
import { spawn, spawnSync } from 'node:child_process'
import net from 'node:net'
import { fileURLToPath, pathToFileURL } from 'node:url'
import {
  validateSimPort, brokerPortFor, SHADOW_PORT_MIN, SHADOW_PORT_MAX,
} from './sim-twin.mjs'

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))
const trimSlash = s => String(s ?? '').replace(/\/+$/, '')

function timeoutSignal(ms) {
  try {
    return typeof AbortSignal?.timeout === 'function' ? AbortSignal.timeout(ms) : undefined
  }
  catch {
    return undefined
  }
}

/**
 * 模拟器控制面 HTTP 请求(自动拼 `${trimSlash(simBase)}/api${apiPath}`,apiPath 传 '/nodes' 不带 /api)。
 * 解 `{code:0,data}` 信封;非 JSON(HTML 等)返回 ok:false;网络异常不抛出,返回 ok:false, status:0。
 */
export async function simRequest(fetchImpl, simBase, method, apiPath, body, timeoutMs = 15_000) {
  const f = fetchImpl || globalThis.fetch
  const rawPath = String(apiPath ?? '')
  const rel = rawPath.startsWith('/api/') ? rawPath.slice(4) : (rawPath.startsWith('/') ? rawPath : `/${rawPath}`)
  const url = `${trimSlash(simBase)}/api${rel}`
  const httpMethod = String(method ?? 'GET').toUpperCase()
  let res
  try {
    res = await f(url, {
      method: httpMethod,
      headers: body !== undefined
        ? { 'content-type': 'application/json', 'accept': 'application/json' }
        : { accept: 'application/json' },
      body: body !== undefined ? JSON.stringify(body) : undefined,
      signal: timeoutSignal(timeoutMs),
    })
  }
  catch (err) {
    return { ok: false, status: 0, data: null, message: err?.message ?? String(err) }
  }

  const status = Number(res?.status ?? (res?.ok ? 200 : 0))
  const httpOk = typeof res?.ok === 'boolean' ? res.ok : (status >= 200 && status < 300)
  let json
  try {
    if (typeof res?.json === 'function') json = await res.json()
    else if (typeof res?.text === 'function') json = JSON.parse(await res.text())
    else throw new Error('响应对象不支持 json()/text()')
  }
  catch {
    return { ok: false, status, data: null, message: '非 JSON 响应(路由未就绪或端口错误)' }
  }

  if (json !== null && typeof json === 'object' && !Array.isArray(json) && typeof json.code === 'number') {
    const ok = json.code === 0 && httpOk
    const msg = ok
      ? (json.message ?? 'ok')
      : (json.data && typeof json.data === 'object' && json.data.message
          ? json.data.message
          : (typeof json.message === 'string' && json.message && json.message !== 'ok' ? json.message : `HTTP ${status} (code=${json.code})`))
    return { ok, status, data: json.data ?? null, message: msg }
  }

  const msg = httpOk
    ? 'ok'
    : (json?.data && typeof json.data === 'object' && json.data.message
        ? json.data.message
        : (json?.message ?? json?.statusMessage ?? `HTTP ${status}`))
  return { ok: httpOk, status, data: json, message: String(msg ?? '') }
}

/** TCP 连接探测端口是否在 127.0.0.1 被监听(connect 成功=占用,ECONNREFUSED/超时=未监听) */
export function isPortListening(port, host = '127.0.0.1', timeoutMs = 400) {
  return new Promise((resolve) => {
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
      resolve(false)
      return
    }
    let settled = false
    const done = (val) => {
      if (settled) return
      settled = true
      try {
        socket.destroy()
      }
      catch {
        /* ignore */
      }
      resolve(val)
    }
    let socket
    try {
      socket = net.createConnection({ host, port })
    }
    catch {
      resolve(false)
      return
    }
    socket.setTimeout(timeoutMs)
    socket.once('connect', () => done(true))
    socket.once('timeout', () => done(false))
    socket.once('error', () => done(false))
    socket.once('close', () => done(false))
  })
}

/**
 * 影子源码端口重映射与环回绑定纯函数变换(与 bench/lib/sim.mjs 规则等价,跨平台可用,无监听器校验耦合)。
 * marker 缺失时严格 throw,杜绝「以为绑了 127.0.0.1 实际暴露 0.0.0.0」。
 */
export function transformShadowSource(source, sourcePath, simPort) {
  const offset = (simPort - 4010) * 1000
  let result = String(source)
    .replace(/(port:\s*)(5[89]\d{2}|1[56]\d{3}|18830)\b/g, (_, a, n) => a + (Number(n) + offset))
    .replace(/(mqtt:\/\/127\.0\.0\.1:)(18830)\b/g, (_, a, n) => a + (Number(n) + offset))
    .replace(/(['"])0\.0\.0\.0\1/g, (_, quote) => `${quote}127.0.0.1${quote}`)

  const normalizedPath = String(sourcePath).replaceAll('\\', '/')
  if (/\/protocols\/modbus-(tcp|rtu)\.ts$/.test(normalizedPath)) {
    const marker = /const host = node\.config\.host \?\? '127\.0\.0\.1'/
    if (!marker.test(result)) throw new Error(`private Modbus source transform could not locate explicit listener host (${normalizedPath})`)
    result = result.replace(marker, 'const host = \'127.0.0.1\'')
  }
  if (normalizedPath.endsWith('/protocols/opcua.ts')) {
    const hostMarker = /const hostname = node\.config\.host \?\? '127\.0\.0\.1'/
    if (!hostMarker.test(result)) throw new Error(`private OPC UA source transform could not locate advertised hostname (${normalizedPath})`)
    result = result.replace(hostMarker, 'const hostname = \'127.0.0.1\'')
    const marker = /const server = new OPCUAServer\(\{\r?\n\s*port,\r?\n\s*hostname,/
    if (!marker.test(result)) throw new Error(`private OPC UA source transform could not locate explicit server listen options (${normalizedPath})`)
    result = result.replace(marker, match => `${match}\n    host: hostname,`)
  }
  return result
}

function latestMtimeMs(dir) {
  let latest = 0
  const walk = (d) => {
    let entries
    try {
      entries = readdirSync(d, { withFileTypes: true })
    }
    catch {
      return
    }
    for (const e of entries) {
      const p = path.join(d, e.name)
      if (e.isDirectory()) {
        if (e.name !== 'node_modules' && e.name !== '.git') walk(p)
      }
      else {
        try {
          latest = Math.max(latest, statSync(p).mtimeMs)
        }
        catch {
          /* ignore */
        }
      }
    }
  }
  walk(dir)
  return latest
}

function walkTsFiles(dir) {
  const out = []
  let entries
  try {
    entries = readdirSync(dir, { withFileTypes: true })
  }
  catch {
    return out
  }
  for (const e of entries) {
    const p = path.join(dir, e.name)
    if (e.isDirectory()) out.push(...walkTsFiles(p))
    else if (e.isFile() && e.name.endsWith('.ts')) out.push(p)
  }
  return out
}

export class SimManager {
  constructor({ shadowRoot, simSourceDir, fetchImpl } = {}) {
    this.shadowRoot = path.resolve(
      shadowRoot
      || process.env.AW_SIM_SHADOW_ROOT
      || path.join(os.homedir(), '.AgentWorkShop', 'sim-shadows'),
    )
    this.registryPath = path.join(this.shadowRoot, 'registry.json')
    this.fetch = fetchImpl || globalThis.fetch
    this._explicitSimSourceDir = simSourceDir || null
  }

  /** 解析本地模拟器源码目录:构造参数 > env PLC_SIM_DIR/SIM_DIR > <root>/plc-node-simulator > cwd/plc-node-simulator */
  resolveSimSourceDir() {
    const candidates = [
      this._explicitSimSourceDir,
      process.env.PLC_SIM_DIR || process.env.SIM_DIR,
      fileURLToPath(new URL('../plc-node-simulator', import.meta.url)),
      path.join(process.cwd(), 'plc-node-simulator'),
    ].filter(Boolean)
    for (const dir of candidates) {
      const abs = path.resolve(String(dir))
      if (existsSync(path.join(abs, 'src', 'server', 'index.ts'))) return abs
    }
    return null
  }

  get simSourceDir() {
    return this.resolveSimSourceDir()
  }

  _sourceMissingError() {
    return new Error(
      '未找到本地 plc-node-simulator 源码(需存在 src/server/index.ts)。'
      + '请在 mcp-adapter 插件设置中配置 plugins.mcp-adapter.sim_source_dir(或设置环境变量 PLC_SIM_DIR / SIM_DIR)指向 plc-node-simulator 目录,并确保其 node_modules 已安装;'
      + '若只需操作已运行的模拟器,可直接给工具传 simBase 连接,模拟器节点/信号写工具不依赖本地源码。',
    )
  }

  loadRegistry() {
    try {
      const raw = JSON.parse(readFileSync(this.registryPath, 'utf8'))
      if (raw && typeof raw === 'object' && !Array.isArray(raw)) return raw
      return {}
    }
    catch {
      return {}
    }
  }

  saveRegistry(reg) {
    mkdirSync(this.shadowRoot, { recursive: true })
    const tmp = `${this.registryPath}.tmp-${process.pid}-${randomBytes(4).toString('hex')}`
    writeFileSync(tmp, JSON.stringify(reg, null, 2), 'utf8')
    try {
      renameSync(tmp, this.registryPath)
    }
    catch (err) {
      try {
        rmSync(tmp, { force: true })
      }
      catch {
        // ignore
      }
      throw err
    }
  }

  _registryKey(reg, port) {
    const k = String(port)
    if (Object.prototype.hasOwnProperty.call(reg, k)) return k
    return Object.keys(reg).find(key => Number(reg[key]?.port) === Number(port)) ?? k
  }

  /** 请求模拟器 /api/attestation → { ok, nonce, pid, simPort, raw } */
  async attest(simBase) {
    const r = await simRequest(this.fetch, simBase, 'GET', '/attestation', undefined, 2500)
    const d = r.data && typeof r.data === 'object' && !Array.isArray(r.data) ? r.data : null
    return {
      ok: Boolean(r.ok && d),
      nonce: d?.nonce ?? null,
      pid: d?.pid ?? null,
      simPort: d?.simPort ?? null,
      raw: d ?? r.data,
      status: r.status,
      message: r.message,
    }
  }

  _matchesRecord(att, rec) {
    return Boolean(
      att?.ok
      && rec
      && rec.nonce
      && att.nonce === rec.nonce
      && Number(att.pid) === Number(rec.pid),
    )
  }

  /** 惰性对账:attest 注册表每项 → running / stopped / conflict;状态有变才回写文件 */
  async reconcile() {
    const reg = this.loadRegistry()
    const entries = Object.entries(reg)
    if (!entries.length) return []
    const reconciled = await Promise.all(entries.map(async ([key, rec]) => {
      if (!rec || typeof rec !== 'object') {
        const fallbackRec = { port: Number(key), status: 'stopped', attested: false }
        return { key, rec: fallbackRec, dirty: true }
      }
      const base = rec.simBase || `http://127.0.0.1:${rec.port ?? key}`
      const att = await this.attest(base)
      let status = 'conflict'
      if (!att.ok) status = 'stopped'
      else if (this._matchesRecord(att, rec)) status = 'running'
      const out = { ...rec, status, attested: status === 'running' }
      const dirty = rec.status !== out.status || rec.attested !== out.attested
      return { key, rec: out, dirty }
    }))
    const nextReg = {}
    let anyDirty = false
    for (const item of reconciled) {
      nextReg[item.key] = item.rec
      if (item.dirty) anyDirty = true
    }
    if (anyDirty) {
      try {
        this.saveRegistry(nextReg)
      }
      catch {
        /* 只读场景写失败不影响返回 */
      }
    }
    return reconciled.map(x => x.rec)
  }

  /** 全部托管实例状态数组(含 running / stopped / conflict 与 attested 布尔) */
  async list() {
    return this.reconcile()
  }

  /** 按端口查注册表记录(未注册返回 null) */
  get(port) {
    if (port === undefined || port === null || port === '') return null
    const reg = this.loadRegistry()
    const key = this._registryKey(reg, port)
    return reg[key] ?? null
  }

  /**
   * 解析目标 simBase:
   * - port:注册表命中用其 simBase,否则 http://127.0.0.1:<port>(用于只读探测),并标注 managed;
   * - simBase:校验 http/https URL,拒绝 file:// 等非法协议,去尾斜杠;
   * - 都没给:用 defaultBase。
   */
  resolveBase({ port, simBase, defaultBase } = {}) {
    if (simBase !== undefined && simBase !== null && String(simBase).trim() !== '') {
      let u
      try {
        u = new URL(String(simBase).trim())
      }
      catch {
        throw new Error(`非法 simBase URL: ${String(simBase)}`)
      }
      if (u.protocol !== 'http:' && u.protocol !== 'https:') {
        throw new Error(`simBase 协议必须是 http:// 或 https://(拒绝 ${u.protocol})`)
      }
      const base = trimSlash(u.toString())
      const p = Number(u.port || (u.protocol === 'https:' ? 443 : 80))
      const rec = this.get(p)
      const managed = Boolean(rec && trimSlash(rec.simBase || '') === base && rec.status !== 'conflict' && rec.status !== 'stopped')
      return { simBase: base, port: p, managed, record: rec }
    }
    if (port !== undefined && port !== null && port !== '') {
      const p = Number(port)
      if (!Number.isInteger(p) || p < 1 || p > 65535) throw new Error(`非法端口: ${String(port)}`)
      const rec = this.get(p)
      const base = rec?.simBase ? trimSlash(rec.simBase) : `http://127.0.0.1:${p}`
      const managed = Boolean(rec && rec.status !== 'conflict' && rec.status !== 'stopped')
      return { simBase: base, port: p, managed, record: rec }
    }
    if (defaultBase) return this.resolveBase({ simBase: defaultBase })
    throw new Error('resolveBase 需要 port、simBase 或 defaultBase 之一')
  }

  /** 校验某 simBase 是否为注册表内且实时 nonce+pid 匹配的托管实例 */
  async verifyManaged(simBase, portHint) {
    let p = portHint
    if (p === undefined || p === null) {
      try {
        const u = new URL(simBase)
        p = Number(u.port || (u.protocol === 'https:' ? 443 : 80))
      }
      catch { return { managed: false, record: null, att: null } }
    }
    const rec = this.get(p)
    if (!rec) return { managed: false, record: null, att: null }
    const recBase = trimSlash(rec.simBase || `http://127.0.0.1:${rec.port}`)
    if (simBase && trimSlash(simBase) !== recBase) return { managed: false, record: rec, att: null }
    const att = await this.attest(recBase)
    const managed = this._matchesRecord(att, rec)
    return { managed, record: rec, att }
  }

  /** 自动分配空闲托管端口:优先 4011..4056,再 4006..4009;要求 API 与 broker 端口均空闲 */
  async allocatePort(exclude = new Set()) {
    const exArr = exclude instanceof Set || Array.isArray(exclude)
      ? [...exclude]
      : (exclude !== undefined && exclude !== null ? [exclude] : [])
    const ex = new Set(exArr.map(Number))
    const candidates = []
    for (let p = 4011; p <= SHADOW_PORT_MAX; p++) candidates.push(p)
    for (let p = SHADOW_PORT_MIN; p <= 4009; p++) candidates.push(p)
    for (const p of candidates) {
      if (ex.has(p)) continue
      if (!validateSimPort(p).ok) continue
      const apiBusy = await isPortListening(p)
      if (apiBusy) continue
      const brokerBusy = await isPortListening(brokerPortFor(p))
      if (brokerBusy) continue
      return p
    }
    throw new Error(`托管影子端口窗口 [${SHADOW_PORT_MIN}, ${SHADOW_PORT_MAX}] 内无 API 与 broker 双空闲端口`)
  }

  /**
   * 幂等准备影子目录(源码 stamp 比对决定重拷,保留 data/ 除非 fresh;逐项 node_modules junction;端口重映射)。
   */
  prepareShadow(port, { fresh = false } = {}) {
    const v = validateSimPort(port)
    if (!v.ok) throw new Error(`非法影子端口 ${port}: ${v.reason}`)
    const srcDir = this.resolveSimSourceDir()
    if (!srcDir) throw this._sourceMissingError()
    const srcNm = path.join(srcDir, 'node_modules')
    if (!existsSync(srcNm)) {
      throw new Error(`模拟器源码目录缺少 node_modules: ${srcNm}(请先在 ${srcDir} 执行 pnpm install 安装依赖)`)
    }

    const shadowDir = path.join(this.shadowRoot, `sim-${port}`)
    const stampFile = path.join(shadowDir, '.aw-stamp')
    const pkgFile = path.join(srcDir, 'package.json')
    const pkgMtime = existsSync(pkgFile) ? statSync(pkgFile).mtimeMs : 0
    const stamp = `${Math.max(latestMtimeMs(path.join(srcDir, 'src')), pkgMtime)}:${port}:aw-mcp-v1`
    let prevStamp
    try {
      prevStamp = readFileSync(stampFile, 'utf8')
    }
    catch {
      prevStamp = ''
    }
    const needCopy = fresh
      || prevStamp !== stamp
      || !existsSync(path.join(shadowDir, 'node_modules'))
      || !existsSync(path.join(shadowDir, 'src', 'server', 'index.ts'))

    const linkWarnings = []
    if (needCopy) {
      mkdirSync(shadowDir, { recursive: true })
      // 清理旧 src/web 防残留已删除文件;保留 data/(fresh 时稍后清空重建)
      for (const sub of ['src', 'web']) {
        try {
          rmSync(path.join(shadowDir, sub), { recursive: true, force: true })
        }
        catch {
          // ignore
        }
      }
      const filter = s => !['node_modules', '.git'].includes(path.basename(s))
      for (const name of ['package.json', 'tsconfig.json']) {
        const from = path.join(srcDir, name)
        if (existsSync(from)) cpSync(from, path.join(shadowDir, name))
      }
      cpSync(path.join(srcDir, 'src'), path.join(shadowDir, 'src'), { recursive: true, filter })
      if (existsSync(path.join(srcDir, 'web'))) {
        cpSync(path.join(srcDir, 'web'), path.join(shadowDir, 'web'), { recursive: true, filter })
      }

      // 端口重映射 + 强制环回绑定(严格 marker 校验)
      for (const file of walkTsFiles(path.join(shadowDir, 'src'))) {
        const srcText = readFileSync(file, 'utf8')
        const out = transformShadowSource(srcText, path.relative(shadowDir, file), port)
        if (out !== srcText) writeFileSync(file, out, 'utf8')
      }

      // node_modules 逐项 junction 到 realpath(避免 pnpm 相对软链按影子路径解析断链)
      const dstNm = path.join(shadowDir, 'node_modules')
      mkdirSync(dstNm, { recursive: true })
      const linkType = process.platform === 'win32' ? 'junction' : 'dir'
      for (const entry of readdirSync(srcNm)) {
        if (entry === '.bin') continue
        const source = path.join(srcNm, entry)
        let st
        try {
          st = statSync(source)
        }
        catch {
          continue
        }
        if (!st.isDirectory()) continue
        const target = path.join(dstNm, entry)
        try {
          lstatSync(target)
          rmSync(target, { recursive: true, force: true })
        }
        catch { /* 目标不存在 */ }
        try {
          symlinkSync(realpathSync(source), target, linkType)
        }
        catch (err) {
          linkWarnings.push(`${entry}: ${err?.message ?? String(err)}`)
        }
      }
    }

    // data/config.json:fresh 清空重建;首次(无 config.json)写空节点配置,避免默认预设抢端口
    const dataDir = path.join(shadowDir, 'data')
    const configPath = path.join(dataDir, 'config.json')
    if (fresh) {
      rmSync(dataDir, { recursive: true, force: true })
      mkdirSync(dataDir, { recursive: true })
      writeFileSync(configPath, JSON.stringify({ nodes: [] }, null, 2), 'utf8')
    }
    else if (!existsSync(configPath)) {
      mkdirSync(dataDir, { recursive: true })
      writeFileSync(configPath, JSON.stringify({ nodes: [] }, null, 2), 'utf8')
    }

    writeFileSync(stampFile, stamp, 'utf8')
    return {
      shadowDir,
      port,
      brokerPort: brokerPortFor(port),
      stamp,
      recopied: needCopy,
      linkWarnings,
    }
  }

  _resolveTsxLoader(shadowDir, srcDir) {
    const candidates = [
      path.join(shadowDir, 'node_modules', 'tsx', 'dist', 'loader.mjs'),
      path.join(srcDir, 'node_modules', 'tsx', 'dist', 'loader.mjs'),
      fileURLToPath(new URL('../node_modules/tsx/dist/loader.mjs', import.meta.url)),
      path.join(process.cwd(), 'node_modules', 'tsx', 'dist', 'loader.mjs'),
    ]
    for (const p of candidates) {
      try {
        const rp = realpathSync(p)
        if (existsSync(rp)) return rp
      }
      catch { /* 尝试下一个 */ }
    }
    return null
  }

  /** 仅清理「本次刚 spawn 的 child.pid」(绝不按端口杀他人进程) */
  _killSpawnedChild(childPid) {
    if (!Number.isInteger(childPid) || childPid <= 0) return
    try {
      if (process.platform === 'win32') {
        spawnSync('taskkill', ['/PID', String(childPid), '/T', '/F'], { stdio: 'ignore', timeout: 10_000 })
      }
      else {
        try {
          process.kill(-childPid, 'SIGKILL')
        }
        catch {
          /* ignore */
        }
        try {
          process.kill(childPid, 'SIGKILL')
        }
        catch {
          /* ignore */
        }
      }
    }
    catch { /* ignore */ }
  }

  _readLogTail(logFile, maxChars = 2000) {
    try {
      const txt = readFileSync(logFile, 'utf8')
      const lines = txt.trimEnd().split(/\r?\n/).slice(-25).join('\n')
      return lines.slice(-maxChars)
    }
    catch {
      return '(无 server.log 或不可读)'
    }
  }

  async start({ port, fresh = false, timeoutMs = 90_000 } = {}) {
    let targetPort
    if (port !== undefined && port !== null) {
      const v = validateSimPort(port)
      if (!v.ok) throw new Error(`托管影子端口校验失败: ${v.reason}`)
      targetPort = port
    }
    else {
      targetPort = await this.allocatePort()
    }
    const brokerPort = brokerPortFor(targetPort)
    const simBase = `http://127.0.0.1:${targetPort}`

    // 先确认源码可用,避免「源码缺失却把已在跑的实例停了」
    const srcDir = this.resolveSimSourceDir()
    if (!srcDir) throw this._sourceMissingError()
    if (!existsSync(path.join(srcDir, 'node_modules'))) {
      throw new Error(`模拟器源码目录缺少 node_modules: ${path.join(srcDir, 'node_modules')}(请先安装依赖)`)
    }

    const reg0 = this.loadRegistry()
    const existingKey = this._registryKey(reg0, targetPort)
    const existing = reg0[existingKey]

    if (existing) {
      const att = await this.attest(existing.simBase || simBase)
      const ours = this._matchesRecord(att, existing)
      const sameBase = trimSlash(existing.simBase || simBase) === simBase
      if (ours && sameBase && !fresh) {
        if (existing.status !== 'running' || existing.attested !== true) {
          reg0[existingKey] = { ...existing, status: 'running' }
          try {
            this.saveRegistry(reg0)
          }
          catch {
            /* ignore */
          }
        }
        return { ...existing, status: 'running', attested: true, reused: true }
      }
      if (ours && sameBase && fresh) {
        // fresh 且归属自证通过:先走安全 stop 流程停掉自己的实例,再重建空配置
        const st = await this.stop({ port: targetPort, timeoutMs: 20_000 })
        if (!st.stopped) {
          throw new Error(`fresh 重启前安全停止既有托管实例失败: ${st.reason ?? 'unknown'}`)
        }
        const downDeadline = Date.now() + 6000
        while (Date.now() < downDeadline) {
          const apiBusy = await isPortListening(targetPort)
          const brokerBusy = await isPortListening(brokerPort)
          if (!apiBusy && !brokerBusy) break
          await sleep(300)
        }
      }
    }

    // 抢占检查:目标 API 或 broker 已被监听(非本次归属实例)一律拒绝,绝不杀进程
    const apiBusy = await isPortListening(targetPort)
    const brokerBusy = await isPortListening(brokerPort)
    if (apiBusy || brokerBusy) {
      const which = [apiBusy ? `API 端口 ${targetPort}` : '', brokerBusy ? `内置 MQTT broker 端口 ${brokerPort}(可能存在僵尸 broker)` : ''].filter(Boolean).join('、')
      throw new Error(`端口被其他进程占用:${which} 正在监听,且未通过本管理器归属自证。拒绝抢占/杀进程,请换端口或先人工处置占用进程。`)
    }

    const prep = this.prepareShadow(targetPort, { fresh })
    const shadowDir = prep.shadowDir
    const tsxLoader = this._resolveTsxLoader(shadowDir, srcDir)
    if (!tsxLoader) {
      throw new Error('tsx 启动依赖缺失:未在影子/源码/主仓库 node_modules 找到 tsx/dist/loader.mjs,请先安装 tsx 依赖')
    }
    const simEntry = path.join(shadowDir, 'src', 'server', 'index.ts')
    if (!existsSync(simEntry)) throw new Error(`影子入口不存在: ${simEntry}`)

    const nonce = randomBytes(16).toString('hex')
    const logFile = path.join(shadowDir, 'server.log')
    let logFd
    let child
    let spawnError = null
    let exited = false
    try {
      logFd = openSync(logFile, 'a')
      child = spawn(process.execPath, ['--import', pathToFileURL(tsxLoader).href, simEntry], {
        cwd: shadowDir,
        shell: false,
        detached: process.platform !== 'win32',
        windowsHide: true,
        stdio: ['ignore', logFd, logFd],
        env: {
          ...process.env,
          NO_PROXY: '127.0.0.1,localhost',
          no_proxy: '127.0.0.1,localhost',
          HTTP_PROXY: '',
          HTTPS_PROXY: '',
          http_proxy: '',
          https_proxy: '',
          SIM_PORT: String(targetPort),
          SIM_HOST: '127.0.0.1',
          MQTT_BROKER_PORT: String(brokerPort),
          AW_SIM_ATTEST_NONCE: nonce,
        },
      })
      child.on('error', (err) => {
        spawnError = err
      })
      child.on('exit', () => {
        exited = true
      })
      child.unref()
    }
    catch (err) {
      this._killSpawnedChild(child?.pid)
      throw new Error(`spawn 影子模拟器失败: ${err?.message ?? String(err)}`, { cause: err })
    }
    finally {
      if (logFd !== undefined) {
        try {
          closeSync(logFd)
        }
        catch {
          /* ignore */
        }
      }
    }

    const t0 = Date.now()
    const deadline = t0 + timeoutMs
    let failReason = ''
    let mismatchSince = null
    while (Date.now() < deadline) {
      if (spawnError) {
        failReason = `子进程 spawn 错误: ${spawnError.message}`
        break
      }
      if (exited) {
        failReason = '子进程提前退出(见日志尾部)'
        break
      }
      const att = await this.attest(simBase)
      if (att.ok) {
        const nonceOk = att.nonce === nonce
        const pidOk = Number(att.pid) === Number(child.pid)
        if (nonceOk && pidOk) {
          mismatchSince = null
          const nodesR = await simRequest(this.fetch, simBase, 'GET', '/nodes', undefined, 3000)
          if (nodesR.ok && Array.isArray(nodesR.data)) {
            const rec = {
              port: targetPort,
              brokerPort,
              pid: child.pid,
              nonce,
              shadowDir,
              simBase,
              startedAt: new Date().toISOString(),
              status: 'running',
            }
            const reg = this.loadRegistry()
            reg[this._registryKey(reg, targetPort)] = rec
            this.saveRegistry(reg)
            return { ...rec, attested: true }
          }
        }
        else {
          // 端口响应但归属不符:持续超过宽限窗(1.5s)判定被他人抢占,清理自己 child 并报错
          if (mismatchSince === null) mismatchSince = Date.now()
          if (Date.now() - mismatchSince >= 1500) {
            this._killSpawnedChild(child.pid)
            throw new Error(
              `影子端口 ${targetPort} 响应的归属不匹配(nonce/pid 非本次 spawn 注入值,疑似被其他进程抢占);`
              + `已仅清理本次拉起的子进程 pid=${child.pid},拒绝接入。`,
            )
          }
        }
      }
      await sleep(800)
    }

    this._killSpawnedChild(child?.pid)
    if (!failReason) failReason = `启动超时(${timeoutMs}ms 内未完成归属自证与 /api/nodes 就绪)`
    const logTail = this._readLogTail(logFile, 2000)
    throw new Error(`影子模拟器启动失败(port=${targetPort}, broker=${brokerPort}): ${failReason}\n--- server.log 尾部 ---\n${logTail}`)
  }

  /**
   * 安全停止:仅停注册表内且实时 nonce+pid 双重匹配的实例;绝不停止 4010 或非托管实例。
   */
  async stop({ port, timeoutMs = 15_000 } = {}) {
    const reg = this.loadRegistry()
    const key = this._registryKey(reg, port)
    const rec = reg[key]
    if (!rec) {
      return {
        port: Number(port),
        stopped: false,
        reason: 'not-managed',
        message: `端口 ${String(port)} 不在本管理器注册表中:拒绝停止非本管理器托管的模拟器(保护共享 4010 与外部进程)`,
      }
    }
    const simBase = rec.simBase || `http://127.0.0.1:${rec.port ?? port}`
    const att = await this.attest(simBase)
    if (!att.ok) {
      reg[key] = { ...rec, status: 'stopped', stoppedAt: new Date().toISOString() }
      try {
        this.saveRegistry(reg)
      }
      catch {
        /* ignore */
      }
      return { port: rec.port ?? Number(port), stopped: true, alreadyDown: true }
    }
    if (!this._matchesRecord(att, rec)) {
      return {
        port: rec.port ?? Number(port),
        stopped: false,
        reason: 'nonce-or-pid-mismatch',
      }
    }

    const pid = Number(rec.pid)
    if (process.platform === 'win32') {
      spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore', timeout: 10_000 })
    }
    else {
      try {
        process.kill(-pid, 'SIGTERM')
      }
      catch {
        try {
          process.kill(pid, 'SIGTERM')
        }
        catch {
          /* ignore */
        }
      }
      const graceDeadline = Date.now() + 5000
      while (Date.now() < graceDeadline) {
        const a = await this.attest(simBase)
        if (!a.ok || a.nonce !== rec.nonce || Number(a.pid) !== pid) break
        await sleep(300)
      }
      const still = await this.attest(simBase)
      if (still.ok && still.nonce === rec.nonce && Number(still.pid) === pid) {
        try {
          process.kill(-pid, 'SIGKILL')
        }
        catch {
          /* ignore */
        }
        try {
          process.kill(pid, 'SIGKILL')
        }
        catch {
          /* ignore */
        }
      }
    }

    const deadline = Date.now() + timeoutMs
    let closed = false
    while (Date.now() < deadline) {
      const a = await this.attest(simBase)
      if (!a.ok || a.nonce !== rec.nonce || Number(a.pid) !== pid) {
        closed = true
        break
      }
      await sleep(400)
    }

    reg[key] = { ...rec, status: 'stopped', stoppedAt: new Date().toISOString() }
    try {
      this.saveRegistry(reg)
    }
    catch {
      /* ignore */
    }
    return { port: rec.port ?? Number(port), stopped: true, pid: rec.pid, portClosed: closed }
  }

  /** 确保指定托管实例在运行并返回其 simBase;conflict 直接抛错提示换端口 */
  async ensureRunning({ port, timeoutMs } = {}) {
    if (port === undefined || port === null) {
      const started = await this.start({ timeoutMs })
      return started.simBase
    }
    const v = validateSimPort(port)
    if (!v.ok) throw new Error(`托管影子端口校验失败: ${v.reason}`)
    const rec = this.get(port)
    if (rec) {
      const att = await this.attest(rec.simBase)
      if (this._matchesRecord(att, rec)) return trimSlash(rec.simBase)
      if (att.ok && !this._matchesRecord(att, rec)) {
        throw new Error(`端口 ${port} 状态为 conflict:端口上的进程 nonce/pid 与本管理器注册记录不符,请换端口,绝不覆盖他人实例`)
      }
      if (rec.status === 'conflict') {
        throw new Error(`端口 ${port} 在注册表中标记为 conflict,请换端口`)
      }
    }
    const started = await this.start({ port, timeoutMs })
    return started.simBase
  }
}
