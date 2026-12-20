/**
 * 异步工具调用登记(仅用于 REST /agent-tools/invoke 的 async 模式)。
 *
 * 场景:HITL 工具(recipe_trial / line_start / line_stop 等)在未审批时要后台挂起等待人类，
 * 同步 HTTP 请求会被挂住数分钟甚至 30 分钟。async 模式立即返回 invocation_id，由后台
 * 继续等待/执行/超时取消，调用方轮询结果，避免“请求一直不返回”的假死体验。
 *
 * 进程内短生命周期缓存(1h TTL / 200 条上限)，不承担审计事实源(审批与执行审计仍在各自台账)。
 */
import { randomUUID } from 'node:crypto'

export interface AsyncToolInvocation {
  id: string
  agentId: string
  tool: string
  status: 'running' | 'done' | 'error'
  result?: { text: string, isError?: boolean }
  error?: string
  createdAt: string
  finishedAt?: string
}

const TTL_MS = 60 * 60_000
const CAP = 200

const g = globalThis as typeof globalThis & { __awAsyncToolInvocations?: Map<string, AsyncToolInvocation> }

function store(): Map<string, AsyncToolInvocation> {
  return g.__awAsyncToolInvocations ??= new Map()
}

function prune(now = Date.now()): void {
  const map = store()
  for (const [id, inv] of map) {
    const stamp = Date.parse(inv.finishedAt ?? inv.createdAt)
    if (Number.isFinite(stamp) && now - stamp > TTL_MS) map.delete(id)
  }
  while (map.size > CAP) {
    const oldest = map.keys().next().value
    if (oldest === undefined) break
    map.delete(oldest)
  }
}

export function startAsyncInvocation(
  input: { agentId: string, tool: string },
  run: () => Promise<{ text: string, isError?: boolean }>,
): AsyncToolInvocation {
  prune()
  const invocation: AsyncToolInvocation = {
    id: `inv-${randomUUID().slice(0, 8)}`,
    agentId: input.agentId,
    tool: input.tool,
    status: 'running',
    createdAt: new Date().toISOString(),
  }
  store().set(invocation.id, invocation)
  void Promise.resolve()
    .then(run)
    .then((result) => {
      invocation.status = 'done'
      invocation.result = { text: String(result?.text ?? ''), ...(result?.isError ? { isError: true } : {}) }
      invocation.finishedAt = new Date().toISOString()
    }, (err: unknown) => {
      invocation.status = 'error'
      invocation.error = err instanceof Error ? err.message : String(err)
      invocation.finishedAt = new Date().toISOString()
    })
  return invocation
}

export function getAsyncInvocation(id: string): AsyncToolInvocation | undefined {
  prune()
  return store().get(id)
}
