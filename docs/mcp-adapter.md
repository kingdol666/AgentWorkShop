# AgentWorkShop 内置 MCP 适配插件（`mcp-adapter`）使用手册

> 插件入口：`server/plugins-builtin/mcp-adapter/index.mjs`（随包分发的 `builtin` 作用域插件）
> 共享工具目录：`mcp/catalog/`（当前共 **297 个工具**；与 stdio `aw mcp` 完全一致）
> 配套外部 skills 独立仓库导出：`node scripts/export-mcp-skills.mjs --dest <目录> --commit`
> 完整设计文档：`docs/mcp-adapter-design.md`

## 一、它是什么，解决什么问题

`mcp-adapter` 是一个内置 MCP 适配插件：它随平台插件宿主装载，在宿主进程内**自己启动、停止、重启并回收一个标准的 MCP Streamable HTTP 服务**（默认 `http://127.0.0.1:3920/mcp`），把 AgentWorkShop 的业务能力封装成标准 MCP 工具暴露给**外部 Agent harness**（Claude Code、Codex、Qoder、Cursor、opencode、Gemini CLI 或任意 MCP 客户端）。

与仓库原有 MCP 入口的关系：

| 面 | 位置 | 协议/生命周期 | 工具与鉴权 |
| --- | --- | --- | --- |
| **内置插件 MCP（本手册）** | `server/plugins-builtin/mcp-adapter/` | Streamable HTTP（GET/POST/DELETE，`Mcp-Session-Id` 会话）；插件启停/热重载自回收 | 297 个共享目录工具；插件接入令牌 `access_token` 或平台用户 token Bearer |
| **stdio 工业 MCP** | `mcp/aw-mcp-server.mjs`（`aw mcp`） | 客户端拉起的本地 stdio 子进程（换行 JSON-RPC）；支持端口自动发现与断线重发现 | **同一共享目录 297 个工具**；`AW_TOKEN` / `AW_EMAIL`+`AW_PASSWORD` / `aw_login` |
| Workshop 协作 MCP | `POST /api/mcp/workshop` | Nitro 内 Streamable HTTP | Agent 成员 token；16 个 `workshop.*` 协作工具，明确拒绝管理/设备面 |
| 平台消费外部 MCP | `/api/system/mcp-servers` | AWS 作为 MCP **客户端**去连外部 MCP 服务 | 方向相反，不对外暴露 AWS |

**核心安全设计**：所有业务工具不直接读写数据库或绕过治理，而是携带**当前 MCP 会话的平台用户 token** 调平台既有 REST API。因此平台既有的用户角色校验、产线行级 grant（`requireLineMode`）、四层写入限界（参数基准 ∩ 产品限界 ∩ 配方窗 ∩ 节点量程）、写锁与 60s 频控、HITL 审批、人机分离（`assertNotAgentToken` / `SELF_APPROVAL_FORBIDDEN`）与审计台账**全部原生生效**。

```text
外部 Agent Harness (Claude Code / Codex / Qoder / Cursor ...)
  ├─ 加载 skills（AWS skills/ 或独立 aw-mcp-skills 仓库）
  └─ MCP Streamable HTTP: http://127.0.0.1:3920/mcp  (Authorization: Bearer ...)
        └─ 插件 mcp-adapter（node:http + MCP SDK StreamableHTTPServerTransport）
              ├─ 传输鉴权：接入令牌 or 平台用户 token 预检(/api/users/me)
              ├─ 会话绑定 Bearer 指纹(sha256 前 24 位) + 每会话独立用户 token
              ├─ 总闸门禁：mcp.enabled 关闭时仅 aw_status 放行(≤3s 热传导)
              └─ mcp/catalog/ 工具 → 以会话用户 token 调 127.0.0.1 自环 REST → 平台原生治理
```

## 二、快速开始（3 步接通）

### 第 1 步：确认插件已启用并启动监听

插件位于 `server/plugins-builtin/`，默认启用、默认 `auto_start=true` 自动启动监听。

- **Web 方式**：打开「插件管理」页，找到 **MCP 适配服务控制台** 面板（或左侧插件入口进插件页）。面板显示绿色「MCP 服务运行中」与实际端点 URL。
- **API 方式**（admin 用户 token 或浏览器 cookie 会话）：
  `GET /api/plugins/mcp-adapter/status` → 返回 `{ running: true, url: "http://127.0.0.1:...", mcpEnabled: ..., accessToken: ..., exposedTools: ... }`。
- 若插件未启用：Web 插件管理里启用，或 `aw plugin enable mcp-adapter`。

### 第 2 步：开启平台 MCP 集成总闸（`mcp.enabled`）

平台安全基线里 `mcp.enabled` 默认 `false`。**监听开着但总闸未开时，除 `aw_status` 外所有工具都会被拒**（`aw_status` 会返回 `mcpEnabled: false` 和开启指引，方便外部 Agent 自诊断）。

任选一种开启：
- **插件面板**：点击 **「一键开启 MCP 集成总闸」**（调管理接口热写 `mcp.enabled=true`，≤3 秒生效）。
- **系统设置页**：「系统设置 → MCP 集成 → 启动 MCP 集成」打开。
- **管理 API**：admin Bearer 调 `PATCH /api/system/settings`，body `{ "override": { "mcp.enabled": true } }`。
- **环境变量**：启动宿主进程时设 `AW_MCP_ENABLED=true`（优先级最高，适合无人值守/CI）。

### 第 3 步：把 MCP 与 skills 接入外部客户端

在插件面板复制现成的配置（或直接按下面片段替换 URL 与 token），安装 skills（见第七节），重开外部 Agent 会话后先让它调用 `aw_status` 自检。

## 三、鉴权模型（会话隔离与防劫持）

### 3.1 客户端传入哪种 Bearer

插件 MCP 监听地址接收 `Authorization: Bearer <X>`，按以下规则处理：

1. **`<X>` 等于插件接入令牌 `access_token`**（面板可复制；设置 `access_token` 为空时插件自动生成 48 位十六进制强随机令牌并持久化到插件私有 KV）：
   - 传输握手直接通过。
   - 平台身份解析：优先使用本会话调用 `aw_login(email, password)` 获得的用户 token；未调 `aw_login` 时若配置了 `service_email` + `service_password` 则懒登录该服务账号（401 自动重登一次）；两者都没有则业务工具返回 401 指引（提示 `aw_login` 或配服务账号或改用用户 token 直连）。
2. **`<X>` 不等于接入令牌（非空 Bearer）**：视为**平台用户 token 透传模式**。
   - 插件在创建新 MCP 会话（`initialize`）前会先用该 token 调本机 `GET /api/users/me` 预检（60 秒正结果缓存）：
     - 无效 token → **握手直接返回 HTTP 401 `MCP_TOKEN_INVALID`**，不会创建会话或占会话配额；
     - 平台自环暂不可达 → 返回 503 `PLATFORM_UNREACHABLE`；
     - 有效 → 会话绑定该用户 token，并预置 `session.user`，`aw_status` 的 `authed` 与 `user` 立即准确。
   - 之后每次业务 REST 调用都携带此 token；若 token 中途被撤销/过期，平台 REST 返回 401 原样透传给调用方（不会悄悄回落到服务账号，防越权！）。
3. **无 `Authorization` 头**：默认返回 HTTP 401 `MCP_AUTH_REQUIRED`（带 `WWW-Authenticate: Bearer`）。仅当显式开启 `allow_anonymous=true` 时才允许无头握手（业务工具仍受总闸与平台鉴权约束）。

### 3.2 会话安全规则

- 会话通过 `Mcp-Session-Id` 复用；**每个会话绑定初始化时 Bearer 的 SHA-256 指纹前 24 位**。同一 `Mcp-Session-Id` 换另一个 Bearer 发 POST/GET(SSE)/DELETE 一律 **HTTP 403 `SESSION_PRINCIPAL_MISMATCH`**。
- 新会话只接受 `POST` 且 JSON-RPC `method === "initialize"`；无会话直接调 `tools/call` 返回 400。
- 会话容量与 TTL：默认 `max_sessions=64`、空闲 `session_ttl_min=30` 分钟惰性回收；会话数满时新 initialize 返回 429 `TOO_MANY_SESSIONS`（不影响已建立会话）。
- 会话隔离：每个会话有独立的 `token`/`user` 状态对象，会话 A 调 `aw_login` 不会改动会话 B 的身份。
- 未知/过期会话 ID 返回 HTTP 404 `MCP_SESSION_NOT_FOUND`（标准 MCP 客户端会自动重新 initialize 恢复）。

## 四、声明式设置项（设置页 → 运行配置，保存即热生效）

下表直接从插件 `settings` 声明生成（键名前缀为 `plugins.mcp-adapter.`）：

| 分区 | 设置键 | 类型 | 默认值 | 说明 |
| --- | --- | --- | --- | --- |
| MCP 运行控制 | `plugins.mcp-adapter.auto_start` | boolean | `true` | 业务工具仍受平台总闸「系统设置 → MCP 集成 → 启动 MCP 集成」(mcp.enabled)约束 |
| MCP 运行控制 | `plugins.mcp-adapter.host` | string | `'127.0.0.1'` | 默认仅本机环回 127.0.0.1;非环回需开启 allow_remote_bind |
| MCP 运行控制 | `plugins.mcp-adapter.port` | number | `3920` | 默认 3920(0 = 系统分配空闲端口);MCP Streamable HTTP 端点 |
| MCP 运行控制 | `plugins.mcp-adapter.path` | string | `'/mcp'` | 默认 /mcp(如 http://127.0.0.1:3920/mcp) |
| MCP 运行控制 | `plugins.mcp-adapter.port_fallback` | boolean | `true` | 默认端口被占时向后顺延最多 10 个端口(绝不杀占用进程) |
| MCP 运行控制 | `plugins.mcp-adapter.allow_remote_bind` | boolean | `false` | 安全红线:开启后外部机器才能直连;必须配合非空 access_token |
| MCP 运行控制 | `plugins.mcp-adapter.tool_groups` | string | `'all'` | all=全部;'core'=精简核心组;或逗号分隔分组 id(如 core,lines,nodes,sim) |
| MCP 运行控制 | `plugins.mcp-adapter.self_origin` | string | `''` | 留空自动按当前进程 uptime 探测自身监听端口,多实例下不会串台 |
| MCP 鉴权与限额 | `plugins.mcp-adapter.access_token` | string | `''` | 留空自动生成强随机令牌并持久化;客户端配 Bearer 它即可连接(再在会话内 aw_login 或用服务账号) |
| MCP 鉴权与限额 | `plugins.mcp-adapter.service_email` | string | `''` | 接入令牌模式下未调用 aw_login 时,自动用该服务账号登录平台执行工具 |
| MCP 鉴权与限额 | `plugins.mcp-adapter.service_password` | string | `''` | 仅服务端使用,不在状态接口或日志中回显 |
| MCP 鉴权与限额 | `plugins.mcp-adapter.max_sessions` | number | `64` | 超出后新 initialize 返回 429 |
| MCP 鉴权与限额 | `plugins.mcp-adapter.session_ttl_min` | number | `30` | 0 = 不自动回收;会话绑定 Bearer 主体指纹防劫持 |
| MCP 鉴权与限额 | `plugins.mcp-adapter.allow_anonymous` | boolean | `false` | 默认 false 必须带 Authorization Bearer;即使开启,业务工具仍需平台用户鉴权 |
| 模拟器与插件开发联动 | `plugins.mcp-adapter.sim_default_base` | string | `'http://127.0.0.1:4010'` | 模拟器只读工具未指定 port/simBase 时的默认目标(共享 4010 默认只读) |
| 模拟器与插件开发联动 | `plugins.mcp-adapter.sim_source_dir` | string | `''` | plc-node-simulator 目录路径覆盖;留空自动定位仓库内目录(用于拉起托管影子) |
| 模拟器与插件开发联动 | `plugins.mcp-adapter.allow_shared_sim_write` | boolean | `false` | 默认 false 只允许写托管影子模拟器;开启后仍需工具 confirm:true |
| 模拟器与插件开发联动 | `plugins.mcp-adapter.enable_plugin_file_write` | boolean | `false` | 供 aw_plugin_scaffold / aw_plugin_write_file 使用;仍需 admin 用户 token + confirm:true + 语法预检 |

**设置变更的热响应规则**：
- 监听签名（`host`/`port`/`path`）或 `auto_start` 变化 → 去抖约 400ms 后在串行队列中自动 reconcile（停止旧监听并按新设置启动/重启）；`auto_start` 改为 false 时自动停止监听但**不重启宿主**。
- 其它设置（`tool_groups`、`max_sessions`、`access_token`、`sim_default_base` 等）→ 下一次工具调用或新会话即生效。
- **端口占用保护**：插件绝不杀占用端口的进程。默认 `port_fallback=true` 时在 3920 被占时顺延重试最多 10 个端口（实际端口以 `/status` 和面板为准）。插件自身热重载时旧监听先 `close` + `closeAllConnections` 释放，并对原端口做最多约 3.5s 短重试防释放瞬间撞车。

## 五、外部客户端配置与工具子集控制

插件管理接口 `GET /api/plugins/mcp-adapter/client-config`（admin）或面板「客户端配置」Tab 直接生成当前实例可用的配置文本：

### 5.1 通用 MCP JSON（Claude Code / Qoder / Cursor）

```json
{
  "mcpServers": {
    "aw": {
      "type": "http",
      "url": "http://127.0.0.1:3920/mcp",
      "headers": { "Authorization": "Bearer <插件接入令牌 或 ut-平台用户token>" }
    }
  }
}
```

Claude Code CLI 命令：

```bash
claude mcp add --transport http aw "http://127.0.0.1:3920/mcp" --header "Authorization: Bearer <token>"
```

### 5.2 Codex（`~/.codex/config.toml`）

```toml
[mcp_servers.aw]
url = "http://127.0.0.1:3920/mcp"
bearer_token_env_var = "AW_MCP_TOKEN"
```

然后在环境中设置 `AW_MCP_TOKEN=<token>`（也支持内联 `http_headers = { Authorization = "Bearer ..." }` 的客户端配置形式）。

### 5.3 stdio 直连

`node <包根>/mcp/aw-mcp-server.mjs`（或 `aw mcp`）。环境变量可选 `AW_BASE_URL`、`AW_PORT`、`AW_HOME`、`AW_TOKEN`、`AW_EMAIL`+`AW_PASSWORD`、`AW_MCP_ENABLED`（不设时会读平台 `mcp.enabled` 设置与 runtime-settings 文件）、`AW_MCP_PLUGIN_WRITE`、`AW_MCP_ALLOW_SHARED_SIM_WRITE`。
stdio 与 HTTP 插件**工具目录完全相同**（单测断言两边工具名集合严格相等），区别只是 stdio 多了端口自动发现与断线重发现、身份取环境变量/会话登录。

### 5.4 大模型上下文友好：精简工具子集（两种方式）

本插件全量 297 个工具的 `tools/list` 序列化体积较大（约 180+ KB JSON）。Claude Code 等支持按需加载 MCP 工具 schema 的客户端可直接用默认 `'all'`；**如果你的外部模型上下文较小或希望工具选择更聚焦**，有两种官方支持方式：

1. **按会话 URL `?groups=` 参数（推荐，只影响当前连接会话）**：
   - `http://127.0.0.1:3920/mcp?groups=core,lines,nodes,sim,onboarding`：该会话只暴露这 5 个分组（约 70+ 个核心工具，覆盖模拟器孪生+产线节点接入）；
   - 支持 `?groups=core`（插件内置精简分组预设）、`?groups=all`（即使全局 `tool_groups` 收窄，也强制本会话暴露全量）；
   - 同一插件可同时服务多个不同 `?groups=` 的会话，互不干扰；被过滤掉的工具在该会话里直调会返回明确提示而不执行。`aw_status` 返回的 `exposedTools` 与 `groupsFilter` 反映本会话实际生效面。
2. **全局插件设置 `tool_groups`**：设为 `'core'` 或逗号分隔分组 id（如 `lines,nodes,sim,recipes`），对所有未指定 `?groups=` 的会话生效。
3. **客户端原生工具白名单**：也可直接使用 harness 自己的 per-server 工具过滤配置（例如 Claude Code `.mcp.json` 的 `enabledTools` 或 Codex `config.toml` 的 `enabled_tools`，具体字段以客户端版本文档为准）。

## 六、模拟器托管与受控插件开发的安全模型

### 6.1 托管影子模拟器（`aw_sim_*`，16 个工具）

外部 Agent 无需直连模拟器端口或执行本地 shell，模拟器的 REST 与影子进程托管全部封装在 MCP 工具中：
- **端口窗口数学约束**：内置 MQTT broker 端口为 `18830 + (simPort - 4010) × 1000`，预设内 OPC UA 最小基准端口为 5840。要求 broker ≤65535、OPC UA 偏移后 ≥1024，且排除共享模拟器 `4010`，得合法整数窗口 **`4006..4056`（不含 4010）**。指定窗口外端口（如 4060 → broker 68830 溢出）工具直接拒绝。
- **端口自动分配**：`aw_sim_start({})` 或 `aw_sim_twin_build` 不给 `port` 时自动在 `4011..4056` 再 `4006..4009` 中选 API 与 broker 均空闲的端口；任一端口被非本插件进程占用直接报错，绝不杀占用进程。
- **影子目录与源码隔离**：每个影子在插件数据目录 `sim-shadows/sim-<port>` 下使用私有 `data/`、独立拷贝源码并做协议监听端口偏移与 `127.0.0.1` 环回绑定变换、绝对路径 junction 指向真实依赖；不 `watch` 常驻（用 `node --import <tsx loader>` 直跑避免 watch 重启清空内存预设）。
- **归属自证（nonce + pid 双校验）**：启动时注入随机 `AW_SIM_ATTEST_NONCE`，轮询 `/api/attestation` 直到返回的 `nonce` 与本次注入一致且 `pid` 等于本次子进程 pid，且 `/api/nodes` 返回正常 JSON 才写入注册表。
  - `aw_sim_stop` 只停注册表内实例，且**停止前实时复核 `/api/attestation` 的 nonce 与 pid 双匹配**；非托管（返回 `not-managed`）或不符（`nonce-or-pid-mismatch`）一律拒绝停止，绝不调用 taskkill/kill。
  - **插件热重载不杀影子模拟器**：插件 dispose 只关 MCP HTTP 监听与自身定时器，不清理运行中的影子进程；重新装载后从磁盘注册表读取并按 nonce/pid 重新认领（列表状态区分 `running` / `stopped` / `conflict`）。
- **写保护**：模拟器写工具一律要求 `confirm: true`。非托管模拟器（如共享 4010 或外部模拟器 URL）默认只读，写操作还需满足显式非 4010 `simBase` 或开启 `allow_shared_sim_write`；整包替换型预设（`film-line`/`cast-film-physics`/`biax-line`）在非托管实例**一律拒绝**。
- **孪生纯预检零副作用**：`aw_sim_twin_build` 严格按「读平台节点/蓝图 → 纯函数校验与构造（量程合法、协议白名单、follows 引用全解析、hook 禁用标识符、端口无冲突）→ 拉起托管影子 → 写入设备 → 双快照活性自检 → 取 `/export` driverConfig」顺序执行。蓝图有错时**不会先白起一个模拟器进程，也不会写入半套设备**；hook 中信号名统一 JSON 转义防引号破坏语法，首拍带 `state.v` fallback 防 NaN 毒化。

### 6.2 受控插件文件开发（`aw_plugin_scaffold/write_file/read_file/reload`）

让外部 Agent 仅通过 MCP 就能在平台内开发、热加载并自验一个 project 插件（例如给平台加一个自定义只读工具），同时设多重硬护栏：
- 开关：必须开启插件设置 `enable_plugin_file_write`（stdio 对应 env `AW_MCP_PLUGIN_WRITE=1`），且 `aw_plugin_scaffold`/`aw_plugin_write_file` 必须传 `confirm: true`，且调用 `GET /api/users/me` 验证当前会话平台用户是 **admin**。
- 目录：只写宿主真实扫描的 **project 插件目录**（与宿主 `resolveProjectPluginDir` 同一规则）；只允许四个根文件名 `index.mjs`、`client.mjs`、`i18n.json`、`README.md`。
- 防护：realpath 双重 containment 检查（含目录 junction/symlink 逃逸检查、文件 symlink 拒写）；**禁止覆盖任何 `builtin` 同名插件，禁止写 `mcp-adapter` 自身**（防止把正在提供 MCP 服务的插件写坏自断连接）；单文件 ≤256KB。
- 质量闸：**先 `node --check` 语法预检（在临时目录校验，失败绝不写目标文件）再同目录 tmp+rename 原子替换**；`i18n.json` 强制 JSON 合法。
- 热重载：写后只更新 `plugins-state.json` 的 `updatedAt` 与 mtime（**不改动 `disabled` 启停数组**）触发宿主全量重载；另提供 `aw_plugin_reload` 供本地文件编辑后一键触发同等热重载。配合 `aw_plugin_list`/`aw_plugin_get`（查 failures）、`aw_tools_list`（查工具注册）与 `aw_agent_tool_invoke` 形成完整开发自验闭环。

## 七、与 9 个内置 skills 的集成与独立 git 仓库

### 7.1 仓库内 skills 已原地适配

`skills/` 下 9 个内置 skills 已全部升级为 **MCP 插件优先**：
- 每个 skill 明确工具命名约定（正文写 `aw_status` 等原名；harness 带 `mcp__aw__` 前缀时按完整工具名匹配）、支持 HTTP 插件或 stdio 两种连接、步骤 0 必查 `aw_status.mcpEnabled`；
- 原本依赖本地 `scripts/onboarding/*.mjs` 或 `aw_request` 手拼 REST 的步骤，改为**纯 MCP 一等工具与组合工具主路径**（模拟器直连也改为 `aw_sim_*` 工具），本地脚本仅作为「仅当本地有源码仓库时」的可选 fenced 命令保留；
- 保留各自的核心领域经验与红线（Gate A/B/C 人审、四层限界、holdIntervalMs 保写心跳坑、MES Map JSON 字符串与 `nextCursorPath`、`secretRef` 掩码防覆盖、`mark-good` 批次起点快照需先版本化参数、Project write_intent 由申请者消费与 L1/L2 不同人验收等），并修正了过时口径（首绑 `manual`、`recipe.params[].nodeId` 为 DCW id 等）；
- 7 个 `.agents/skills/` 镜像与 `SKILL.md` 保持字节一致，`npm run test:skills`（195 项断言）与 `tests/live-acceptance-workflow.test.ts` 全过。
- **诚实边界**：`aw-system-acceptance` 与 `aw-live-acceptance-round` 明确区分「本地源码全量模式」与「外部纯 MCP 模式」——纯 MCP 模式下本地静态/单测/打包构建与宿主进程重启对账等项强制标 `NOT_RUN`，不得把子集 PASS 宣称成全系统无回归；验收链缺第二独立身份时标待人工裁决而不自审自批。

### 7.2 导出为独立 skills 仓库（`aw-mcp-skills`）

在 AWS 根目录运行：
```bash
node scripts/export-mcp-skills.mjs --dest <独立目录路径> --commit
```

导出器做四件事：
1. 同步 `skills/` 全部目录（含 `references/`）到目标独立仓库 `skills/`；同步 README、`configs/` 多客户端配置样例、`scripts/install.mjs` 与 `scripts/validate-skills.mjs`。
2. 从真实 `buildCatalogTools()` 生成 `mcp-tools.json`（全量工具名、分组、风险级别、annotations、完整 inputSchema）并动态注入 README 工具分组表。
3. **先运行独立仓库自包含校验器**（不依赖 AWS 源码路径，对照 `mcp-tools.json` 查零幽灵工具、查每个 skill 的 `references/` 引用在本目录内存在），全绿后才允许 git 提交。
4. 在目标目录 `git init -b main`（首次）、本地局部 git 身份兜底、`git add`、`git commit` 并断言提交后工作区干净。**只做本地提交，绝不执行 `git push`**（推送远程需用户明确授权并提供远程地址）。

在独立仓库内安装 skills 到外部 harness（默认 dry-run，需 `--yes` 才落盘）：
```bash
node scripts/install.mjs --preset claude --project <外部项目目录> --yes
# 或通用目录:~/.agents/skills
node scripts/install.mjs --preset agents --global --yes
```

## 八、全量工具分组参考（按真实 catalog 自动生成）

当前 catalog 共 **297 个工具**（含 42 个 legacy 兼容工具、4 个 `ontology_*` 只读工具原名，以及只读/预览类 `aw_ontology_*`；本体草稿创建/修改/删除/发布等状态写工具**刻意不外置于无 channel 上下文的本面**，统一走带治理链的 `aw_agent_tool_invoke`）。所有工具均带 MCP `annotations` 与分组。

### 8.1 分组统计

| 分组 id | 名称 | 工具数 |
| --- | --- | ---: |
| `core` | 连接与自诊断 | 5 |
| `lines` | 产线与运行控制 | 14 |
| `nodes` | DAQ/DCW 节点与参数映射 | 34 |
| `recipes` | 产品/配方/批次与优化 | 14 |
| `mes` | MES 接入与凭据引用 | 10 |
| `sim` | PLC 模拟器与影子孪生 | 16 |
| `onboarding` | 供给/锻造/验收组合 | 3 |
| `agents` | Agent 定义/Prefab/提示词 | 19 |
| `skills` | 平台受管 Skill | 6 |
| `teams` | 团队与工具绑定 | 19 |
| `channels` | 频道与成员配置 | 34 |
| `projects` | Project 编组与编排 | 40 |
| `governance` | HITL/审批/权限/审计 | 15 |
| `aml` | AML 模型/数据/训练 | 29 |
| `ontology` | 工业本体生命周期 | 9 |
| `twins` | 3D 场景资产孪生 | 6 |
| `plugin-dev` | 受控插件开发与热重载 | 4 |
| `ops` | 系统运维/消息/令牌 | 20 |

### 8.2 各分组工具明细

### 连接与自诊断（`core`，5 个）

| 工具名 | 风险级别 | 说明 |
| --- | --- | --- |
| `aw_status` | read | 发现并探测本机 AgentWorkShop 实例:返回实际端口/发现来源/健康摘要/鉴权状态。任何流程的第一步。 |
| `aw_login` | write | 登录平台换取 token(email 或用户名 + 密码;缺省回落 AW_EMAIL/AW_PASSWORD 环境变量)。返回当前用户。 |
| `aw_plugin_list` | read | 插件管理清单(含启停状态/路由/装载失败 failures)。热重载验证入口。 |
| `aw_plugin_toggle` | write | 启用/停用插件(写 plugins-state.json,宿主 ~1s 热重载,无需重启)。{ name, enabled }。 |
| `aw_request` | write | 通用平台 REST 调用(逃生舱:覆盖工具面未覆盖的端点,如 aml/datasets、aml/jobs、optimizations 查询)。path 必须以 /api/ 开头。 |

### 产线与运行控制（`lines`，14 个）

| 工具名 | 风险级别 | 说明 |
| --- | --- | --- |
| `aw_line_list` | read | 产线列表(含运行状态)。返回 data 为产线数组。 |
| `aw_line_create` | write | 新建产线。{ name, color?, description? } → 返回 { line }。 |
| `aw_line_start` | write | 产线开跑:按配方逐参数下发并激活打标采集窗。{ lineId, recipeId }(recipe 须属本产线产品)。 |
| `aw_line_stop` | write | 停线(停止采集/关闭打标窗)。{ lineId }。 |
| `aw_product_create` | write | 创建产品(产线隔离顶层归属)。{ lineId, name, description?, paramLimits? }(paramLimits: 参数 key → {min,max},仅可收窄)。 |
| `aw_recipe_create` | write | 创建配方(节点级参数绑定)。{ productId?, name, description?, params?: [{nodeId, value, min?, max?, stepLimit?}], daqWindows?: [{nodeId, min?, max?}] }。description 是配方的元字段:用一句话写明目标工况(如「目标:膜厚 50±2μm;线速 99/模口 0.97;探索收敛于 2026-09-27」),便于按目标检索与区分不同目标保存的配方。 |
| `aw_recipe_list` | read | 配方列表(含 description 元字段/params/版本/lastGoodRunId)+ 批次列表。{ productId?, lineId? } 过滤可选。用于核对"不同目标保存的不同配方"。 |
| `aw_recipe_update` | write | 编辑配方(params 变更自动版本化入史;description/name 可直接改)。{ id, name?, description?, params? }。优化收敛后用本工具把最佳参数与目标描述写回配方。 |
| `aw_recipe_mark_good` | write | 标记已知良好批次(lastGoodRunId,回退/基准恢复的目标)。{ id, runId }。 |
| `aw_line_get` | read | 获取单条产线详情与运行状态(返回 {line, state},含 simulated/controlMode/活动批次;需本线只读权限)。 |
| `aw_line_update` | write | 编辑产线(需本线 manager/admin)。simulated:true 常用来标记测试/模拟线;controlMode 改为 auto(或 observe 放开)必须在 body 传 confirm:true,否则报 MODE_CONFIRM_REQUIRED。 |
| `aw_line_delete` | destructive | 删除产线(需本线 manager;purge 仅 admin)。默认停线并仅解绑节点/产品/配方、保留历史;purge:true 会连带删除本线全部子节点(含绑定)、产品、配方,不可恢复!必须 confirm:true。 |
| `aw_line_permissions_get` | read | 查询产线授权清单(返回本线信息、全部用户及各自 readonly/operate/manager 档位;需本线 manager 或 admin)。 |
| `aw_line_permissions_put` | write | 设置用户在本产线的权限(需本线 manager/admin)。单用户传 userId+mode 或批量传 grants 数组;mode 传 null 撤销;manager 档仅 admin 可授,非 admin 不能改自己权限。 |

### DAQ/DCW 节点与参数映射（`nodes`，34 个）

| 工具名 | 风险级别 | 说明 |
| --- | --- | --- |
| `aw_dcw_snapshot` | read | DCW 全量快照:controller/nodes/params/templates/drivers/recipes/runs/products/lines。查模板 ref 与现有拓扑的标准入口。 |
| `aw_dcw_create` | write | 创建写控制节点(PLC 执行面)。必填 templateRef(模板 ref,如 dcw-temp-sp);driver+driverConfig 必须取自模拟器 export 或真实设备规约,禁止手抄;建议显式传 lineId/unit/min/max/decimals/holdIntervalMs。节点创建即自动生成同名工艺参数映射。 |
| `aw_dcw_write` | write | 节点直写(核心写命令,四层限界联锁生效,越界 400 并点名约束层)。{ id, value }。 |
| `aw_dcw_read` | read | 读节点 PLC 实时值(被动观测免审批)。{ id }。 |
| `aw_param_list` | read | 工艺参数映射列表(语义面,不透出寄存器细节)。{ lineId?, limits? }(limits=1 附四层写入限界剖面)。 |
| `aw_param_write` | write | 参数映射标准写入口(工程量纲;四层限界联锁:参数基准 ∩ 产品限界 ∩ 配方窗 ∩ 节点量程)。{ id, value }。 |
| `aw_param_read` | read | 读参数映射当前工程量纲值。{ id }。 |
| `aw_daq_create` | write | 创建数采节点(观测面;不下发)。{ templateRef, name?, lineId?, driver?, driverConfig?, unit?, min?, max?, decimals?, warnLow?, warnHigh?, intervalMs?, semantics? }。 |
| `aw_daq_controller` | write | 数采采集总控。{ action: start\|stop\|pause\|resume\|config, defaultIntervalMs? }。重启实例后必须显式 start;未开产线不采样是设计。 |
| `aw_daq_samples` | write | 数采时序历史(点序旧→新,末元素=最新!)。{ id, bucketMs?, limit?, from?, to? }。窗口截断时保留的是最新 limit 个点,取「最新值」读末元素。 |
| `aw_daq_list` | read | 列出 DAQ 数采节点与采集总控状态(GET /daq 快照,含 controller/nodes/drivers/templates/meta/infra)。可选 lineId 在客户端过滤 nodes,其它字段原样保留。 |
| `aw_daq_get` | read | 获取单个 DAQ 数采节点详情(返回 {node},含驱动/量程/预警带/采样间隔/启停;需本线 readonly)。 |
| `aw_daq_update` | write | 编辑 DAQ 节点参数(需本线 operate)。driver/driverConfig 仅 admin 可改,割接真实设备前先停线/快照并核对量程与单位;min/max 是安全量程,warnLow/warnHigh 是预警限;不支持改 templateRef。 |
| `aw_daq_delete` | destructive | 删除 DAQ 数采节点(需本线 operate)。会级联清理该节点的 Agent 绑定与配方监控窗口(绑定设备本身不受影响),不可恢复。必须 confirm:true。 |
| `aw_daq_test` | write | 用节点已保存的驱动参数做连接测试(返回 {test};只读探测不落库,但会真实建连设备/端点;需本线 readonly)。 |
| `aw_daq_test_driver` | admin | DAQ 驱动连接预检(仅 admin/editor,建连读一次不落库)。driverConfig 值限原始标量 string/number/boolean。环回/私网 HTTP 预检受 SSRF 保护:仅服务端 env AW_TEST_DRIVER_ALLOW_PRIVATE=1 放行(仅限隔离测试环境开启),调用方自填 allowPrivateHost 无效。 |
| `aw_daq_frames` | read | 查询 DAQ 节点多形态帧历史元数据(向量/图像;返回 {frames} 含 metrics/meta/contentUrl,不含图像像素本体;需本线 readonly)。 |
| `aw_daq_export` | read | 查询当前用户可见的 DAQ 导出任务台账(JSON:{jobs, count},新→旧,含任务状态与产物清单描述;不下载二进制)。产物 CSV/manifest 文件下载请用平台 export-file 下载接口。 |
| `aw_daq_storage` | read | 查询时序库存储运维概览(只读 JSON:{retention, layout},含原始/聚合/逐产线保留期与聚合水位)。 |
| `aw_daq_alarms` | read | 查询 DAQ 报警列表(返回 {alarms},已按可见产线过滤;scope=open 未确认(默认)或 all 含已确认历史,limit 上限 500)。 |
| `aw_daq_alarm_ack` | write | 确认一条 DAQ 报警(需该报警所属产线 operate 权限;记录 acked_by/acked_at 裁决留痕,返回 {acked, id})。 |
| `aw_daq_device_bind` | write | 绑定/解绑 DAQ 节点与设备孪生(需本线 operate)。传 deviceId 排他绑定(null 解绑)或 deviceIds 数组多对多全量设定;绑定后通道值实时回写设备 telemetry。 |
| `aw_dcw_get` | read | 获取单个 DCW 写控节点详情(返回 {node},含量程/stepLimit/writeLockSeconds/holdIntervalMs/当前设定与回读值;需本线 readonly)。 |
| `aw_dcw_update` | write | 编辑 DCW 写控节点(需本线 operate)。driver/driverConfig/transform/min/max/decimals/stepLimit/writeLockSeconds/lineId 仅 admin;手动改限界/步幅用 min/max/stepLimit 等且不得超物理安全约束。 |
| `aw_dcw_delete` | destructive | 删除 DCW 写控节点(仅 admin)。会级联清理参数映射与 Agent 绑定,不可恢复;approvalGate 开启时返回 202 {pending:true,requestId},批准后携 approvalId 重放。必须 confirm:true。 |
| `aw_dcw_test` | write | 对存量 DCW 写控节点做驱动连接测试(返回 {test};会真实触发驱动交互,需本线 operate 权限)。 |
| `aw_dcw_test_driver` | admin | DCW 驱动连接预检(仅 admin/editor;按 driverConfig 试写/连接测试原语,不落库)。driverConfig 值限标量;私网/环回预检受 SSRF 保护,仅服务端 env AW_TEST_DRIVER_ALLOW_PRIVATE=1 放行(仅隔离测试环境开)。 |
| `aw_dcw_journal` | read | 查询 DCW 参数变更账本/写审计 journal(V6 审计面,append-only)。返回 {anchors, count, total, hasMore, nextCursor};游标 before_at 与 before_id 必须成对提供。 |
| `aw_dcw_rollback` | write | 节点级单步回退(需 admin/editor):回退经平台 write 咽喉继承量程/联锁/步长门控并入册。body.to 指定锚点 id,缺省取最近稳定锚 prevValue;须 confirm:true。 |
| `aw_dcw_controller` | admin | 写控制网关总控(仅 admin):action 必填 start/stop/pause/resume。可能返回 HTTP 202 {pending:true,requestId} 表示挂起等待审批(并非已执行),批准后携 approvalId 重放;成功返回 {controller}。 |
| `aw_dcw_device_bind` | write | 绑定/解绑 DCW 节点与设备孪生(需本线 operate)。传 deviceId 排他绑定(null 解绑)或 deviceIds 数组多对多整体设定,返回 {node}。 |
| `aw_param_create` | write | 创建工艺参数映射(需目标线/执行节点所属线 operate)。路径一传 nodeId 映射既有 DCW 节点;路径二传 access+lineId 按 conversion 自动建执行节点。注意 nodeId 是 DCW 节点 id。 |
| `aw_param_update` | write | 编辑工艺参数映射语义面与基准限界(需执行节点所属线 operate)。这是改工艺参数上下限(min/max)与单步限幅(stepLimit)的核心工具;nodeId 映射目标不可变(换绑请删建),限界与节点/产品/配方层取交集。 |
| `aw_param_delete` | destructive | 删除工艺参数映射语义面(需执行节点所属线 operate)。仅删参数映射行,底层 DCW 执行节点不受影响;必须 confirm:true。 |

### 产品/配方/批次与优化（`recipes`，14 个）

| 工具名 | 风险级别 | 说明 |
| --- | --- | --- |
| `aw_product_list` | read | 列出产品(从 GET /api/workshop/dcw 聚合快照提取 products,支持可选 lineId 过滤;返回 {products, count};服务端已按可见产线过滤)。 |
| `aw_product_update` | write | 编辑产品名称/描述/归属产线/产品级参数限界 paramLimits(需本线 operate)。产品 paramLimits 是四层限界之一,仅可收窄其它层且不可放宽节点安全量程。 |
| `aw_product_delete` | destructive | 删除产品(需本线 operate)。若产品正作为本线活动批次产品则 409 拒绝(须先停线)。必须显式传 confirm:true 确认。 |
| `aw_recipe_versions` | read | 查询配方参数版本历史(旧→新,尾行为当前版;每条含 version/at/actorName/description/params;需本线 readonly)。 |
| `aw_recipe_apply` | write | 一键下发配方创建批次并逐参数写(需本线 operate)。走平台写治理/四层限界/HITL 审批闸,不保证免审即时落机;approvalGate 开启时返回 {pending:true,requestId},批准后携 approvalId 重放。 |
| `aw_recipe_revert` | write | 回退配方参数到指定历史版本(version)或最近良好版本(toLastGood=true),生成新版本非破坏。version 与 toLastGood 至少传一(需本线 operate)。 |
| `aw_recipe_rollback_good` | write | 基准恢复:重新下发该配方 lastGood 已知良好批次冻结的参数集(需本线 operate)。逐参数经平台写咽喉与治理,返回逐项 outcomes(可能部分受频控/审批限制)。 |
| `aw_recipe_delete` | destructive | 删除配方定义(需本线 operate;仍有未关闭活动批次则 409 须先停线/关批次)。仅删配方行,历史批次/样本/AML 数据集与模型均保留。必须 confirm:true。 |
| `aw_runs_list` | read | 列出生产批次列表({runs})。服务端按调用者产线授权过滤全部批次;可选 lineId/limit 在本工具内做客户端过滤截取。 |
| `aw_run_data` | read | 获取批次窗口数据视图(返回 {run, daq, writes}:批次信息、窗口内数采汇总 latest/avg/min/max/cnt 与写历史;需本线 readonly)。 |
| `aw_run_close` | write | 关闭生产批次(结束数据隔离窗口,需本线 operate)。关闭批次用于配方批次完结与 AML 数据集构建前置;关窗后历史样本与写记录仍保留可查。 |
| `aw_optimizations_list` | read | 查询 Agent 优化记录(返回 {records};query 支持 lineId/recipeId/nodeId/status/agentId/limit,limit 上限 500 默认 100;需只读权限)。 |
| `aw_optimization_get` | read | 获取单条优化记录详情(含 judge 判定与指标快照全文;需记录所属产线 readonly 权限)。 |
| `aw_optimization_rollback` | write | 执行优化记录回退(把参数写回该记录 from 值,需 admin/editor)。approvalGate 开启时返回 202 {pending:true,requestId},批准后携 approvalId 重放。须 confirm:true。 |

### MES 接入与凭据引用（`mes`，10 个）

| 工具名 | 风险级别 | 说明 |
| --- | --- | --- |
| `aw_mes_test_read` | admin | MES REST 映射试读预检(仅 admin/editor)。按 driverConfig.readMap 实读一次 mes-rest 驱动,返回 {ok, eng, ts, latencyMs, message};私网/环回放行只认服务端 env AW_TEST_DRIVER_ALLOW_PRIVATE=1。 |
| `aw_mes_points` | read | 获取 MES 调试台可见点位目录(返回 {points, count};仅含当前用户可读产线上的 mes-rest 节点,跨线与孤儿点位不可见;服务端忽略 query)。 |
| `aw_mes_templates` | read | 列出 MES 映射模板库目录(返回 {templates, count};仅模板元数据:路径骨架/参数/格式能力位,不含任何凭据或节点配置)。 |
| `aw_mes_template_create` | write | 应用 MES 映射模板生成 driverConfig 片段(纯函数:不联网、不落盘、不含凭据明文,只写 secretRef 引用名)。返回可直接 PATCH 到 mes-rest 节点的 driverConfig 与接入 notes。 |
| `aw_mes_preview` | read | MES 点位取数预览(返回结构化统计+≤3 行采样+字段字典+脱敏请求回显;窗 ≤7 天、行 ≤5000、频控 30 次/60s)。from/to 缺省取最近 1 小时(ISO 时间)。 |
| `aw_mes_secrets_list` | read | 列出 MES 运行时凭据引用(仅 admin)。返回 {refs:[{ref, updatedAt, updatedBy}], count}——只回引用名与更新时间,服务端永不返回 value 明文。 |
| `aw_mes_secret_put` | admin | 写入/轮换 MES 运行时凭据(仅 admin;body 为 {ref, value},value 永不回显)。用于 mes-rest 驱动 secretRef 凭据托管以避免明文写在 driverConfig;解析优先级 env AW_MES_<REF>_TOKEN > 本凭据仓 > 设置 mes.secret.<ref>。 |
| `aw_mes_secret_delete` | destructive | 删除 MES 运行时凭据引用(仅 admin)。删除后该 secretRef 按无凭据处理(env AW_MES_<REF>_TOKEN 环境变量覆盖仍优先);引用不存在返回 404。必须 confirm:true。 |
| `aw_mes_datasets` | read | 查询 MES 数据集台账(返回 {datasets, count}:id/nodeId/lineId/时间窗/行数/状态/错误摘要;仅含本用户可读产线或本人创建的数据集,不暴露绝对文件内容)。 |
| `aw_mes_hook_test` | admin | MES 历史拉通与数据钩子试运行(仅 admin,非纯只读!)。实拉 historyMap 最近窗口(默认30min,上限1440min)≤50行历史;requestHook 仅校验构造;若配 dataHook 会在服务端子进程真实执行该 JS 并把产物落盘到隔离目录。 |

### PLC 模拟器与影子孪生（`sim`，16 个）

| 工具名 | 风险级别 | 说明 |
| --- | --- | --- |
| `aw_sim_status` | read | 只读探测目标模拟器可达性、attestation 归属、节点数/启用数/协议分布,并列出全部托管影子实例状态(隐藏完整 nonce)。 |
| `aw_sim_start` | write | 启动托管隔离影子模拟器(自动分配或指定 4006..4056 非 4010 端口;影子复制、端口重映射、nonce 归属自证与 broker 端口守卫)。 |
| `aw_sim_stop` | destructive | 停止本管理器托管的影子模拟器(仅停注册表内且实时 nonce+pid 双重匹配的实例;绝不停止共享 4010 或非托管进程)。需 confirm:true。 |
| `aw_sim_nodes_list` | read | 只读列出目标模拟器设备清单。默认 summaryOnly=true 仅返回 id/name/protocol/enabled/port/signalCount;传 detail:true 返回完整节点 JSON。 |
| `aw_sim_node_get` | read | 只读按 nodeId 查询模拟器单个设备详情(从 /api/nodes 列表过滤),并附 exportUrl 指引取 driverConfig。 |
| `aw_sim_node_create` | write | 向模拟器写入一个 DeviceNode(POST /api/nodes,同 id 存在则替换)。需 confirm:true;非托管模拟器另需非4010显式simBase或allowSharedSimWrite。 |
| `aw_sim_node_update` | write | PATCH 更新模拟器设备字段(name/description/enabled/tickMs/signals/config)。需 confirm:true 并受非托管写安全闸约束。 |
| `aw_sim_node_delete` | destructive | 删除模拟器设备(DELETE /api/nodes/:id)。需 confirm:true 并受非托管写安全闸约束。 |
| `aw_sim_node_control` | write | 启动或停止模拟器内某设备的协议端点与信号 tick(action: start\|stop,POST /api/nodes/:id/start\|stop)。需 confirm:true。 |
| `aw_sim_signal_manual` | write | 手动覆写模拟器某信号给定值(body {value},策略切为 manual 并联动 writebackTarget)。需 confirm:true 并受非托管写安全闸约束。 |
| `aw_sim_signal_strategy` | write | 整体替换模拟器某信号的生成策略(body {strategy},须含 kind 如 manual/hook/first-order/sine/random-walk)。需 confirm:true。 |
| `aw_sim_export` | read | 只读取模拟器设备对接导出(GET /api/nodes/:id/export 真值)。默认 compact 返回精简 driver/driverConfig/unit/min/max 等,raw 含 curl。 |
| `aw_sim_presets_list` | read | 只读列出模拟器内置场景预设(GET /api/presets),标注哪些属于整包替换型。 |
| `aw_sim_preset_blueprint` | read | 只读 dry-run 预览某预设的节点清单与 plantModel(GET /api/presets/:key),绝不改动模拟器现场。 |
| `aw_sim_preset_apply` | destructive | 应用模拟器场景预设(POST /api/presets/:key)。需 confirm:true;film-line/cast-film-physics/biax-line 整包替换型在非托管实例上一律拒绝。 |
| `aw_sim_twin_build` | write | 一键构造孪生模拟现场:支持 from-platform(按产线DCW/DAQ)或 blueprint。默认自动拉起隔离托管影子(零共享风险、无需confirm);显式传外部 simBase 则受写安全闸约束。 |

### 供给/锻造/验收组合（`onboarding`，3 个）

| 工具名 | 风险级别 | 说明 |
| --- | --- | --- |
| `aw_onboarding_provision` | write | 产线供给组合:仅显式传 lineId 才复用既有线(否则按 lineName 新建,防误改同名线),建/复用 DAQ/DCW 节点(默认复用并对齐配置,mes-rest 映射自动字符串化,跨线写点冲突预检),建/复用产品与配方并启采集总控,可选开线。失败带 stage 与 createdSoFar。 |
| `aw_channel_forge` | write | 频道锻造组合:仅传 channelId 才复用(否则按 scenario/templateId 实例化),对齐模式/prompt/绑线,读-合并-PUT 产品(expectedRevision),合并插件开关保留未提及项,解析 $DAQ:/$DCW:/$RECIPE/$PARAM 绑定(首绑 manual,同键已有绑定复用不改 mode),可选线域授权与去重 seedTask。 |
| `aw_line_verify` | write | 产线 V1-V6 验收:V1 数采落库(只读),V2 越界拒/V3 小步回环(仅 simulated=true 且 mode=test-write 且 confirmTestWrite=true,不绕频控,频控拒记 skipped),V4 四层限界,V5 配方批次,V6 journal 审计与基线保护。验收不过 overallPass=false 并看 fail 项 detail。 |

### Agent 定义/Prefab/提示词（`agents`，19 个）

| 工具名 | 风险级别 | 说明 |
| --- | --- | --- |
| `aw_agent_list` | read | 列出当前用户可见的全局 Agent 模板（本人私有+全部 public；admin 全量并附创建者名）。返回数组，含 id/name/harness/config/visibility 等。 |
| `aw_agent_get` | read | 获取全局 Agent 模板详情（含运行时装配状态）；需本人/public/admin 可读。LLM 选择位于 config.provider/config.model。 |
| `aw_agent_create` | write | 创建全局可复用 Agent 模板。必填 name、harness；可选 config（LLM 走 config.provider/config.model）与 visibility（默认 private）。红线：非 admin 不可在 config 指定 command/args/cwd/env。 |
| `aw_agent_update` | write | 更新全局 Agent 模板 name/harness/config/enabled(0\|1)/visibility；仅属主或 admin，内置模板不可改。config 为整体传入对象；非 admin 禁改 command/args/cwd/env。 |
| `aw_agent_delete` | destructive | 删除全局 Agent 模板并级联移除其成员关系与订阅（仅属主/admin；内置模板不可删，不可逆）。必填 id 与 confirm:true。 |
| `aw_harness_list` | read | 列出可用执行引擎注册表（含 harness 元数据、profile 支持矩阵与各引擎 CLI 可用性探测）。可选 refresh:true 跳过 30s 缓存强制重探。返回 { harnesses }。 |
| `aw_harness_models` | read | 查询指定 harness 已配置的 LLM provider/model 目录（5 分钟缓存），返回 { catalog }。用于在配置 config.provider/config.model 前核对可选模型。 |
| `aw_agent_personalization_get` | read | 聚合列出当前用户可管理频道中所有基础成员的个性化设置（不含会话 clone；含 channelId/agentId/name/role/personalization）。单成员修改用 aw_member_personalization_patch。 |
| `aw_system_prompt_list` | read | 列出平台系统提示词文件名与当前内容（仅 admin 可读）。返回 { dir, prompts: [{ name, content }] }；修改用 aw_system_prompt_update。 |
| `aw_system_prompt_update` | admin | 写入平台系统提示词（仅 admin，直接改服务器提示词文件）。name 须匹配 ^(mode-(auto\|manual\|observe)\|rsi-loop(\.en)?\|[a-z0-9][a-z0-9-]{0,63})$，且只能是已有提示词或 mode-auto/manual/observe；content ≤200000 字符。 |
| `aw_prefab_list` | read | 列出当前用户可见的 Agent Prefab（本人私有/public；admin 全量），返回 { prefabs }（含解析后的 draft、headRevision、updatedAt、canEdit）。 |
| `aw_prefab_get` | read | 获取指定 Agent Prefab 草稿、发布版本摘要列表 revisions 及 canEdit/headRevision/updatedAt（需可见性权限）。更新前可用本接口读取 draft 与并发时间戳。 |
| `aw_prefab_catalog` | read | 列出当前系统可发现的 Prefab 能力目录（tool/plugin-tool/skill/mcp-tool 的 kind、id、enabled、version、reviewStatus 等），返回 { entries }；不含凭据。 |
| `aw_prefab_templates` | read | 读取内置 Agent Prefab 只读模板目录（含可预填的 draft），返回 { items }。不会自动创建、发布或绑定到任何频道。 |
| `aw_prefab_revision_get` | read | 读取 Agent Prefab 指定已发布不可变 revision 的快照（含 draft 与 contentHash）。revision 为 ≥1 整数，用于绑定前查看 prompt slots。 |
| `aw_prefab_create` | write | 创建 Agent Prefab 草稿（归当前用户）。工具入参平铺 draft 属性、服务端自动包 { draft }：name 必填；capabilities 中 kind=skill 即声明分配 Skill；创建后需 publish 发布才能绑定成员。 |
| `aw_prefab_update` | write | 更新 Agent Prefab 草稿（仅 owner/admin，CAS 保护，不影响已发布 revision）。入参平铺待改 draft 字段，内部先读后合并再提交完整 draft；expectedUpdatedAt 省略时自动取当前值。 |
| `aw_prefab_delete` | destructive | 删除未发布 Agent Prefab 草稿（已有发布版本的预制件由平台归档）。仅 owner/admin；必填 id、expectedUpdatedAt（并发保护）与 confirm:true。 |
| `aw_prefab_publish` | write | 发布 Agent Prefab 为不可变 revision（仅 owner/admin）。必填 expectedHead（当前 headRevision，首次发布为 0，CAS 并发保护）；可选 expectedUpdatedAt。返回新 revision 号与 contentHash。 |

### 平台受管 Skill（`skills`，6 个）

| 工具名 | 风险级别 | 说明 |
| --- | --- | --- |
| `aw_skill_list` | read | 列出平台受管 Skill revision 清单与发现根（需 admin 或 editor 角色），返回 { managed, roots }；不含 Skill 正文与 secret，正文用 aw_skill_file 读取。 |
| `aw_skill_discover` | read | 只读扫描内置/全局/配置根下可导入的 Skill 元数据与诊断（需 admin 或 editor，不执行 Skill 内容），返回 { discovered }；取 catalogId 供 aw_skill_import 导入。 |
| `aw_skill_import` | admin | 从发现目录导入不可变受管 Skill revision（仅 admin）。必填 catalogId（来自 aw_skill_discover），不接受文件系统路径；导入后默认未启用，需用 aw_skill_toggle 启用。 |
| `aw_skill_toggle` | admin | 启用/停用受管 Skill revision（仅 admin）。id 为 name@hashPrefix 格式，必填 enabled 布尔值。给成员分配 Skill 须另经 Prefab capabilities(kind=skill) 绑定实现。 |
| `aw_skill_delete` | destructive | 删除受管 Skill revision（仅 admin，高危）：已固定引用该版本的 Prefab/成员将失效（fail closed），但不会删除源目录文件。必填 id 与 confirm:true。 |
| `aw_skill_file` | read | 受控读取受管 Skill revision 内的文本资源（需 admin 或 editor）。id 为 name@hashPrefix，query 参数 path 必填（相对路径如 SKILL.md）；路径穿越/二进制/超限拒绝。返回 { path, text }。 |

### 团队与工具绑定（`teams`，19 个）

| 工具名 | 风险级别 | 说明 |
| --- | --- | --- |
| `aw_team_provision` | write | 组装频道剧组(组合工具):建 lead+worker 两个 agent → 建 team → 加成员 → deploy 到频道 → 返回频道内实例 agent 列表(绑定节点工具用实例 id)。 |
| `aw_agent_tool_bind` | write | 把节点授权给频道成员实例(Agent 工具鉴权基础)。{ agentId(实例 id,非模板 id), nodeId, kind: dcw\|daq, mode: auto\|manual }。 |
| `aw_agent_tool_invoke` | write | 以频道成员实例身份调用宿主工具(optimization_explore / mpc_optimize / twin_* / dcw_control / param_control / daq_query 等,面见 GET /api/workshop/agent-tools/list)。可能阻塞(HITL 审批)。 |
| `aw_team_list` | read | 列出当前用户可见的 AgentTeam 编组（本人私有+全部 public 含内置；admin 全量并附创建者名）。返回数组。 |
| `aw_team_get` | read | 获取 AgentTeam 详情（含成员模板快照 members）；属主/public/admin 可读。成员项的 templateId 为全局模板 id。 |
| `aw_team_create` | write | 创建 AgentTeam 编组容器（仅编组模板，不直接建频道实例）。必填 name；可选 description、visibility(默认 private)、plugins([{name,enabled}]，deploy 时传导到目标频道)。 |
| `aw_team_update` | write | 更新 AgentTeam 的 name/description/visibility（仅属主或 admin；内置编组不可改）。修改成员用成员接口，修改插件开关用 aw_team_plugins_put。 |
| `aw_team_delete` | destructive | 删除 AgentTeam 编组（仅属主或 admin；内置编组不可删）。只删除编组关系，不删除成员 Agent 模板及已部署实例；需 confirm:true。 |
| `aw_team_members` | read | 列出团队成员模板列表（快照含模板当前 name/harness/role）；属主/public/admin 可读。返回数组。 |
| `aw_team_member_add` | write | 把全局 Agent 模板加入团队（仅属主/admin）。agentId 必填（模板 id，非频道实例 id）；role 默认 worker，团队至多一个 lead（已有报 409），重复加入报 409。 |
| `aw_team_member_remove` | destructive | 从团队移除 Agent 模板（仅属主/admin）。agentId 为模板 id；仅解除编组关系，不动模板本身与已部署实例；需 confirm:true。 |
| `aw_team_deploy` | write | 把团队批量部署到指定频道：为每个成员模板克隆独立实例（需目标频道 owner 权限，团队/成员模板可读）。必填 channelId。频道已有 lead 且团队含 lead → 409（先前克隆保留）；含 lead 时自动启动调度。 |
| `aw_team_plugins_get` | read | 读取团队级插件开关视图（属主/admin 或 public 可读），返回 { plugins: [{name,description,builtin,enabled}], source, isAdmin }。 |
| `aw_team_plugins_put` | write | 全量写入团队级插件开关 { plugins: [{ name, enabled }] }（仅属主/admin；未知或未启用插件名忽略）。热刷新已部署团队的在跑 Agent，并在 deploy 时传导到目标频道。 |
| `aw_agent_tool_bindings` | read | 查询 Agent 工业绑定列表（kind 含 dcw/daq/recipe/line-recipe/api），返回 { bindings }。可选 query agentId（频道成员实例 id）按成员过滤；不填时按当前用户可见产线过滤（admin/editor 全量）。 |
| `aw_agent_tool_unbind` | destructive | 解除指定 Agent 节点/配方绑定（id 为绑定 id 而非节点 id）。需产线权限且为所属频道 owner；解绑会连带取消该绑定挂起审批（按拒绝收敛）；需 confirm:true。 |
| `aw_agent_tool_binding_patch` | write | 修改绑定控制模式 mode 或调试元数据 tuning（需产线权限且为频道 owner）。红线：manual→auto 摘除审批闸门，平台强制要求同时传 confirm:true；传 tuning 时仅更新 tuning（不改 mode）。 |
| `aw_agent_tool_grant` | write | lead 把自身已绑定节点授权给同频道 worker（需频道归属者权限，公共频道需 admin）。nodeIds 须全在 lead 绑定面内（全成全败）；mode 缺省 manual，平台未透传 confirm，改 auto 易 400，建议保持 manual。 |
| `aw_agent_tool_revoke` | write | lead 收回授予给 worker 的节点授权（需频道归属者权限，公共频道需 admin）。必填 channelId、agentId(worker 成员实例 id)、nodeIds；返回逐项 results（不可收回项 revoked:false）。 |

### 频道与成员配置（`channels`，34 个）

| 工具名 | 风险级别 | 说明 |
| --- | --- | --- |
| `aw_channel_list` | read | 频道(Agent 团队)列表。 |
| `aw_channel_create` | write | 直接创建频道。{ name, scenarioPrompt?, workspace? } → { channelId }。要建「优化闭环频道」优先用 aw_channel_template_instantiate。 |
| `aw_channel_template_list` | read | 频道模板列表(含内置 seed:chtpl-aml-optimization-default 工艺优化通道、chtpl-aml-training-default 训练通道等)。 |
| `aw_channel_template_instantiate` | write | 从模板实例化优化频道。{ id, name?, toolProfile?('aml_optimization'等), controlPolicy?('recommendation_only'\|'hitl_governed'\|'bounded_auto'), optimizationMode?('exploration'\|'aml'), boundModelId?, objective?, scene?, scenePackId?, providerId? } → { channelId, leadAgentId }。 |
| `aw_twin_profile_get` | read | 读频道孪生 profile(优化维度):toolProfile/optimizationMode(exploration\|aml)/boundModelId/objective/controlPolicy;?agentId 附 promptPreview。 |
| `aw_twin_profile_patch` | write | 切换频道优化模式/绑定模型(闭环开关)。{ channelId, optimizationMode?, controlPolicy?, objective?, boundModelId? }。绑模型即自动 exploration→aml(fail-closed:谱系一致+门禁全过,否则 409);boundModelId=null 解绑自动回落 exploration。 |
| `aw_channel_get` | read | 获取频道详情（含 workspace、lineId、version 与成员摘要 agents；config 仅属主/admin 可见且剔除启动敏感键，永不回显 token）。 |
| `aw_channel_update` | write | 更新频道设置（仅 owner/admin）：name/channelMode/description/scenarioPrompt/workspace/enabled/llm(null 清除)/群聊策略/version 乐观锁。lineId 不在此接口，绑线用 aw_channel_line_bind。 |
| `aw_channel_delete` | destructive | 删除频道并级联删除其成员关系、消息与任务（仅 owner/admin；active 项目的办公室频道不可删需先暂停/归档项目，不可逆）。必填 id 与 confirm:true。 |
| `aw_channel_execution_mode` | write | 切换频道执行模式 mode（仅 owner/admin）：observe(只观察)/manual(人工审批)/auto(自动下发)。升档（observe→manual/auto、manual→auto）平台强制要求 body confirm:true 否则 400 MODE_CONFIRM_REQUIRED；降档与同名免 confirm。 |
| `aw_channel_line_bind` | write | 绑定或解绑频道产线（仅 owner/admin；绑线者需对该产线至少 readonly 权限）。lineId 传产线 id 绑定、传 null 或省略解绑。绑线只扩只读上下文，参数下发写仍需节点绑定授权。 |
| `aw_channel_products_get` | read | 读取频道当前绑定的产品 id 列表与乐观锁版本号，返回 { channelId, productIds, revision }。 |
| `aw_channel_products_put` | write | 全量替换频道绑定的产品集（仅 owner/admin）。productIds 必填数组（≤100 个，须全部属于同一产线且与频道已绑产线一致）；expectedRevision 省略时自动先 GET 当前 revision 再 PUT。 |
| `aw_channel_plugins_get` | read | 读取频道插件开关视图（owner/admin；遗留公共频道需 admin），返回 { plugins: [{name,description,builtin,enabled}], source, isAdmin }。 |
| `aw_channel_plugins_put` | write | 全量替换频道插件开关 { plugins: [{ name, enabled }] }（owner/admin；未知或未启用插件名忽略）。立即热刷新在跑成员工具清单，被关插件工具即刻不可调用。 |
| `aw_channel_tools_get` | read | 读取频道工具透明化视图（全部注册工具、lead/worker 硬规则资格、当前策略选择与统计；需属主或 admin）。配置前先用本接口确认工具名与 eligibility。 |
| `aw_channel_tools_put` | write | 全量保存频道工具策略（属主/admin）。tools 必填数组 [{name,enabled}]（≤500 条且不重复）；mode=all 默认全启用(记黑名单)，selected 仅启用勾选工具（启用不可用/硬规则排除工具会 409）。 |
| `aw_channel_tools_reset` | write | 清除频道自定义工具策略，恢复平台默认（全部合格工具启用）；需频道属主或 admin。返回重置后的工具视图。 |
| `aw_channel_agents` | read | 列出频道成员实例（每项 id 为成员实例 id、templateId 为全局模板 id、含 role/harness/prefabBinding 等；config 与个性化文本仅属主/admin 可见，不含 token）。返回数组。 |
| `aw_channel_agent_add` | write | 在频道内放置成员实例（仅 owner/admin）：传 agentId（全局模板 id）克隆已有模板，或传 name+harness 新建模板并放入。role 默认 worker，已有 lead 再加 lead 报 409；config 非 admin 禁 command/args/cwd/env。 |
| `aw_channel_agent_update` | write | 更新频道成员实例（仅 owner/admin）：支持 name/harness/config/enabled(0\|1)/reason。注意 config 为整体替换而非深合并（改 LLM 推荐 aw_member_llm_bind 防丢 modelRef 等键）；活动会话成员不可在此改（409）。 |
| `aw_channel_agent_remove` | destructive | 从频道移除指定成员实例（仅 owner/admin）；只删除频道成员关系，不删除全局 Agent 模板定义。必填 id、agentId(成员实例 id) 与 confirm:true。 |
| `aw_channel_agent_stop` | write | 独立中断指定成员运行时（HITL 急停，仅 owner/admin）：保留成员记录，强制 stop+detach 运行时；停止 lead 同时停调度循环，下次任务提交会自动重激活。 |
| `aw_member_llm_bind` | write | 给频道成员绑定 LLM（读-合并-写）：先读成员现有 config，合并 provider/model 后 PATCH，完整保留 modelRef(外观模型)/homeX 等其他键；model 传空字符串清除已设 model。成员 LLM 走 config.provider/config.model。 |
| `aw_member_personalization_get` | read | 读取成员个性化设置（需频道 owner/admin），返回 { agentId, personalization: {customInstructions,memory,knowledge,disabledTools}, availableTools }。会话 clone 返回基础成员生效设置。 |
| `aw_member_personalization_patch` | write | 部分更新成员个性化（内部读-合并-写完整四字段，避免 strict zod 400；需 owner/admin）。可单传 customInstructions(子字段可只传一个)/memory/knowledge/disabledTools；disabledTools 为整表替换，不可含受保护工具；会话 clone 不可直接改。 |
| `aw_member_range_patch` | write | 保存成员 3D 活动范围（需 owner/admin），写入 config.range 并保留其他 config 键。range 必填 x/z/radiusX/radiusZ（半径最小 30，shape 默认 ellipse）；range 传 null 或省略则清除范围回退频道边界。 |
| `aw_member_position_patch` | write | 保存成员 3D 小镇落点（需 owner/admin），合并写入 config.homeX/homeZ 并保留 modelRef 等其他 config 键；x 或 z 缺省时清除对应 home 坐标。 |
| `aw_member_prefab_patch` | write | 绑定或解绑成员 AgentPrefab（需 owner/admin）；给成员分配 skill/工具/插件能力应在 Prefab capabilities 声明后绑定到成员。绑定需 prefabId+已发布 revision；clear:true 解绑；已绑定时不能直接替换（409），须先 clear 解绑。 |
| `aw_member_rotate_token` | write | 轮换成员 Agent token（需 owner/admin，须 confirm:true）。新 token 立即生效，旧 token 有约 60s 宽限窗（prevTokenUntil）后彻底失效；全量新 token 仅此一次在 token 字段返回，请妥善保存。 |
| `aw_member_appearance_bind` | write | 绑定成员角色外观模型（3D 小镇精灵皮肤，非 LLM；需 owner/admin）。modelRef 为角色资产 assetId（传空字符串清除外观绑定）；服务端自动合并 config 保留其他键。 |
| `aw_harness_profiles_get` | read | 读取频道 Harness Profile 版本列表、当前 active 版本与实际注入 prompt 预览 preview（需 owner/admin），返回 { active, versions, preview }。 |
| `aw_harness_profile_create` | write | 新建频道 Harness Profile 版本（owner/admin），一律落为 candidate 不直接生效，需经 aw_harness_profile_promote 晋升。overlay ≤800 字符、pins ≤5 条（超限 400 拒绝不截断）。 |
| `aw_harness_profile_promote` | write | 晋升或回滚频道 Harness Profile（owner/admin）：{profileId,to:"shadow"} 或 {profileId,to:"active",benchRunId}（晋升 active 必须引用已落库配对评测 benchRunId）或 {rollback:true} 回滚。 |

### Project 编组与编排（`projects`，40 个）

| 工具名 | 风险级别 | 说明 |
| --- | --- | --- |
| `aw_project_list` | read | 列出当前用户可见的 Project（owner/admin 可见口径，无需参数）。返回项目数组，含状态、目标、mode、routingPolicy 等。 |
| `aw_project_get` | read | 获取单个 Project 详情（需 owner 或 admin 权限）。路径参数 id 为项目 id。 |
| `aw_project_create` | write | 创建 Project（必填 name、objective），自动建 private 项目办公室频道与 project_leader。mode:observe/supervised/auto；routingPolicy 默认 technical；leaderHarness 缺省 aw-pi(测试可传 mock)。 |
| `aw_project_update` | write | 更新 Project 基本信息（仅 owner）。可改 name/description/objective/mode/autoDispatch/routeGate/reviewerChannelId(传空串清除)。 |
| `aw_project_channels` | read | 列出 Project 已编组的成员 Channel 清单（含各自 charter 绑定信息）。 |
| `aw_project_channel_add` | write | 把已存在的 Channel 绑定编组到 Project（body: channelId 必填，charter 可选职责说明）。只绑定已有频道，不新建频道。 |
| `aw_project_channel_remove` | destructive | 把 Channel 从 Project 解绑（只解除编组关系，不删除 Channel 本身）。需 confirm:true 确认。 |
| `aw_project_deliverables` | read | 列出 Project 的交付物清单及各交付物验收状态、必需标记与 ownerChannelId。 |
| `aw_project_deliverable_add` | write | 为 Project 新增交付物（name 必填；acceptanceCriteria 为字符串数组；dependsOn 为前置交付物 id 数组）。 |
| `aw_project_deliverable_update` | write | 编辑交付物（仅 owner，且仅 planned/rejected 态可编辑）。可改 name/description/required/acceptanceCriteria/dueAt(null 清除)。 |
| `aw_project_deliverable_waive` | write | owner 豁免某交付物（项目完成门豁免入口，reason 必填非空）。已验收(approved)或仍有待验收成果的交付物平台拒绝豁免。 |
| `aw_project_work_items` | read | 列出 Project 的全部工作项（含 state、channelId、deliverableId、dependsOn、当前 attempt 等）。 |
| `aw_project_work_item_get` | read | 读取单个工作项详情行（主资源路径；执行链泳道详情另用 aw_project_observability）。 |
| `aw_project_work_item_add` | write | 新增工作项。zod 必填 deliverableId、channelId、title（均非空）；dependsOn/acceptanceCriteria 为字符串数组；execBudgetMinutes 1~1440。 |
| `aw_project_work_item_update` | write | 编辑工作项（仅 owner，DRAFT 态契约锁定前）。可改 title/brief/execBudgetMinutes/dependsOn/contract(可 null)/resultKey/priority。 |
| `aw_project_work_item_dispatch` | write | 派发工作项到目标 Channel 执行（无需 body，内部传 {}）。依赖未就绪或状态不允许时由平台拒绝。 |
| `aw_project_work_item_retry` | write | 重派工作项（仅 owner，无需 body，内部传 {}）。对 FAILED/CANCELED/已完成工作项发起新 attempt。 |
| `aw_project_work_item_cancel` | write | owner 取消工作项（reason 必填非空）。将工作项置 CANCELED、闭合当前 attempt 并级联取消对应任务树。已终结工作项幂等返回。 |
| `aw_project_lifecycle` | write | Project 生命周期动作（映射 POST /projects/:id/<action>）：activate/pause/resume/complete/archive/continue/reconcile/terminate。continue 必传 message，terminate 必传 reason。 |
| `aw_project_kernel_tick` | write | owner 手动推进编排内核单 tick（事件消费/reconcile/effects/watchdog 扫描，运维与验收跑通编排用）。内核未就绪返回 {ok:false, reason:KERNEL_NOT_INITIALIZED}。 |
| `aw_project_plan_request_approval` | write | 提交项目计划审批申请（zod 必填 version 正整数、plan 计划对象）。创建计划审批记录，待 owner/审批人裁决后物化或生效。 |
| `aw_project_approvals` | read | 查询 Project 审批记录。query scope: pending(默认，仅待审批) 或 all(含已决策/过期/消费历史，倒序)。 |
| `aw_project_approval_decide` | write | 裁决 Project 审批单（路径参数 aid；body 字段是 approve 布尔值，不是 approved，reason 可选）。以当前用户身份裁决并落审计。 |
| `aw_project_observability` | read | 获取 Project 执行工作台快照：项目/权限/摘要/Channel 泳道/交付物门/工作项 stage/route/kernel 一次返回。 |
| `aw_project_report` | read | 获取 Project 一页纸周报指标（与数据库同源的交付物/工作项/验收统计）。 |
| `aw_project_events` | read | 获取 Project 事件流列表（平台该项目下记录的事件序列，无额外 query 参数）。 |
| `aw_project_ledger` | read | 获取 Project Progress Ledger 时间线尾部记录（query limit 默认 50）。 |
| `aw_project_health` | read | 获取 Project HealthBoard（组件健康、effects 计数、计划版本与账本概览）。 |
| `aw_project_snapshot` | read | 获取 Project 只读聚合快照（项目核心状态与关联实体汇总）。 |
| `aw_project_results` | read | 列出 Project 的成果（results）记录及各自状态（draft/submitted/reviewed/accepted/superseded 等）。 |
| `aw_project_result_submit` | write | 提交成果进入 L1 复核（路径 id、rid；body 字段均可选，传 title/summary/payload/evidence 等说明成果）。以当前用户 token 身份提交。 |
| `aw_project_result_review` | write | L1 成果复核裁决（decision 必填：reviewed=复核通过 / rejected=驳回，reason 可选）。平台强制 SELF_APPROVAL_FORBIDDEN，L1 不得与提交人同人。 |
| `aw_project_result_request_acceptance` | write | 为已复核(reviewed)成果发起 L2 验收请求（无需 body，内部传 {}），进入 owner 验收审批门。L1/L2 角色隔离由平台强制。 |
| `aw_project_result_supersede` | write | 作废/取代某成果（reason 可选说明原因），用于提交新版本前关闭旧成果链。以当前用户身份执行并留痕。 |
| `aw_project_members` | read | 列出 Project 成员（owner/admin/成员可读；owner 隐式拥有全部权限）。 |
| `aw_project_member_add` | write | 添加或更新 Project 成员（仅 owner；userId 必填，role 仅 viewer/approver 可选，默认 viewer）。重复添加不传 role 幂等不降级。 |
| `aw_project_member_remove` | destructive | 移除 Project 成员（仅 owner；不删除平台用户账号本身）。需 confirm:true 确认。 |
| `aw_project_instantiate` | write | 按蓝图一键实例化 Project（template 命名模板名与 blueprint 蓝图文档二选一必传，可带 nameOverride）。planApprovalRequired=false 直接 active，否则返回 pending_plan_approval。 |
| `aw_project_blueprints_list` | read | 列出当前用户可见的项目蓝图模板（owner 私有 + admin 全量），含 channels 键、objective 与 planApprovalRequired。 |
| `aw_project_blueprints_create` | write | 命名保存/覆盖项目蓝图模板（body: name 模板名必填，blueprint 蓝图文档必填；同名同 owner 覆盖，admin 可覆盖任意）。保存后供 aw_project_instantiate 用 template 引用。 |

### HITL/审批/权限/审计（`governance`，15 个）

| 工具名 | 风险级别 | 说明 |
| --- | --- | --- |
| `aw_hitl_pending` | read | 查询当前用户有权裁决的 HITL 待办快照（按频道可见性、审批策略与产线 grant 过滤）。可选 query: channelId、sessionId。返回 { items }。 |
| `aw_hitl_history` | read | 查询 HITL 持久化历史（含终态）。非 admin 必须指定 channelId 且有可见性；admin 缺省查全局最近记录。query: channelId/sessionId/limit(≤500，默认100)。 |
| `aw_hitl_respond` | write | 单张 HITL 卡裁决(kind+id 定位，confirmed/choice/answers/comment 按类型传)。红线：生产/真实设备审批须负责人在界面裁决；本调用以用户身份落审计，严禁批量盲批物理产线审批卡。 |
| `aw_approvals_list` | read | 查询 R3 高危操作双人复核(write_intent 复核)记录列表。query scope: pending(默认待审) \| all(近200条含已裁决)。非 admin/editor 仅见本人发起记录。 |
| `aw_approval_decide` | write | 裁决高危操作 maker-checker 复核单（仅 admin，且硬校验申请人≠批核人）。body.approved 必填显式布尔（注意字段是 approved 不是 approve），comment 可选；用于 write_intent 审批。 |
| `aw_agent_tool_approvals` | read | 查询手动确认模式的 Agent 工具执行审批（dcw-approval 族）。query: agentId(可选)、scope(pending 默认 \| history)。按 Channel 可见性与审批资格过滤。 |
| `aw_agent_tool_approval_decide` | write | 裁决单条 Agent 工具执行审批（仅人类用户 token，拒 Agent token）。body.approved 必填显式布尔（true=批准/false=拒绝），cancelled/comment/choice 可选；裁决后自动落审计与通知。 |
| `aw_permissions_list` | read | 查询产线授权管理面（admin 看全量；产线管理者看自己管理的产线，无管理产线则 403）。返回 { lines, users, scope, canAssignManager }，users 内含 grants。 |
| `aw_permissions_put` | write | 批量设置某用户产线授权（body: userId 必填，grants 可选数组 [{lineId, mode}]）。mode: readonly/operate/manager，传 null 撤销；manager 仅超级管理员可授，产线管理者不可改本人权限。 |
| `aw_audit_list` | read | 查询平台审计日志（R1）。admin 可查全部并按 action/targetId 过滤；其他角色仅见本人条目。query: action/targetId/limit(1~500，默认100)。返回 { entries }。 |
| `aw_ops_logs` | read | 查询产线/系统运维日志（只读 GET）。query: scope(line默认/system/all，后两者仅 admin)、lineId、productId、recipeId、actorKind、kind、level、q、from、to、limit(≤500)、beforeTs+beforeId 游标。 |
| `aw_exception_requests_list` | read | 查询 DCW 配方超限例外申请列表（例外流程治理面，登录用户可读）。query 可选 recipeId、status 过滤。返回 { requests }。 |
| `aw_exception_request_create` | write | 发起 DCW 配方超限例外申请（仅限人类用户 token，拒 Agent token；需该线 operate）。overrides 生效值须至少一项超常规限界且不超绝对物理限界；返回一次性明文 token 请保存。 |
| `aw_exception_request_decide` | write | 审批 DCW 例外申请（仅人类用户 token + 该产线 operate 权限）。body.approved 必填显式布尔，comment 可选。批准仅授予窗口内例外资格，不立即下发，仍受平台四层限界/窗口约束。 |
| `aw_exception_request_execute` | write | 执行已批准的 DCW 例外（单次消费）。仅限申请人本人持人类用户 token + operate 权限调用；把已批 override 经配方下发链写入产线，受批次/版本、TTL、窗口与四层限界约束。 |

### AML 模型/数据/训练（`aml`，29 个）

| 工具名 | 风险级别 | 说明 |
| --- | --- | --- |
| `aw_task_create` | write | 向频道下达任务。{ channelId, title, parts: [{text}], mode: goal\|..., modeConfig? } (goal 模式配 goalCriteria 验收判据)。 |
| `aw_task_list` | read | 频道任务列表。默认返回数组，可按 taskId 精确筛选。传 paged="1" 或 limit/offset 返回 {items,total,nextOffset}，按 nextOffset 续查至 null。超限时缩短分页或返回 _summary=true 的任务摘要。 |
| `aw_model_list` | read | AML 模型列表(含 stage: candidate\|shadow\|production\|retired 与门禁摘要)。{ lineId?, stage? } 等 query 透传。 |
| `aw_model_promote` | write | 模型阶段晋升(candidate→shadow→production;production 前做 ONNX 深检)。{ id, toStage }。 |
| `aw_optimization_judge` | write | 优化 step 落判定(判定与执行分离)。{ id, verdict: keep\|rollback\|uncertain, reason }。 |
| `aw_aml_datasets` | read | 列出 AML 数据集快照（按产线可见性过滤，limit 上限 200）。可选 query: lineId、productId、recipeId。返回 { datasets }。 |
| `aw_aml_dataset_create` | write | 同步构建 AML 数据集快照(需产线 readonly)。必填 lineId/productId/recipeId、nodes(含target)、beatMs(≥1000)、window、split(比例和≤0.9)、purpose；要求 beat 网格连续覆盖与已完结批次。 |
| `aw_aml_dataset_get` | read | 获取 AML 数据集详情（元数据行 + 实体目录装载信息、manifest/spec/report）。需该产线 readonly 权限。 |
| `aw_aml_dataset_preview` | read | 预览 AML 数据集目标/特征序列（最多 512 窗抽样，画图用）。query: node(可选，默认首个 target)、limit(16~512，默认 256)。 |
| `aw_aml_dataset_update` | write | 更新数据集元数据备注（body: note，≤2000 字）。实体数据与 sha256 不可变；需 admin/editor 角色 + 产线 operate 权限。 |
| `aw_aml_dataset_delete` | destructive | 删除 AML 数据集元数据行与实体目录（需 admin/editor + 产线 operate）。被实验或模型引用时拒绝删除(409)以保护可复现性。需 confirm:true。 |
| `aw_aml_jobs` | read | 列出 AML 训练作业（按产线可见性过滤，limit 100）。可选 query: status(如 queued/training/succeeded/failed/canceled)、datasetId。返回 { jobs }。 |
| `aw_aml_job_create` | write | 提交 AML 训练作业（datasetId 必填；需产线 operate 权限）。可传 jobKind/purpose/params/seed/budget 或内联 train.py 代码 code(≤500KB，需 admin/editor)；返回 { job }。 |
| `aw_aml_job_get` | read | 获取 AML 训练作业详情（含 job 行、解析后的 metrics 与门禁 gates 报告）。需数据集所属产线 readonly 权限。 |
| `aw_aml_job_logs` | read | 尾随 AML 作业运行日志（活跃作业读内存环，终态读 run.log）。query lines 默认 80（10~500）。需产线 readonly。 |
| `aw_aml_job_cancel` | write | 取消排队中或运行中的 AML 训练作业（需产线 operate 权限；无需 body）。返回 { ok }。 |
| `aw_aml_job_retry` | write | 重试失败/中断的 AML 作业（平台限制 retry_count<2；需产线 operate 权限；无需 body）。返回 { job }。 |
| `aw_aml_job_delete` | destructive | 删除 AML 作业及其级联实验记录与实体目录（需 admin/editor + 产线 operate）。运行中须先 cancel；已产出模型的作业拒绝删除(409)。需 confirm:true。 |
| `aw_aml_model_get` | read | 获取单个 AML 模型详情（含 stage、datasetId、指标与元数据）。需模型所属数据集产线 readonly 权限；列表用 legacy aw_model_list。 |
| `aw_aml_model_update` | write | 更新 AML 模型元数据（note/label/description，需 admin/editor + 产线 operate）。阶段晋升/退役不走此接口，须用 legacy aw_model_promote。 |
| `aw_aml_model_predict` | write | 用指定 AML 模型做 what-if 预测（只读推理不写产线，需产线 readonly）。body: history 二维数组(行数=historySteps)、controls 未来控制序列(可选)、steps(可选)。存根模型不可预测。 |
| `aw_aml_model_delete` | destructive | 删除 AML 模型元数据与实体目录（需 admin/editor + 产线 operate）。production 阶段模型拒绝直接删除须先退役；被 Channel/训练计划等引用时拒绝。需 confirm:true。 |
| `aw_aml_training_plans` | read | 列出 AML 建模任务（training-plans，按产线可见性过滤），返回 { plans }。 |
| `aw_aml_training_plan_create` | write | 创建 AML 建模任务（需 admin/editor + 产线 operate）。必填 name/lineId/productId/recipeId/datasetSpec（datasetSpec 字段须满足数据集规格 schema）；strategy=auto/manual。 |
| `aw_aml_training_plan_train` | write | 立即触发一次建模任务修正训练（需 admin/editor + 产线 operate；无需 body）。构建新数据集并提交训练作业，返回 { jobId, datasetId, rowCount, ... }。 |
| `aw_aml_overview` | read | 获取 AML 平台概览：运行时状态、Python/uv/venv 环境自检与磁盘预检、数据集/模型/production 计数及近期记录。登录即可读。 |
| `aw_aml_twin_providers` | read | 只读查询物理/混合孪生 Provider 目录（twin-provider.v1）及场景包、求解器适配器；传 providerId 时附健康检查。query: providerId/version/includeDraining/includeRetired。 |
| `aw_aml_experiments` | read | 查询指定数据集下的 AML 实验排行榜（query datasetId 源码必填，缺省报 422；需产线 readonly）。返回 { experiments }（含谱系、metrics、gates，最多 100 条）。 |
| `aw_aml_entities` | read | 只读对账 AML 元数据与磁盘实体目录（返回两侧计数与差异清单：entity_missing/orphan_dir/contract_missing 等），用于排查"列表在但打不开"。 |

### 工业本体生命周期（`ontology`，9 个）

| 工具名 | 风险级别 | 说明 |
| --- | --- | --- |
| `ontology_scene_inspect` | read | 只读查询某产线的已发布工业本体:实体/语义绑定/已验证影响关系/约束规则编译决策/运行时守卫。用于确认变量语义、单位、受哪条规则限制及其来源版本。 |
| `ontology_node_neighbors` | read | 只读查询某产线已发布本体中以实体为中心的邻接/多跳子图:中心实体与平台绑定、各跳邻居(key/hop/类型/角色)、关联边(类型/方向/证据档/hop)与截断标记。用于回答「这个变量直接/间接关联什么」。 |
| `ontology_rule_explain` | read | 只读解释一条本体规则的来源与编译决策(DSL/证据级别/生命周期/decision 与 decisionCode/落到哪类产物/适用配方与工况)。用于回答「为什么这条建议受限制」。 |
| `ontology_version_compare` | read | 只读比较本体两个已发布版本的差异(实体/关系/规则/绑定四段:新增/删除/变更)。用于回答「这份本体改了什么、为什么控制行为变了」。 |
| `aw_ontology_list` | read | 查询本体清单与当前用户可见的草稿概览。query 可选 lineId(给定时校验产线 readonly)、productId、ontologyId(过滤草稿)。返回 { ontologies, drafts }。 |
| `aw_ontology_draft_get` | read | 读取本体草稿详情（返回 draft 含乐观锁 rev、完整 doc、validation 与 bindings 报告）。修改草稿前先调本工具取 rev 与 doc。 |
| `aw_ontology_draft_validate` | write | 对本体草稿执行全量校验（结构 + 活体绑定校验，源码为 POST 且不读 body，需 admin/editor）。只返回校验报告，不修改草稿内容。 |
| `aw_ontology_draft_compile` | write | 编译预览本体草稿（POST；输出四类编译产物、counts、Rule Trace 与 contentHash，不落库；需 admin/editor）。approvedOnly=true 模拟发布路径(未获批硬约束被拒)；currentBounds 可选强制只收紧。 |
| `aw_ontology_versions` | read | 查询指定本体的已发布版本史（versions/[ontologyId].ts 的 GET 分支，无需 query；按产线可见性过滤）。返回 { ontologyId, versions }。 |

### 3D 场景资产孪生（`twins`，6 个）

| 工具名 | 风险级别 | 说明 |
| --- | --- | --- |
| `aw_scene_twin_list` | read | 3D 场景中的设备外观/资产孪生（非 PLC 协议模拟器；PLC 模拟器用 aw_sim_*，物理模型 Provider 用 aw_aml_twin_providers）。查询设备资产孪生列表（按可见工作区过滤，返回 { twins }）；query workspaceId 可选，可先用 aw_workspaces_list 查工作区。 |
| `aw_scene_twin_create` | write | 3D 场景中的设备外观/资产孪生（非 PLC 协议模拟器；PLC 模拟器用 aw_sim_*，物理模型 Provider 用 aw_aml_twin_providers）。创建场景设备资产(name 必填)，可带 modelRef/workspaceId/kind/controls/telemetry 与 3D 落点 posX/posZ/rotationY/scale；需资产管理权限。 |
| `aw_scene_twin_update` | write | 3D 场景中的设备外观/资产孪生（非 PLC 协议模拟器；PLC 模拟器用 aw_sim_*，物理模型 Provider 用 aw_aml_twin_providers）。更新名称/模型引用或 3D 落点 transform(posX/posZ/rotationY/scale)；源码 PATCH 仅支持这 6 个字段，需资产管理权限。 |
| `aw_scene_twin_delete` | destructive | 3D 场景中的设备外观/资产孪生（非 PLC 协议模拟器；PLC 模拟器用 aw_sim_*，物理模型 Provider 用 aw_aml_twin_providers）。删除该设备资产并级联解绑其关联的 DAQ/DCW 节点绑定(不删除节点本身)；需资产管理权限与 confirm:true。 |
| `aw_scene_twin_control` | write | 3D 场景中的设备外观/资产孪生（非 PLC 协议模拟器；PLC 模拟器用 aw_sim_*，物理模型 Provider 用 aw_aml_twin_providers）。向该资产下发模拟域指令(body: command 必填 1~128 字，args 可选对象)；作用于资产孪生状态，非物理 PLC 写控；需资产管理权限。 |
| `aw_scene_twin_telemetry` | write | 3D 场景中的设备外观/资产孪生（非 PLC 协议模拟器；PLC 模拟器用 aw_sim_*，物理模型 Provider 用 aw_aml_twin_providers）。推送设备资产遥测值并返回派生 state(body: telemetry 必填扁平对象)；值仅支持有限 number/string≤512/boolean，≤64 键。 |

### 受控插件开发与热重载（`plugin-dev`，4 个）

| 工具名 | 风险级别 | 说明 |
| --- | --- | --- |
| `aw_plugin_scaffold` | admin | 在 project 插件目录生成合规插件骨架(index.mjs/i18n.json/README.md，可选 client.mjs)并自动触发热重载。需开启插件写设置、admin 用户 token 与 confirm:true；默认不覆盖已有 index.mjs。 |
| `aw_plugin_write_file` | admin | 受控写入 project 插件白名单文件(index.mjs/client.mjs/i18n.json/README.md)。先 node --check/JSON 预检再原子落盘，坏代码不污染目录；写后自动 touch 状态文件触发热重载。需 admin token、写开关与 confirm:true。 |
| `aw_plugin_read_file` | read | 读取 project 插件目录内的白名单源码文件(index.mjs/client.mjs/i18n.json/README.md，≤256KB)。纯本地 containment 校验防目录逃逸与 symlink 跟随；登录用户可读，不要求写开关或 confirm。 |
| `aw_plugin_reload` | write | 触发宿主插件全量热重载（只 touch plugins-state.json 的 updatedAt 与 mtime，绝不修改 disabled 启停数组；无需 confirm）。约 1.5s 后返回最新插件清单精简项与装载 failures。 |

### 系统运维/消息/令牌（`ops`，20 个）

| 工具名 | 风险级别 | 说明 |
| --- | --- | --- |
| `aw_system_health` | read | 组合系统健康检查（只读）：并发探测 /api/health(免鉴权)、/api/workshop/runtime 与 /api/system/monitor。任一非关键子项失败降级记录不拖垮整体，返回 { healthy, health, runtime, monitor, checkedAt }。 |
| `aw_tools_list` | read | 查询平台全局工具注册表（仅 admin；含内置 builtin 与插件 plugin 工具的元数据、available、被各 Channel 启停情况）。支持本地过滤 source/onlyAvailable，保留原始 stats 并附 filteredCount。 |
| `aw_tool_detail` | read | 查询单个平台工具的注册详情（仅 admin）：参数 JSON Schema、角色资格、可用性及在各 Channel 的启停状态。路径参数 name 为工具名。 |
| `aw_agent_tools_list` | read | 查询指定 Agent 实例实际装配的工具面 schema 列表（与 omp 注入面同源）。query agentId 必填；需为该 Agent 所属 Channel 的 admin 或成员。 |
| `aw_plugin_get` | read | 获取单个插件的清单详情（name/version/description/scope/enabled/routes/settingsCount/error 等；不存在返回 404）。插件全量列表用 legacy aw_plugin_list。 |
| `aw_workspaces_list` | read | 列出当前用户的工作区（workspace）列表（含挂载的 Channel 信息，Bearer 用户 token）。 |
| `aw_workspaces_create` | write | 创建新工作区（归属当前用户；body: name 必填 1~64 字符，禁止乱码）。 |
| `aw_messages_list` | read | 读取指定频道的消息历史（按时间倒序，最新在前；含 parts/metadata/role/fromAgentId/toAgentId）。路径 id 为频道 id，query limit 默认 50（1~500）。 |
| `aw_message_send` | write | 向频道发送工作指令/消息（发送者身份为当前用户；可用于唤醒未推进任务）。body 必填 text；priority=task(默认排队)或 immediate(实时注入)；toAgentId 与 toChannelId 二选一。 |
| `aw_sessions_list` | read | 列出当前用户在指定频道下可见的会话（含权限能力与 brief）。query: status(active/closed/all 默认 all)、limit(1~100 默认30)、paged(传 "1" 返回分页对象，默认数组)、cursor。 |
| `aw_session_binding_get` | read | 读取指定频道会话(session)的产品/配方绑定范围有效视图（返回 SessionBindingView，含 revision、productId、lineId 等）。需会话可读权限。 |
| `aw_session_binding_patch` | write | 修改会话的产品/配方绑定范围（下一回合热生效 next_turn；需会话管理权限）。body strict；expectedRevision 未传时自动先 GET 当前绑定读取 revision 再 PATCH，防并发覆盖。 |
| `aw_mailbox_list` | read | 查询频道内部 Agent 间邮件全览（GET /api/workshop/mailbox/all）。注意：源码 resolveCaller 要求 lead Agent 的 Bearer token 并校验 lead 资格，用户 token 会返回 401；用户视角请用 aw_messages_list。 |
| `aw_settings_get` | read | 读取系统运行时设置快照（需 admin/editor 角色），返回 descriptors/effective/overrides/sources 等。本工具额外递归脱敏：含 token/password/secret/apiKey/credential 的键值一律替换为 ***。 |
| `aw_settings_patch` | admin | 修改系统运行时设置（仅 admin 生效）。入参 override 对象包成 { override } 提交，值为 null 清除覆盖；live 键热生效、restart 键需重启。严禁用于关闭 HITL 或绕过安全边界。 |
| `aw_user_me` | read | 获取当前 Bearer token 对应的平台用户身份信息（id/name/email/role/createdAt/mustChangePassword），用于权限核对与身份自证。 |
| `aw_token_list` | read | 列出当前用户的个人访问令牌元数据（不含明文：仅 id/label/createdAt/lastUsedAt/preview/hasPlain 等；本工具再剔除任何明文 token 字段）。 |
| `aw_token_create` | write | 为当前用户创建个人访问令牌（平台要求 Bearer 头鉴权，rt.request 已自动携带；label 可选 ≤64 字）。返回含一次性明文 token：请立即妥善保存并配到外部 MCP 客户端 Bearer，切勿贴公开日志。 |
| `aw_token_revoke` | destructive | 吊销当前用户名下指定 id 的个人访问令牌（不可逆，吊销后立即失效；若吊销的是当前 MCP 会话正在使用的 token，后续请求需重新配置有效 token）。需 confirm:true。 |
| `aw_user_list` | read | 分页查询平台用户列表（仅 admin）。query: page(默认1)、pageSize(可选)、keyword(按用户名/邮箱模糊过滤，≤64字)。用于给用户做产线授权前查 userId。 |

## 九、排障速查

| 现象 | 处理 |
| --- | --- |
| 客户端连不上 / ECONNREFUSED | 查 `/api/plugins/mcp-adapter/status` 的 `running` 与 `url`（端口可能因占用顺延）；检查插件是否被停用或 `auto_start` 被关；用面板「启动/重启」按钮并看面板提示的 `lastError` |
| 工具报「MCP 集成已停用」 | 平台总闸 `mcp.enabled` 未开：面板点「一键开启 MCP 集成总闸」或系统设置打开，≤3s 生效，无需重启客户端 |
| 握手 401 `MCP_AUTH_REQUIRED` / `MCP_TOKEN_INVALID` | 前者没带 Bearer 头；后者 token 既不是接入令牌也不是有效平台用户 token。用面板复制最新 `accessToken`，或换成有效 `ut-...` 用户 token |
| 中途 403 `SESSION_PRINCIPAL_MISMATCH` | 同一会话换了 Bearer token。固定客户端配置中的 token；要换身份请新建会话或先调 `aw_login` 在本会话内切换用户 |
| 业务工具 401 但 MCP 已连上 | 透传的用户 token 被撤销（例如改过密码）或接入令牌模式未 `aw_login` 且未配服务账号。调 `aw_login` 或更新 token |
| `aw_status` 的 `base` 端口异常 | 插件模式 `base` 由宿主按 `uptimeMs` 锁定本进程自环端口（可在 `self_origin` 显式指定覆盖）；stdio 模式用 `AW_BASE_URL` 钉住目标实例 |

## 十、测试与验收

- `npm run test:mcp`：stdio 经典契约回归（端口发现、懒登录、重发现、总闸、逃生舱守卫）。
- `npm run test:mcp-adapter`：插件传输层真实 SDK Client 测试（鉴权、会话防劫持、总闸热切换、会话隔离、截断、`?groups=`、启停端口释放）+ catalog 全量路由文件静态映射测试 + 模拟器/插件文件安全单测。
- `npm run test:skills`：9 个 skills 规范与镜像一致性校验。
- 实机隔离验收脚本与证据：`scripts/_audit/mcp-adapter-live-acceptance.mjs`（执行时生成 `evidence/` 下按日期命名的验收证据报告；模拟器与孪生证据为软件模拟证据，非物理 PLC/HIL 结论）。
