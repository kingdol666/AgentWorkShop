/**
 * Timescale 建连超时 —— "端口通了但数据库没就绪"不能把启动卡死
 *
 * 2026-12-08 docker 模式实测:Docker 的端口代理在容器刚起、数据库还在初始化时就接受 TCP,
 * 平台的探测因此提前 4 秒判了"就绪",随后建连永远挂着 —— 启动插件不结束、数采接口全部无响应。
 * pg 连接池默认没有建连超时;这里锁住"会挂起的连接必须在超时后失败"。
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createServer, type Socket } from 'node:net'
import { test } from 'node:test'
import { TimescaleAdapter } from '../server/services/workshop/daq/storage/timescale.adapter'

const ROOT = process.cwd()
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms))

test('TCP 被接受但数据库不响应:建连在超时后失败,而不是永远挂着', async (t) => {
  const sockets = new Set<Socket>()
  // 模拟 Docker 端口代理:接受连接,但一个字节都不回
  const server = createServer(socket => sockets.add(socket))
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', () => resolve()))
  const { port } = server.address() as { port: number }
  t.after(async () => {
    for (const s of sockets) s.destroy()
    await new Promise<void>(resolve => server.close(() => resolve()))
  })

  const adapter = new TimescaleAdapter(`postgres://user:pass@127.0.0.1:${port}/db`)
  const t0 = Date.now()
  const outcome = await Promise.race([
    adapter.init().then(() => 'resolved', (err: Error) => `rejected: ${err.message}`),
    sleep(20_000).then(() => 'hung'),
  ])
  await adapter.close().catch(() => {})
  const elapsed = Date.now() - t0

  assert.notEqual(outcome, 'hung', `20 秒仍未返回(用时 ${elapsed}ms)`)
  assert.match(String(outcome), /timeout/i, `应当是连接超时类错误:${outcome}`)
  assert.ok(elapsed >= 9_000 && elapsed < 18_000, `应当在 10 秒超时附近失败,实际 ${elapsed}ms`)
})

test('两个连接池都带建连超时(主池与治理旁路)', () => {
  const adapter = readFileSync(`${ROOT}/server/services/workshop/daq/storage/timescale.adapter.ts`, 'utf8')
  const rollup = readFileSync(`${ROOT}/server/services/workshop/daq/storage/timescale-rollup.ts`, 'utf8')
  assert.match(adapter, /connectionTimeoutMillis:\s*PG_CONNECT_TIMEOUT_MS/, '主连接池缺建连超时')
  assert.match(rollup, /connectionTimeoutMillis:\s*PG_CONNECT_TIMEOUT_MS/, '治理旁路连接池缺建连超时')
  assert.match(adapter, /export const PG_CONNECT_TIMEOUT_MS = \d[\d_]*/, '超时常量必须是明确的有限值')
})
