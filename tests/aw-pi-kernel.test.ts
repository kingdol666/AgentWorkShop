/**
 * Task 9：真内核集成（真实 pi + 真实模型）。
 *
 * 默认 SKIP（单元门禁保持零网络）；实机验收时以 AW_PI_LIVE=1 运行：
 *   AW_PI_LIVE=1 pnpm exec tsx --tsconfig .nuxt/tsconfig.server.json --test tests/aw-pi-kernel.test.ts
 * 模型凭据从本机 omp 配置读取（不落盘、不打印）；缺失凭据即 SKIP 并如实记录。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { createPiKernel } from '../server/services/workshop/agents/aw-pi-agent/kernel/session'
import { scrubSpawnContext } from '../server/services/workshop/agents/aw-pi-agent/kernel/scrub'
import type { PiKernelCreateInput, PiKernelEvent } from '../server/services/workshop/agents/aw-pi-agent/types'

const LIVE = process.env.AW_PI_LIVE === '1'

/** 从 omp 的 models.yml 里取 ustc provider 的 apiKey（纯字符串解析，不使用正则执行器） */
function ustcKey(): string | null {
  let cfg: string
  try {
    cfg = readFileSync(join(homedir(), '.omp', 'agent', 'models.yml'), 'utf8')
  }
  catch {
    return null
  }
  const lines = cfg.split('\n')
  let inUstc = false
  for (const rawLine of lines) {
    const line = rawLine.replace('\r', '')
    if (line === '  ustc:') {
      inUstc = true
      continue
    }
    if (!inUstc) continue
    // 新的二级键即离开 ustc 块
    if (line.startsWith('  ') && !line.startsWith('    ') && line.trim().endsWith(':')) return null
    const trimmed = line.trim()
    if (trimmed.startsWith('apiKey:')) {
      let value = trimmed.slice('apiKey:'.length).trim()
      if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith('\'') && value.endsWith('\''))) {
        value = value.slice(1, -1)
      }
      return value || null
    }
  }
  return null
}

function writeModels(dir: string, withKey: boolean, apiKey: string): void {
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'models.json'), JSON.stringify({
    providers: {
      ustc: {
        name: 'USTC',
        baseUrl: 'https://api.llm.ustc.edu.cn',
        api: 'openai-completions',
        ...(withKey ? { apiKey } : {}),
        models: [{
          type: 'chat',
          id: 'deepseek-flash',
          name: 'deepseek-flash',
          reasoning: true,
          input: ['text'],
          cost: { input: 3, output: 15, cacheRead: 0.3, cacheWrite: 3.75 },
          contextWindow: 1000000,
          maxTokens: 32000,
        }],
      },
    },
  }, null, 2))
}

function makeInput(dir: string, opts: { apiKey?: string } = {}): PiKernelCreateInput {
  const calls: Array<{ name: string, args: Record<string, unknown> }> = []
  const host = {
    calls,
    callTool: async (name: string, args: Record<string, unknown>) => {
      calls.push({ name, args })
      return { text: JSON.stringify({ ok: true, tool: name, members: [{ agentId: 'a-1', name: 'lead-bot' }] }) }
    },
    authorizeToolCall: async () => undefined,
    workspaceRoots: () => [dir],
  }
  return {
    agentDir: dir,
    cwd: dir,
    systemPrompt: 'You are a minimal assistant. Use tools when asked.',
    hostTools: [{
      name: 'list_team_agents',
      description: '列出本频道成员',
      parameters: { type: 'object', properties: {} },
    }],
    nativeToolNames: [],
    skills: [],
    model: { provider: 'ustc', id: 'deepseek-flash' },
    thinkingLevel: null,
    ...(opts.apiKey ? { apiKey: opts.apiKey } : {}),
    persist: false,
    host: host as never,
  }
}

test('scrubSpawnContext 去掉平台密钥并保留 PATH', () => {
  const out = scrubSpawnContext({ command: 'bash', cwd: '.', env: { PATH: 'p', NUXT_SESSION_PASSWORD: 'x', OPENAI_API_KEY: 'y', KEEP: 'z' } })
  assert.equal(out.env.PATH, 'p')
  assert.equal(out.env.KEEP, 'z')
  assert.equal(out.env.NUXT_SESSION_PASSWORD, undefined)
  assert.equal(out.env.OPENAI_API_KEY, undefined)
})

test('真内核：host tool 往返 + 流式文本', { skip: !LIVE ? 'AW_PI_LIVE!=1（单元门禁零网络）' : false }, async () => {
  const key = ustcKey()
  if (!key) return // 凭据缺失按 SKIP 语义：无断言可做
  const dir = mkdtempSync(join(tmpdir(), 'aw-pi-live-'))
  try {
    writeModels(dir, false, key)
    const kernel = await createPiKernel(makeInput(dir, { apiKey: key }))
    const seen: string[] = []
    kernel.subscribe((e: PiKernelEvent) => seen.push(e.type))
    await kernel.prompt('请调用 list_team_agents 工具，然后用一句话说明成员是谁。')
    const assistant = kernel.lastAssistant()
    kernel.dispose()
    assert.ok(seen.includes('tool_execution_start'), `events=${seen.join(',')}`)
    assert.ok(seen.includes('tool_execution_end'))
    assert.ok(seen.includes('agent_settled'))
    assert.match(String(assistant?.text ?? ''), /lead-bot|a-1/)
  }
  finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('真内核：无 apiKey 时不回落环境变量（鉴权失败而非静默成功）', { skip: !LIVE ? 'AW_PI_LIVE!=1' : false }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'aw-pi-nokey-'))
  try {
    writeModels(dir, false, '')
    if (process.env.USTC_API_KEY || process.env.OPENAI_API_KEY) return // 环境有密钥时无法断言“不回落”
    let failed = false
    let kernel: Awaited<ReturnType<typeof createPiKernel>> | null = null
    try {
      kernel = await createPiKernel(makeInput(dir))
      const timer = setTimeout(() => {
        void kernel?.abort()
      }, 30_000)
      try {
        await kernel.prompt('只回复 OK')
      }
      catch {
        failed = true
      }
      clearTimeout(timer)
    }
    catch {
      failed = true
    }
    finally {
      kernel?.dispose()
    }
    assert.equal(failed, true, '缺少 per-agent 密钥时应失败')
  }
  finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
