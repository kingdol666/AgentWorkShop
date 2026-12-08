/**
 * MinIO 客户端的 S3 签名必须用原生 UTC —— 回归:全项目 ISO 补丁让对象存储一直落到本地磁盘
 *
 * installLocalIso() 把 Date.prototype.toISOString 改成带本地偏移的写法(…T09:32:41.689+08:00);
 * minio 客户端签名时直接拿它的输出当 UTC,请求时间因此超前 8 小时,MinIO 回
 * "The difference between the request time and the server's time is too large"
 * (2026-12-08 docker 模式实测)。这里起一个假的 S3 端点,直接核对适配器发出的 x-amz-date。
 */
import assert from 'node:assert/strict'
import { createServer, type Server } from 'node:http'
import { createRequire } from 'node:module'
import { test } from 'node:test'
import { installLocalIso, setConfiguredTimeZone } from '../shared/local-time.mjs'
import { MinioObjectAdapter } from '../server/services/workshop/daq/objectstore/minio.adapter'

interface Seen { method: string, url: string, amzDate: string }

/** 假 S3 端点:记下每个请求的签名时间;桶存在、对象读写删除一律成功 */
async function fakeS3(): Promise<{ server: Server, port: number, seen: Seen[] }> {
  const seen: Seen[] = []
  const server = createServer((req, res) => {
    seen.push({ method: String(req.method), url: String(req.url), amzDate: String(req.headers['x-amz-date'] ?? '') })
    req.resume()
    req.on('end', () => {
      if (req.method === 'GET' && /[?&]location=/.test(String(req.url))) {
        res.statusCode = 200
        res.end('<LocationConstraint xmlns="http://s3.amazonaws.com/doc/2006-03-01/">us-east-1</LocationConstraint>')
      }
      else if (req.method === 'GET') {
        res.statusCode = 200
        res.end('hello')
      }
      else if (req.method === 'DELETE') {
        res.statusCode = 204
        res.end()
      }
      else {
        res.statusCode = 200
        res.end()
      }
    })
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', () => resolve()))
  return { server, port: (server.address() as { port: number }).port, seen }
}

/** x-amz-date(20261208T013241Z)→ epoch ms */
const amzToEpoch = (amzDate: string) => Date.parse(amzDate.replace(/^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z$/, '$1-$2-$3T$4:$5:$6Z'))

test('适配器的每次调用都按原生 UTC 签名(x-amz-date 形如 20261208T013241Z,且就是当前时间)', async (t) => {
  setConfiguredTimeZone('Asia/Shanghai')
  installLocalIso()
  const s3 = await fakeS3()
  t.after(() => new Promise<void>(resolve => s3.server.close(() => resolve())))
  const adapter = new MinioObjectAdapter({ endPoint: '127.0.0.1', port: s3.port, accessKey: 'probe-key', secretKey: 'probe-secret', bucket: 'daq' })

  await adapter.init()
  await adapter.put('probe.txt', Buffer.from('hello'), 'text/plain')
  assert.equal((await adapter.get('probe.txt')).toString(), 'hello')
  await adapter.remove('probe.txt')

  const methods = [...new Set(s3.seen.map(s => s.method))]
  for (const m of ['GET', 'PUT', 'DELETE']) assert.ok(methods.includes(m), `适配器应发出 ${m} 请求,实际:${methods.join(',')}`)
  for (const s of s3.seen) {
    assert.match(s.amzDate, /^\d{4}\d{2}\d{2}T\d{2}\d{2}\d{2}Z$/, `${s.method} ${s.url} 的 x-amz-date 不是原生 UTC 写法:${s.amzDate}`)
    assert.ok(Math.abs(Date.now() - amzToEpoch(s.amzDate)) < 120_000, `${s.method} ${s.url} 的签名时间偏离当前时间:${s.amzDate}`)
  }
  // 全局补丁本身仍然生效(项目里其它地方的 ISO 输出不变)
  assert.match(new Date().toISOString(), /[+-]\d{2}:\d{2}$/)
})

test('反面:不在作用域里直接用客户端,签名时间就会被补丁带偏若干小时 —— 这正是作用域存在的原因', async (t) => {
  setConfiguredTimeZone('Asia/Shanghai')
  installLocalIso()
  const s3 = await fakeS3()
  t.after(() => new Promise<void>(resolve => s3.server.close(() => resolve())))
  const require = createRequire(import.meta.url)
  const { Client } = require('minio') as { Client: new (o: Record<string, unknown>) => { bucketExists(b: string): Promise<boolean> } }
  const client = new Client({ endPoint: '127.0.0.1', port: s3.port, useSSL: false, accessKey: 'probe-key', secretKey: 'probe-secret' })
  await client.bucketExists('daq')

  const raw = s3.seen[0]?.amzDate ?? ''
  const offsetHours = (amzToEpoch(raw) - Date.now()) / 3_600_000
  assert.ok(offsetHours > 1 || offsetHours < -1, `预期被补丁带偏若干小时,实际 x-amz-date=${raw}(偏离 ${offsetHours.toFixed(2)} 小时)`)
})
