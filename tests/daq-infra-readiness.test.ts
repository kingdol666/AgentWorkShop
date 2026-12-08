/**
 * 依赖"真就绪"探测 —— ensureDaqInfrastructure 在装配后端之前调用的两道应用级探测
 *
 * 背景(2026-12-08 docker 模式实测):Docker 的端口代理在容器初始化完成前就接受 TCP,
 * 平台只凭 TCP 探测判"就绪",随后装配后端得到一串初始化失败、落到降级占位,要等 30s
 * 自动重连才切回真实实现。这里锁住:等到数据库真能查询、对象存储存活接口真有响应。
 */
import assert from 'node:assert/strict'
import { createServer as createHttpServer, type Server as HttpServer } from 'node:http'
import { createServer, type Socket } from 'node:net'
import { test, type TestContext } from 'node:test'
import { READINESS_BUDGET_MS, waitMinioReady, waitTimescaleReady } from '../server/services/workshop/daq/infra'

async function closeServer(server: { close: (cb: () => void) => void }, sockets: Set<Socket>, t: TestContext): Promise<void> {
  t.after(async () => {
    for (const s of sockets) s.destroy()
    await new Promise<void>(resolve => server.close(() => resolve()))
  })
}

/** 模拟 Docker 端口代理:接受 TCP,但一个字节都不回 */
async function hangingServer(t: TestContext): Promise<number> {
  const sockets = new Set<Socket>()
  const server = createServer(socket => sockets.add(socket))
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', () => resolve()))
  await closeServer(server, sockets, t)
  return (server.address() as { port: number }).port
}

test('预算默认 60 秒,且是有限值', () => {
  assert.equal(READINESS_BUDGET_MS, 60_000)
})

test('Timescale:端口被接受但数据库不响应 → 到预算为止返回未就绪,带着最后一次的原因', async (t) => {
  const port = await hangingServer(t)
  const t0 = Date.now()
  const r = await waitTimescaleReady(`postgres://user:pass@127.0.0.1:${port}/db`, 2_000)
  assert.equal(r.ready, false)
  assert.match(r.reason ?? '', /timeout/i)
  assert.ok(Date.now() - t0 >= 2_000 && Date.now() - t0 < 8_000, `用时 ${Date.now() - t0}ms`)
})

test('Timescale:口令错不是"还没好" → 立即返回,不耗预算', async (t) => {
  // 假的 PostgreSQL:先回绝 SSL 请求,收到启动包后直接回 ErrorResponse(code 28P01 口令错误)
  const sockets = new Set<Socket>()
  const field = (code: string, value: string) => Buffer.concat([Buffer.from(code), Buffer.from(value), Buffer.from([0])])
  const server = createServer((socket) => {
    sockets.add(socket)
    socket.on('data', (buf) => {
      if (buf.length === 8) {
        socket.write('N')
        return
      }
      const fields = Buffer.concat([
        field('S', 'FATAL'),
        field('V', 'FATAL'),
        field('C', '28P01'),
        field('M', 'password authentication failed for user "user"'),
        Buffer.from([0]),
      ])
      const len = Buffer.alloc(4)
      len.writeInt32BE(4 + fields.length)
      socket.write(Buffer.concat([Buffer.from('E'), len, fields]))
    })
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', () => resolve()))
  await closeServer(server, sockets, t)
  const { port } = server.address() as { port: number }

  const t0 = Date.now()
  const r = await waitTimescaleReady(`postgres://user:pass@127.0.0.1:${port}/db`, 30_000)

  assert.equal(r.ready, false)
  assert.match(r.reason ?? '', /28P01/)
  assert.ok(Date.now() - t0 < 10_000, `应当立即返回,实际 ${Date.now() - t0}ms`)
})

test('MinIO:存活接口 200 → 就绪;一直是 503 → 到预算为止返回未就绪', async (t) => {
  let status = 503
  const server = createHttpServer((_req, res) => {
    res.statusCode = status
    res.end()
  }) as HttpServer
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', () => resolve()))
  t.after(() => new Promise<void>(resolve => server.close(() => resolve())))
  const url = `http://key:secret@127.0.0.1:${(server.address() as { port: number }).port}/daq`

  assert.equal(await waitMinioReady(url, 1_000), false)
  status = 200
  assert.equal(await waitMinioReady(url, 5_000), true)
})

test('MinIO:地址解析不了就不在这里拦(交给后端装配)', async () => {
  assert.equal(await waitMinioReady('not a url'), true)
})
