/**
 * MinioObjectAdapter —— S3 兼容对象存储实现(compose daq-minio)。
 *
 * minio 官方客户端经 createRequire 加载(nitro Windows 动态 import external 的
 * 'd:' scheme 坑,与 pg/mqtt 同款规避);bucket 不存在时 init 幂等创建。
 *
 * 客户端的每一次调用都在"原生 ISO 作用域"里执行(withNativeIso):S3 签名把
 * toISOString() 的输出直接当 UTC 解析,而全项目的 ISO 补丁输出的是带本地偏移的写法 ——
 * 偏移被吃掉后请求时间超前若干小时,MinIO 回"The difference between the request time and
 * the server's time is too large"。2026-12-08 docker 模式实测:对象存储因此一直落到本地磁盘。
 */
import { createRequire } from 'node:module'
import { Agent as HttpAgent } from 'node:http'
import { Agent as HttpsAgent } from 'node:https'
import { withNativeIso } from '@/shared/local-time.mjs'
import type { DaqObjectStore } from './objectstore-port'

const reqOs = createRequire(import.meta.url)

export interface MinioConnectOpts {
  endPoint: string
  port: number
  useSSL?: boolean
  accessKey: string
  secretKey: string
  bucket: string
}

type MinioClient = import('minio').Client

export class MinioObjectAdapter implements DaqObjectStore {
  readonly backend = 'minio'
  private client: MinioClient | null = null
  private agent?: HttpAgent

  constructor(private readonly opts: MinioConnectOpts) {}

  private call<T>(fn: (client: MinioClient) => Promise<T>): Promise<T> {
    if (!this.client) return Promise.reject(new Error('minio 未初始化'))
    const client = this.client
    return withNativeIso(() => fn(client))
  }

  async init(): Promise<void> {
    const mod = reqOs('minio') as unknown as { Client: new (o: Record<string, unknown>) => MinioClient }
    this.agent = this.opts.useSSL ? new HttpsAgent({ keepAlive: true }) : new HttpAgent({ keepAlive: true })
    this.client = new mod.Client({
      endPoint: this.opts.endPoint,
      port: this.opts.port,
      useSSL: this.opts.useSSL ?? false,
      transportAgent: this.agent,
      accessKey: this.opts.accessKey,
      secretKey: this.opts.secretKey,
    })
    const exists = await this.call(client => client.bucketExists(this.opts.bucket))
    if (!exists) await this.call(client => client.makeBucket(this.opts.bucket, 'us-east-1'))
  }

  async put(key: string, data: Buffer, contentType: string): Promise<void> {
    await this.call(client => client.putObject(this.opts.bucket, key, data, data.length, { 'Content-Type': contentType }))
  }

  async get(key: string): Promise<Buffer> {
    const stream = await this.call(client => client.getObject(this.opts.bucket, key))
    const chunks: Buffer[] = []
    for await (const c of stream) chunks.push(c as Buffer)
    return Buffer.concat(chunks)
  }

  async remove(key: string): Promise<void> {
    if (!this.client) return
    await this.call(client => client.removeObject(this.opts.bucket, key))
  }

  async close(): Promise<void> {
    this.client = null
    this.agent?.destroy()
  }
}
