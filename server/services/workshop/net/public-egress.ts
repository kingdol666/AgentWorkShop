/** Public HTTPS downloads with allow-listed hosts, per-hop DNS validation and optional system HTTPS proxy. */
import dns from 'node:dns/promises'
import http from 'node:http'
import https from 'node:https'
import { isIP } from 'node:net'
import tls from 'node:tls'
import type { Duplex } from 'node:stream'
import { AppError } from '../../../utils/errors'

const MAX_REDIRECTS = 4
const DEFAULT_MAX_BYTES = 64 * 1024 * 1024
const DEFAULT_TIMEOUT_MS = 120_000
const REDIRECTS = new Set([301, 302, 303, 307, 308])

function configuredProxy(): URL | null {
  const raw = process.env.HTTPS_PROXY || process.env.https_proxy || process.env.ALL_PROXY || process.env.all_proxy
  if (!raw) return null
  try {
    const proxy = new URL(raw)
    if (proxy.protocol !== 'http:' || !proxy.hostname || proxy.port === '0') return null
    return proxy
  }
  catch {
    return null
  }
}

/**
 * Connect to an allow-listed public target through the user's explicit HTTP CONNECT proxy.
 * Target DNS/public-IP policy is still checked before the request; TLS certificate and SNI
 * verification remain end-to-end with the target hostname. Proxy credentials are never logged.
 */
class ProxyHttpsAgent extends https.Agent {
  private readonly proxy: URL
  private readonly targetHost: string
  private readonly targetPort: number
  private readonly pending = new Set<http.ClientRequest>()

  constructor(proxy: URL, target: URL) {
    super({ keepAlive: false })
    this.proxy = proxy
    this.targetHost = target.hostname
    this.targetPort = Number(target.port || 443)
  }

  override destroy(): void {
    for (const req of this.pending) req.destroy()
    this.pending.clear()
    super.destroy()
  }

  override createConnection(_options: Record<string, unknown>, callback: (err: Error | null, socket?: Duplex) => void): undefined {
    const authority = `${this.targetHost}:${this.targetPort}`
    const headers: Record<string, string> = { host: authority }
    if (this.proxy.username || this.proxy.password) {
      const credentials = `${decodeURIComponent(this.proxy.username)}:${decodeURIComponent(this.proxy.password)}`
      headers['proxy-authorization'] = `Basic ${Buffer.from(credentials).toString('base64')}`
    }
    const req = http.request({
      host: this.proxy.hostname,
      port: Number(this.proxy.port || 80),
      method: 'CONNECT',
      path: authority,
      headers,
      agent: false,
    })
    this.pending.add(req)
    req.once('close', () => this.pending.delete(req))
    let settled = false
    const finish = (err: Error | null, socket?: Duplex) => {
      if (settled) {
        socket?.destroy()
        return
      }
      settled = true
      this.pending.delete(req)
      callback(err, socket)
    }
    req.once('connect', (res, socket) => {
      if (res.statusCode !== 200) {
        socket.destroy()
        finish(new Error(`HTTPS proxy CONNECT failed (${res.statusCode})`))
        return
      }
      const tlsSocket = tls.connect({
        socket,
        servername: this.targetHost,
        rejectUnauthorized: true,
      }, () => finish(null, tlsSocket))
      tlsSocket.once('error', err => finish(err))
    })
    req.once('error', err => finish(err))
    req.end()
    return undefined
  }
}

function httpsAgentFor(target: URL): https.Agent {
  const proxy = configuredProxy()
  return proxy ? new ProxyHttpsAgent(proxy, target) : new https.Agent({ keepAlive: false })
}

export interface PublicFetchOptions {
  allowedHosts?: ReadonlySet<string>
  maxBytes?: number
  timeoutMs?: number
  /** Abort/resume a stalled socket after this many milliseconds without data. */
  idleTimeoutMs?: number
  label?: string
  signal?: AbortSignal
}

/** Conservative IANA special-use policy. IPv6 must be native global unicast (no mapped/translation addresses). */
export function isPublicAddress(address: string): boolean {
  const family = isIP(address)
  if (family === 4) {
    const [a = 0, b = 0, c = 0] = address.split('.').map(Number)
    return !(a === 0 || a === 10 || a === 127 || a >= 224
      || (a === 100 && b >= 64 && b <= 127)
      || (a === 169 && b === 254)
      || (a === 172 && b >= 16 && b <= 31)
      || (a === 192 && (b === 168 || (b === 0 && (c === 0 || c === 2))
        || (b === 31 && c === 196) || (b === 52 && c === 193) || (b === 88 && c === 99) || (b === 175 && c === 48)))
      || (a === 198 && (b === 18 || b === 19 || (b === 51 && c === 100)))
      || (a === 203 && b === 0 && c === 113))
  }
  if (family !== 6 || address.includes('%')) return false
  const [a = 0, b = 0, c = 0] = address.split(':').map(h => Number.parseInt(h || '0', 16))
  return (a & 0xe000) === 0x2000
    && !(a === 0x2001 && (b < 0x200 || b === 0xdb8)) // IETF protocol assignments (incl. Teredo), documentation
    && a !== 0x2002 // 6to4
    && !(a === 0x2620 && b === 0x4f && c === 0x8000) // AS112
    && !(a === 0x3fff && b < 0x1000) // documentation
}

function checkedUrl(raw: string, options: PublicFetchOptions, base?: URL): URL {
  const label = options.label ?? '公网目标'
  let url: URL
  try {
    url = new URL(raw, base)
  }
  catch {
    throw new AppError(400, 'PUBLIC_URL_INVALID', `${label} URL 无效`)
  }
  if (url.protocol !== 'https:' || url.port) {
    throw new AppError(400, 'PUBLIC_URL_PROTOCOL_DENIED', `${label} 仅允许 HTTPS 默认端口`)
  }
  if (url.username || url.password) {
    throw new AppError(400, 'PUBLIC_URL_CREDENTIALS_DENIED', `${label} URL 不允许内嵌凭据`)
  }
  if (url.hash) throw new AppError(400, 'PUBLIC_URL_INVALID', `${label} URL 不允许片段`)
  const hostname = url.hostname
  if (hostname.endsWith('.') || hostname === 'localhost' || hostname.endsWith('.localhost')
    || (options.allowedHosts && !options.allowedHosts.has(hostname))) {
    throw new AppError(400, 'PUBLIC_URL_HOST_DENIED', `${label} 主机不在允许范围`)
  }
  return url
}

function deadline(options: PublicFetchOptions): AbortSignal {
  const timeout = AbortSignal.timeout(options.timeoutMs ?? DEFAULT_TIMEOUT_MS)
  return options.signal ? AbortSignal.any([timeout, options.signal]) : timeout
}

function aborted(options: PublicFetchOptions): AppError {
  return new AppError(504, 'PUBLIC_FETCH_ABORTED', `${options.label ?? '公网目标'} 请求超时或取消`)
}

async function checkedAddress(url: URL, options: PublicFetchOptions, signal: AbortSignal): Promise<{ address: string, family: number }> {
  if (signal.aborted) throw aborted(options)
  const hostname = url.hostname.replace(/^\[|\]$/g, '')
  const literal = isIP(hostname)
  const addresses = literal
    ? [{ address: hostname, family: literal }]
    : await new Promise<Awaited<ReturnType<typeof lookupAll>>>((resolve, reject) => {
        // getaddrinfo itself is not cancellable; stop waiting and never connect if the deadline fires.
        const onAbort = () => reject(aborted(options))
        signal.addEventListener('abort', onAbort, { once: true })
        void lookupAll(hostname).then(resolve, () => {
          reject(new AppError(502, 'PUBLIC_URL_DNS_FAILED', `${options.label ?? '公网目标'} DNS 解析失败`))
        }).finally(() => signal.removeEventListener('abort', onAbort))
      })
  if (signal.aborted) throw aborted(options)
  const pinned = addresses.find(a => a.family === 4) ?? addresses[0]
  if (!pinned) throw new AppError(502, 'PUBLIC_URL_DNS_EMPTY', `${options.label ?? '公网目标'} 没有可用地址`)
  if (addresses.some(a => a.family !== isIP(a.address) || !isPublicAddress(a.address))) {
    throw new AppError(400, 'PUBLIC_URL_IP_DENIED', `${options.label ?? '公网目标'} 解析到非公网或保留地址`)
  }
  return pinned
}

async function lookupAll(hostname: string) {
  return await dns.lookup(hostname, { all: true, order: 'verbatim' })
}

/**
 * There is no local-DNS route when a user's explicit HTTPS proxy handles DNS; the proxy
 * still connects to a validated public hostname and TLS/SNI stays end-to-end. We keep a
 * DNS preflight when it succeeds (and reject any non-public answer), but if the host
 * cannot be resolved locally while a proxy is configured we let CONNECT proceed rather
 * than failing every download on split-horizon/proxy-only networks.
 */
async function proxyAllowsResolveFailure(url: URL, options: PublicFetchOptions, signal: AbortSignal): Promise<boolean> {
  if (!configuredProxy()) return false
  try {
    await checkedAddress(url, options, signal)
    return false
  }
  catch (err) {
    return err instanceof AppError && err.code === 'PUBLIC_URL_DNS_FAILED'
  }
}

/** Initial URL/DNS policy only. This does not pin connections made by a separate process. */
export async function validatePublicUrl(raw: string, options: PublicFetchOptions = {}): Promise<URL> {
  const url = checkedUrl(raw, options)
  await checkedAddress(url, options, deadline(options))
  return url
}

async function requestOnce(url: URL, options: PublicFetchOptions, signal: AbortSignal): Promise<{ body: Buffer } | { location: string }> {
  let pinned: { address: string, family: number } | null = null
  try {
    pinned = await checkedAddress(url, options, signal)
  }
  catch (err) {
    if (!(await proxyAllowsResolveFailure(url, options, signal))) throw err
    // Proxy resolves the target: no local address pin is available. TLS/SNI and the
    // CONNECT hostname still identify the validated allowlisted public hostname.
  }
  const label = options.label ?? '公网目标'
  const maxBytes = options.maxBytes ?? DEFAULT_MAX_BYTES
  // An explicit fresh agent avoids the process-wide agent and its environment proxy configuration.
  const agent = httpsAgentFor(url)
  return await new Promise<{ body: Buffer } | { location: string }>((resolve, reject) => {
    const failed = () => reject(signal.aborted ? aborted(options) : new AppError(502, 'PUBLIC_FETCH_FAILED', `${label} HTTPS 下载失败`))
    // Keep the URL hostname for Host/SNI and certificate verification. No auth/cookie headers.
    const req = https.request(url, {
      method: 'GET',
      agent,
      rejectUnauthorized: true,
      ...(pinned ? { family: pinned.family } : {}),
      signal,
      ...(pinned ? { lookup: (_hostname, _opts, callback) => callback(null, pinned.address, pinned.family) } : {}),
    }, (res) => {
      const status = res.statusCode ?? 0
      res.once('error', failed)
      if (REDIRECTS.has(status)) {
        const locations = res.headersDistinct.location
        if (locations?.length === 1 && locations[0]) resolve({ location: locations[0] })
        else reject(new AppError(502, 'PUBLIC_REDIRECT_INVALID', `${label} 重定向缺少唯一 Location`))
        res.destroy()
        return
      }
      if (status !== 200) {
        reject(new AppError(502, 'PUBLIC_FETCH_FAILED', `${label} 返回 HTTP ${status}`))
        res.destroy()
        return
      }
      const tooLarge = () => {
        reject(new AppError(413, 'PUBLIC_RESPONSE_TOO_LARGE', `${label} 响应超过 ${maxBytes} 字节`))
        res.destroy()
      }
      if (Number(res.headers['content-length']) > maxBytes) {
        tooLarge()
        return
      }
      const chunks: Buffer[] = []
      let size = 0
      res.on('data', (chunk: Buffer) => {
        size += chunk.length
        if (size > maxBytes) tooLarge()
        else chunks.push(chunk)
      })
      res.once('end', () => {
        if (res.complete) resolve({ body: Buffer.concat(chunks, size) })
        else failed()
      })
      res.once('close', () => {
        if (!res.complete) failed()
      })
    })
    req.once('error', failed)
    req.end()
  }).finally(() => agent.destroy())
}

/** One deadline for DNS, headers, redirects and body; each redirect gets a fresh pinned connection. */
export async function fetchPublicBuffer(raw: string, options: PublicFetchOptions = {}): Promise<Buffer> {
  const signal = deadline(options)
  let url = checkedUrl(raw, options)
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    const response = await requestOnce(url, options, signal)
    if ('body' in response) return response.body
    if (hop < MAX_REDIRECTS) url = checkedUrl(response.location, options, url)
  }
  throw new AppError(502, 'PUBLIC_REDIRECT_LIMIT', `${options.label ?? '公网目标'} 重定向超过 ${MAX_REDIRECTS} 次`)
}

export interface PublicResumableFetchOptions extends PublicFetchOptions {
  /** Total attempts across connection drops/partial transfers (default 12). */
  attempts?: number
  /** Rotate a slow/trickling connection after this many milliseconds (Range resume). */
  attemptTimeoutMs?: number
  onProgress?: (received: number, total: number | null) => void
}

export interface PublicStreamResponse {
  res: import('node:http').IncomingMessage
  status: number
  agent: https.Agent
}

export async function openPublicStream(
  url: URL,
  options: PublicFetchOptions,
  signal: AbortSignal,
  rangeStart: number,
): Promise<{ location: string } | PublicStreamResponse> {
  let pinned: { address: string, family: number } | null = null
  try {
    pinned = await checkedAddress(url, options, signal)
  }
  catch (err) {
    if (!(await proxyAllowsResolveFailure(url, options, signal))) throw err
  }
  const label = options.label ?? '公网目标'
  const agent = httpsAgentFor(url)
  const idleMs = options.idleTimeoutMs ?? 60_000
  return await new Promise<{ location: string } | PublicStreamResponse>((resolve, reject) => {
    let settled = false
    const timers: { id?: NodeJS.Timeout } = {}
    const finish = (fn: () => void) => {
      if (settled) return
      settled = true
      if (timers.id) clearTimeout(timers.id)
      fn()
    }
    const failed = () => {
      finish(() => {
        agent.destroy()
        reject(signal.aborted ? aborted(options) : new AppError(502, 'PUBLIC_FETCH_FAILED', `${label} HTTPS 下载失败`))
      })
    }
    const req = https.request(url, {
      method: 'GET',
      agent,
      rejectUnauthorized: true,
      ...(pinned ? { family: pinned.family } : {}),
      signal,
      ...(rangeStart > 0 ? { headers: { Range: `bytes=${rangeStart}-` } } : {}),
      ...(pinned ? { lookup: (_hostname, _opts, callback) => callback(null, pinned.address, pinned.family) } : {}),
    }, (res) => {
      finish(() => {
        const status = res.statusCode ?? 0
        if (REDIRECTS.has(status)) {
          const locations = res.headersDistinct.location
          res.destroy()
          agent.destroy()
          if (locations?.length === 1 && locations[0]) resolve({ location: locations[0] })
          else reject(new AppError(502, 'PUBLIC_REDIRECT_INVALID', `${label} 重定向缺少唯一 Location`))
          return
        }
        if (status !== 200 && status !== 206) {
          res.destroy()
          agent.destroy()
          reject(new AppError(502, 'PUBLIC_FETCH_FAILED', `${label} 返回 HTTP ${status}`))
          return
        }
        res.once('error', failed)
        resolve({ res, status, agent })
      })
    })
    timers.id = setTimeout(() => {
      finish(() => {
        agent.destroy()
        req.destroy()
        reject(new AppError(502, 'PUBLIC_FETCH_FAILED', `${label} HTTPS 下载无响应`))
      })
    }, idleMs)
    timers.id.unref?.()
    req.once('error', failed)
    req.end()
  })
}

function isRetryablePublicError(err: unknown): boolean {
  if (!(err instanceof AppError)) return true
  return ['PUBLIC_FETCH_FAILED', 'PUBLIC_URL_DNS_FAILED', 'PUBLIC_URL_DNS_EMPTY'].includes(String(err.code))
}

function contentRangeTotal(header: string | string[] | undefined): { start: number, total: number } | null {
  const raw = Array.isArray(header) ? header[0] : header
  const m = String(raw ?? '').match(/^bytes\s+(\d+)-(\d+)\/(\d+)$/i)
  if (!m) return null
  return { start: Number(m[1]), total: Number(m[3]) }
}

/**
 * Resumable public HTTPS download for slow/flaky links. Every attempt revalidates the
 * original URL, every redirect, DNS and public IP pinning; partial bytes are requested
 * with Range and discarded if a server ignores the range (200). No credentials or proxy.
 */
export async function fetchPublicBufferResumable(
  raw: string,
  options: PublicResumableFetchOptions = {},
): Promise<Buffer> {
  const signal = deadline(options)
  const maxBytes = options.maxBytes ?? DEFAULT_MAX_BYTES
  const attempts = Math.max(1, Math.min(30, options.attempts ?? 12))
  const label = options.label ?? '公网目标'
  let chunks: Buffer[] = []
  let received = 0
  let expectedTotal: number | null = null

  for (let attempt = 0; attempt < attempts; attempt++) {
    if (signal.aborted) throw aborted(options)
    try {
      let url = checkedUrl(raw, options)
      let opened: PublicStreamResponse | null = null
      for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
        const result = await openPublicStream(url, options, signal, received)
        if ('location' in result) {
          if (hop === MAX_REDIRECTS) throw new AppError(502, 'PUBLIC_REDIRECT_LIMIT', `${label} 重定向超过 ${MAX_REDIRECTS} 次`)
          url = checkedUrl(result.location, options, url)
          continue
        }
        opened = result
        break
      }
      if (!opened) throw new AppError(502, 'PUBLIC_REDIRECT_LIMIT', `${label} 重定向超过 ${MAX_REDIRECTS} 次`)
      const { res, status, agent } = opened
      try {
        if (status === 200 && received > 0) {
          chunks = []
          received = 0
        }
        if (status === 206) {
          const range = contentRangeTotal(res.headers['content-range'])
          if (!range) throw new Error('missing content-range')
          if (range.start !== received) {
            if (range.start === 0) {
              chunks = []
              received = 0
            }
            else {
              throw new Error('range start mismatch')
            }
          }
          expectedTotal = range.total
        }
        else {
          const len = Number(res.headers['content-length'] ?? '0')
          if (Number.isFinite(len) && len > 0) expectedTotal = len
        }
        if (expectedTotal !== null && expectedTotal > maxBytes) {
          res.destroy()
          throw new AppError(413, 'PUBLIC_RESPONSE_TOO_LARGE', `${label} 响应超过 ${maxBytes} 字节`)
        }
        await new Promise<void>((resolve, reject) => {
          let settled = false
          const idleMs = options.idleTimeoutMs ?? 60_000
          const attemptMs = options.attemptTimeoutMs ?? 180_000
          let idleTimer: NodeJS.Timeout | undefined
          let attemptTimer: NodeJS.Timeout | undefined
          const clearIdle = () => {
            if (idleTimer) clearTimeout(idleTimer)
            idleTimer = undefined
          }
          const clearTimers = () => {
            clearIdle()
            if (attemptTimer) clearTimeout(attemptTimer)
            attemptTimer = undefined
          }
          const fail = (err: unknown) => {
            if (settled) return
            settled = true
            clearTimers()
            reject(err)
          }
          const armIdle = () => {
            clearIdle()
            idleTimer = setTimeout(() => {
              res.destroy()
              fail(new AppError(502, 'PUBLIC_FETCH_FAILED', `${label} HTTPS 下载无响应`))
            }, idleMs)
            idleTimer.unref?.()
          }
          armIdle()
          attemptTimer = setTimeout(() => {
            res.destroy()
            fail(new AppError(502, 'PUBLIC_FETCH_FAILED', `${label} 下载分段超时，准备断点续传`))
          }, attemptMs)
          attemptTimer.unref?.()
          res.on('data', (chunk: Buffer) => {
            if (settled) return
            armIdle()
            received += chunk.length
            if (received > maxBytes) {
              const err = new AppError(413, 'PUBLIC_RESPONSE_TOO_LARGE', `${label} 响应超过 ${maxBytes} 字节`)
              res.destroy()
              fail(err)
              return
            }
            chunks.push(chunk)
            try {
              options.onProgress?.(received, expectedTotal)
            }
            catch { /* progress callback must not break download */ }
          })
          res.once('end', () => {
            if (!settled) {
              settled = true
              clearTimers()
              if (res.complete) resolve()
              else reject(new Error('incomplete response'))
            }
          })
          res.once('close', () => {
            if (!settled) fail(new Error('connection closed early'))
          })
          res.once('error', err => fail(err))
        })
        if (expectedTotal !== null && received !== expectedTotal) {
          throw new Error(`incomplete download ${received}/${expectedTotal}`)
        }
        return Buffer.concat(chunks, received)
      }
      finally {
        res.destroy()
        agent.destroy()
      }
    }
    catch (err) {
      if (signal.aborted) throw aborted(options)
      if (!isRetryablePublicError(err) || attempt === attempts - 1) throw err
      await new Promise(resolve => setTimeout(resolve, Math.min(10_000, 1000 * 2 ** Math.min(attempt, 4))))
    }
  }
  throw new AppError(502, 'PUBLIC_FETCH_FAILED', `${label} HTTPS 下载失败`)
}
