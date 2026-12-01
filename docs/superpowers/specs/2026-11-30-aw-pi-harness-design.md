# AW 原生 Harness 内核（pi 底座）设计

**日期：** 2026-11-30  
**决策：** 用户选定以上游 pi（`earendil-works/pi`）为内核底座；约束是增量兼容，不破坏已开发好的接口。  
**基线：** 本地 `feat/channel-template-clone@7490ed84`（v0.23.3）。内核侧事实取自 `@earendil-works/pi-coding-agent@1.7.0`（2026-11-27 发布）随包的 `docs/` 与 `dist/*.d.ts`，只读核对，未执行。  
**范围：** 新增一个进程内 harness id `aw-pi`：实现既有 `AgentInterface`，原生对接平台工具、技能、会话、HITL、上下文治理与模型目录；MCP 默认沿用现有受管路径。  
**状态：** 设计与实施计划，尚未实施，未经用户批准动工。本文件不授权安装依赖、提交、发布，也不授权修改既有 14 个引擎的行为。

## 1. 目标与判断

AgentWorkShop 目前把 harness 当作黑盒子：平台每回合喂一个拼好的 prompt 字符串，harness 自己持有对话历史。默认引擎 omp 是一个独立子进程，平台拿不到它的内部状态，历史上一批顽疾都出在这里。

本设计让平台拥有一个进程内内核：以 pi 的 SDK（`createAgentSession()`）为循环、会话、压缩、steer 队列和技能加载的实现，外面套一层 AW 适配器，像其他引擎一样注册进 `HARNESS_REGISTRY`。平台已有的调度、记忆、治理、HITL、Project 全部不动，内核只替换“回合怎么跑”这一层。

判断：可行。契约接缝干净（必选方法只有 `run()`），内核所需部件上游齐备，主要工作量在适配、安全边界和回归验证，而不是重写 harness。

## 2. 事实与证据边界

### 2.1 平台契约（已读码）

- 统一契约是 [`agent-interface.ts`](../../../server/services/workshop/agents/agent-interface.ts) 的 `AgentInterface`：必选 `run()`，可选 `supervise / getSupervisionPolicy / steer / init / dispose / getSessionId / takeHarnessRestartReason / getProcessInfo / killProcess / reconcileProcess / getContextStats / onTurnSettled / dispatchHostTool / respondHitl` 共 14 个。运行时按“方法是否存在”探测，服务端不读 `capabilities.*`。`init()` 从不被运行时调用，配置经注册表工厂的构造参数进入。
- [`registry.ts`](../../../server/services/workshop/agents/registry.ts) 是单一事实源，现有 14 个 id。`claude` 与 `mock` 已是进程内先例（`probe: { inprocess: true }`）。
- [`base-agent.ts`](../../../server/services/workshop/agents/base-agent.ts) 的 `BaseAgentImpl.run()` 负责消息分流（任务指派 → `workerTurn`，人类或同事消息 → `peerTurn`）与回合作用域（`beginTurnScope`），子类只需实现这两个回合和 `collectTurnEvents`。`contextPrefix()`（410–426）拼装场景、身份、工业简报、名册、Prefab 提示、运行期提示、会话块和频道 overlay。
- 运行时对事件的消费见 [`message.ts`](../../../server/services/workshop/runtime/agent-runtime/message.ts)（211–259）：`delta` 只进流式文案（上限 8000 字符）；`message`（非用户）、`status.message` 和名为 `output` 的 `artifact` 进回复文本（上限 400 字符）；回合结束以生成器耗尽为准，`done` 是空操作；任务回合若无交付物回退到回复文本，两者皆无则判 FAILED；生成器抛出被归类为 `RUN_ERROR` / `RPC_BROKEN`。因此适配器必须发出终态 `artifact output`，并把内部异常转成显式 `error` 事件。
- 工具：`host-tools.json` 现有 133 个 host tool，纯 JSON Schema（`RpcHostToolDefinition`，[`adapters/omp-rpc-client/types.ts`](../../../server/services/workshop/agents/adapters/omp-rpc-client/types.ts)）。`hostToolsForAgent(agentId, role, channelId?, locale?)` 产出每 agent 工具面；`dispatchHostTool(ctx, req, activeRootTaskId?)` 执行且对工具失败不抛出，结果截断 16000 字符。omp 走 `set_host_tools` 加每回合别名映射；其余引擎走 stdio MCP 桥加 HTTP 回程。经桥或 REST 进来的调用是 agent token 身份，调不了改授权类和非只读的插件工具；只有回合作用域直调（`dispatchTurnHostTool`）有完整工具面。
- 技能：没有代码把技能同步进引擎原生目录；只有绑定 Prefab 的成员拿到 `activate_skill` 工具。外部 MCP 工具从不原生交给引擎，一律经 broker 变成 host tool。
- 失败分类 [`harness-failure.ts`](../../../server/services/workshop/runtime/agent-runtime/harness-failure.ts)（31–39）按 code 与 message 的正则归类，不依赖引擎前缀。
- omp 适配器里与内核无关、可直接复用的纯函数：`abortToCancelDecision`、`normalizeSupervisionAbortReason`（`omp-agent/supervision-decision.ts`），`recordSupervisionToolHistory`（`supervision-history.ts`），`recordOmpAgentTeamToolEvent`（`agentteam-audit.ts`）。它们读取的事件字段是 `toolCallId / toolName / args / result / isError`，与 pi 1.7.0 的 `tool_execution_start/end` 事件同名。

### 2.2 内核底座（pi 1.7.0，随包文档与类型声明）

- `createAgentSession(options)` 可在 Node.js 进程内使用；选项：`cwd`、`agentDir`、`modelRuntime`、`model`、`thinkingLevel`、`scopedModels`、`noTools`、`tools`（名称或通配，支持 `+name` / `-name`）、`excludeTools`、`customTools`、`resourceLoader`、`sessionManager`、`settingsManager`、`sessionStartEvent`。
- `AgentSession`：`prompt(text, options?)`（运行结束才 resolve，含自动重试；流式进行中必须指明 steer 或 followUp）、`steer()`、`followUp()`、`abort()`、`waitForIdle()`、`subscribe()`、`isStreaming`、`isIdle`、`sessionId`、`sessionFile`、`messages`、`model`、`thinkingLevel`、`setModel()`、`setThinkingLevel()`、`compact(customInstructions?)`、`setAutoCompactionEnabled()`、`getContextUsage()`（`{ tokens, contextWindow, percent }`）、`getSessionStats()`、`getActiveToolNames()`、`setActiveToolsByName()`、`getAllTools()`、`bindExtensions()`、`reload()`、`dispose()`。
- 事件：`message_update / message_end / tool_execution_start / tool_execution_update / tool_execution_end / turn_start / turn_end / agent_start / agent_end / agent_settled / queue_update / compaction_start / compaction_end / auto_retry_start / auto_retry_end / entry_appended` 等。`agent_end` 之后仍可能有自动重试或排队续跑，**“本轮彻底结束”以 `agent_settled` 为准**。`tool_execution_end` 自带 `durationMs`。
- `SessionManager` 拥有带 `id / parentId` 的会话树，是模型上下文的权威来源：`create(cwd, sessionDir?)`、`open(path, sessionDir?, cwdOverride?)`、`continueRecent(cwd, sessionDir?)`、`inMemory(cwd?)`、`forkFrom(...)`、`findById(cwd, id, sessionDir?)`、`list(...)`；实例方法 `branch()`、`branchWithSummary()`、`createBranchedSession()`。
- `ResourceLoader` 接口接管系统提示、技能、扩展、提示模板、主题和上下文文件；`DefaultResourceLoader` 支持各项 override 与 `extensionFactories`。全控模式有官方样例（`examples/sdk/12-full-control.ts`）。
- 内联扩展通过 `pi.on(event, handler)` 挂钩，事件含 `tool_call`（可返回 `{ block: true, reason, terminate }`，可就地改写 `event.input`）、`tool_result`、`before_agent_start`、`context`、`session_start`、`session_compact`、`agent_settled`、`before_provider_request` 等。
- 工具定义 `ToolDefinition`：`name / label / description / parameters / execute(toolCallId, params, signal?, onUpdate?)`，另有 `exposure: 'direct' | 'model-only' | 'codemode' | 'deferred' | 'hidden'`。SDK 会话默认不加载 `tool_search`、`codemode` 和 MCP，需显式加 `createToolSearchExtension()`、`createCodemodeExtension()`、`createMcpExtension()` 并调用 `session.bindExtensions()`。MCP 扩展可用 `loadConfig` 以编程方式供给服务器清单；其文档声明 MCP 工具调用同样经过 `tool_call / tool_result` 钩子。
- 内置工具工厂：`createReadTool(cwd, { operations? })`、`createWriteTool`、`createEditTool`（同样支持注入 `operations`）；`createBashTool(cwd, { operations?, spawnHook? })`，其中 `spawnHook` 可在拉起子进程前替换 `command / cwd / env`。
- `ModelRuntime.create({ credentials?, authPath?, modelsPath?, allowModelNetwork?, refreshOnCreate? })`，`registerProvider(providerId, config)`、`registerNativeProvider(provider)`、`setRuntimeApiKey(providerId, key)`、`getModels(providerId?)`、`getAvailable(providerId?)`。
- `SettingsManager.inMemory(settings?)` 可完全避免文件读写；`Skill` 为文件型（`name / description / filePath / baseDir / sourceInfo / disableModelInvocation`）。
- 安全文档（`docs/security.md`）明示：pi 没有内建沙箱，不会在每次工具调用前请求批准，扩展与内置工具以启动它的账号权限运行；`AGENTS.md` 等上下文文件默认不论信任与否都会加载，除非关闭。
- 版本风险：pi 在 minor 版本内出现破坏性变更（变更日志有记录），且以单一维护者为主。

### 2.3 尚未实测、由 spike 证伪的项

1. 1.7.0 在本仓库 Node 24 加 Nitro 外置依赖下能否加载并建立内存会话；pnpm 对其传递依赖（含 WASM 原生件）的构建脚本策略。
2. 全控配置下是否仍会读取服务账号的 `~/.pi/agent` 或 `<cwd>/.pi`。
3. 133 个 JSON Schema 参数的工具在 GLM（Anthropic 兼容端点）、LM Studio、DeepSeek 上工具调用往返是否完整。
4. 同进程 8 个并发会话有无进程级状态串扰与事件循环阻塞。
5. 服务重启后会话恢复与压缩摘要落库。
6. 桌面版安装包体积与启动时间的变化。

## 3. 方案对比

| 方案 | 做法 | 结论 |
|---|---|---|
| **A. 上游 pi SDK 进程内内核** | `createAgentSession()` 加一层 AW 适配器，注册为新 harness id | **选定**。唯一既能嵌入 Node 进程、又已自带会话树、压缩、steer、技能、MCP 的候选；MIT；AW 的 TUI 已依赖同一组织的 `@earendil-works/pi-tui` |
| B. omp SDK 做 Bun sidecar | omp 的 `createAgentSession()` 全控模式做成独立进程 | 不选。omp 只能跑 Bun（另有约 8 万行 Rust），桌面版要多带约 100MB 运行时，且仍是跨进程 |
| C. 薄循环层加自建 harness 层 | Vercel AI SDK 等只当循环，其余自写 | 不选。相当于从头开发 harness，与“不从零写”的诉求相悖 |

## 4. 设计目标、非目标与不变量

### 目标

1. 新 harness id `aw-pi` 实现既有 `AgentInterface`，能力如实声明：steer、supervise、HITL、contextStats、compact、工具面原生热更；不声明终端镜像。
2. 平台工具进程内直调，走与 omp 相同的回合作用域路径，获得完整工具面，去掉 MCP 桥、HTTP 回程和每回合别名映射。
3. 会话成为平台可识别的持久对象：空闲卸载或服务重启后可恢复，摘要经现有 `recordSessionMemory` 落回平台记忆。
4. 技能经 pi 的技能加载器进入内核，按渐进披露使用。
5. 运行时可见的回合行为与 omp 对齐：事件形状、steer 送达语义、监督回合、插件工具热更、压缩门控、AgentTeam 审计与监督工具历史。
6. 进程内不弱于现状的安全边界：子进程环境剥离平台密钥，文件工具限定工作区，observe 模式阻断写类原生工具，HITL 超时即拒绝。

### 非目标（本期）

- 不取代 omp 的默认地位，不迁移存量成员的 harness。
- 不改 `AgentInterface` 既有方法的签名与语义，不改既有数据库表结构。
- 不做内核内 subagent（多智能体继续走平台编排，避免绕过预算、HITL 与治理）。
- 不把外部 MCP 服务器原生接入内核（默认继续走 broker；原生接入留作后续受控选项）。
- 不做 worker thread 隔离、ACP 服务端或独立 CLI 打包。
- 不重排 prompt 结构（稳定内容进 system 提示）和结构化监督决策；这两项以开关形式留到后续，先经对照验证。

### 不变量（兼容承诺）

1. 其余 14 个引擎的代码路径行为不变；唯一的可见变化是列表里多一个 id。
2. host tool 的定义、授权、审计与 HITL 路径不变；`aw-pi` 只是新的调用方。
3. 事件契约只增不改：`aw-pi` 产出与 omp 同形的 `AgentEvent` 与 AgentBlock v1，新增字段或块一律可选。
4. 能力不虚报；不实现的面不声明。
5. 失败一律 fail-closed：审批超时、取消、未知结果均按拒绝处理；没有回合作用域的工具调用一律拒绝；内核异常必须以 `error` 事件显式产出。
6. 内核版本锁死（`1.7.0`），升级必须单独评审并重跑契约测试。

## 5. 总体结构

```
HARNESS_REGISTRY['aw-pi'] ──create──► AwPiAgentImpl（extends BaseAgentImpl）
                                      server/services/workshop/agents/aw-pi-agent/
        │  实现 AgentInterface：run / supervise / steer / dispose / getSessionId
        │                    getContextStats / onTurnSettled / respondHitl
        ▼
   PiKernelSession（薄封装，唯一 import pi 的地方）
        ├─ createAgentSession()            @earendil-works/pi-coding-agent@1.7.0
        ├─ AwResourceLoader               系统提示 / 技能 / 内联扩展（无文件发现）
        ├─ 工具集                          AW host tool 包装 + 受控的 pi 内置工具
        ├─ 内联扩展                        tool_call 权限门与审计钩子
        ├─ SessionManager                 持久化于 AW_HOME 下（或内存）
        └─ ModelRuntime + SettingsManager.inMemory
```

目录沿用 `omp-agent/` 的分层方式，按职责拆文件（契约与字段、生命周期、工具、回合与 steer、事件映射、上下文治理、HITL、内核封装），单文件不超过约 500 行。对 pi 的所有 import 收敛在 `kernel/` 子目录，其余文件只依赖本地类型，便于版本升级与测试替身。

### 5.1 注册与元信息

- id `aw-pi`，标签“AW 原生内核（pi）”，`continuityMode: 'persistent'`，`probe: { inprocess: true }`。
- capabilities：`steer / supervise / hitl / contextStats / compact` 为 true，`terminal` 为 false；`toolRefreshOf` 归入 `native`。
- `harness-spawn-policy` 的命令白名单加入 `aw-pi: []`：进程内引擎不接受命令覆盖，与 `mock` 同规则。
- 工具接入方式新增枚举值 `native`（平台工具进程内直连）。这是 `HarnessToolSurface` 的增量扩展，现有取值与“manual 集合等于 dsh、hermes”的契约测试不变。

### 5.2 回合模型

沿用 `BaseAgentImpl.run()` 的分流与回合作用域。`workerTurn` / `peerTurn` 用与 omp 相同的 `workerPrompt` / `peerPrompt` / `contextPrefix` 生成 prompt 文本，调用 `session.prompt(text)`，把 pi 事件映射为 `AgentEvent` 并在 `agent_settled` 时收口。少掉的只有 omp 的“本回合工具别名”附加块。

prompt 结构保持与 omp 同形是刻意的：先证明“只换传输层不换行为”，再谈优化。系统提示只放一段与平台无关的内核说明；场景、名册、会话块仍随每回合文本进入。后续的 `promptLayout: 'system'` 开关才把稳定内容移入 system 提示。

### 5.3 工具

- **AW host tool**：每个 `RpcHostToolDefinition` 包成 pi 工具，`parameters` 直接使用其 JSON Schema，`execute` 调用 `dispatchTurnHostTool(name, args, scope, activeRootTaskId)`。执行前校验当前回合作用域与登记时的作用域一致，不一致即返回错误结果。不再使用每回合别名：进程内可以精确知道调用属于哪个回合。
- **热更**：订阅 `onPluginToolsChange`，在回合间隙重建工具集合并 `setActiveToolsByName`。每回合开始前也重新取一次 `hostToolsForAgent`，与 omp 的“每回合登记”对齐。
- **内置工具**：默认只开只读四件（`read / grep / find / ls`）。`bash / write / edit` 由每 agent 配置 `nativeTools` 显式加入；频道处于 observe 模式时写类与执行类一律阻断，与平台现有 `OBSERVE_BLOCKED_TOOL_NAMES` 的口径一致。
- **延迟加载**：133 个工具的完整 schema 会占用上下文。本期保持与 omp 相同的全量直出；`exposure: 'deferred'` 加 `createToolSearchExtension()` 留到后续以开关验证。

### 5.4 技能

`AwResourceLoader.getSkills()` 从两个来源产出 pi `Skill`：该成员 Prefab 绑定且处于启用状态的受管技能修订，以及随包的 `skills/` 目录（现有 9 个，已符合 agentskills 形态）。pi 在系统提示里只列名称与描述，模型用 `read` 工具按需读取正文，即规范要求的三级渐进披露。`activate_skill` 工具保持可用，与现状一致。

受管修订本来就在磁盘上：`<configRoot>/skills/<name>/<contentHash>/` 含 `SKILL.md` 与 `manifest.json`（[`skills/store.ts`](../../../server/services/workshop/skills/store.ts) 的 `listManagedRevisions` / `findManagedRevision`）。映射是直接的：`filePath` 指向该目录的 `SKILL.md`，`baseDir` 指向该目录。不自动纳入服务账号的个人技能目录，也不提供绕过 Prefab 能力收窄的追加入口。

### 5.5 MCP

外部 MCP 工具继续由 broker 审核后变成 host tool，经 5.3 的路径进入内核；不改变任何授权规则。pi 自带的 MCP 扩展不上线。

### 5.6 会话

- 每个 AW session runtime（会话 × 克隆成员）对应一个内核会话。会话文件放在 AW_HOME 下按 agent 实例分目录的位置，路径经 `shared/config/home.mjs` 的运行模式解析，兼容隔离实例。
- pi 的 `agentDir` 指向同一受管目录，设置用 `SettingsManager.inMemory()`，资源用自定义 `ResourceLoader`。目标是内核不读、不写服务账号的 `~/.pi/agent`，也不从工作目录发现扩展。这一点列入 spike 的证伪项。
- 空闲卸载会 `dispose()` 内核会话，运行时之后重建时按指针文件恢复最近会话；配置热重载同理，连续性得以保留。更换 harness 的行为与现状一致：引擎侧连续性重置。
- 新建成员或克隆产生新的 agent 实例，自然得到新会话。会话归档或删除时，内核会话目录随 `purgeArchivedSessionData` 一并清理。
- fork 不在本期暴露到界面，只保留内核能力。

### 5.7 上下文治理

`getContextStats()` 由 `session.getContextUsage()` 换算。回合前与回合落定后的压缩门控沿用 omp 的阈值来源（`ompSettings()` 的 `compact_*` 四项，语义相同，不新增设置键），超过阈值调用 `session.compact(提示)`，摘要经 `workspace.recordSessionMemory` 落库。pi 自身的自动压缩与溢出恢复保持开启，作为第二道防线，与 omp 现在的 `set_auto_compaction: true` 对应。

### 5.8 steer

`steer(text)` 仅在内核正在流式输出文本时调用 `session.steer(text)` 并返回 `'steer'`；其余情况返回 `'deferred'`，消息按现有机制留在信箱。pi 的 steering 在当前助手回合及其工具调用结束后进入，与 omp 的送达时机一致，不再需要“等待最多 20 秒”的补丁。

### 5.9 HITL 与权限

- 内联扩展的 `tool_call` 钩子是唯一的原生工具权限门，按序判定：无有效回合作用域 → 阻断；observe 模式下的写类与执行类原生工具 → 阻断；超出工作区根的文件访问 → 阻断（可按 agent 放开）；`nativeApproval` 要求人工审批的 → 登记_HITL 并等待。AW host tool 不在此门重复判定，其治理仍在 `dispatchHostTool` 内。
- 新增 HITL kind `awpi-permission`，登记进 kinds 列表、kind 到 harness 的映射、应答白名单和 `DECLARATIONS` 证据表。超时取 `harnessSettings().hitl_timeout_ms`，超时、取消与运行时停止一律拒绝。
- `respondHitl(kind, id, outcome)`：`confirmed` 放行，否则以 `comment` 作为拒绝原因回传模型。
- omp 的“向人提问”对话框（`omp-dialog`）在本期不提供等价物。

### 5.10 模型目录

- `harnessModelCatalog('aw-pi')` 由进程级惰性 `ModelRuntime` 产出，5 分钟缓存，形状沿用 `HarnessCatalog`。内置 provider 目录来自 pi；自定义网关（OpenAI 兼容或 Anthropic 兼容）登记在受管目录下的 `models.json`，与 pi 的文件格式一致。
- 每 agent 的 `apiKey` 经 `setRuntimeApiKey` 运行期注入，不落盘。
- provider / model / effort 三项全部支持；effort 的原生键沿用 `thinkingLevel`，因此 `applyPrefabProfile`、`applySessionRuntimeOverrides` 的别名清理逻辑无需改动，只需把 `aw-pi` 加进支持集合。

### 5.11 监督回合

覆盖 `BaseAgentImpl.supervise()`，结构与 omp 一致：专用监督会话、`activeSupervisionToolLease`（`dispatch_task` 只在活动根任务内放行）、看门狗只观察、硬超时与外部取消的决策映射复用现有纯函数。监督回合的工具调用照常写入根任务历史与 AgentTeam 审计。

### 5.12 事件映射

| pi 事件 | AgentEvent |
|---|---|
| `message_update`（text_delta / text_end 差额） | `delta`，50 毫秒合并 |
| `message_end`（助手文本） | `status`，带 `ROLE_AGENT` 消息 |
| `tool_execution_start` | `status`：`🔧 名称(参数预览)` 文本 + AgentBlock v1 start（`harness: 'aw-pi'`）+ 审计与监督历史 |
| `tool_execution_end` | `status`：结束文本 + AgentBlock v1 end |
| `agent_settled`，末条助手消息 `stopReason === 'error'` | `error`，code `AWPI_LLM_<状态码>` 或 `AWPI_LLM_ERROR`，message 取供应商原文 |
| `agent_settled`，正常 | `artifact`（名 `output`）后接 `done` |
| `agent_settled`，`aborted` | `done` |
| `compaction_end` | 不出事件，走摘要落库 |

回合内无任何事件达到 `promptTimeoutMs`（缺省沿用 `harness_stall_timeout_ms`）时中止并重建内核会话，发出 `error TURN_STALLED`。所有异常都在适配器内转成 `error` 事件，不让生成器抛出。

### 5.13 配置面

`AwPiAgentConfig` 是新增类型，键全部可选、只被 `aw-pi` 读取：`provider / model / effort / thinkingLevel`、`apiKey`、`nativeTools`、`nativeApproval`、`promptTimeoutMs`，以及基类已有的 `cwd / systemPromptPrefix / scenarioPrompt / supervise*`。现有引擎不读取这些键。自定义网关不设配置键，统一登记在受管目录的 `models.json`。实现期评审裁掉两个纸面键：`allowPathsOutsideWorkspace`（v1 只读且限工作区，恒 fail-closed，不提供放开开关）与 `agentDir`（内核目录恒由 `kernel/paths` 解析为受管目录，成员配置不可重定向；见 §11 偏离 10）。

### 5.14 安全

- 子进程：内置 `bash` 工具经 `spawnHook` 把环境替换为 `scrubPlatformSecrets(process.env)` 的结果，并强制工作目录。这是 omp 与 claude 今天享有的同一条边界。
- 文件：只读与写入类工具注入 `operations` 包装，把路径解析限制在工作区根内。
- 发现面：不使用 `DefaultResourceLoader`，不从工作目录加载扩展、设置、MCP 配置或上下文文件。
- 依赖：精确锁版，新增依赖只此一项；传递依赖里带安装脚本的包逐一核对后再放行。
- 许可：MIT，与仓库 Apache-2.0 兼容。

### 5.15 隔离与演进

内核边界只传递可结构化克隆的消息，未来可整体挪进 worker thread 而不改适配器。后续候选：AgentBlock v2（callId、全量参数、结果摘要、耗时）、`promptLayout: 'system'`、结构化监督决策、受控的原生 MCP、向人提问对话框、ACP 服务端。

## 6. 兼容性影响面

全部为增量修改，逐文件的行号与改法见实施计划。

| 文件 | 变更性质 |
|---|---|
| `agents/aw-pi-agent/**`（新） | 新增适配器与内核封装 |
| `agents/registry.ts` | 新增一个条目；`toolRefreshOf` 与 `TOOL_SURFACE` 各加一行；`HarnessToolSurface` 加 `native` |
| `agents/harness-spawn-policy.ts` | 白名单加 `aw-pi: []` |
| `agents/harness-models.ts` | 目录 switch 加一个分支 |
| `agent-prefabs/profile.ts` | 支持集合加 `aw-pi` |
| `agents/hitl-capabilities.ts`、`hitl-registry.ts`、`hitl-decision/payload.ts`、`api/workshop/hitl/respond.post.ts` | 新增 kind `awpi-permission` |
| `runtime/manager/admin-agents.ts` | 永久删除会话时，在数据库清理提交后清理内核会话目录（与节点绑定清理同一位置、同一容错口径） |
| `shared/workshop-protocol.ts`、`app/composables/workshop/useHitlAnswer.ts` | HITL kind 联合类型与前端列表加 `awpi-permission` |
| `i18n/locales/{zh-CN,en}.ts`、`DashboardHarnessPanel.vue` | 新引擎标签与新 HITL kind 文案 |
| `EditMemberModal.vue`、`useAgentTemplateForm.ts` | effort 别名三元表达式加 `aw-pi → thinkingLevel` |
| `scripts/e2e-multi-harness.ts`、`scripts/harness-matrix-e2e.mjs` | 引擎矩阵加一项 |
| `package.json`、`nuxt.config.ts` | 锁版依赖；Nitro 外置列表加一项 |
| 文档（多 harness 指南中英 twin、README 计数） | 新增一行，计数更新 |

不改动：`agent-interface.ts`、`base-agent.ts`、`host-tool-bridge/**` 的既有导出、`AgentEvent` 与 AgentBlock v1 的既有字段、omp 适配器、数据库 schema、种子默认引擎。

## 7. 分期

- **阶段 0 · spike（一次性，可丢弃）**：证伪 2.3 的六项，产出“继续或回退”的结论。
- **阶段 1 · 内核最小可用（对齐 omp）**：5.1 至 5.14 的全部内容，按测试驱动拆任务，过全部门禁。
- **阶段 2 · 原生深度**：延迟加载工具、技能来源扩展、受控原生 MCP、向人提问、AgentBlock v2、`promptLayout: 'system'`、结构化监督决策，逐项以开关加对照验证。
- **阶段 3 · 加固与定位**：worker thread 隔离评估、独立打包评估、与 omp 的对照基线，然后才讨论是否调整默认引擎。

阶段 0 与阶段 1 在实施计划里拆到可执行步骤；阶段 2、3 只列范围，待阶段 1 验收后另行计划。

## 8. 验收与门禁

- 单元测试：事件映射、工具包装与作用域守卫、权限门 fail-closed、steer 语义、上下文统计、目录与支持矩阵、新增错误码的分类；用一个进程内的假 OpenAI 兼容服务驱动真实内核循环。
- 契约测试全绿：`harness-construction-contract`、`harness-capability-contract`、`session-runtime-harness`、`member-harness-change`、`harness-failure-breaker`、`agent-blocks`。
- 全仓门禁：`typecheck`、`lint`、`test:unit`、`docs:check`、`build`、boot smoke。
- 引擎 e2e 双场景（工具闭环、HITL）接真实模型；凭据缺失时按既有规则跳过并如实记录。
- 对照：同一 bench 场景下 omp 与 `aw-pi` 并跑；omp 的既有 e2e 在改动前后结果不变。
- 实机：`aw-pi` 成员完成落地页类任务；模拟产线上一次经 HITL 的治理写；空闲卸载与服务重启后的会话恢复。

## 9. 风险与对策

| 风险 | 对策 |
|---|---|
| pi 在 minor 版本内破坏兼容 | 锁死 1.7.0；pi 的 import 收敛在 `kernel/`；契约测试覆盖用到的面 |
| 进程内与服务器共命运 | 异常全部转事件；回合停滞时重建内核会话；边界保持可克隆，为 worker thread 留路 |
| 单一维护者项目 | MIT，可在必要时 vendor；内核面保持窄，只用 SDK 文档列出的接口 |
| 行为与 omp 出现差异 | prompt 同形起步；事件形状照搬映射；对照 bench 与 omp 回归作为门禁 |
| 进程内继承服务进程权限与环境 | 环境净化、工作区约束、关闭文件发现、observe 阻断，四项都有单测 |
| 133 个工具占满上下文 | 本期接受；后续以延迟加载开关解决 |
| 安装包体积与启动时间 | spike 量化；必要时仅在启用该引擎的安装中带入 |

## 10. 留给实施者与待确认的决定

**我的提议（用户可否决）**

1. harness id 定为 `aw-pi`。id 会落库，事后改名代价高。
2. 定位是“与 omp 并列的第 15 个引擎”，按频道和成员灰度；不设为默认。
3. 内置工具默认只读四件，`bash / write / edit` 需按 agent 显式开启；`nativeApproval` 缺省不要求人工审批（与 omp 现状一致），生产频道建议设为 `writes`。
4. 会话默认持久化到磁盘。

**留给实施者**

- 会话目录与受管 `models.json` 的具体路径，须通过运行模式解析并在隔离实例下验证。
- 假模型服务的夹具写法，参照仓库里现有的假 CLI 与 HTTP 夹具惯例（如 `tests/omp-host-tool-audit.test.ts` 的替身注入方式）。

## 11. 实施记录（2026-12-01）

阶段 1 已按计划落地为 `feat/aw-pi-harness`（15 个提交，未合并）。以下偏离在实施中决定，均以“能力如实、最小权限”为准：

1. **`hitl` 声明为 false，不新增 HITL kind。** v1 不开放写/执行类原生工具，因此不存在原生审批请求；虚报 `hitl:true` 会与实现不符。`permission.ts` 保留 `respondHitl` 的显式报错；阶段 2 开放写类时再接审批与 kind。
2. **原生写/执行工具一律阻断，任何配置都打不开。** v1 只提供 `read / grep / find / ls` 四个只读工具（且限定在工作区根内）；`bash` 的 `spawnHook` 环境净化已实现并有单测，留待阶段 2。
3. **技能来源 = 空集合。** 与 omp 现状对齐（平台工具 `activate_skill` 仍可用）。受管技能映射到 pi 原生 skills 留待阶段 2；不做“随包 9 个技能自动注入”，避免改变成员行为。
4. **监督回合共用同一内核会话**（与 omp 一致），不自建独立会话；工具事件写入活动根任务历史。
5. **会话档位仍为 `full`**（与 omp 同形起步）。是否改为 `brief` 需要在对照实验里单独验证。
6. **构建期外置（保留）**：pi 的说明符在 `kernel/load.ts` 里运行时求值（环境变量旁路 + 拼接兜底），Rollup 看不到它，`.output` 里不含 pi 及其 AWS/quickjs 传递依赖。
   冷构建内存：本机默认 4GB 堆下 Nuxt/Nitro 冷构建会 OOM；**`main` 对照同样 OOM**（2026-12-01 实测），因此不是本特性引入。冷构建请用 `NODE_OPTIONS=--max-old-space-size=8192 pnpm build`；热构建默认堆可过。
7. **模型目录**来自受管 `<configRoot>/harness/aw-pi/models.json`；`aw-pi` 已加入 `PROVIDER_HARNESSES` 与 `EFFORT_SETTINGS`（别名 `thinkingLevel`），前端 effort 别名同步。
8. **验收证据**：`tests/aw-pi-*.test.ts` 共 9 个文件（含真实内核 `AW_PI_LIVE=1` 用例）；实机 `scripts/_audit/aw-pi-live-acceptance.mjs` 在隔离 home + 生产构建 + `ustc/deepseek-flash` 下 10/10 通过（群聊 @ → 模型调用 `list_team_agents` → 正确列出成员）。
9. **打包分发验收（2026-12-01）**：一体化成立，零打包代码改动。`npm pack` → `npm install -g --omit=dev --prefix <scratch>` 后依赖树整体嵌套在 `node_modules/agentworkshop/node_modules/`（pi 全树在 `@earendil-works/` 下，零符号链接，载荷 1.6GB）；从该安装跑实机 10/10。桌面 `desktop/build.mjs --stage-only` 的 `checkBackend`（逐依赖强制校验）通过，staged 载荷启动后实机 10/10。加载器新增 vendored 回退（`<configRoot>/harness/aw-pi/vendor/node_modules`，支持 exports 字符串/数组/映射三种形态；真包经 junction 实测可加载），`tests/aw-pi-packaging.test.ts` 固化契约（含 `.output` 不含 pi 的回归守卫）。坑：在安装目录内跑验收会留下 `data/` 目录，会让桌面 staging 拒绝（真实构建用全新安装，不受影响）。
10. **发布前评审轮（2026-12-01）的收口项**：
   - `config.agentDir` 与纸面键 `allowPathsOutsideWorkspace` 从配置面移除：内核目录恒为受管目录（`kernel/paths` 解析），成员配置不可把内核重定向到受管布局之外（§5.6 隔离的落实）。
   - `isPathInside` 的相对目标改按首个允许根解析（与内核以 `cwd=input.cwd` 解析原生工具一致；原先落进程 cwd，`config.cwd ≠ 进程 cwd` 时基准会错）。
   - 事件命名：暂停看门狗发 `AWPI_TURN_STALLED`（§5.12 写作 `TURN_STALLED`；失败分类按正则归类 harness 失败，行为不受影响，命名保留 AWPI_ 前缀与 §5.10 错误码族一致）。
   - `registry.ts` 对 omp `homepage` 的修正（acidsugarx → can1357）是数据勘误（维护者仓库已迁移），不属于新引擎面变化，特此记录。
   - 阶段 7 对照实验（同 bench 场景 omp vs aw-pi 并跑）与 `scripts/e2e-multi-harness.ts` 的 aw-pi 条目：进程内引擎按 `mock`/`claude` 先例走专属实机验收脚本（`scripts/_audit/aw-pi-live-acceptance.mjs` 10/10 + DHS-1 全链验收），不强行塞进无头 CLI 矩阵；对照实验保留在阶段 2。
   - 已知性能小账：`authorizeToolCall` 每次原生工具调用重建 host 工具面（DB 查询）；因插件热更要保持每调用新鲜视图，v1 保留该行为，阶段 2 可做回合内缓存。
- 阶段 2 备忘：各文件的进一步拆分与命名。
