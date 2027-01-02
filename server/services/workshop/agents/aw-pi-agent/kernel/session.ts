/**
 * 真内核：把 pi 1.7.0 的 AgentSession 包成 PiKernelPort。
 *
 * 关键约束（spec §5.9/5.14，spike 结论）：
 *  - 资源用自定义 ResourceLoader：不读 ~/.pi、不从 cwd 发现扩展/skills/AGENTS.md；
 *  - 设置用 SettingsManager.inMemory：不落盘、不读服务账号设置；
 *  - 凭据只认 per-agent 的 apiKey（自定义 CredentialStore 切断环境变量回落）；
 *  - 权限门在工具 execute 外层包装（不经扩展发现链），阻断即抛错给模型；
 *  - bash/powershell 子进程经 spawnHook 剥离平台密钥并把 cwd 钉在工作区根内；
 *  - 原生工具完整集（read/grep/find/ls/edit/write/bash[+powershell]）由 resolveNativeToolNames 控制。
 */
import { isAbsolute, join, relative, resolve } from 'node:path'
import { loadPi } from './load'
import { scrubSpawnContext } from './scrub'
import { currentExecutionScope } from '../../execution-scope'
import { isLocalDesktop } from '../../../skills/native'
import type {
  PiKernelAssistant,
  PiKernelCompaction,
  PiKernelCreateInput,
  PiKernelEvent,
  PiKernelFactory,
  PiKernelPort,
  PiKernelSkill,
  PiKernelUsage,
} from '../types'

type Pi = Awaited<ReturnType<typeof loadPi>>

function boundedRetrySetting(value: string | undefined, fallback: number, min: number, max: number): number {
  const n = Number(value)
  return value?.trim() && Number.isSafeInteger(n) ? Math.min(max, Math.max(min, n)) : fallback
}

function credentialStore(apiKey: string | undefined): unknown {
  // 只回放 per-agent 密钥；其余一律 undefined（阻止 auth.json / 环境变量回落）
  return {
    get: () => apiKey ?? undefined,
    getApiKey: () => apiKey ?? undefined,
    list: () => (apiKey ? ['runtime'] : []),
    set: async () => {},
    delete: async () => {},
  }
}

/** Pi emits XML with absolute paths for every advertised skill. Keep all entries
 * registered, but use activate_skill for overflow, shared hosts or no native read. */
export function kernelSkillIndex(pi: Pi, skills: PiKernelSkill[], exposePaths: boolean) {
  const mapped = skills.map(s => ({
    name: s.name, description: s.description.slice(0, 160), filePath: s.filePath, baseDir: s.baseDir,
    sourceInfo: pi.createSyntheticSourceInfo(s.filePath, { source: s.source ?? 'aw-pi', baseDir: s.baseDir }),
    disableModelInvocation: false,
  }))
  let visible = 0
  if (exposePaths) {
    // Count the actual escaped XML, including the SDK's header and usage instructions.
    let upper = Math.min(64, mapped.length)
    while (visible < upper) {
      const middle = Math.ceil((visible + upper) / 2)
      if (pi.formatSkillsForPrompt(mapped.slice(0, middle)).length <= 8192) visible = middle
      else upper = middle - 1
    }
  }
  for (const skill of mapped.slice(visible)) skill.disableModelInvocation = true
  return mapped
}

function emptyResourceLoader(pi: Pi, input: PiKernelCreateInput) {
  const { systemPrompt, skills } = input
  const mapped = kernelSkillIndex(pi, skills, input.nativeToolNames.includes('read') && isLocalDesktop(process.env))
  return {
    getExtensions: () => ({ extensions: [], errors: [], runtime: pi.createExtensionRuntime() }),
    getSkills: () => ({ skills: mapped, diagnostics: [] }),
    getPrompts: () => ({ prompts: [], diagnostics: [] }),
    getThemes: () => ({ themes: [], diagnostics: [] }),
    getAgentsFiles: () => ({ agentsFiles: [] }),
    getSystemPrompt: () => systemPrompt,
    getSystemPromptSource: () => undefined,
    getAppendSystemPrompt: () => [],
    getAppendSystemPromptSources: () => [],
    extendResources: () => {},
    reload: async () => {},
  }
}

/** 权限门：包装 execute，阻断时抛错（pi 会把错误作为工具结果回给模型） */
export function guardNativeTool<T extends { name: string, execute: (...args: never[]) => Promise<unknown> }>(
  tool: T,
  host: Pick<PiKernelCreateInput['host'], 'authorizeToolCall'>,
): T {
  const original = tool.execute.bind(tool)
  return {
    ...tool,
    execute: async (...args: never[]) => {
      // Native file and shell tools bypass dispatchHostTool. A parallel worker can
      // fail and close the root while the lead is still streaming a tool call.
      const scope = currentExecutionScope()
      if (!scope) throw new Error('aw-pi 原生工具缺少执行回合。')
      scope.assertActive()
      const params = (args[1] ?? {}) as Record<string, unknown>
      const verdict = await host.authorizeToolCall({ toolName: tool.name, input: params })
      if (verdict?.block) throw new Error(verdict.reason)
      scope.assertActive()
      return original(...args)
    },
  } as T
}

function createHostTools(pi: Pi, input: PiKernelCreateInput) {
  return input.hostTools.map(def => ({
    name: def.name,
    label: def.label ?? def.name,
    description: def.description,
    parameters: def.parameters,
    execute: async (_toolCallId: string, params: Record<string, unknown>) => {
      const result = await input.host.callTool(def.name, params ?? {})
      if (result.isError) throw new Error(result.text)
      return { content: [{ type: 'text' as const, text: result.text }], details: {} }
    },
  }))
}

function cwdWithinWorkspace(roots: string[], cwd: string): string {
  const abs = resolve(cwd || roots[0] || process.cwd())
  const inside = roots.some((root) => {
    const rel = relative(resolve(root), abs)
    return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel))
  })
  return inside ? abs : resolve(roots[0] ?? cwd)
}

function createNativeTools(pi: Pi, input: PiKernelCreateInput) {
  const cwd = input.cwd
  const allowed = new Set(input.nativeToolNames)
  const tools: Array<{ name: string, label: string, description: string, parameters: unknown, execute: (...args: never[]) => Promise<unknown> }> = []
  const shellSpawnHook = (ctx: unknown): unknown => {
    const scrubbed = scrubSpawnContext(ctx as never) as { command: string, cwd: string, env: NodeJS.ProcessEnv }
    const roots = input.host.workspaceRoots()
    // 双保险：即使权限门或模型传入别的 cwd，shell 只能在配置工作区内执行，且不携带平台密钥
    return { ...scrubbed, cwd: roots.length > 0 ? cwdWithinWorkspace(roots, scrubbed.cwd) : cwd }
  }
  const factories: Record<string, () => unknown> = {
    read: () => pi.createReadTool(cwd),
    grep: () => pi.createGrepTool(cwd),
    find: () => pi.createFindTool(cwd),
    ls: () => pi.createLsTool(cwd),
    bash: () => pi.createBashTool(cwd, { spawnHook: shellSpawnHook as never }),
    write: () => pi.createWriteTool(cwd),
    edit: () => pi.createEditTool(cwd),
  }
  if (process.platform === 'win32') {
    factories.powershell = () => pi.createPowerShellTool(cwd, { spawnHook: shellSpawnHook as never })
  }
  for (const [name, make] of Object.entries(factories)) {
    if (!allowed.has(name)) continue
    tools.push(make() as never)
  }
  return tools.map(tool => guardNativeTool(tool, input.host))
}

function lastAssistantOf(session: {
  getLastAssistantText(): string | undefined
  messages: Array<{ role?: string, stopReason?: string, errorMessage?: string, errorStatus?: number }>
}): PiKernelAssistant | null {
  const text = session.getLastAssistantText() ?? ''
  const last = [...session.messages].reverse().find(m => m.role === 'assistant') as
    | { stopReason?: string, errorMessage?: string, errorStatus?: number }
    | undefined
  if (!last && !text) return null
  return { text, stopReason: last?.stopReason, errorMessage: last?.errorMessage, errorStatus: last?.errorStatus }
}

export const createPiKernel: PiKernelFactory = async (input) => {
  const pi = await loadPi()

  const modelRuntime = await pi.ModelRuntime.create({
    ...(input.apiKey ? { credentials: credentialStore(input.apiKey) as never } : {}),
    authPath: join(input.agentDir, 'auth.json'),
    modelsPath: join(input.agentDir, 'models.json'),
  })
  if (input.apiKey && input.model?.provider) {
    await modelRuntime.setRuntimeApiKey(input.model.provider, input.apiKey)
  }
  let model: unknown = null
  if (input.model) {
    const models = modelRuntime.getModels(input.model.provider)
    model = models.find(m => m.id === input.model!.id) ?? null
    if (!model) {
      const err = new Error(`模型不可用: ${input.model.provider}/${input.model.id}（请检查受管 models.json）`)
      ;(err as Error & { code?: string }).code = 'AWPI_MODEL_NOT_FOUND'
      throw err
    }
  }

  const retryBaseDelayMs = boundedRetrySetting(process.env.AW_AWPI_RETRY_BASE_DELAY_MS, 10_000, 1000, 15_000)
  const retryMaxRetries = boundedRetrySetting(process.env.AW_AWPI_RETRY_MAX_RETRIES, 3, 0, 5)
  const settingsManager = pi.SettingsManager.inMemory({
    compaction: { enabled: true },
    // 10s + 20s + 40s spans a minute-window throttle without an unbounded retry loop.
    retry: {
      enabled: retryMaxRetries > 0,
      maxRetries: retryMaxRetries,
      baseDelayMs: retryBaseDelayMs,
      maxAgentDelayMs: 40_000,
    },
  })
  const resourceLoader = emptyResourceLoader(pi, input) as never
  const sessionManager = input.persist
    ? (input.resumeFile
        ? pi.SessionManager.open(input.resumeFile, input.sessionDir, input.cwd)
        : pi.SessionManager.create(input.cwd, input.sessionDir))
    : pi.SessionManager.inMemory(input.cwd)

  const customTools = [...createHostTools(pi, input), ...createNativeTools(pi, input)] as never

  const { session } = await pi.createAgentSession({
    cwd: input.cwd,
    agentDir: input.agentDir,
    modelRuntime,
    ...(model ? { model: model as never } : {}),
    ...(input.thinkingLevel ? { thinkingLevel: input.thinkingLevel as never } : {}),
    resourceLoader,
    settingsManager,
    sessionManager,
    noTools: 'builtin',
    customTools,
  })

  let aborted = false

  const port: PiKernelPort = {
    get sessionId() { return session.sessionId },
    get sessionFile() { return session.sessionFile },
    get isStreaming() { return session.isStreaming },
    get isCompacting() { return session.isCompacting },
    abortCompaction() { session.abortCompaction() },
    subscribe(listener) {
      // pi 的 AgentSessionEvent 是超集；平台侧只消费 PiKernelEvent 声明的字段
      const handler = (event: unknown): void => listener(event as PiKernelEvent)
      return session.subscribe(handler as never)
    },
    prompt(text, signal) {
      aborted = false
      // AW resolves explicit /skill commands under the member's current grant.
      // SDK expansion reads files directly, outside the runtime and native read guards.
      const options = { expandPromptTemplates: false }
      if (!signal) return session.prompt(text, options)
      if (signal.aborted) {
        void session.abort()
        return Promise.reject(new Error('aborted'))
      }
      const onAbort = (): void => {
        aborted = true
        void session.abort()
      }
      signal.addEventListener('abort', onAbort, { once: true })
      return session.prompt(text, options).finally(() => signal.removeEventListener('abort', onAbort))
    },
    steer(text) {
      // Pi 1.7 steer() always expands a leading /skill:name, even for hidden skills.
      return session.steer(text.startsWith('/skill:') ? `User message:\n${text}` : text)
    },
    async abort() {
      aborted = true
      await session.abort()
    },
    setActiveTools(names) {
      session.setActiveToolsByName(names)
    },
    getActiveToolNames() {
      return session.getActiveToolNames()
    },
    getContextUsage(): PiKernelUsage | null {
      const usage = session.getContextUsage()
      if (!usage) return null
      // Pi reports percentage points; AgentContextStats uses a unit fraction.
      return { tokens: usage.tokens, contextWindow: usage.contextWindow, percent: usage.percent === null ? null : Math.min(1, Math.max(0, usage.percent / 100)) }
    },
    compact(hints): Promise<PiKernelCompaction | null> {
      return session.compact(hints).then(result => result
        ? { summary: (result as { summary?: string }).summary, tokensBefore: (result as { tokensBefore?: number }).tokensBefore, tokensAfter: (result as { tokensAfter?: number }).tokensAfter }
        : null)
    },
    lastAssistant() {
      const a = lastAssistantOf(session as never)
      return a && aborted ? { ...a, stopReason: a.stopReason ?? 'aborted' } : a
    },
    dispose() {
      session.dispose()
    },
  }
  return port
}
