/**
 * DaqObjectStore 工厂 —— 配置驱动,MinIO 不可达自动降级本地磁盘。
 * 单例挂 globalThis;rebuildObjectStore() 支持重连时切回真实实例(与 tsdb 工厂同构)。
 */
import { createLogger } from '../../logger'
import { DiskObjectAdapter } from './disk.adapter'
import { MinioObjectAdapter, type MinioConnectOpts } from './minio.adapter'
import type { DaqObjectStore } from './objectstore-port'

const log = createLogger('daq.objectstore')

/** 容器启动等待在 infra 完成。可选对象存储不得长期阻塞其余采集。 */
const OS_INIT_ATTEMPT_TIMEOUT_MS = 8_000

interface DaqOsState { current?: DaqObjectStore }
const g = globalThis as typeof globalThis & { __daqObjectStoreState?: DaqOsState }

/**
 * 解析对象存储连接(DAQ_OS_URL 显式覆盖优先):
 *   http://accessKey:secretKey@host:port/bucket
 */
export function parseObjectStoreUrl(url: string): MinioConnectOpts | null {
  try {
    const u = new URL(url)
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return null
    return {
      endPoint: u.hostname,
      useSSL: u.protocol === 'https:',
      port: Number(u.port || (u.protocol === 'https:' ? 443 : 80)),
      accessKey: decodeURIComponent(u.username || ''),
      secretKey: decodeURIComponent(u.password),
      bucket: decodeURIComponent(u.pathname.replace(/^\//, '')) || 'daq',
    }
  }
  catch {
    return null
  }
}

async function makeFallback(reason: string, embedded = false): Promise<DaqObjectStore> {
  const dev = new DiskObjectAdapter()
  await dev.init()
  if (embedded) log.info('[daq-objectstore] 内置磁盘对象存储就绪(embedded, data/daq-objects/)')
  else log.warn(`[daq-objectstore] ${reason} → 已降级本地磁盘(data/daq-objects/)`)
  return dev
}

export function getObjectStore(): DaqObjectStore {
  const st: DaqOsState = g.__daqObjectStoreState ??= {}
  let cur = st.current
  if (!cur) {
    cur = new DiskObjectAdapter()
    void cur.init().catch(err => log.error('[daq-objectstore] 磁盘初始化失败', err))
    st.current = cur
  }
  return cur
}

/**
 * 重连/初始装配:online 且 url 可解析 → MinIO;否则磁盘降级
 */
export async function rebuildObjectStore(online: boolean, url?: string | null, opts: { embedded?: boolean } = {}): Promise<void> {
  const st: DaqOsState = g.__daqObjectStoreState ??= {}
  const swap = (next: DaqObjectStore): void => {
    const old = st.current
    st.current = next
    void Promise.resolve(old?.close?.()).catch(() => {})
  }
  const parsed = url ? parseObjectStoreUrl(url) : null
  if (!online || !parsed) {
    if (st.current?.backend === 'disk') await st.current.init()
    else swap(await makeFallback('infra 判定离线或未配置', opts.embedded === true))
    return
  }
  const adapter = new MinioObjectAdapter(parsed)
  let timer: NodeJS.Timeout | undefined
  try {
    await Promise.race([
      adapter.init(),
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error('MinIO 初始化超时')), OS_INIT_ATTEMPT_TIMEOUT_MS)
      }),
    ])
  }
  catch (err) {
    await adapter.close?.().catch(() => {})
    swap(await makeFallback(err instanceof Error ? err.message : String(err)))
    return
  }
  finally {
    clearTimeout(timer)
  }
  swap(adapter)
  log.info(`[daq-objectstore] MinIO 就绪(${parsed.endPoint}:${parsed.port}/${parsed.bucket})`)
}
