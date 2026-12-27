/**
 * 自定义 API 数据源严格出站 HTTP（只读连接）。
 *
 * 安全约束（Mimosa + SSRF）：
 *  - 仅 http/https；拒绝 URL 内嵌凭据、localhost/*.localhost、环回/私网/链路本地/保留/多播地址；
 *  - DNS 解析全部地址，任一非公网即拒绝；连接 pin 到已校验地址防 DNS rebinding；
 *  - 重定向逐跳重新校验；响应体上限 + 总超时；
 *  - 可选 HTTPS_PROXY CONNECT（TLS/SNI 仍端到端校验），代理不改变目标校验。
 */
import dns from 'node:dns/promises'
import http from 'node:http'
import https from 'node:https'
import tls from 'node:tls'
import { isIP } from 'node:net'
import type { Duplex } from 'node:stream'
import { AppError } from '@/server/utils/errors'
import { isPublicAddress } from './public-egress'

const MAX_REDIRECTS = 3
const DEFAULT_TIMEOUT_MS = 15_000
const DEFAULT_MAX_BYTES = 8 * 1024 * 1024
const REDIRECTS = new Set([301, 302, 303, 307, 308])

export interface StrictHttpOptions {
  method?: string
  headers?: Record<string, string>
  body?: string | Buffer | undefined
  timeoutMs?: number
  maxBytes?: number
  signal?: AbortSignal
  /** 测试注入：替代 DNS lookup（生产默认 node:dns） */
  resolveIps?: (hostname: string) => Promise<string[]>
  /** 测试注入：替代真实 sockets 传输（仍走严格的 URL/DNS/重定向校验） */
  perform?: (url: URL, init: StrictRequestInit) => Promise<StrictHttpResponse>
}

export interface StrictRequestInit {
  method: string
  headers: Record<string, string>
  body?: string | Buffer
  pinned: { address: string, family: number }
  timeoutMs: number
  maxBytes: number
  signal: AbortSignal
}

export interface StrictHttpResponse {
  status: number
  headers: Record<string, string | string[] | undefined>
  body: Buffer
  contentType: string
  url: string
}

function configuredProxy(): URL | null {
  const raw = process.env.HTTPS_PROXY || process.env.https_proxy || process.env?.ALL_PROXY || process.env.all_proxy
  if (!raw) return null
  try {
    const proxy = new URL(raw)
    if (proxy.protocol !== 'http:' || !proxy.hostname || proxy.port === '0') return null
    return proxy
  }
  catch { return null }
}

class ProxyHttpsAgent extends https.Agent {
  private readonly pending = new Set<http.ClientRequest>()
  constructor(private readonly proxy: URL, private readonly target: URL) {
    super({ keepAlive: false })
  }

  override destroy(): void {
    for (const req of this.pending) req.destroy()
    this.pending.clear()
    super.destroy()
  }

  override createConnection(_options: Record<string, unknown>, callback: (err: Error | null, socket?: Duplex) => void): undefined {
    const target = this.target
    const authority = `${target.hostname}:${Number(target.port || 443)}`
    const headers: Record<string, string> = { host: authority }
    if (this.proxy.username || this.proxy.password) {
      headers['proxy-authorization'] = `Basic ${Buffer.from(`${decodeURIComponent(this.proxy.username)}:${decodeURIComponent(this.proxy.password)}`).toString('base64')}`
    }
    const req = http.request({ host: this.proxy.hostname, port: Number(this.proxy.port || 80), method: 'CONNECT', path: authority, headers, agent: false })
    this.pending.add(req)
    req.once('close', () => this.pending.delete(req))
    req.once('connect', (res, socket) => {
      if (res.statusCode !== 200) {
        socket.destroy()
        callback(new Error(`HTTPS proxy CONNECT failed (${res.statusCode})`))
        return
      }
      const tlsSocket = tls.connect({ socket, servername: target.hostname, rejectUnauthorized: true } as Record<string, unknown>, () => callback(null, tlsSocket))
      tlsSocket.once('error', err => callback(err))
    })
    req.once('error', err => callback(err))
    req.end()
    return undefined
  }
}

function normalizeHostname(hostname: string): string {
  return hostname.replace(/^\[|\]$/g, '').toLowerCase()
}

/** 校验协议/主机名/凭据（不做 DNS）；测试与所有请求共用。 */
export function assertStrictUrl(raw: string | URL): URL {
  let url: URL
  try {
    url = raw instanceof URL ? new URL(raw.toString()) : new URL(raw)
  }
  catch {
    throw new AppError(400, 'STRICT_URL_INVALID', `API URL 非法: ${String(raw).slice(0, 200)}`)
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new AppError(400, 'STRICT_URL_PROTOCOL', `仅允许 http/https，拒绝 ${url.protocol}`)
  }
  if (url.username || url.password) throw new AppError(400, 'STRICT_URL_CREDENTIALS', 'URL 不允许内嵌凭据，请改用凭据引用')
  const host = normalizeHostname(url.hostname)
  if (!host || host === 'localhost' || host.endsWith('.localhost')) {
    throw new AppError(400, 'STRICT_URL_HOST_DENIED', `拒绝本地/环回主机: ${host || '(空)'}`)
  }
  if (isIP(host) && !isPublicAddress(host)) {
    throw new AppError(400, 'STRICT_URL_IP_DENIED', `拒绝非公网地址: ${host}`)
  }
  return url
}

/** 解析并校验全部目标地址；任一非公网地址即整批拒绝。 */
export async function resolveStrictTarget(hostname: string, resolveIps?: StrictHttpOptions['resolveIps']): Promise<{ address: string, family: number }> {
  const host = normalizeHostname(hostname)
  if (isIP(host)) {
    if (!isPublicAddress(host)) throw new AppError(400, 'STRICT_URL_IP_DENIED', `拒绝非公网地址: ${host}`)
    return { address: host, family: isIP(host) }
  }
  let ips: string[]
  try {
    ips = resolveIps ? await resolveIps(host) : (await dns.lookup(host, { all: true, verbatim: true })).map(r => r.address)
  }
  catch (err) {
    throw new AppError(400, 'STRICT_URL_DNS', `DNS 解析失败: ${host}(${err instanceof Error ? err.message : String(err)})`)
  }
  if (ips.length === 0) throw new AppError(400, 'STRICT_URL_DNS', `DNS 无结果: ${host}`)
  if (ips.some(ip => isIP(ip) === 0 || !isPublicAddress(ip))) {
    throw new AppError(400, 'STRICT_URL_IP_DENIED', `目标 ${host} 解析到内网/环回/保留地址(${ips.filter(ip => !isPublicAddress(ip)).join(', ') || ips.join(', ')}), 已拒绝`)
  }
  const family = isIP(ips[0]!)
  return { address: ips[0]!, family }
}

async function defaultPerform(url: URL, init: StrictRequestInit): Promise<StrictHttpResponse> {
  const maxBytes = Math.max(1, init.maxBytes)
  const transport = url.protocol === 'https:' ? https : http
  const proxy = url.protocol === 'https:' ? configuredProxy() : null
  const agent = proxy ? new ProxyHttpsAgent(proxy, url) : undefined
  return await new Promise<StrictHttpResponse>((resolve, reject) => {
    const req = transport.request(url, {
      method: init.method,
      headers: { host: url.host, ...init.headers, ...(init.body !== undefined ? { 'content-length': String(Buffer.byteLength(init.body)) } : {}) },
      signal: init.signal,
      ...(agent ? { agent } : {}),
      ...(proxy ? {} : { family: init.pinned.family, lookup: (_h: string, _o: unknown, cb: (err: Error | null, address: string, family: number) => void) => cb(null, init.pinned.address, init.pinned.family) }),
    } as http.RequestOptions & https.RequestOptions, (res) => {
      const chunks: Buffer[] = []
      let size = 0
      const tooLarge = () => reject(new AppError(413, 'STRICT_RESPONSE_TOO_LARGE', `API 响应超过 ${maxBytes} 字节上限`))
      if (Number(res.headers['content-length'] ?? 0) > maxBytes) {
        tooLarge()
        res.destroy()
        return
      }
      res.on('data', (chunk: Buffer) => {
        size += chunk.length
        if (size > maxBytes) {
          tooLarge()
          res.destroy()
        }
        else chunks.push(chunk)
      })
      res.once('error', reject)
      res.once('end', () => resolve({
        status: res.statusCode ?? 0,
        headers: res.headers as Record<string, string | string[] | undefined>,
        body: Buffer.concat(chunks, size),
        contentType: String(res.headers['content-type'] ?? ''),
        url: url.toString(),
      }))
    })
    req.once('error', err => reject(err))
    if (init.body !== undefined) req.write(init.body)
    req.end()
  })
}

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

/** 严格出站请求：校验→DNS pin→请求→逐跳重定向校验。 */
export async function requestStrictHttp(rawUrl: string, options: StrictHttpOptions = {}): Promise<StrictHttpResponse> {
  let url = assertStrictUrl(rawUrl)
  const method = String(options.method ?? 'GET').toUpperCase()
  if (!['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD'].includes(method)) throw new AppError(400, 'STRICT_METHOD', `不支持的 HTTP 方法: ${method}`)
  const timeoutMs = Math.min(60_000, Math.max(1_000, Math.round(Number(options.timeoutMs) || DEFAULT_TIMEOUT_MS)))
  const maxBytes = Math.min(32 * 1024 * 1024, Math.max(1_024, Math.round(Number(options.maxBytes) || DEFAULT_MAX_BYTES)))
  const signal = options.signal
    ? AbortSignal.any([options.signal, AbortSignal.timeout(timeoutMs)])
    : AbortSignal.timeout(timeoutMs)
  let currentMethod = method
  let body = options.body
  let headers = { ...(options.headers ?? {}) }
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    const pinned = await resolveStrictTarget(url.hostname, options.resolveIps)
    let res: StrictHttpResponse
    try {
      res = await (options.perform ?? defaultPerform)(url, { method: currentMethod, headers, body, pinned, timeoutMs, maxBytes, signal })
    }
    catch (err) {
      if (err instanceof AppError) throw err
      if (signal.aborted) throw new AppError(504, 'STRICT_FETCH_TIMEOUT', `API 请求超时或取消(${timeoutMs}ms)`)
      throw new AppError(502, 'STRICT_FETCH_FAILED', `API 请求失败: ${errorText(err)}`)
    }
    if (REDIRECTS.has(res.status)) {
      const loc = res.headers.location
      const location = Array.isArray(loc) ? loc[0] : loc
      if (!location) throw new AppError(502, 'STRICT_REDIRECT_INVALID', '重定向缺少 Location')
      if (hop >= MAX_REDIRECTS) throw new AppError(502, 'STRICT_REDIRECT_LIMIT', `重定向超过 ${MAX_REDIRECTS} 次`)
      url = assertStrictUrl(new URL(location, url))
      if (res.status === 303 || ((res.status === 301 || res.status === 302) && currentMethod === 'POST')) {
        currentMethod = 'GET'
        body = undefined
        headers = Object.fromEntries(Object.entries(headers).filter(([k]) => k.toLowerCase() !== 'content-type' && k.toLowerCase() !== 'content-length'))
      }
      continue
    }
    return { ...res, url: url.toString() }
  }
  throw new AppError(502, 'STRICT_REDIRECT_LIMIT', '重定向次数超限')
}
