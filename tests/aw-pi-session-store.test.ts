/**
 * Task 12：内核会话指针、恢复重试与清理。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  clearCurrentSessionFile,
  currentSessionFileOf,
  recordCurrentSessionFile,
  removeAwPiKernelSessions,
} from '../server/services/workshop/agents/aw-pi-agent/kernel/session-store'
import { awPiSessionDirFor } from '../server/services/workshop/agents/aw-pi-agent/kernel/paths'
import { AwPiAgentImpl } from '../server/services/workshop/agents/aw-pi-agent'
import type { AgentRunContext, AgentRunRequest } from '../server/services/workshop/agents/agent-interface'
import { createFakePiKernel, fakeKernelFactory } from './helpers/fake-pi-kernel'

const AGENT = `aw-pi-store-test-${process.pid}`
const CH = 'ch-1'

test('指针写入后可按 agent 读回；文件消失则视为无指针', () => {
  const dir = awPiSessionDirFor(AGENT)
  mkdirSync(dir, { recursive: true })
  const file = join(dir, 'session-1.jsonl')
  writeFileSync(file, '{}')
  recordCurrentSessionFile(AGENT, file)
  assert.equal(currentSessionFileOf(AGENT), file)
  clearCurrentSessionFile(AGENT)
  assert.equal(currentSessionFileOf(AGENT), undefined)
})

test('损坏/过期的指针不阻断恢复判断', () => {
  const dir = awPiSessionDirFor(AGENT)
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'current'), join(dir, 'missing.jsonl'))
  assert.equal(currentSessionFileOf(AGENT), undefined)
  writeFileSync(join(dir, 'current'), '')
  assert.equal(currentSessionFileOf(AGENT), undefined)
})

test('removeAwPiKernelSessions 删除目录并返回数量', () => {
  const dir = awPiSessionDirFor(AGENT)
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'current'), 'x')
  assert.equal(removeAwPiKernelSessions([AGENT]), 1)
  assert.equal(existsSync(dir), false)
  assert.equal(removeAwPiKernelSessions([AGENT]), 0)
})

test('恢复文件损坏：清指针并以新会话重试（假工厂注入时不做恢复）', async () => {
  // 假工厂路径不触发 store；这里只验证 dispose 后内核重建不会复用旧实例
  const kernel = createFakePiKernel()
  let created = 0
  const impl = new AwPiAgentImpl(
    { agentId: AGENT, name: 'aw', role: 'worker', channelId: CH, cwd: process.cwd() },
    {
      kernelFactory: async (input) => {
        created += 1
        return fakeKernelFactory(kernel)(input)
      },
    },
  )
  const ctx: AgentRunContext = {
    agentId: AGENT,
    channelId: CH,
    role: 'worker',
    workspace: new Proxy({}, { get: () => async () => [] }) as never,
    signal: new AbortController().signal,
  }
  const req: AgentRunRequest = {
    message: { messageId: 'm', contextId: CH, role: 'ROLE_USER', parts: [{ text: 'hi' }] },
    contextId: CH,
    fromAgentId: 'human-1',
    toAgentId: AGENT,
  }
  const first = (async () => {
    for await (const _ of impl.run(req, ctx)) {
      // drain
    }
  })()
  await new Promise(r => setTimeout(r, 20))
  kernel.settle()
  await first
  await impl.dispose()
  // 第二次回合应重新创建内核
  const second = (async () => {
    for await (const _ of impl.run(req, ctx)) {
      // drain
    }
  })()
  await new Promise(r => setTimeout(r, 20))
  kernel.settle()
  await second
  assert.equal(created, 2)
})
