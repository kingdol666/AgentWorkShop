# AW 原生 Harness 内核（aw-pi）Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 以 `@earendil-works/pi-coding-agent@1.7.0` 为内核，新增进程内 harness `aw-pi`，实现既有 `AgentInterface` 并原生对接平台工具、技能、会话、HITL 与上下文治理，其余 14 个引擎零行为变化。

**Architecture:** 新适配器 `AwPiAgentImpl extends BaseAgentImpl`，按 `omp-agent/` 的方式分层。对 pi 的全部 import 收敛在 `aw-pi-agent/kernel/`，适配器只依赖一个窄接口 `PiKernelPort`，单测用替身驱动。回合、工具桥、事件映射与 omp 同形；新增能力只走增量（新 harness id、新 HITL kind、新枚举值）。

**Tech Stack:** TypeScript、Node 24、`@earendil-works/pi-coding-agent@1.7.0`（精确锁版）、`node:test` + `tsx`、Nuxt 4 / Nitro、Vue 3.5。

**Spec:** `docs/superpowers/specs/2026-11-30-aw-pi-harness-design.md`

## Global Constraints

- 在从 `main` 新建的分支或工作树上实施。当前工作树位于 `feat/channel-template-clone` 且有未提交改动，不得混入。
- 不修改 `agent-interface.ts`、`base-agent.ts`、`host-tool-bridge/**` 的既有导出、omp 适配器、数据库 schema、种子默认引擎。
- 依赖只新增 `@earendil-works/pi-coding-agent`，版本精确写 `"1.7.0"`；对 pi 的 `import` 只出现在 `server/services/workshop/agents/aw-pi-agent/kernel/` 下。
- `AgentEvent` 与 AgentBlock v1 只增不改；`aw-pi` 产出与 omp 同形的事件。
- 失败一律 fail-closed：审批超时、取消、运行时停止一律拒绝；没有回合作用域的工具调用一律拒绝；内核异常必须转成 `error` 事件，不得从 `run()` 的生成器抛出。
- 适配器构造函数不得访问网络、文件或凭据；内核会话在首个回合惰性创建。
- 错误码前缀 `AWPI_`；供应商失败用 `AWPI_LLM_<状态码>` 或 `AWPI_LLM_ERROR`，message 保留供应商原文。
- `workerPrompt` / `peerPrompt` / `supervisePrompt` 的入参与 omp 适配器逐字一致。
- 不合并、不推送、不发版，除非用户明确要求；提交遵循 commitlint（小写主题）。
- 单文件测试：`pnpm exec tsx --tsconfig .nuxt/tsconfig.server.json --test --test-force-exit tests/<file>`。

## Review Focus

1. 依赖缺失或加载失败时，回合应以 `error HARNESS_NOT_CONFIGURED` 结束而不是崩溃，注册表仍列出该引擎。→ Task 4
2. 回合被中止后迟到的工具调用不得被分发。→ Task 5
3. 审批挂起期间运行时停止或超时，必须以拒绝收口且不悬挂。→ Task 6
4. `prompt()` 之外的异常（模型不存在、会话文件损坏）必须变成 `error` 事件。→ Task 4、Task 12
5. observe 模式频道里模型调用 `bash` / `write` / `edit` 必须被阻断，原因回传模型。→ Task 6

---

### Task 0: spike（一次性，不进产品代码）

**Files:**
- Scratch（仓库外）: `D:/tmp/aw-pi-spike/`
- Modify: 本文件末尾的「Spike 结论」节（回填结论）

目的只有一个：证伪设计文档 2.3 节列出的六项。任何一项红灯就停下并向用户报告，不进入 Task 1。

- [ ] **Step 1: 加载与建会话** — 在 scratch 目录 `npm init -y && npm i @earendil-works/pi-coding-agent@1.7.0`；Node 24 下 `createAgentSession({ sessionManager: SessionManager.inMemory(), settingsManager: SettingsManager.inMemory(), noTools: 'all' })`，记录导入耗时、包体积与任何告警。
- [ ] **Step 2: 工具往返** — 写 `round-trip.mjs`：进程内起一个假 OpenAI 兼容服务（按脚本先返回 `tool_call` 再返回文本），经 `ModelRuntime.registerProvider` 注册为自定义 provider；把 `.AgentWorkShop/prompts/host-tools.json` 的 133 个工具原样作为 `customTools`（`execute` 返回固定文本）。断言：模型的 `tool_call` 被执行、结果进入下一次请求、收到 `agent_settled`。
- [ ] **Step 3: 真实 provider** — 同一脚本分别对 GLM（Anthropic 兼容端点）、LM Studio、DeepSeek 各跑一次；无凭据则记 SKIP，不得记通过。
- [ ] **Step 4: 隔离性** — 临时 `agentDir`；把 `HOME` / `USERPROFILE` 指向临时目录，并在 cwd 放一个会改变行为的 `.pi/settings.json`；用自定义 `ResourceLoader` 加 `SettingsManager.inMemory()`。断言该设置未生效，临时 HOME 之外没有新的读写。
- [ ] **Step 5: 并发与恢复** — 同进程 8 个会话并跑 Step 2 脚本，记录 RSS 与事件循环延迟；持久会话 `dispose` 后用 `SessionManager.open` 恢复并续跑一轮。
- [ ] **Step 6: 依赖策略** — 在仓库的 scratch 副本里 `pnpm install`，列出被 pnpm 拦截的构建脚本。
- [ ] **Step 7: 回填结论** — 把六项的实测结果写入「Spike 结论」，给出“继续 / 回退”。

---

### Task 1: 依赖接入与内核加载器

**Files:**
- Modify: `package.json`（`dependencies`）
- Modify: `nuxt.config.ts:142-143`（`nitro.externals.external`）
- Create: `server/services/workshop/agents/aw-pi-agent/kernel/load.ts`
- Test: `tests/aw-pi-kernel-load.test.ts`

**Interfaces:**
- Produces:
  ```ts
  /** 唯一加载 pi 的入口；加载失败抛 code 为 PI_NOT_INSTALLED 的 Error。 */
  export async function loadPi(): Promise<typeof import('@earendil-works/pi-coding-agent')>
  export const PI_NOT_INSTALLED = 'PI_NOT_INSTALLED'
  ```

- [ ] **Step 1: Write the failing test**

  `tests/aw-pi-kernel-load.test.ts`：
  ```ts
  test('loadPi 返回带 createAgentSession 的模块', async () => {
    const pi = await loadPi()
    assert.equal(typeof pi.createAgentSession, 'function')
    assert.equal(typeof pi.SessionManager?.inMemory, 'function')
  })
  test('适配器目录之外不得 import pi', () => {
    // 遍历 server/services/workshop/agents 下除 aw-pi-agent/kernel 以外的 .ts 源文件，
    // 断言都不含 '@earendil-works/pi'
  })
  ```
- [ ] **Step 2: Run test to verify it fails** — 运行单文件，预期 FAIL（模块解析不到 `loadPi`）。
- [ ] **Step 3: 接入依赖** — `pnpm add --save-exact @earendil-works/pi-coding-agent@1.7.0`（不要用 `npm --prefix`，它会删根 `package.json`）；`nuxt.config.ts` 的 `external` 数组追加同名项。若 pnpm 报出被拦截的构建脚本，对照「Spike 结论」的依赖策略一行决定是否放行，并在提交说明里写明。
- [ ] **Step 4: Implement `loadPi()`** — 动态 `import('@earendil-works/pi-coding-agent')`，失败时抛 `new Error('…未安装', { cause })` 并把 `code` 设为 `PI_NOT_INSTALLED`。
- [ ] **Step 5: Run test to verify it passes**
- [ ] **Step 6: 构建门禁** — `pnpm typecheck` 与 `pnpm build` 通过；启动一次构建产物确认服务能起（`pnpm test:boot-smoke`）。构建失败即停，回报告。
- [ ] **Step 7: Commit** — `feat(harness): pin pi 1.7.0 as in-process kernel dependency`

---

### Task 2: 内核端口类型与替身

**Files:**
- Create: `server/services/workshop/agents/aw-pi-agent/types.ts`
- Create: `tests/helpers/fake-pi-kernel.ts`
- Test: `tests/aw-pi-fake-kernel.test.ts`

**Interfaces:**
- Produces（`types.ts`，后续所有任务共用）:
  ```ts
  export interface AwPiAgentConfig {
    provider?: string; model?: string; effort?: string; thinkingLevel?: string
    apiKey?: string; nativeTools?: string[]
    nativeApproval?: 'never' | 'writes' | 'always'
    allowPathsOutsideWorkspace?: boolean
    promptTimeoutMs?: number
    superviseTimeoutMs?: number; superviseWatchdogMs?: number; superviseHardTimeoutMs?: number
    systemPromptPrefix?: string; scenarioPrompt?: string; prefabPrompt?: string; runtimePrompt?: string
    cwd?: string
    agentId?: string; name?: string; role?: 'lead' | 'worker'; channelId?: string; token?: string
    [key: string]: unknown
  }
  /** 与 omp 适配器共用同一事件形状，使审计与历史函数无需改动即可复用 */
  export type PiKernelEvent = AgentSessionEvent            // from '../adapters/omp-rpc-client'
  export interface PiKernelHostToolDef { name: string, label?: string, description: string, parameters: Record<string, unknown> }
  export interface PiKernelSkill { name: string, description: string, filePath: string, baseDir: string }
  export interface PiKernelUsage { tokens: number | null, contextWindow: number, percent: number | null }
  export interface PiKernelAssistant { text: string, stopReason?: string, errorMessage?: string, errorStatus?: number }
  export interface PiKernelCompaction { summary?: string, tokensBefore?: number, tokensAfter?: number }
  export interface PiKernelToolCall { toolName: string, input: Record<string, unknown> }
  /** 内核向宿主发起的全部回调 */
  export interface PiKernelHost {
    callTool(name: string, args: Record<string, unknown>): Promise<{ text: string, isError?: boolean }>
    authorizeToolCall(call: PiKernelToolCall): Promise<{ block: true, reason: string } | undefined>
    workspaceRoots(): string[]
  }
  export interface PiKernelCreateInput {
    agentDir: string; cwd: string; systemPrompt: string
    hostTools: PiKernelHostToolDef[]; nativeToolNames: string[]; skills: PiKernelSkill[]
    model: { provider: string, id: string } | null; thinkingLevel: string | null; apiKey?: string
    resumeFile?: string; persist: boolean; host: PiKernelHost
  }
  export interface PiKernelPort {
    readonly sessionId: string
    readonly sessionFile: string | undefined
    readonly isStreaming: boolean
    subscribe(listener: (event: PiKernelEvent) => void): () => void
    prompt(text: string, signal?: AbortSignal): Promise<void>
    steer(text: string): Promise<'queued' | 'handled'>
    abort(): Promise<void>
    setActiveTools(names: string[]): void
    getActiveToolNames(): string[]
    getContextUsage(): PiKernelUsage | null
    compact(hints?: string): Promise<PiKernelCompaction | null>
    lastAssistant(): PiKernelAssistant | null
    dispose(): void
  }
  export type PiKernelFactory = (input: PiKernelCreateInput) => Promise<PiKernelPort>
  export interface AwPiAgentDeps { kernelFactory?: PiKernelFactory }
  /** pi 的 thinking 档位，作为 aw-pi 的 effort 取值 */
  export const AWPI_EFFORT_LEVELS = ['off', 'minimal', 'low', 'medium', 'high', 'xhigh'] as const
  ```
- Produces（替身，仅测试用）:
  ```ts
  export function createFakePiKernel(opts?: {
    streaming?: boolean, usage?: PiKernelUsage | null, compactResult?: PiKernelCompaction | null
  }): FakePiKernel
  // FakePiKernel 实现 PiKernelPort，另带：prompts: string[]、steers: string[]、aborts: number、
  // activeTools: string[]、emit(event)、settle()、fail(error)
  export function fakeKernelFactory(kernel: FakePiKernel, inputSink?: (input: PiKernelCreateInput) => void): PiKernelFactory
  ```

- [ ] **Step 1: Write the failing test** — `createFakePiKernel()` 的 `prompt()` 在 `settle()` 前保持 pending、之后 resolve；`emit()` 送达订阅者；`fakeKernelFactory` 把 `input` 交给 `inputSink` 并返回同一替身。
- [ ] **Step 2: Run test to verify it fails**
- [ ] **Step 3: Implement `types.ts` 与替身**
- [ ] **Step 4: Run test to verify it passes**
- [ ] **Step 5: Commit** — `test(harness): add pi kernel port types and fake kernel`

---

### Task 3: 事件映射（纯函数）

**Files:**
- Create: `server/services/workshop/agents/aw-pi-agent/event-mapping.ts`
- Test: `tests/aw-pi-event-mapping.test.ts`
- Modify: `tests/agent-blocks.test.ts`（`FIXTURES`，27–52 行）

**Interfaces:**
- Consumes: `PiKernelEvent` / `PiKernelAssistant`（Task 2）；`toolArgsPreview`（`prompt-builder.ts:19`）；`toolBlockDataPart`（`@/shared/agent-blocks`）。
- Produces:
  ```ts
  export interface TurnRunState { streaming: boolean, text: string, sentByIndex: Map<number, number>, aborted: boolean }
  export function createTurnRunState(): TurnRunState
  /** 非终态事件 → 事件列表；无产出返回 []。只更新 state，不做任何副作用。 */
  export function mapPiEvent(event: PiKernelEvent, input: { taskId?: string, state: TurnRunState }): AgentEvent[]
  /** 回合收口：promptError → [error]；供应商失败 → [error]；否则 [artifact output（有文本时）, done] */
  export function finalizeTurn(input: {
    taskId?: string, state: TurnRunState, lastAssistant: PiKernelAssistant | null, promptError?: unknown
  }): AgentEvent[]
  export function llmFailureOf(assistant: PiKernelAssistant | null): { code: string, message: string } | null
  ```

- [ ] **Step 1: Write the failing test**

  ```ts
  test('text_delta 不产出事件，text_end 补发差额为 delta', ...)          // {type:'message_update', assistantMessageEvent:{type:'text_end', content:'abcdef', contentIndex:0}} → 一条 delta 'abcdef'
  test('助手 message_end → 带 ROLE_AGENT 消息的 status', ...)
  test('tool_execution_start → 🔧 文本与原生块并行', ...)
    // 断言 isAgentToolBlock(part.data)，harness 'aw-pi'，phase 'start'，tool，argsPreview
  test('tool_execution_end 成功与失败两相', ...)                          // '✅ 完成' / '❌ 失败: 摘要'，status 'ok' / 'error'
  test('agent_settled aborted=true 记入 state', ...)
  test('llmFailureOf 识别 stopReason=error', ...)                        // {errorStatus: 429} → code 'AWPI_LLM_429'
  test('finalizeTurn 正常收口产出 output 工件与 done', ...)               // artifact.name 'output'，done.final.taskId 等于入参
  test('finalizeTurn 在供应商失败时只产出 error', ...)
  test('finalizeTurn 在 promptError 时产出 AWPI_PROMPT_FAILED', ...)
  ```
  并在 `tests/agent-blocks.test.ts` 的 `FIXTURES` 加两条 `harness: 'aw-pi'` 的文本行（start 与 `✅ 完成` 结束行）。
- [ ] **Step 2: Run test to verify it fails**
- [ ] **Step 3: Implement** — 形状照搬 `omp-agent/event-mapping.ts:31-140`，差别只有两处：终态不在这里产出；块里 `harness` 为 `'aw-pi'`。
- [ ] **Step 4: Run test to verify it passes**
- [ ] **Step 5: Commit** — `feat(harness): add aw-pi event mapping`

---

### Task 4: 适配器骨架与回合执行

**Files:**
- Create: `server/services/workshop/agents/aw-pi-agent/core.ts`、`lifecycle.ts`、`turn.ts`、`facade.ts`、`index.ts`
- Test: `tests/aw-pi-turn.test.ts`

**Interfaces:**
- Consumes: Task 2、Task 3；`BaseAgentImpl`（`workerTurn` / `peerTurn` / `collectTurnEvents` / `beginTurnScope` / `dispatchTurnHostTool`）。
- Produces:
  ```ts
  export class AwPiAgentImpl extends AwPiAgentImplTurn implements AgentInterface {
    constructor(config: Record<string, unknown> = {}, deps: AwPiAgentDeps = {})
  }
  // 分层继承链（后续任务在中间插层，并同步修改 turn.ts 的 extends）：
  //   本任务：AwPiAgentImplCore → AwPiAgentImplLifecycle → AwPiAgentImplTurn
  //   Task 5：… → AwPiAgentImplTools → AwPiAgentImplTurn
  //   Task 6：… → AwPiAgentImplHitl → AwPiAgentImplTurn
  //   Task 7：… → AwPiAgentImplContext → AwPiAgentImplTurn
  //   Task 8：… → AwPiAgentImplSupervise → AwPiAgentImplTurn
  // core.ts：protected harnessId = 'aw-pi'；configRecord()；getSessionId(): string | null
  // lifecycle.ts：ensureSession(ctx)、dispose()、refreshPluginTools()、buildKernelInput(ctx): PiKernelCreateInput
  // turn.ts：steer(text)、workerTurn、peerTurn、runTurn(prompt, taskId, signal)
  //          noteToolEvent(event, taskId?): void   → recordOmpAgentTeamToolEvent
  ```
  `buildKernelInput` 本任务先给最小实现（`AWPI_SYSTEM_PROMPT` 在 Task 9 才有，这里先用空串；技能为空、`nativeToolNames: []`、`persist: true`），Task 9 补全为真实值。

- [ ] **Step 1: Write the failing test**（用 `fakeKernelFactory` 驱动真实适配器）
  ```ts
  test('任务回合产出 status → delta → output 工件 → done', ...)
  test('内核工厂拒绝 PI_NOT_INSTALLED → error HARNESS_NOT_CONFIGURED，不抛出', ...)
  test('prompt 拒绝 → error AWPI_PROMPT_FAILED，不抛出', ...)
  test('供应商失败 → error AWPI_LLM_429 且 message 为原文', ...)
  test('ctx.signal 中止 → 调用 kernel.abort() 并产出 done', ...)
  test('steer：内核流式中返回 steer，否则 deferred', ...)
  test('delta 在 100 毫秒内合并发出', ...)
  test('构造函数不触发内核创建', ...)        // 构造后 factory 调用次数为 0
  ```
- [ ] **Step 2: Run test to verify it fails**
- [ ] **Step 3: Implement**
  - `ensureSession`：无内核时调用工厂并记录 `sessionId`；`PI_NOT_INSTALLED` 以外的失败码为 `AWPI_SESSION_FAILED`。
  - `runTurn`：订阅事件 → `state.aborted` 置位、工具事件交给 `noteToolEvent`、`mapPiEvent` 的 `delta` 进入 50 毫秒合并队列、其余立即入队；`prompt()` 落定后冲刷队列并 `finalizeTurn`。
  - 停滞看门狗：`config.promptTimeoutMs ?? workshopSettings().harness_stall_timeout_ms` 内无事件则 `abort()`、丢弃内核、产出 `error AWPI_TURN_STALLED`。
  - `steer`：与 `omp-agent/tools-steer.ts:132-167` 同语义，去掉等待循环。
- [ ] **Step 4: Run test to verify it passes**
- [ ] **Step 5: Commit** — `feat(harness): add aw-pi adapter skeleton and turn runner`

---

### Task 5: 工具桥

**Files:**
- Create: `server/services/workshop/agents/aw-pi-agent/tools.ts`
- Modify: `aw-pi-agent/lifecycle.ts`（回合工具准备、插件热更）、`turn.ts`（`callHostTool` 接入）、`kernel` 输入组装
- Test: `tests/aw-pi-tools.test.ts`

**Interfaces:**
- Consumes: `hostToolsForAgent`、`dispatchHostTool`、`onPluginToolsChange`（`host-tool-bridge`、`plugin-tools.ts:123`）；`channelModeOf`（`channel-mode.ts:8`）；`ompAgentTeamAuditFailure`（`omp-agent/agentteam-audit.ts:145`）。
- Produces:
  ```ts
  export const NATIVE_READ_TOOLS = ['read', 'grep', 'find', 'ls'] as const
  export const NATIVE_WRITE_EXEC_TOOLS = ['bash', 'powershell', 'write', 'edit'] as const
  export function isWriteOrExecTool(name: string): boolean
  export function resolveNativeToolNames(config: AwPiAgentConfig): string[]   // 缺省 NATIVE_READ_TOOLS
  export function buildHostToolDefs(agentId: string, role: 'lead' | 'worker', channelId?: string): PiKernelHostToolDef[]
  export function isPathInside(roots: string[], target: string): boolean
  // 适配器成员：
  protected callHostTool(name: string, args: Record<string, unknown>): Promise<{ text: string, isError?: boolean }>
  protected prepareTurnTools(): void
  protected clearTurnTools(): void
  ```

- [ ] **Step 1: Write the failing test**
  ```ts
  test('callHostTool 在无回合作用域时拒绝', ...)                      // 'Harness 回合已结束，拒绝迟到的工具调用。'
  test('callHostTool 在有作用域时经 dispatchTurnHostTool 执行', ...)
  test('dispatch_task 仅对 lead 放行且要求活动根任务', ...)
  test('AgentTeam 审计故障时拒绝分发', ...)
  test('hidden 工具不出现在内核工具面', ...)
  test('onPluginToolsChange 触发工具面重建', ...)
  test('isPathInside 拒绝工作区之外的路径', ...)                      // 含 '..' 回溯用例
  ```
- [ ] **Step 2: Run test to verify it fails**
- [ ] **Step 3: Implement** — 新增 `AwPiAgentImplTools extends AwPiAgentImplLifecycle`，`turn.ts` 改为继承它。内核回调 `PiKernelHost.callTool` 委托给 `callHostTool`。判定顺序照搬 `omp-agent/tools-steer.ts:51-98`（作用域、监督租约、审计故障、lead 限制），只是把别名映射换成登记时的作用域比对。每回合开始前重新取 `hostToolsForAgent` 并 `setActiveTools`。
- [ ] **Step 4: Run test to verify it passes**
- [ ] **Step 5: Commit** — `feat(harness): bridge aw host tools into the pi kernel`

---

### Task 6: 权限门与 HITL

**Files:**
- Create: `server/services/workshop/agents/aw-pi-agent/hitl.ts`
- Modify: `agents/hitl-registry.ts:160-169`、`server/api/workshop/hitl/respond.post.ts:32`、`shared/workshop-protocol.ts:151`、`agents/hitl-capabilities.ts:100`、`app/composables/workshop/useHitlAnswer.ts:22-38`、`i18n/locales/{zh-CN,en}.ts`（`appHeader.hitlKind*`）
- Test: `tests/aw-pi-hitl.test.ts`

**Interfaces:**
- Consumes: `getHitlRegistry()`（`hitl-registry.ts:82-111`）、`harnessSettings().hitl_timeout_ms`、`channelModeOf`。
- Produces:
  ```ts
  export const AWPI_PERMISSION_KIND = 'awpi-permission'
  // 适配器成员：
  protected authorizeToolCall(call: PiKernelToolCall): Promise<{ block: true, reason: string } | undefined>
  override respondHitl(kind: string, id: string, outcome: { confirmed?: boolean, cancelled?: boolean, comment?: string }): Promise<void>
  ```

- [ ] **Step 1: Write the failing test**
  ```ts
  test('AW host tool 不在权限门重复判定', ...)                 // 返回 undefined
  test('observe 模式下阻断写类与执行类原生工具', ...)          // 原因含工具名与 observe
  test('工作区之外的路径被阻断', ...)
  test('nativeApproval=writes 时登记 HITL 并在 confirmed 后放行', ...)
    // 登记 kind 'awpi-permission'、requestType 'approval'、harness 'aw-pi'
  test('审批超时按拒绝收口', ...)                              // hitl_timeout_ms 调小后断言 block
  test('dispose 时挂起审批一律拒绝', ...)
  test('respondHitl 对未知 kind 抛错', ...)
  ```
- [ ] **Step 2: Run test to verify it fails** — 同时跑 `tests/harness-capability-contract.test.ts`，预期因缺 `DECLARATIONS['aw-pi']` 而失败。
- [ ] **Step 3: Implement** — 新增 `AwPiAgentImplHitl extends AwPiAgentImplTools`，`turn.ts` 改为继承它。判定顺序：host tool → 放行；observe → 阻断写类与执行类；路径越界 → 阻断；`nativeApproval` → 登记 HITL 并等待；其余放行。超时、取消、`dispose` 一律 `{ block: true, reason }`。平台面五处各加一个 kind；前端标签中文“aw-pi 权限请求”、英文“aw-pi permission”。`DECLARATIONS['aw-pi']` 的 `facets` 为 `{ approval: true, question: false, multiQuestion: false, structuredResponse: false, cancel: true }`，`evidence` 填 `hitl.ts` 的实际行号。
- [ ] **Step 4: Run test to verify it passes** — 含 `tests/harness-capability-contract.test.ts` 与 `tests/harness-construction-contract.test.ts`。
- [ ] **Step 5: Commit** — `feat(harness): add aw-pi tool permission gate and HITL kind`

---

### Task 7: 上下文治理

**Files:**
- Create: `server/services/workshop/agents/aw-pi-agent/context-governance.ts`
- Modify: `aw-pi-agent/core.ts`（`getContextStats`、`onTurnSettled`）、`turn.ts`（发 prompt 前调用 `contextGate`）
- Test: `tests/aw-pi-context.test.ts`

**Interfaces:**
- Consumes: `ompSettings()`（`settings.ts:227`）的 `compact_enabled` / `compact_threshold` / `compact_min_interval_ms` / `compact_wait_ms`；`renderPrompt('compaction-hints')`；`AgentWorkspace.recordSessionMemory`。
- Produces:
  ```ts
  getContextStats(): AgentContextStats | null
  protected contextGate(reason: string): Promise<void>
  async onTurnSettled(): Promise<void>
  protected harvestCompaction(summary: string, tokensBefore?: number, tokensAfter?: number, reason?: string): Promise<void>
  ```

- [ ] **Step 1: Write the failing test**
  ```ts
  test('getContextStats 换算用量', ...)                  // tokens 5000 / window 200000 → usedTokens 5000, percent 0.025, compacting false
  test('低于阈值不压缩', ...)
  test('高于阈值调用 compact 并把摘要落库', ...)          // recordSessionMemory 收到 summary / tokensBefore / tokensAfter
  test('compact 抛错时放行且不抛出', ...)
  test('onTurnSettled 永不抛出', ...)
  ```
- [ ] **Step 2: Run test to verify it fails**
- [ ] **Step 3: Implement** — 新增 `AwPiAgentImplContext extends AwPiAgentImplHitl`，`turn.ts` 改为继承它。逻辑与 `omp-agent/context-governance.ts:93-226` 等价，把 RPC 换成 `PiKernelPort` 调用。
- [ ] **Step 4: Run test to verify it passes**
- [ ] **Step 5: Commit** — `feat(harness): add aw-pi context governance`

---

### Task 8: 监督回合

**Files:**
- Create: `server/services/workshop/agents/aw-pi-agent/supervise.ts`
- Test: `tests/aw-pi-supervise.test.ts`

**Interfaces:**
- Consumes: `abortToCancelDecision`、`normalizeSupervisionAbortReason`（`omp-agent/supervision-decision.ts:61,43`）；`recordSupervisionToolHistory`（`supervision-history.ts:31`）；`extractJsonArray`、`supervisePrompt`。
- Produces:
  ```ts
  override supervise(snapshot: SupervisionSnapshot, ctx: AgentRunContext, opts?: SupervisionOptions): Promise<SupervisionDecision[]>
  protected collectTurnEvents(prompt: string, timeoutMs: number, signal?: AbortSignal): Promise<AgentEvent[]>
  // 监督回合使用独立的内存内核（persist: false），并持有 activeSupervisionToolLease
  ```

- [ ] **Step 1: Write the failing test**
  ```ts
  test('回复中的 JSON 数组被解析为决策', ...)
  test('经 host tool 直接执行时返回空决策', ...)
  test('硬超时中止并按 abortToCancelDecision 映射', ...)
  test('外部取消映射为 external cancel', ...)
  test('监督回合的工具事件写入根任务历史', ...)          // reportTask 被调用，消息以 🔧 开头
  test('并发 supervise 返回空数组', ...)
  ```
- [ ] **Step 2: Run test to verify it fails**
- [ ] **Step 3: Implement** — 新增 `AwPiAgentImplSupervise extends AwPiAgentImplContext`，`turn.ts` 改为继承它。结构照搬 `omp-agent/tools-steer.ts:177-335`，`client` 换成监督内核，收口以 `prompt()` 落定为准。
- [ ] **Step 4: Run test to verify it passes**
- [ ] **Step 5: Commit** — `feat(harness): add aw-pi supervision turn`

---

### Task 9: 真内核封装

**Files:**
- Create: `aw-pi-agent/kernel/paths.ts`、`kernel/resource-loader.ts`、`kernel/model-runtime.ts`、`kernel/session.ts`
- Test: `tests/aw-pi-kernel.test.ts`

**Interfaces:**
- Consumes: `loadPi()`（Task 1）；`resolveRunMode()`（`shared/config/home.mjs:81`，取 `configRoot`）、`dataDirFor()`（同文件 142 行）；`resolveRuntimeForAgentGlobal`（`agent-prefabs/runtime`）；`createSkillService`（`skills/service.ts:33`）；`scrubPlatformSecrets`（`adapters/line-spawn.ts:67`）。
- Produces:
  ```ts
  export function awPiAgentDir(): string                       // <configRoot>/harness/aw-pi
  export function awPiSessionDirFor(agentId: string): string   // <dataDir>/harness/aw-pi/sessions/<agentId>
  export const AWPI_SYSTEM_PROMPT: string
  export function createAwResourceLoader(input: { systemPrompt: string, skills: PiKernelSkill[], extensionFactory: unknown }): ResourceLoader
  export function listPiSkillsForAgent(agentId: string): PiKernelSkill[]
  export function scrubSpawnContext(ctx: { command: string, cwd: string, env: NodeJS.ProcessEnv }): typeof ctx
  export const createPiKernel: PiKernelFactory                  // 适配器的缺省工厂
  ```

  `AWPI_SYSTEM_PROMPT` 固定为一段与平台无关的内核说明，原文：
  > You are running as the built-in agent kernel of AgentWorkShop. Each user message carries the full instructions, context and identity for the current turn; follow them exactly. Use tools for every action that affects platform state, and report results in your final message.

- [ ] **Step 1: Write the failing test**（真实内核加进程内假 OpenAI 兼容服务；`loadPi()` 失败时以说明 SKIP，不得静默）
  ```ts
  test('host tool 往返：tool_call → 宿主执行 → 结果回模型 → output 工件与 done', ...)
  test('流式期间的 steer 进入队列并生效', ...)
  test('scrubSpawnContext 去掉平台密钥并保留 PATH', ...)      // 注入一个标记变量后断言不在结果里
  test('listPiSkillsForAgent 只含 Prefab 绑定且启用的修订', ...)
  test('配置的模型不在目录中 → error AWPI_MODEL_NOT_FOUND', ...)
  ```
- [ ] **Step 2: Run test to verify it fails**
- [ ] **Step 3: Implement**
  - 自定义 `ResourceLoader`：系统提示取入参、技能取入参、扩展只挂内联工厂，其余返回空（形态见 pi 随包 `examples/sdk/12-full-control.ts`）。
  - host tool 包成 pi 工具：`parameters` 直接用 JSON Schema，`execute` 调 `host.callTool`。
  - 内置工具：`nativeToolNames` 里的只读工具用 pi 工厂以 `cwd` 创建；`bash` 传入 `spawnHook`，内容为 `scrubSpawnContext`。
  - 内联扩展只注册一个 `tool_call` 处理器，返回 `host.authorizeToolCall(...)` 的结果。
  - 模型：`ModelRuntime.create({ authPath: <agentDir>/auth.json, modelsPath: <agentDir>/models.json })`；有 `apiKey` 时先 `setRuntimeApiKey(provider, apiKey)`；按 `provider` 与 `id` 查不到模型时 `prompt` 以 `AWPI_MODEL_NOT_FOUND` 拒绝。
  - 会话：`persist` 为真用 `SessionManager.create(cwd, sessionDir)`，有 `resumeFile` 则 `SessionManager.open`；否则 `inMemory`。设置一律 `SettingsManager.inMemory({ compaction: { enabled: true } })`。
  - 把 `buildKernelInput` 补全为真实值：`systemPrompt: AWPI_SYSTEM_PROMPT`、`skills: listPiSkillsForAgent(agentId)`、`nativeToolNames: resolveNativeToolNames(config)`、`model` / `thinkingLevel` / `apiKey` 取自配置。
- [ ] **Step 4: Run test to verify it passes**
- [ ] **Step 5: Commit** — `feat(harness): implement the pi kernel session wrapper`

---

### Task 10: 模型目录、profile 与前端别名

**Files:**
- Modify: `agents/harness-models.ts:265-303`、`agent-prefabs/profile.ts:14-17`
- Modify: `app/components/workshop/lanes/EditMemberModal.vue:49`、`app/pages/workshop/composables/useAgentTemplateForm.ts:47`
- Test: `tests/aw-pi-model-profile.test.ts`；Update: `tests/runtime-profile-support.test.ts`

**Interfaces:**
- Produces:
  ```ts
  export async function awPiCatalog(runtime: { getAvailable(providerId?: string): Promise<readonly { provider: string, id: string, reasoning: boolean }[]> }): Promise<HarnessCatalog>
  // → { effortMode: 'levels', providers: [{ id: provider, models: [{ id, efforts: [...AWPI_EFFORT_LEVELS] }] }] }
  ```
- `EFFORT_SETTINGS` 增加 `['aw-pi', 'thinkingLevel']`；`PROVIDER_HARNESSES` 增加 `'aw-pi'`。

- [ ] **Step 1: Write the failing test**
  ```ts
  test('profileSupportOf("aw-pi") = { provider: true, model: true, effort: true }', ...)
  test('effortSettingKeyOf("aw-pi") = thinkingLevel', ...)
  test('applyPrefabProfile 把 effort 写成 config.effort 与 config.thinkingLevel', ...)
  test('非法 effort 报 HARNESS_PROFILE_UNSUPPORTED', ...)
  test('awPiCatalog 按 provider 分组且 effortMode 为 levels', ...)
  ```
- [ ] **Step 2: Run test to verify it fails**
- [ ] **Step 3: Implement** — 两处前端别名表达式各加一个分支 `a.harness === 'aw-pi' ? 'thinkingLevel'`；`harnessModelCatalog` 加 `case 'aw-pi'`。
- [ ] **Step 4: Run test to verify it passes** — 含 `tests/member-harness-change.test.ts`、`tests/session-runtime-harness.test.ts`。
- [ ] **Step 5: Commit** — `feat(harness): add aw-pi model catalog and profile support`

---

### Task 11: 注册与平台面

**Files:**
- Modify: `agents/registry.ts`（新条目、`HarnessToolSurface`、`TOOL_SURFACE`、`toolRefreshOf`）、`agents/harness-spawn-policy.ts:23-38`
- Modify: `i18n/locales/{zh-CN,en}.ts`（`agents.hAwPi`）、`app/components/dashboard/DashboardHarnessPanel.vue:18-22`、`app/pages/workshop/composables/useAgentHarnessOptions.ts:32-34`、`scripts/harness-matrix-e2e.mjs:31`
- Test: `tests/aw-pi-registry.test.ts`；Update: `tests/harness-construction-contract.test.ts:35`

**Interfaces:**
- Produces: `HARNESS_REGISTRY['aw-pi']: HarnessDef`，`capabilities` 为 `{ steer: true, supervise: true, hitl: true, terminal: false, contextStats: true, compact: true }`，`continuityMode: 'persistent'`，`probe: { inprocess: true }`，`homepage: 'https://github.com/earendil-works/pi'`；`HarnessToolSurface` 增加 `'native'`。

- [ ] **Step 1: Write the failing test**
  ```ts
  test('aw-pi 的注册信息与设计一致', ...)
  test('harnessToolSurface("aw-pi") = native，toolRefreshOf("aw-pi") = native', ...)
  test('harnessContinuityMode("aw-pi") = persistent', ...)
  test('aw-pi 的 command 覆盖被拒绝', ...)            // assertSpawnConfigAllowed，与 mock 同错误码
  test('agents.hAwPi 在中英文案中都存在', ...)
  ```
- [ ] **Step 2: Run test to verify it fails**
- [ ] **Step 3: Implement** — 条目放在 `pi` 之后；`TOOL_SURFACE` 加 `aw-pi: 'native'`；`ALLOWED_COMMANDS` 加 `aw-pi: []`；契约测试的引擎数下限改为 15。
- [ ] **Step 4: Run test to verify it passes** — 含 `tests/harness-construction-contract.test.ts`、`tests/harness-capability-contract.test.ts`、`pnpm docs:check`。
- [ ] **Step 5: Commit** — `feat(harness): register aw-pi harness`

---

### Task 12: 会话持久化、恢复与清理

**Files:**
- Create: `aw-pi-agent/kernel/session-store.ts`
- Modify: `aw-pi-agent/lifecycle.ts`（`resumeFile` 取值）、`runtime/manager/admin-agents.ts:862-868`
- Test: `tests/aw-pi-session-store.test.ts`；Update: `tests/session-archive-purge.test.ts`

**Interfaces:**
- Produces:
  ```ts
  export function currentSessionFileOf(agentId: string): string | undefined
  export function recordCurrentSessionFile(agentId: string, file: string): void
  export function removeAwPiKernelSessions(agentIds: string[]): number
  ```
- `admin-agents.ts` 在数据库清理提交后、节点绑定清理的同一 `try` 之外，对每个 clone 调用 `removeAwPiKernelSessions([cloneId])`，失败只告警。

- [ ] **Step 1: Write the failing test**
  ```ts
  test('内核创建后指针文件指向当前会话', ...)
  test('指针或会话文件损坏时回落到新会话并告警', ...)      // 回合不抛出
  test('removeAwPiKernelSessions 删除目录并返回数量', ...)
  test('永久删除归档会话时清理克隆成员的内核会话目录', ...)
  ```
- [ ] **Step 2: Run test to verify it fails**
- [ ] **Step 3: Implement** — 指针文件为 `<会话目录>/current`；会话文件不存在或 `SessionManager.open` 抛错时删除指针并新建。
- [ ] **Step 4: Run test to verify it passes**
- [ ] **Step 5: Commit** — `feat(harness): persist and purge aw-pi kernel sessions`

---

### Task 13: 文档

**Files:**
- Modify: `docs/multi-harness-architecture.md`（17、46–48、66、70、72–87、166–170 之后、179–194、243 行）
- Modify: `docs/site/guide/multi-harness.md` 与 `docs/site/en/guide/multi-harness.md`（3、8、30–33、63–67、88 行及英文对应处）
- Modify: `README.md`（56、373、374、427）、`README-zh.md`（56、371、372、425）
- Modify: `docs/site/index.md`（35、76、292–294、384）、`docs/site/en/index.md`（37、80、303–305、395）

- [ ] **Step 1** — 上述每处新增 `aw-pi` 一行，计数从 14 改为 15；进程内引擎改为 `mock / claude / aw-pi`；中英 twin 的标题与代码块数量保持一致。
- [ ] **Step 2** — 顺手把 omp 主页从 `https://github.com/acidsugarx/oh-my-pi` 改为 `https://github.com/can1357/oh-my-pi`（`registry.ts:148` 与 `docs/multi-harness-architecture.md:75`），该死链在 2026-11-30 核实为 404。
- [ ] **Step 3: Verify** — `pnpm docs:check` 通过。
- [ ] **Step 4: Commit** — `docs(harness): document the aw-pi in-process kernel`

---

### Task 14: 端到端验收

**Files:**
- Modify: `scripts/e2e-multi-harness.ts`（166 行的联合类型与 `PLANS` 加 `aw-pi`）、`scripts/harness-matrix-e2e.mjs`（`ALL` 加 `aw-pi`）

- [ ] **Step 1: 全仓门禁** — `pnpm typecheck`、`pnpm lint`、`pnpm test:unit`、`pnpm docs:check`、`pnpm build`、`pnpm test:boot-smoke` 全部通过。
- [ ] **Step 2: 引擎 e2e 双场景** — `scripts/e2e-multi-harness.ts` 对 `aw-pi` 跑工具闭环与 HITL 两场景，接真实模型；凭据缺失按既有规则 SKIP 并如实记录。
- [ ] **Step 3: omp 回归** — 改动前后各跑一次 omp 的同一 e2e，结果一致。
- [ ] **Step 4: 对照基线** — 用 `bench/experiment/harness-ab.mjs`（按其头部注释传两条 runner 命令）让 omp 与 `aw-pi` 并跑同一场景，记录完成率、耗时与费用。
- [ ] **Step 5: 实机** — 新建频道并添加 `aw-pi` 成员：完成一次落地页类任务；在模拟产线上完成一次经 HITL 的治理写；空闲两分钟后与服务重启后各发一条消息，确认会话恢复。
- [ ] **Step 6: Commit** — `test(harness): add aw-pi to engine e2e matrix`

---

## 阶段 2、3 范围（不在本计划拆解）

阶段 1 验收通过后另行计划：延迟加载工具（`exposure: 'deferred'` 加 `createToolSearchExtension()`）、受控原生 MCP、向人提问对话框、AgentBlock v2、`promptLayout: 'system'`、结构化监督决策、worker thread 隔离评估、独立打包评估。

## Spike 结论（Task 0 回填，2026-11-30 实测）

| 项 | 结果 | 证据 |
|---|---|---|
| 加载与建会话 | **绿灯**。Node 24.19 导入 1.2s；`@earendil-works/pi-coding-agent@1.7.0` 装入临时工程 123 个包、148MB | `D:/tmp/aw-pi-spike/01-smoke.mjs`：USTC `deepseek-flash` 首轮 656ms，返回“成功”，`agent_settled` 到达，tokens 428/3，费用 $0.00133 |
| 工具往返（真实模型） | **绿灯**。AW 风格纯 JSON Schema 参数原样可用；`noTools` 必须用 `'builtin'`（`'all'` 会连自定义工具一起关掉） | `02-tools.mjs`：两次 `tool_call`→宿主执行→结果回模型，3 轮 2.7s；`03-fulltools.mjs`：133 个真实工具定义全部激活，模型正确选中并调用 `list_team_agents` |
| 真实 provider | **绿灯**。USTC `openai-completions` + `deepseek-flash`（1M 上下文）经 `models.json` 注册即可 | 同上；133 工具单回合输入 33.5k tokens、费用 $0.112 —— 印证后续需要延迟加载工具 |
| 隔离性 | **绿灯**。全控 `ResourceLoader` + `SettingsManager.inMemory()` 下，投毒的 `.pi/settings.json`、`.pi/extensions/evil.ts`、`AGENTS.md` 均未生效，假 HOME 零写入 | `04-isolation.mjs`：`discoveredEvilTool=false`，系统提示无 AGENTS.md/MCP 段 |
| 并发与恢复 | **绿灯，但有一个必须记住的坑**。默认 `DefaultResourceLoader` 的文件系统扫描会在 8 会话并发时阻塞事件循环 ~3.2s（`lstat/existsSync/readdir` 占 CPU 剖面首位）；换成全控 `ResourceLoader` 后同一并发 **最大延迟 22ms、墙面 1.4s**。持久会话 `dispose` 后 `SessionManager.open` 恢复，模型准确答出此前记住的 417 | `05b-lag.mjs`、`05d-prof.mjs`、`05e-lag-nodiscovery.mjs`、`05-concurrency-resume.mjs`；RSS +143MB（8 并发会话） |
| 依赖策略 | **注意项**。传递依赖里唯一带安装脚本的是 `protobufjs` 的 postinstall（常规包）；仓库用 pnpm 11，若被拦截按需在 `pnpm.onlyBuiltDependencies` 放行并在提交说明写明 | `node_modules` 脚本扫描 |

结论：**继续**。并把“必须使用全控 `ResourceLoader`、不得回落到 `DefaultResourceLoader`”提升为实现的硬约束（Task 9 已按此设计，另在 Task 9 测试中加一条断言：并发建会话期间事件循环延迟上限）。
