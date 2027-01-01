/**
 * 会话内身份注入回归：harness 构造函数必须把 AgentInfo.sessionRole 带进 identity，
 * 否则 lead clone 的 omp 工具面仍是 worker（R22 实机：模型报“平台无 dispatch_task”）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { join } from 'node:path'

process.env.AGENTWORKSHOP_TEST = '1'
process.env.AW_MODE = 'home'
process.env.AW_PROMPTS_DIR = join(import.meta.dirname, '../.AgentWorkShop/prompts')

const { OmpRpcAgentImpl } = await import('../server/services/workshop/agents/omp-agent')
const { peerPrompt, workerPrompt } = await import('../server/services/workshop/agents/prompt-builder')

test('omp agent identityRole prefers sessionRole over channel role', () => {
  const leadClone = new OmpRpcAgentImpl({
    agentId: 'clone-lead', name: 'Lead clone', role: 'worker', sessionRole: 'lead', channelId: 'ch-1',
  })
  assert.equal((leadClone as unknown as { identityRole(): string }).identityRole(), 'lead')

  const workerClone = new OmpRpcAgentImpl({
    agentId: 'clone-worker', name: 'Worker clone', role: 'worker', sessionRole: 'worker', channelId: 'ch-1',
  })
  assert.equal((workerClone as unknown as { identityRole(): string }).identityRole(), 'worker')

  const baseWorker = new OmpRpcAgentImpl({
    agentId: 'base-worker', name: 'Base worker', role: 'worker', channelId: 'ch-1',
  })
  assert.equal((baseWorker as unknown as { identityRole(): string }).identityRole(), 'worker')
})

test('peer prompt role line follows the in-session identity (lead clone must read as LEAD)', () => {
  // R23 实机发现：lead clone 的 peer 回合 prompt 仍以 worker 自居。
  // R23 实机：peerPrompt 收到频道 role(lead clone=worker) 时自我介绍为 "a worker agent"，
  // 模型据此放弃 dispatch_task 改走信箱直达 —— 调用方必须传 identityRole()。
  const leadLine = peerPrompt({
    agentName: '生产主管·session·2', role: 'lead', channelId: 'ch-1', ctxPrefix: 'ctx', manual: 'm',
    fromId: 'u1', messageId: 'm1', requireReply: true, isReply: false, crossChannel: false,
    fromChannel: '', msgText: 'hello',
  })
  assert.match(leadLine, /the LEAD coordinator/)

  const workerLine = peerPrompt({
    agentName: '数据分析师·session·3', role: 'worker', channelId: 'ch-1', ctxPrefix: 'ctx', manual: 'm',
    fromId: 'u1', messageId: 'm2', requireReply: true, isReply: false, crossChannel: false,
    fromChannel: '', msgText: 'hello',
  })
  assert.match(workerLine, /a worker agent/)
  assert.doesNotMatch(workerLine, /LEAD coordinator/)
})

test('assignment workflow keeps session identity and task content separate', () => {
  const task = { agentName: 'A', taskId: 'T1', taskText: 'Check order $1.', channelId: 'C1', ctxPrefix: 'ctx', manual: 'manual' }
  const lead = workerPrompt({ ...task, role: 'lead' })
  assert.match(lead, /the LEAD coordinator/)
  assert.doesNotMatch(lead, /a worker agent/)
  assert.match(lead, /dispatch_task/)
  assert.ok(lead.includes(task.taskText))
  assert.match(workerPrompt({ ...task, role: 'worker' }), /a worker agent/)
})

test('registry factories forward AgentInfo.sessionRole into harness config', async () => {
  // R23 实机:lead clone 经 registry 工厂构造后 sessionRole 丢失 → 会话回合仍以 worker 自居
  // (R22 只修了构造函数读取端,15 个工厂都没透传)。工厂必须透传 AgentInfo.sessionRole。
  const { createAgentImplByHarness } = await import('../server/services/workshop/agents/registry')
  const impl = createAgentImplByHarness({ id: 'clone-lead', channelId: 'ch-1', name: 'Lead clone', harness: 'omp', role: 'worker', sessionRole: 'lead', config: {}, token: '', enabled: 1 } as never)
  const identity = impl as unknown as { identityRole(): string }
  assert.equal(identity.identityRole(), 'lead')
})

test('every peer and assignment prompt uses the in-session identity', async () => {
  // R23 reviewer 复核抓到的漏网之鱼:omp peerTurn(tools-steer.ts)是第 9 个调用点。
  // 守卫:agents 目录下所有 peerPrompt({ ... }) 调用块内不得再出现 role: this.agentRole。
  const { readdirSync, readFileSync } = await import('node:fs')
  const root = join(import.meta.dirname ?? '.', '../server/services/workshop/agents')
  const offenders: string[] = []
  const walk = (dir: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const p = join(dir, entry.name)
      if (entry.isDirectory()) walk(p)
      else if (entry.name.endsWith('.ts')) {
        const src = readFileSync(p, 'utf8')
        for (const m of src.matchAll(/(?:peer|worker)Prompt\(\{[\s\S]{0,200}/g)) {
          if (!/role: this\.identityRole\(\)/.test(m[0])) offenders.push(`${p}: ${m[0].slice(0, 80)}`)
        }
      }
    }
  }
  walk(root)
  assert.deepEqual(offenders, [])
})
