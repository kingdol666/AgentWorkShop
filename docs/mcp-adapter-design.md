# AgentWorkShop MCP 适配插件与外部 Agent Harness 集成设计

> 状态：设计定稿（已完成源码核验与最小传输 spike 实证）
> 适用版本：`0.39.1`
> 目标读者：平台维护者、外部 Agent harness 集成方、实施子任务执行者

## 0. 现状核验与问题定义（为什么已有 `mcp/` 还不够）

经逐文件实测，仓库当前存在三条 MCP 相关链路，但它们都不满足“内置插件自启 MCP 服务 + 外部 harness 凭 MCP 与 skills 完整操控业务”的目标：

| 现有面 | 位置 | 实质 | 缺口 |
| --- | --- | --- | --- |
| `aw mcp` stdio 工业 MCP | `mcp/aw-mcp-server.mjs` | 独立子进程，经 REST 调平台；44 个工具（含 `aw_request` 逃生舱） | 不是内置插件，生命周期不归宿主管；无自启 HTTP 监听；Agent 配置/节点 PATCH/模拟器托管/Project/HITL 大量缺失，skills 被迫走 `aw_request` 猜路径或本地 `scripts/onboarding/*.mjs` |
| Workshop MCP | `server/api/mcp/workshop.ts`（`/api/mcp/workshop`） | Nitro 内 Streamable HTTP，Agent token 鉴权 | 仅 16 个协作面工具（`workshop.*`），且 `server/mcp/workshop-server.ts` 明确 `denyAgentManagement` 拒绝设备与管理面 |
| 平台消费外部 MCP | `/api/system/mcp-servers/*` | 让 AWS 内部 Agent 作为 MCP **客户端**去调外部 MCP 服务 | 方向相反，不能暴露 AWS 业务给外部 Agent |

同时，9 个内置 skills 的三个现实绑定导致外部 harness 难以纯靠 MCP 执行：
1. 依赖仓库本地脚本（`scripts/onboarding/provision-line.mjs`、`sim-twin.mjs`、`forge-channel.mjs`、`verify-line.mjs`），外部机器/干净工作区没有这些文件。
2. 大量配置操作依赖 `aw_request` 逃生舱手拼 REST body。
3. 模拟器直连 `:4010` 与影子进程管理要求操作者自己保证端口偏移与 PID 归属（`sim-port=4060` 会使 broker 端口 `18830+(4060-4010)×1000=68830` 溢出；`sim-twin.mjs --restart` 按端口盲杀进程）。

**本设计的核心回答**：
- 新增随包分发的内置插件 **`mcp-adapter`**（`server/plugins-builtin/mcp-adapter/`），在宿主进程内自启、自管、自回收一个标准 **MCP Streamable HTTP** 服务（默认 `http://127.0.0.1:3920/mcp`），附管理 REST API、高审美前端面板、插件声明式设置与中英 i18n。
- 建设**单一工具事实源** `mcp/catalog/`（纯 ESM、零 `@/` 别名依赖）：内置插件的 Streamable HTTP 与 `aw mcp` stdio（`mcp/aw-mcp-server.mjs`）**共用同一 catalog**，工具名、参数 Schema、返回结构完全一致；stdio 模式同步获得全部新工具。
- 把本地脚本中经过验证的供给/锻造/验收/孪生逻辑吸收为**一等 MCP 原子工具 + 受控组合工具**（`aw_onboarding_provision`、`aw_channel_forge`、`aw_line_verify`、`aw_sim_twin_build`），让外部 Agent harness **不挂载 AWS 源码仓库、只装独立 skills 仓库 + 连 MCP** 即可跑通核心业务闭环。
- 原地适配 `skills/` 下 9 个 skills（同步 `.agents/skills/` 镜像并通过 `npm run test:skills`），再导出为**独立本地 git 仓库**（自带 MCP 连接样例、安装器、自包含工具引用校验器），本地 commit，不擅自推送远程。

---

## 1. 总体架构

```
外部 Agent Harness (Claude Code / Codex / Qoder / Cursor / opencode ...)
  │  加载独立 skills 仓库（9 个 aw-* skill）
  │  MCP Streamable HTTP (推荐) 或 stdio
  ├─ HTTP: http://127.0.0.1:3920/mcp  (Authorization: Bearer <MCP接入令牌 或 AWS用户token>)
  │     └─ server/plugins-builtin/mcp-adapter/  (内置插件，自启 node:http 服务)
  │           ├─ lib/mcp-server.mjs   StreamableHTTPServerTransport 会话表 + 鉴权 + mcp.enabled 总闸 + 截断/统计
  │           ├─ lib/runtime.mjs      per-session rt（会话级 token 隔离、自环 callPlatform、服务账号懒登录）
  │           ├─ lib/sim-manager.mjs  (实际放 mcp/sim-manager.mjs 共享) 影子模拟器托管 + nonce 归属自证
  │           └─ index.mjs / client.mjs / i18n.json  设置项、ctx.route 管理 API、plugins.page 面板
  └─ stdio: node mcp/aw-mcp-server.mjs (直连 AWS REST + 锁文件端口自发现，同一 catalog)
                    │
                    ▼
        mcp/catalog/  (唯一工具事实源，纯 JSON Schema inputSchema + MCP annotations)
                    │  rt.request / rt.callPlatform (带用户身份 Bearer 调 AWS REST)
                    ▼
        AgentWorkShop 既有 REST API 与 Manager / DAQ / DCW / HITL / Project 服务
        （权限、四层限界、频控、HITL、行级产线 grant、审计日志全部在平台侧原生生效，绝不旁路）
```

**关键架构原则**
1. **业务治理零旁路**：MCP 工具不直接改 SQLite/仓库，而是携带**真实用户 token**调用平台既有 REST API。平台的 `requireRole`/`requireLineMode`/`assertNotAgentToken`/四层限界/60s 频控/HITL/审计全部原生生效。外部 Agent 拿到什么权，取决于登录用户角色与产线 grant，不取决于插件。
2. **单事实源、双传输零漂移**：`mcp/catalog/` 不 import 任何 `@/server/...` 或 Nitro 别名，只用 Node 内置模块与相对路径（`mcp/discovery.mjs` 同为纯 Node 零依赖）。插件从 `<pkgRoot>/mcp/catalog/index.mjs` 相对导入（`server/plugins-builtin` 与 `mcp` 均在 `package.json` `files` 内，npm 包同样成立）。
3. **会话级凭证隔离**：每个 MCP 会话（`Mcp-Session-Id`）持有独立 `rt` 状态（`token`/`user`），绝不共用 `ctx.api.setToken` 全局态，避免并发会话串号。
4. **fail-closed 安全缺省**：MCP 监听默认只绑 `127.0.0.1`；无 `Authorization` 默认 401；总闸 `mcp.enabled` 沿用平台 `系统设置 → MCP 集成 → 启动 MCP 集成`（或 `AW_MCP_ENABLED=true`），关闭时除 `aw_status` 外一律拒绝，≤3s 热生效，与既有文档和 skills 约定完全一致。
5. **删除/高危操作显式确认**：节点/产线/配方/团队/频道删除、共享模拟器预设应用、插件文件写入、测试写验收等工具要求 `confirm: true`（或 `confirmTestWrite: true`），并在 Schema `required` 中声明 `confirm`（由 `helpers` 统一生成并在 `run` 入口硬检查，不依赖模型自觉）。

---

## 2. 内置插件 `mcp-adapter` 设计

### 2.1 目录与文件

```
server/plugins-builtin/mcp-adapter/
├── index.mjs        # 入口：name='mcp-adapter', version, auth:'admin', client:'./client.mjs', configGroups, settings, setup(ctx)
├── client.mjs       # 前端面板：ctx.ui.registerPanel({ slot:'plugins.page', ... }) 自包含 DOM/CSS，零框架依赖
├── i18n.json        # zh-CN / en：configGroups、settings labelKey、面板文案（key 前缀 panel.*）
└── lib/
    ├── mcp-server.mjs   # McpHttpServer 类：http.createServer + StreamableHTTPServerTransport + SDK 低层 Server
    └── runtime.mjs      # 插件侧 rt 工厂：会话态、平台 token 解析（透传/aw_login/服务账号）、自环 origin、门禁读取

mcp/
├── catalog/             # 共享工具目录（纯 .mjs）
│   ├── helpers.mjs
│   ├── http.mjs
│   ├── legacy-tools.mjs
│   ├── agent-config.mjs
│   ├── team-config.mjs
│   ├── channel-config.mjs
│   ├── line-config.mjs
│   ├── node-config.mjs
│   ├── mes-config.mjs
│   ├── onboarding-flows.mjs
│   ├── sim-tools.mjs
│   ├── project-tools.mjs
│   ├── governance-tools.mjs
│   ├── aml-tools.mjs
│   ├── system-tools.mjs
│   ├── plugin-dev-tools.mjs
│   └── index.mjs        # buildCatalogTools() 聚合 + 名称唯一性断言 + GROUPS 元数据
├── sim-manager.mjs      # 跨平台影子模拟器生命周期 + nonce 归属证明（纯 Node）
├── sim-twin.mjs         # 孪生设备/信号/hook 纯函数构造与预检（不碰网络/文件，易单测）
├── plugin-dev.mjs       # 受控 project 插件文件写入/语法预检/原子替换/touch 热重载（纯 Node）
├── aw-mcp-server.mjs    # 重构为薄 stdio 壳：保留全部既有具名导出，buildToolDefs 委托 catalog
└── discovery.mjs        # 既有端口自发现（不动）

scripts/
├── export-mcp-skills.mjs    # 导出适配后 skills 到独立目录，生成 catalog JSON + 自包含校验脚本 + 配置样例
└── validate-mcp-skills-standalone.mjs  # 独立仓库内自包含校验器模板（随导出写入目标仓库 scripts/validate-skills.mjs）

tests/
├── mcp-catalog-contract.test.ts       # 工具唯一性、Schema 合法性、路由文件映射静态核验、名称无数字
├── mcp-plugin-unit.test.ts            # 鉴权门禁、会话主体绑定、截断、插件文件 containment、sim 端口窗口/hook 纯函数
└── mcp-adapter-live-e2e.mjs           # (放 scripts/_audit/ 或 scripts/) 隔离实例实机全链验收脚本
```

### 2.2 传输与 SDK 用法（已通过本机 spike 实证）

本机 Node `v24.19.0`、`@modelcontextprotocol/sdk` `^1.30.0`（在 `dependencies`）。SDK 1.30 低层 `Server` 已移除 `setToolRequestHandlers`，使用官方通用接口：

```js
import { Server } from '@modelcontextprotocol/sdk/server/index.js'
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js'
import { ListToolsRequestSchema, CallToolRequestSchema } from '@modelcontextprotocol/sdk/types.js'
```

- 每个新会话 `new Server({ name: 'agentworkshop-mcp-adapter', version: pkgVersion }, { capabilities: { tools: { listChanged: false } } })`。
- `server.setRequestHandler(ListToolsRequestSchema, ...)` 直接返回 catalog 的 `{ name, description, inputSchema, annotations }`（纯 JSON Schema 原样透传，不经 zod 转换）。
- `server.setRequestHandler(CallToolRequestSchema, async (req, extra) => ...)`：用 `extra.signal` 支持客户端取消感知；内部 try/catch 兜底把异常转为 `isError: true` 结果，绝不让 Promise  rejection 打断 transport。
- 会话管理复用 `server/api/mcp/workshop.ts` 已验证的安全模式：
  - 仅 `POST` 且 body 为 `initialize`（非批量或含 `method==='initialize'`）可创建新会话，否则 400。
  - 会话表 `Map<sessionId, { transport, server, rt, authKey, lastSeen }>`；上限 `max_sessions`（默认 64）防刷爆；惰性 TTL（`session_ttl_min` 默认 30，0 关闭回收）。
  - `GET`/`POST`/`DELETE` 带 `Mcp-Session-Id` 时：必须存在该会话，且**当前请求 Bearer 解析出的 `authKey` 与会话初始化时一致**（`sha256(原始Bearer)` 前 24 位），不一致返回 403 `SESSION_PRINCIPAL_MISMATCH`。`DELETE` 关闭 transport 并删表返回 204。
  - `transport.onclose` 清理表项；插件 `dispose` 时遍历关闭全部 transport 与 MCP Server、关闭 `http.Server`（`closeAllConnections` 兜底防 keep-alive 悬挂导致热重载端口占用）。
- 端口与监听：
  - 默认 `host: 127.0.0.1`、`port: 3920`、`path: /mcp`。
  - 端口被占（`EADDRINUSE`）：**不静默杀任何进程**。若 `port` 为默认 3920 且设置 `port_fallback: true`（默认 true），自动顺延重试最多 10 次（3920..3929）并在 `status`/`aw_status` 报告实际端口；显式指定非默认端口被占则报错进入 `error` 状态（管理面板可见，可通过管理 API 重启恢复）。
  - 非环回绑定（如 `0.0.0.0`）必须 `allow_remote_bind=true` 且必须配置了非空 `access_token`（否则拒绝启动，防局域网无鉴权裸奔）。
  - 对携带 `Origin` 头的浏览器型请求做环回/白名单校验（允许无 `Origin` 的普通 MCP 客户端；若 `Origin` 存在则其 hostname 须为 `localhost`/`127.0.0.1`/`[::1]` 或与请求 `Host` 一致，否则 403，防 DNS rebinding）。

### 2.3 鉴权模型（传输层 Bearer 与平台用户 token 解耦又贯通）

支持三种客户端携带方式，按优先级判定：

1. **请求带 `Authorization: Bearer <X>` 且 `<X>` 等于插件 `access_token`**（或 env `AW_MCP_ACCESS_TOKEN`）：
   - 视为“接入令牌模式”。会话的 `rt` 平台 token 来源：
     a) 会话内调用 `aw_login(email, password)` 后使用登录返回的用户 token；
     b) 若未 `aw_login` 且配置了 `service_email` + `service_password`，懒登录服务账号获取用户 token（401 时自动重登一次）；
     c) 都没有：未鉴权工具调用返回可执行指引（提示 `aw_login` 或在 MCP headers 里直接放 AWS 用户 token）。
2. **请求带 `Authorization: Bearer <X>` 且 `<X>` ≠ `access_token`**：
   - 视为“平台用户 token 透传模式”（兼容 `/api/users/login` token 与 `/api/users/tokens` 签发的个人长期 token）：会话 `rt.token = X`，所有 REST 均以该用户身份调用。`aw_login` 可在会话内显式切换身份（切换后仅影响本会话）。
   - 防呆：若 `access_token` 为空（插件设置为空时自动在 `ctx.kv` 生成并持久化一枚 32 字节随机 hex 令牌），因此“未配置 access_token”不等于“无令牌放行”。
3. **无 `Authorization`**：
   - 默认 401，返回 JSON `{ code: 'MCP_AUTH_REQUIRED', message: '请在 MCP 客户端 headers 配置 Authorization: Bearer <接入令牌或平台用户token>' }`。
   - 仅当管理 API（`auth: 'admin'`）或本机运维显式开启 `allow_anonymous`（默认 false）时才放行传输层（业务工具仍受 `mcp.enabled` 与平台用户鉴权约束）。

管理面板展示与复制配置时包含 `access_token`，支持一键复制、掩码显示切换、一键轮换（轮换写 `SystemConfigService` override `plugins.mcp-adapter.access_token` 并触发热生效，旧令牌立即失效；已建立会话的 `authKey` 仍按初始化时绑定，不中断既有会话直到 TTL/重连）。

### 2.4 `mcp.enabled` 平台总闸与插件设置项

- `mcpEnabled` 读取顺序（≤3s 缓存）：
  1. `process.env.AW_MCP_ENABLED` 非空 → `/^(1|true|on|yes)$/i`；
  2. `ctx.config.get('mcp.enabled') === true`（实时读 SystemConfigService effective）；
  3. 兼容读 `<ctx.paths.configRoot>/runtime-settings.json` 的 `overrides['mcp.enabled'] === true`（与 `mcp/discovery.mjs` `readMcpEnabled` 完全一致）。
- 总闸关闭时，`tools/list` 照常返回（让客户端能看到可用面），`tools/call` 除 `aw_status` 外返回 `isError: true` 与明确指引（`MCP_DISABLED_TEXT`），`aw_status` 返回 `mcpEnabled: false`、`mcpEnableHint` 与实际 MCP URL。
- 面板和 `POST /api/plugins/mcp-adapter/control { action:'enable-integration' }` 用当前 admin 请求的 Bearer 调 `PATCH /api/system/settings` `{ override: { 'mcp.enabled': true } }` 一键开启，无需用户跳转多个页面。

`settings`（全部声明 `default`，符合 `validatePluginSettings` 硬约束；分 `configGroups`）：

| group | key（前缀 `plugins.mcp-adapter.`） | 类型 | 默认 | 说明 |
| --- | --- | --- | --- | --- |
| `default`（运行控制） | `auto_start` | boolean | `true` | 插件启用时自动拉起 MCP HTTP 监听 |
| `default` | `host` | string | `'127.0.0.1'` | 监听地址（非环回需开 `allow_remote_bind`） |
| `default` | `port` | number | `3920` | 监听端口（1–65535） |
| `default` | `path` | string | `'/mcp'` | MCP 端点路径（须 `/` 开头） |
| `default` | `port_fallback` | boolean | `true` | 默认端口被占时向后顺延（最多 10 个） |
| `default` | `allow_remote_bind` | boolean | `false` | 允许绑定非 127.0.0.1 地址（必须配 access_token） |
| `default` | `tool_groups` | string | `'all'` | 暴露工具分组：`'all'` 或逗号分隔分组 id（另有 `'core'` 预设精简面） |
| `default` | `self_origin` | string | `''` | 自环平台 origin 覆盖（留空自动探测） |
| `auth`（鉴权与限额） | `access_token` | string | `''` | MCP 接入令牌（留空自动生成并持久化到 KV） |
| `auth` | `service_email` | string | `''` | 可选服务账号邮箱（接入令牌模式下未 `aw_login` 时使用） |
| `auth` | `service_password` | string | `''` | 可选服务账号密码（设置页按字符串存储，不外泄到 status） |
| `auth` | `max_sessions` | number | `64` | 最大并发会话数（1–512） |
| `auth` | `session_ttl_min` | number | `30` | 空闲会话回收分钟数（0=不回收） |
| `auth` | `allow_anonymous` | boolean | `false` | 允许无 Authorization 建立 MCP 连接（业务仍需平台鉴权） |
| `sim`（模拟器与开发） | `sim_default_base` | string | `'http://127.0.0.1:4010'` | 模拟器工具默认目标 URL（只读默认走它） |
| `sim` | `sim_source_dir` | string | `''` | `plc-node-simulator` 源码目录覆盖（留空自动定位） |
| `sim` | `allow_shared_sim_write` | boolean | `false` | 允许对非托管共享模拟器执行写操作（仍需 `confirm:true`） |
| `sim` | `enable_plugin_file_write` | boolean | `false` | 允许 `aw_plugin_write_file/scaffold` 写 project 插件文件（仍需 admin + `confirm:true`） |

设置变更热响应：`ctx.config.onChange` / `ctx.hooks.on('config:changed', ...)` + 管理 API 轮询比对监听签名（`host:port:path`），签名变化自动重启监听；`auto_start` 关闭时停止监听；非签名类设置（如 `max_sessions`、`tool_groups`）下一次请求即生效，无需重启。

### 2.5 管理 REST 路由（`auth: 'admin'`，`ctx.route` exact-match）

- `GET /status`：监听状态（`running`, `url`, `host`, `port`, `path`, `startedAt`, `lastError`）、`mcpEnabled`、`toolCount`/`exposedToolCount`、会话数、累计调用/成功/失败计数、最近 20 条工具调用审计摘要（时间/工具/耗时/ok，不含参数敏感值）、托管模拟器列表（脱敏 nonce，只给 `attested: true`）、当前生效 `access_token`（仅 admin 路由返回，供面板复制配置）。
- `POST /control`：`{ action: 'start'|'stop'|'restart'|'rotate-token'|'enable-integration' }`（`event.awBody` 读取；`[...path].ts` 已预读 body 到 `event.awBody`）。
- `GET /tools`：返回分组元数据与工具清单（可按 `?group=` 过滤）。
- `GET /client-config`：按当前实际 URL 与令牌生成 5 套可直接粘贴的配置文本：
  1. Claude Code / Qoder / Cursor 通用 `.mcp.json`（`mcpServers.aw`：`type: 'http'`, `url`, `headers.Authorization`）及 `claude mcp add --transport http aw <url> --header "Authorization: Bearer ..."` 命令；
  2. Codex `config.toml`（`[mcp_servers.aw]` `url = ...`，`http_headers` / `experimental_use_rmcp_client` 说明按 Codex 版本兼容给出 env 方式说明，给出标准 `url` + `bearer_token_env_var` 片段——Codex 支持 `bearer_token_env_var` 更稳，两者都展示）；
  3. stdio 直连配置（`command: node`, `args: [<pkgRoot>/mcp/aw-mcp-server.mjs]`, `env: { AW_BASE_URL, AW_MCP_ENABLED: 'true', AW_TOKEN }`）；
  4. Gemini CLI / opencode 通用配置说明。
  （注意：`package.json` `files` 包含 `server/plugins-builtin` 与 `mcp`，用 `ctx.dir` 上溯或相对路径 `../../../../mcp/aw-mcp-server.mjs` 计算真实绝对路径——在 `index.mjs` 里用 `fileURLToPath(new URL('../../../../mcp/aw-mcp-server.mjs', import.meta.url))` 再 `existsSync` 校验后返回真实路径，绝不返回臆测路径。）

### 2.6 前端面板 `client.mjs`（`slot: 'plugins.page'`）

- 自包含 ESM（无外部 import，避免浏览器裸导入失败——与 `rag-bridge/client.mjs` 一致），使用 `ctx.el` / DOM API 与 `ctx.fetch`（自动带 cookie token）。
- 视觉与交互：
  - 深色系工业控制台质感卡片，使用 `color-mix(in srgb, currentColor ...)` 保证亮暗主题可读；青绿（`#35e0a0`）在线 / 琥珀（`#f5a623`）总闸未开 / 红（`#e05a5a`）故障状态灯带呼吸微动画；等宽字体 URL 与命令框；圆角玻璃卡片 + 细边框 + 悬停过渡；响应式网格。
  - 顶栏状态条：MCP 服务状态、`mcp.enabled` 总闸状态（附「开启 MCP 集成」按钮）、会话数、工具数、累计调用。
  - 操作按钮：启动 / 停止 / 重启、复制 MCP URL、复制接入令牌（带掩码切换）、轮换令牌（二次 `confirm`）。
  - 客户端配置 Tab 切换（Claude Code / Codex / stdio 直连），每 Tab 等宽 `<pre>` 预览 + 「复制配置」按钮（`navigator.clipboard` 降级 `textarea` 复制）。
  - 工具目录：分组折叠/筛选搜索框（输入实时过滤工具名与描述），点击工具名展开 `inputSchema` JSON 预览。
  - 托管模拟器影子实例表：端口、PID、API/Broker 端口、运行状态、创建时间。
  - 每 5s 自动刷新状态（面板卸载清理函数返回给 `registerPanel` / `mount` 清理定时器——参考 `rag-bridge` `mount(el)` 返回清理函数约定；同时注册 `ctx.hooks.on('client:destroy', cleanup)` 双保险）。

---

## 3. 共享工具 Catalog 契约（`mcp/catalog/`）

### 3.1 工具定义结构

```js
{
  name: 'aw_xxx',            // 仅 [a-z0-9_] 且禁止数字（兼容 test-aw-skills.mjs 的 /\baw_[a-z_]+\b/ 提取器！）
  group: 'agents',           // 分组 id，用于 tool_groups 过滤与文档/面板分组
  risk: 'read' | 'write' | 'destructive' | 'admin',
  description: '简明精确中文描述（含必填参数与返回要点，控制在 200 字内）',
  inputSchema: { type: 'object', properties: { ... }, required: [...], additionalProperties: false },
  timeoutMs: 30000,          // 可选
  annotations: { ... },      // 可选覆盖；默认由 risk 推导：read→readOnlyHint:true；destructive→destructiveHint:true；openWorldHint:false
  run: async (args, rt) => ({ content: [{ type: 'text', text }], isError?: boolean }),
}
```

**命名硬约束**：新工具一律 `aw_` 前缀且**不含任何数字**（`test-aw-skills.mjs` 用 `\baw_[a-z_]+\b` 扫描正文，若工具名含数字会被截断成幽灵工具导致测试红！保留既有 4 个 `ontology_*` 工具原名不动）。所有工具名全局唯一。

### 3.2 `rt` 运行时接口（由传输宿主注入，所有工具只依赖以下接口）

| 成员 | 签名 / 形态 | 说明 |
| --- | --- | --- |
| `rt.request` | `async (method, path, { query, body, timeoutMs, auth = true } = {}) => { ok, status, data, message }` | **新工具首选**：永不因 HTTP 4xx/5xx/网络异常抛异常，统一返回结果对象；自动信封解包（`code`+`data` 解 `data`）；`path` 以 `/api/` 开头 |
| `rt.callPlatform` | `async (method, path, body, { timeoutMs, auth } = {}) => { ok, status, data, message }` | 与旧 `apiCall` 同签名，供迁移的 legacy 工具使用 |
| `rt.login` | `async (email, password) => { ok, user?, message? }` | 登录平台并写入本会话 `rt.token` / `rt.user` |
| `rt.token` / `rt.user` | 可读写属性 | 当前会话平台凭证（`rt.login` 或透传 Bearer 写入） |
| `rt.env` / `rt.cwd` | 对象 / 字符串 | 环境变量与 cwd（legacy 发现逻辑用） |
| `rt.isMcpEnabled` | `() => boolean` | 平台 MCP 总闸（3s 缓存） |
| `rt.discoverReport` | `async () => { hit, candidates }` | `aw_status` 用：返回 `{ hit: { base, port, source, health }, candidates }` |
| `rt.statusExtra` | `() => object` | `aw_status` 合并字段：`transport`, `plugin`, `mcpUrl`, `mcpPort`, `exposedTools`, `totalTools` 等 |
| `rt.host` | 对象 | `{ simManager, simShadowRoot, projectPluginsDir, touchPluginState, canWritePluginFiles(), allowSharedSimWrite() }` |

`helpers.mjs` 统一导出：
- `obj(properties = {}, required = [], extra = {})`（默认 `additionalProperties: false`）
- `s(desc, type='string')`、`n(desc)`、`i(desc)`、`b(desc)`、`arr(desc, items)`、`en(desc, values)`（enum 类型自动按首值类型推断，可传 `type`）
- `enc(v)`（`encodeURIComponent(String(v))`，所有路径参数必须经 `enc`）
- `omit(obj, ...keys)`、`pick(obj, keys)`、`queryOf(obj)`（跳过 `undefined`/`null`，保留 `0` 与 `false`）
- `ok(data)`、`fail(msg)`、`needConfirm(args, label)`（当 `args.confirm !== true` 返回 `fail('需显式传 confirm: true 确认...')`，否则返回 `null`）
- `rest(method, pathOf, opts)` 声明式工厂：
  - `opts.query`：要放进 query 的参数 key 数组（自动从 body 排除）；
  - `opts.omit`：除路径参数外还需从 body 排除的 key 数组（如 `confirm`、`id`——`rest` 自动从 body 排除字符串/函数 `pathOf` 中用到的 `${...}`? 不依赖正则猜测，显式规定：`opts.omit` 必须列出所有路径参数与 `confirm`；为防遗漏，`rest` 默认把 `confirm` 从 body 排除！同时提供 `opts.pathKeys` 数组声明路径参数，自动从 body 排除并做遗漏检查——**约定：`rest` 的 `opts.pathKeys` 为必填路径参数 key 列表（无则 `[]`），`opts.query` 为 query 参数 key 列表，body 默认 = 其余参数去掉 `confirm`；DELETE/GET 默认 body=undefined 且未显式指定 `query` 时把所有参数放 query**）。这套默认规则让 PATCH/POST 自动得到干净 body、GET/DELETE 自动得到干净 query，子任务极难写错。

### 3.3 大响应保护

`lib/mcp-server.mjs` 在 `tools/call` 统一包装结果：
- 若返回 `content[0].text` 长度超过 `maxResultChars`（默认 100,000 字符）：
  - 若解析为 JSON 对象且含数组字段（如 `samples`, `items`, `data`, `results`, `list`, `rows`），二分截断该数组至预算内，附加 `_truncated: { field, total, returned, hint: '结果过大已截断，请用 limit/from/to/过滤参数缩小范围' }` 重新序列化；
  - 否则硬截断并包成 `{ truncated: true, text: '...' }`。
- 保证永不把超大时序/审计数组原样灌进外部模型上下文。

---

## 4. 工具域清单与边界

### 4.1 保留的 legacy 工具（44 个左右，原名原参原行为）

完整从 `mcp/aw-mcp-server.mjs` 平移到 `mcp/catalog/legacy-tools.mjs`（仅把直接调用 `apiCall(state,...)` 改为 `rt.callPlatform(...)`，`aw_status` 改为组装 `rt.discoverReport()` + `rt.statusExtra()`，`aw_login` 用 `rt.login`）：
`aw_status`, `aw_login`, `aw_line_list/create/start/stop`, `aw_product_create`, `aw_recipe_create/list/update/mark_good`, `aw_dcw_snapshot/create/write/read`, `aw_param_list/write/read`, `aw_daq_create/controller/samples`, `aw_channel_list/create`, `aw_channel_template_list/instantiate`, `aw_team_provision`, `aw_agent_tool_bind/invoke`, `aw_twin_profile_get/patch`, `aw_task_create/list`, `aw_model_list/promote`, `aw_optimization_judge`, `aw_plugin_list/toggle`, `aw_request`, `ontology_scene_inspect`, `ontology_node_neighbors`, `ontology_rule_explain`, `ontology_version_compare`。
其中：
- `aw_team_provision` 修一处旧实现的边界：除 lead/worker 外支持可选 `extraMembers` 数组；原有默认参数行为不变。
- `aw_request` 保留（`path` 必须 `/api/` 开头、method 白名单），额外拒绝 `/api/system/shutdown`（防止外部模型误关宿主本身；其他行为不变，既有测试已断言该守卫兼容）。

### 4.2 新增工具分组（不重复 legacy 名称）

- **`agent-config.mjs` → `buildAgentConfigTools()`（group `'agents'` / `'skills'`）**
  Agent 全局定义 CRUD：`aw_agent_list`, `aw_agent_get`, `aw_agent_create`, `aw_agent_update`, `aw_agent_delete`(confirm)；
  引擎与 LLM 模型目录：`aw_harness_list`(`/api/workshop/harnesses`), `aw_harness_models`(`/api/workshop/harnesses/:id/providers`)；
  全局个性化视图：`aw_agent_personalization_get`(`/api/workshop/agent-personalization`)；
  Agent Prefab：`aw_prefab_list`(`/api/workshop/agent-prefabs`), `aw_prefab_catalog`(`/catalog`), `aw_prefab_templates`(`/templates`), `aw_prefab_create`, `aw_prefab_update`, `aw_prefab_delete`(confirm), `aw_prefab_publish`；
  平台受管 Skill（`group: 'skills'`）：`aw_skill_list`(`/api/system/skills`), `aw_skill_discover`(`/api/system/skills/discover`), `aw_skill_import`(`/import` admin), `aw_skill_toggle`(`PATCH /api/system/skills/:id` `{enabled}`), `aw_skill_file`(`GET /api/system/skills/:id/file` — 先读源码确认 query 参数名)。
- **`team-config.mjs` → `buildTeamConfigTools()`（group `'teams'`）**
  `aw_team_list`, `aw_team_get`, `aw_team_create`, `aw_team_update`, `aw_team_delete`(confirm), `aw_team_members`, `aw_team_member_add`, `aw_team_member_remove`(confirm, DELETE `/teams/:id/members/:agentId`), `aw_team_deploy`, `aw_team_plugins_get`, `aw_team_plugins_put`；Agent 工具绑定管理：`aw_agent_tool_bindings`(GET `/agent-tools/bindings`), `aw_agent_tool_unbind`(DELETE `/bindings/:id`, confirm), `aw_agent_tool_binding_patch`(PATCH `/bindings/:id` 改 mode), `aw_agent_tool_grant`(POST `/grant`), `aw_agent_tool_revoke`(POST `/revoke`)。
- **`channel-config.mjs` → `buildChannelConfigTools()`（group `'channels'`）**
  频道 CRUD 与策略：`aw_channel_get`, `aw_channel_update`(PATCH 含 `llm{provider,model,effort}`/`channelMode`/`lineId`? 注意 `lineId` 走 `aw_channel_line_bind` PUT `/line`，先读 schema 别混), `aw_channel_delete`(confirm), `aw_channel_execution_mode`, `aw_channel_line_bind`(PUT `/line`), `aw_channel_products_get`, `aw_channel_products_put`(PUT `/products` 配方绑定), `aw_channel_plugins_get`, `aw_channel_plugins_put`(PUT `/plugins` `[{name,enabled}]`), `aw_channel_tools_get`, `aw_channel_tools_put`(PUT `/tools` mode/all/selected 按源码 schema), `aw_channel_tools_reset`；
  成员配置：`aw_channel_agents`, `aw_channel_agent_add`(POST `/agents`), `aw_channel_agent_update`(PATCH `/agents/:agentId` name/harness/config/enabled/reason), `aw_channel_agent_remove`(DELETE confirm), `aw_channel_agent_stop`(POST `/stop`), `aw_member_llm_bind`（组合：先 GET `/channels/:id` 或 `/agents` 拿成员现有 `config`，深合并 `{ provider, model }` 再 PATCH，防覆盖 `modelRef`/`homeX` 等键——先读成员列表返回结构确认 `config` 字段），`aw_member_personalization_get`, `aw_member_personalization_patch`（strict 四字段 `customInstructions{enabled,text}`, `memory`, `knowledge`, `disabledTools`——工具 Schema 明确四个字段均必填或 `bodyOf` 先读 GET 补默认值再合并！实现为读-合并-写，避免 strict zod 400），`aw_member_range_patch`, `aw_member_position_patch`, `aw_member_prefab_patch`, `aw_member_rotate_token`(POST `/rotate-token`, confirm)；
  空间与消息辅助：`aw_workspaces_list`, `aw_workspaces_create`（若放 Job D `system-tools.mjs` 则此处不放，**固定归 Job D**，避免重名）。
- **`line-config.mjs` → `buildLineConfigTools()`（group `'lines'` / `'recipes'`）**
  产线：`aw_line_get`, `aw_line_update`(PATCH `/dcw/lines/:id` 支持 `simulated` 等读 schema 确认的字段), `aw_line_delete`(confirm), `aw_line_permissions_get`, `aw_line_permissions_put`；
  产品：`aw_product_update`, `aw_product_delete`(confirm)（产品列表经 `aw_dcw_snapshot` 的 `products` 或 `aw_product_list` 从 `GET /dcw` 快照提取——实现 `aw_product_list` 调 `GET /api/workshop/dcw` 提取 `products` 并支持 `lineId` 过滤，最可靠）；
  配方与批次：`aw_recipe_versions`, `aw_recipe_apply`, `aw_recipe_revert`, `aw_recipe_rollback_good`, `aw_recipe_delete`(confirm), `aw_runs_list`(GET `/dcw/runs` query), `aw_run_data`(GET `/dcw/runs/:id/data`), `aw_run_close`(POST `/dcw/runs/:id/close` — 数据集构建前关批次必需)；
  优化记录：`aw_optimizations_list`(GET `/dcw/optimizations`), `aw_optimization_get`(GET `/dcw/optimizations/:id`), `aw_optimization_rollback`(POST `/dcw/optimizations/:id/rollback`, confirm)。
- **`node-config.mjs` → `buildNodeConfigTools()`（group `'nodes'`）**
  DAQ：`aw_daq_list`(GET `/daq` 支持 query), `aw_daq_get`(GET `/daq/:id`), `aw_daq_update`(PATCH `/daq/:id` — driver/driverConfig/min/max/unit/decimals/warnLow/warnHigh/intervalMs/semantics 等按源码 schema，割接真实设备关键), `aw_daq_delete`(confirm), `aw_daq_test`(POST `/daq/:id/test`), `aw_daq_test_driver`(POST `/daq/test-driver` `{driver, driverConfig}` — 连通性预检核心), `aw_daq_frames`(GET `/daq/:id/frames` — 向量/图像帧元数据), `aw_daq_export`(GET `/daq/export` 或 `/export/:id` 读源码后封装最稳一种), `aw_daq_alarms`, `aw_daq_alarm_ack`(POST `/daq/alarms/:id/ack`)；
  DCW：`aw_dcw_get`(GET `/dcw/:id`), `aw_dcw_update`(PATCH `/dcw/:id`), `aw_dcw_delete`(confirm), `aw_dcw_test`(POST `/dcw/:id/test`), `aw_dcw_test_driver`(POST `/dcw/test-driver`), `aw_dcw_journal`(GET `/dcw/journal` — V6 审计), `aw_dcw_rollback`(POST `/dcw/journal/node/:nodeId/rollback`, confirm), `aw_dcw_controller`(POST `/dcw/controller` 读 schema)；
  参数映射：`aw_param_create`(POST `/dcw/params`), `aw_param_update`(PATCH `/dcw/params/:id` — 限界/stepLimit 治理), `aw_param_delete`(confirm)。
- **`mes-config.mjs` → `buildMesConfigTools()`（group `'mes'`）**
  `aw_mes_test_read`(POST `/dcw/mes-test-read` — mes-rest 预检), `aw_mes_points`(GET `/mes/points`), `aw_mes_templates`(GET `/mes/templates`), `aw_mes_template_create`(POST `/mes/templates`), `aw_mes_preview`(POST `/mes/preview`), `aw_mes_secrets_list`(GET `/mes/secrets` 不含明文), `aw_mes_secret_put`(PUT `/mes/secrets/:ref` — 读 schema 确认 body `{value}` 或 `{token}`), `aw_mes_secret_delete`(DELETE `/mes/secrets/:ref`, confirm), `aw_mes_bridge`(POST `/mes/bridge` 读 schema 评估副作用，若是危险/不适用则跳过并在模块说明), `aw_mes_datasets`(GET `/mes/datasets`)。
- **`onboarding-flows.mjs` → `buildOnboardingFlowTools()`（group `'onboarding'`）**
  移植 `scripts/onboarding/` 已验证组合逻辑，全部经 `rt.request`：
  - `aw_onboarding_provision`：产线供给（建线/复用测试线 PATCH `simulated:true` → DAQ/DCW 节点逐个建，支持按名字幂等复用或跳过 `onExisting: 'skip'|'reuse'|'error'` 默认 `'skip'` → `mes-rest` 配置规范化（复刻 `provision-line.mjs` 的字符串化规则）→ 产品/配方创建或 PATCH 参数 → `daq/controller start` → 可选 `line start`（默认 false 由调用方显式决定））→ 返回 `{ lineId, dcw: {名:id}, daq: {名:id}, productId, recipeId, recipeParamMap }`。
  - `aw_channel_forge`：频道锻造（模板实例化或复用 `channelId` → PATCH `channelMode`/prompt/plugins → `PUT /products` → 解析成员与 `$DAQ:name`/`$DCW:name`/`$RECIPE`/`$PARAM` 绑定引用 → `agent-tools/bindings` 首绑默认 `manual` → 可选产线 `PUT /permissions` grant → 去重下发 seedTask）→ `{ channelId, agents, bindings, seedTaskId }`。
  - `aw_line_verify`：产线 V1–V6 验收。`mode: 'readonly' | 'test-write'`（默认 `readonly`）；**硬安全门**：执行任何测试写（V2 越界写、V3 合法写回环、冒烟 HITL 自动裁决）前，代码必须 `GET /dcw/lines/:id` 验证该线 `simulated === true`（或线名带 `PROTO-`/测试标记且 `simulated` 真），否则对应项返回 `verdict: 'skipped', reason: 'physical-or-unverified-line'`；`test-write` 还需 `confirmTestWrite === true`。V1 数采落库（samples 非空且时间新鲜）、V2 越界拒（仅测试线，验证 HTTP 400 或写被拒并点名约束层）、V3 合法写回读一致（仅测试线 + stepLimit 内小步）、V4 绑定与四层限界剖面（`params?limits=1`）、V5 配方与在跑批次检查、V6 `journal` 写审计非空/基线保护检查（只读）。输出 `{ lineId, simulated, mode, summary: {pass, fail, skipped}, checks: [{ id:'V1'.., verdict, detail }] }`。**工具内不做任何平台自动 HITL 批准**，除非显式参数 `smokeHitl: true` 且线已验证 `simulated===true` 且 `confirmTestWrite===true`。
- **`sim-tools.mjs` → `buildSimTools()`（group `'sim'`）**
  配合 `mcp/sim-manager.mjs` 与 `mcp/sim-twin.mjs`：
  - 进程托管：`aw_sim_status`（目标可达性 + `/api/attestation` + 节点摘要 + 全部托管实例）、`aw_sim_start`（自动分配或指定安全端口，影子复制+端口重映射+nonce 注入+broker 同进程守卫+归属自证）、`aw_sim_stop`（仅停 nonce 与 PID 双重匹配的托管实例，confirm）。
  - 模拟器操作面：`aw_sim_nodes_list`, `aw_sim_node_get`（从 list 按 id 过滤）, `aw_sim_node_create`, `aw_sim_node_update`, `aw_sim_node_delete`(confirm), `aw_sim_node_control`(`action: 'start'|'stop'`), `aw_sim_signal_manual`, `aw_sim_signal_strategy`, `aw_sim_export`（`/api/nodes/:id/export` 真值 `driverConfig`）, `aw_sim_presets_list`, `aw_sim_preset_blueprint`（dry-run 只读预览）, `aw_sim_preset_apply`（`confirm: true` 必填；对非托管实例必须 `allowSharedSimWrite()` 或目标是托管实例，且整包替换型 `film-line`/`cast-film-physics`/`biax-line` 在非托管实例上一律拒绝）。
  - 目标选择统一约定：`{ port }` 表示托管模拟器（自动取 `http://127.0.0.1:<port>` 并优先校验归属），`{ simBase }` 表示任意显式模拟器 URL；两者都不传用 `sim_default_base`（默认 `:4010`）。**区分读与写**：只读（status/nodes_list/get/export/presets/blueprint）允许指向共享实例；模拟器写操作若目标是共享默认实例，要求 `allowSharedSimWrite()` 或显式非默认 `simBase` + `confirm: true`（在工具描述中写清，避免外部 Agent 误改共享产线）。
  - `aw_sim_twin_build`：`{ mode: 'from-platform'|'blueprint', lineId?, blueprint?, dynamics?, simBase?, port?, autoStart?: boolean, livenessCheck?: boolean, livenessTimeoutMs?: number, includeExports?: boolean }`。`autoStart` 默认在指定了 `port` 或 `simPort` 且未给 `simBase` 时为 true（自动拉起托管影子）；支持 `port` 省略 + `autoStart: true` 自动分配空闲影子端口。先用 `sim-twin.mjs` 纯函数构造并**预检全部 follows 引用/端口/协议**，有未解析引用直接 `fail` 且不写任何设备；物化后活性自检（首拍 `state.v` 保护已在 hook 内），返回 `{ simBase, managed, port, brokerPort, devices, liveness, exports? }`（`exports` 给精简 `{ deviceId, items: [{ signal, driver, driverConfig, unit, min, max }] }`）。
- **`project-tools.mjs` → `buildProjectTools()`（group `'projects'`）**
  覆盖 `/api/workshop/projects...`：list/get/create/update/channels(get/add/remove)/deliverables(list/add/update/waive)/work-items(list/add/update/get/dispatch/retry/cancel)/`aw_project_lifecycle`(`action` enum `activate|pause|resume|complete|archive|continue|reconcile`)/plan_request_approval/approvals(list/decide)/observability/report/events/ledger/health/snapshot/results(list/submit/review/request-acceptance/supersede)/members(list/add/remove)/`aw_project_instantiate`(POST `/projects/instantiate`)/`aw_project_blueprints_list`、`aw_project_blueprints_create`（全部先读对应 route 文件 zod schema）。
- **`governance-tools.mjs` → `buildGovernanceTools()`（group `'governance'`）**
  `aw_hitl_pending`, `aw_hitl_history`, `aw_hitl_respond`（描述明确：仅允许裁决隔离测试线测试卡；生产审批必须人类在界面裁决，工具不会也不应绕过身份检查），`aw_approvals_list`, `aw_approval_decide`, `aw_agent_tool_approvals`, `aw_agent_tool_approval_decide`, `aw_permissions_list`, `aw_permissions_put`（PUT `/api/workshop/permissions` `{userId, grants:[{lineId, mode}]}`），`aw_audit_list`（GET `/api/workshop/audit` query），`aw_ops_logs`（GET `/api/workshop/ops-logs`），`aw_exception_requests_list`, `aw_exception_request_create`, `aw_exception_request_decide`, `aw_exception_request_execute`（先读 schema，注意 `assertNotAgentToken` 用户 token 可过）。
- **`aml-tools.mjs` → `buildAmlTools()`（group `'aml'` / `'ontology'`）**
  AML datasets（create/list/get/preview/delete/update）、jobs（create/list/get/logs/cancel/retry）、models（get/patch/predict/delete，legacy 已有 list/promote 不重复）、training-plans（list/create/get/patch/train/delete）、`aw_aml_overview`(`/aml`)、`aw_aml_twin_providers`(`/aml/twin/providers`)、`aw_aml_experiments`；设备资产孪生 `/api/workshop/device-twins` CRUD + `control` + `telemetry`（`aw_device_twin_*` 前缀）；本体写生命周期基础工具（先读 `.ts` 无后缀文件的方法分支与 body）：`aw_ontology_list`(GET `/api/workshop/ontology`), `aw_ontology_versions`(GET `/versions/:ontologyId`), `aw_ontology_draft_get`, `aw_ontology_draft_validate`, `aw_ontology_draft_compile`, `aw_ontology_draft_publish`（均为用户 token 身份、产线 grant 与审批链原生约束）。
- **`system-tools.mjs` → `buildSystemTools()`（group `'ops'`）**
  `aw_system_health`（聚合 `/api/health` + `/api/workshop/runtime` + `/api/system/monitor` 容错合并，任一非关键子项失败不拖垮整体）、`aw_tools_list`（GET `/api/workshop/tools` — T4 工具注册表）、`aw_tool_detail`（GET `/api/workshop/tools/:name`）、`aw_agent_tools_list`（GET `/api/workshop/agent-tools/list`）、`aw_plugin_get`（GET `/api/workshop/plugins/:name`）、`aw_workspaces_list`（GET `/api/workshop/workspaces`）、`aw_workspaces_create`（POST `/workspaces`）、`aw_messages_list`（GET `/channels/:id/messages`）、`aw_message_send`（POST `/channels/:id/messages` —— 读 body schema 后封装，用于向频道发工作消息 fallback）、`aw_sessions_list`（GET `/channels/:id/sessions`）、`aw_mailbox_list`（GET `/api/workshop/mailbox/all`）、`aw_settings_get`（GET `/api/system/settings` 脱敏/节选非敏感运行配置？`system/settings` 是否含敏感值——插件 token 类 description 字段可能含用户填的 token！**安全规则**：`aw_settings_get` 返回时把所有 key 含 `token|password|secret|key` 的值替换为 `'***'` 脱敏！并设 `risk: 'read'`）、`aw_settings_patch`（PATCH `/api/system/settings` `{ override }`，`risk: 'admin'`，描述提醒只传非密配置键，密码/token 建议走专门工具或设置页）。
- **`plugin-dev-tools.mjs` + `mcp/plugin-dev.mjs` → `buildPluginDevTools()`（group `'plugin-dev'`）**
  `aw_plugin_scaffold`（生成合规 `index.mjs`/`client.mjs`/`i18n.json`/`README.md` 模板到 project 目录）、`aw_plugin_write_file`（写其中单个文件）、`aw_plugin_read_file`（读 project 插件目录内这 4 个白名单文件）、`aw_plugin_reload`（touch `plugins-state.json` 的 `updatedAt` 与 mtime 触发热重载，约 1.2s 后返回最新插件清单与 failures）。
  安全红线（写进 `plugin-dev.mjs` 代码）：
  1. 必须 `rt.host.canWritePluginFiles()` 为 true 且 `args.confirm === true`（read/reload 除外：read 只需在 project 目录内白名单，reload 需 confirm 或无需 confirm 但只 touch 状态文件不改启停——reload 不需 confirm，描述说明会触发全量插件热重载）；
  2. 校验当前平台用户为 admin（`GET /api/users/me` 检查 `role`）；
  3. 插件名 `^[a-z][a-z0-9-]{1,31}$`；文件相对路径白名单 `^(index\.mjs|client\.mjs|i18n\.json|README\.md)$`；
  4. `realpath`/`resolve` 双重 containment 检查（防 symlink 逃逸出 projectPluginsDir），拒绝覆盖已存在的 `builtin` 作用域同名插件（查 `GET /api/workshop/plugins` scope），**拒绝写 `mcp-adapter` 自身**（防自断 MCP 通道）；
  5. `.mjs` 写入前在 OS tmpdir 写临时文件执行 `node --check`（spawnSync 超时 10s，无 shell 拼接）语法预检，失败即不写目标文件；`i18n.json` 必须 JSON 合法；单文件 ≤256KB；
  6. 临时文件同目录 `writeFileSync` + `renameSync` 原子替换；写后自动 `touchPluginState()`（mtime 变更，不改 disabled 数组）触发宿主热重载，返回 `reloaded: true` 与提示热重载约 1s 完成。

### 4.3 路由文件静态映射测试（杜绝幽灵端点）

`tests/mcp-catalog-contract.test.ts`（接入 `npm run test:unit` 的 `tests/*.test.ts`）：
1. 从 `server/api/**/*.ts` 扫描所有路由文件，解析 Nitro 文件路由规则生成 `{ method, pattern }` 集合：
   - `foo.get.ts` → `GET /api/foo`，`foo/index.post.ts` → `POST /api/foo`；
   - `[id]` → 单段参数占位符；
   - 无方法后缀（`ontology/index.ts` 等）：读取文件文本中出现的方法判断（或声明 `['GET','POST',...]` 按文件头注释/代码内 `method ===` 分支判定——测试里对无后缀文件提取源码中显式出现的 `'GET'|'POST'|'PATCH'|'PUT'|'DELETE'` 集合，并允许 catch-all `workshop/[...path].ts` 不算有效命中（它是 404 兜底！匹配到 catch-all 的必须算失败！））。
2. 对每个 catalog 工具，若标记了 `routeMeta: { method, path }`（由 `rest` 工厂在静态可判定路径时自动附加 `routeMeta` 或在每个 `rest` 调用传固定模板字符串如 `` `/api/workshop/dcw/${'{id}'}` `` —— 更简单：给 `rest` 增加可选参数 `route` 形如 `'PATCH /api/workshop/daq/:id'`，工具构建时把真实参数替换执行，测试直接拿 `route` 字符串与 Nitro 路由集合比对！），强制断言：
   - **所有通过 `rest` 声明的工具都必须有 `route` 元数据且命中真实路由文件**；
   - 手写 `run` 的工具若用 `rt.request`/`apiCall` 固定路径，可用辅助 `routeOf(method, template)` 导出 `routes` 数组供测试核验（要求每个模块导出 `export const routeContracts = [{ tool, method, path }]` 或在 tool def 上放 `routes: [{ method, path }]`——**统一放在 tool def 的 `routes` 字段**：`rest` 自动写入 `routes: [{ method, path: 模板路径（含 :param） }]`，手写工具自己声明 `routes`。测试断言每个工具除 `aw_status`/`aw_login`/`aw_sim_*`（打模拟器非平台路由）/`plugin-dev` 文件工具外，`routes` 非空且全部命中 Nitro 非 catch-all 路由，且 `method` 匹配！）。这一条机械规则把“路径拼错、把 PATCH 写成 PUT、漏 `/api` 前缀”在离线单测阶段 100% 抓出。

---

## 5. 影子模拟器托管设计（`mcp/sim-manager.mjs`）

### 5.1 端口数学窗口（硬编码校验）

- 内置 MQTT broker 端口公式：`brokerPort = 18830 + (simPort - 4010) * 1000`（与 `sim-twin.mjs` / `bench/lib/sim.mjs` / 技能文档一致）。
- 预设硬编码端口重映射公式：`mappedPort = basePort + (simPort - 4010) * 1000`，基准端口集合 `{5840, 15040..15999, 16040..16999}`（最小为 OPC UA `5840`）。
- 约束：`brokerPort ∈ [1024, 65535]` 且 `5840 + (simPort - 4010)*1000 >= 1024`：
  - 下界：`simPort >= 4006`（4006 → broker 14830、OPC UA 1840）；
  - 上界：`simPort <= 4056`（4056 → broker 64830；4057 → 65830 溢出）。
- **合法窗口：`[4006, 4056]` 整数且 `!== 4010`**（共享模拟器端口，永不作为托管影子启动目标）。默认自动分配顺序：`4011..4056` 再 `4006..4009` 首个 API 与 broker 端口均空闲者。
- 若后续源码 remap 或节点 `config` 声明了其他协议端口（如 blueprint 自定义 `dev.port`），`aw_sim_twin_build` 预检所有 `port` 在 `1024..65535` 内、彼此不重复、不与 `simPort`/`brokerPort` 冲突，且优先绑 `127.0.0.1`。

### 5.2 影子目录与依赖

- 默认 `shadowRoot`：插件传 `join(ctx.dataDir, 'sim-shadows')`（即 `<configRoot>/data/plugins/mcp-adapter/sim-shadows`）；stdio 默认 `join(os.homedir(), '.AgentWorkShop', 'sim-shadows')`（或 env `AW_SIM_SHADOW_ROOT` 覆盖）。每个实例目录 `<shadowRoot>/sim-<port>`。
- `simSourceDir` 解析顺序：显式传入 / 插件设置 `sim_source_dir` > env `SIM_DIR` / `PLC_SIM_DIR` > 相对模块位置 `<pkgRoot>/plc-node-simulator`（`new URL('../plc-node-simulator', import.meta.url)`）> `<cwd>/plc-node-simulator`。必须存在 `src/server/index.ts` 与 `node_modules`。
- 影子准备（幂等，源 mtime stamp + 端口变化才重拷）：
  - 拷贝 `package.json`、`tsconfig.json`、`src`、`web`（若存在）到影子目录（排除 `node_modules`、`data`、`.git`）；
  - 对 `src/**/*.ts` 执行纯函数端口重映射与环回绑定替换（与 `bench/lib/sim.mjs` `transformShadowSource` 等价逻辑，**但去掉仅 Windows 的监听器检查耦合**，纯字符串处理跨平台可用；若某 marker 在新版源码找不到，仅当正则存在时才替换或给出明确告警日志——注意 `transformShadowSource` 原实现在 marker 不匹配时会 throw，保留 throw 更安全，防“以为改了环回其实没改”——保留严格 throw，因为我们已核对当前源码 marker 存在）；
  - `node_modules` 逐项创建 junction（Windows `'junction'`、POSIX `'dir'`）指向 `realpathSync(src/node_modules/<entry>)`（含 `@scope` 目录整体 junction）；
  - `data/` 目录保留（重启影子可恢复节点配置；`fresh: true` 时清空重建空 `{"nodes":[]}`）。
- Spawn：
  - `tsx` loader 路径从 `<simSourceDir>/node_modules/tsx/dist/loader.mjs`（realpath）或 `<pkgRoot>/node_modules/tsx/dist/loader.mjs` 解析，缺失时报清晰错误。
  - `spawn(process.execPath, ['--import', pathToFileURL(tsxLoader).href, join(shadowDir, 'src', 'server', 'index.ts')], { cwd: shadowDir, shell: false, detached: process.platform !== 'win32', stdio: ['ignore', logFd, logFd], env: { ...process.env, NO_PROXY: '127.0.0.1,localhost', no_proxy: '127.0.0.1,localhost', HTTP_PROXY: '', HTTPS_PROXY: '', SIM_PORT: String(port), SIM_HOST: '127.0.0.1', MQTT_BROKER_PORT: String(brokerPort), AW_SIM_ATTEST_NONCE: nonce } })`（`logFd` 指向 `<shadowDir>/server.log` 追加流，便于排障；父进程关闭自身 fd 句柄副本）。
- 就绪与归属证明：
  - 轮询 `GET http://127.0.0.1:<port>/api/attestation`（超时 2s，最多等 60s），要求 `code === 0`（或直接对象兼容）且 `data.nonce === nonce` 且 `Number(data.pid) === child.pid`；同时确认 broker 已起（broker 与 API 同进程，由同一 `data.pid` 证明归属）；
  - 若超时，保留日志尾部 20 行进错误信息并尝试清理**本次刚 spawn 的 `child.pid`**（不碰他人进程）。
- 注册表持久化：`<shadowRoot>/registry.json`（`{ [port]: { port, brokerPort, pid, nonce, shadowDir, simBase, startedAt } }`）。插件热重载重新 `setup` 时新建 `SimManager` 实例，构造/首次 `list()` 时惰性 `reconcile()`：对注册表每条记录请求 `/api/attestation`，`nonce` 与 `pid` 匹配则恢复为 `managed & running`；端口无响应则标记 `stopped`；**nonce 不匹配说明端口被别人占了，标记 `conflict` 并绝不操作该进程**。
- 停止纪律：
  - 只接受注册表内且当前实时 `/api/attestation` 返回 `nonce === rec.nonce && pid === rec.pid` 的实例；
  - Windows：`spawnSync('taskkill', ['/PID', String(rec.pid), '/T', '/F'])`（不拼字符串 shell）；
  - POSIX：先 `process.kill(-rec.pid, 'SIGTERM')`（进程组），3s 未退再 `SIGKILL`（并 `process.kill(rec.pid)` 兜底）；
  - 停止后轮询端口关闭，更新 registry 状态为 `stopped`。**永远不支持按端口杀非注册进程**。

### 5.3 孪生纯函数模块（`mcp/sim-twin.mjs`）

从 `scripts/onboarding/sim-twin.mjs` 提炼并改进：
- `lagHook(spName, tau, noise, fallback)` / `causalHook(d, fallback, nominals, nameById)` / `wanderHook(mid, span)`：
  - 保留首拍 `state.v` fallback 防 NaN 保护；
  - `causalHook` 对 `follows[].sp` 按 `nameById`（id→name）或 `nominals`（按 name 键）双解析；**预检阶段汇总所有 `unresolved` 引用**，非空直接抛 `Error`（含清单），**绝不写入退化死动力学的设备**（修复旧脚本只记 `ok(false)` 却仍 `POST /api/nodes` 的缺陷！）；
  - hook `code` 长度 ≤20000、不得含 `import|require|process|globalThis`（与模拟器 `compileHook` 黑名单一致，提前预检，避免 POST 200 后运行期才炸）；
  - 注意信号名含 `'` 单引号时注入 `vars['...']` 的转义：统一用 `JSON.stringify(String(spName))` 代替手写 `'${spName}'`，消除名字带引号/反斜杠导致 hook 语法错误的隐患（这是顺手修掉的另一个真实坑！）。
- `fromPlatformNodes({ dcwNodes, daqNodes, dynamics = {} })`：与旧模式 A 一致（协议族归并 modbus-tcp/modbus-rtu/mqtt，其余归 modbus-tcp；剥 `PV|实测|实际|回读|值` 后缀匹配同名 SP；`dynamics` 可按信号名覆盖 `base/tau/noise/follows`）。
- `fromBlueprintSpec(bp)`：校验 `devices` 非空数组；每设备 `protocol ∈ ['modbus-tcp','modbus-rtu','mqtt','opcua','http']`；`signals` 非空；每信号 `min < max`（量程非法 fail-fast，呼应技能“缺量程禁止猜测”）；`kind` 默认 `id` 以 `-sp` 结尾为 `sp` 否则 `pv`；`sp` 的 `initial` 缺省取 `(min+max)/2`。
- `buildNodePayloads(devices, { mqttPort, startPort = 37540, simBase })`：生成模拟器 `POST /api/nodes` body（Modbus 寄存器 `40001 + i*2` 连续编址、MQTT `topics`/`commandTopic`/`commandSignalId`、OPC UA `opcVars`、HTTP `paths` 与 `format` 模板——完全对齐旧 `materialize` 已实测格式）；端口分配避开 `simPort`/`brokerPort` 及冲突，检查所有映射 listener 端口 ∈ `[1024,65535]`。

---

## 6. 与现有 `mcp/aw-mcp-server.mjs`、测试和文档门禁的兼容

1. `mcp/aw-mcp-server.mjs` 重构后**保留全部具名导出**：`createState`、`AuthRequiredError`、`LoginError`、`doLogin`、`apiCall`、`buildToolDefs`、`TOOL_DEFS`、`isMcpEnabled`、`handleMessage`、`runStdio`。
   - `buildToolDefs()` 返回共享 `buildCatalogTools()`（过滤规则与插件 `all` 相同的全量面，保证 `test-aw-skills.mjs` 和 `test:mcp` 的 `>=30 且唯一` 通过，且所有 skills 引用的工具都在其中）。
   - `createState(opts)` 保持 `{ env, cwd, base, port, source, token, user, loginError }` 形状，并给该 state 惰性挂上 `rt` 接口（`request`/`callPlatform`/`login`/`isMcpEnabled`/`discoverReport`/`statusExtra`/`host`——stdio `host` 使用与插件同款的 `SimManager` 与 `plugin-dev` 实现，`projectPluginsDir` 取 `<cwd>/.AgentWorkShop/plugins`，`canWritePluginFiles` 读 env `AW_MCP_PLUGIN_WRITE==='1'`，`allowSharedSimWrite` 读 env `AW_MCP_ALLOW_SHARED_SIM_WRITE==='1'`），因此 stdio 与 HTTP 插件工具能力完全一致！
   - `handleMessage(state, msg)` 保持原有 JSON-RPC 分发行为，但改为对 `state` 调 `buildRuntimeForState(state)` 缓存后的 `rt`（保证 `aw_login` 写入的 `token` 同步到 `state.token`），`tools/call` 门禁逻辑（`aw_status` 放行 + `isMcpEnabled(state)`）与异常转 `isError` 行为不变，并复用相同的大响应截断函数。
2. `scripts/test-aw-skills.mjs`：**无需修改其规则**——我们让适配后的 9 个 `skills/*/SKILL.md` 天然满足它的全部现有约束（工具全在 catalog、正文 ≤220 行、`### N.` ≥4、引用路径真实、7 个 `.agents/skills` 镜像字节一致、`mcpEnabled`/`系统设置 → MCP 集成` 前置段、红线与验收段齐全）。这是更干净的做法：升级 skills 去符合严规范，而不是放宽规范迁就 skills。
   - 注意 `REQUIRED_MIRRORS` 6 个必须存在，加上 `.agents/skills/` 现存 7 个目录，全部同步 `SKILL.md`（及同步对应 `references/` 目录保持一致）。
3. 文档：
   - `docs/mcp.md` 与 `docs/mcp.en.md` 更新：补充 `mcp-adapter` 内置插件（HTTP Streamable 直连、插件设置与面板、完整工具分组计数、stdio 共用 catalog 说明、模拟器托管安全规则）。
   - `docs/plugins.md` 与 `docs/plugins.en.md`：**只改内联文字**（把内置插件列表 `diag-bridge`、`rag-bridge`、`serial-bridge`、`twin-injection-default` 加上 `mcp-adapter`，以及内置示例段落顺带提一句），不增减标题/代码块，保持 `check-docs-sync.mjs` 的中英同构检查 100% 通过。
   - `package.json` `files` 数组加入 `"docs/mcp-adapter.md"` 与 `"docs/mcp-adapter-design.md"`（`mcp` 与 `server/plugins-builtin` 目录已覆盖新子文件）。注意 `package.json` 当前有用户未提交改动，只做精确的数组元素插入，不重排其他行。
   - 新增 `docs/mcp-adapter.md`（面向用户的权威使用手册：开启步骤、鉴权两种方式、各客户端配置、工具分组表、skills 安装与组合、安全红线、独立仓库地址说明）。

---

## 7. 9 个内置 Skills 适配方案与独立 Git 仓库

### 7.1 统一适配原则（仓库内 `skills/` 与独立仓库同源）

每个 `SKILL.md` 统一加入精简的“MCP 连接与工具命名约定”段（替换旧的本地脚本中心表述）：
- 工具命名：正文写 `aw_xxx`（不带前缀）；当外部 harness 将其显示为 `mcp__aw__aw_xxx` 或 `mcp__agentworkshop__aw_xxx` 时，按**末尾工具名**匹配调用，不要臆造不存在的本地函数。
- 连接方式优先级：
  1. 外部 harness 已配置指向 MCP 插件的 HTTP MCP（`http://127.0.0.1:<port>/mcp`）或 stdio `aw mcp` → 直接用 MCP 工具；
  2. 步骤 0 必调 `aw_status`：确认 `mcpEnabled === true`（若为 false 引导用户到 `系统设置 → MCP 集成` 或 MCP 插件面板开启，或设 `AW_MCP_ENABLED=true`，不绕过）、确认已鉴权（`authed` 或 `user` 非空；未鉴权先 `aw_login`）、读 `base`/`mcpUrl` 记录目标实例；
  3. 纯 MCP 模式（默认主路径）：所有业务操作走 MCP 一等工具/组合工具，**不要求 cwd 是 AWS 仓库、不依赖 `scripts/onboarding/*.mjs`、不直连 `:4010`**（模拟器读写也走 `aw_sim_*` MCP 工具，目标 URL 由 `port`/`simBase` 参数指定）。
  4. 可选本地加速路径（仅当确认当前工作区存在 AWS 源码仓库且用户允许跑本地脚本时）：把 `node scripts/onboarding/...` 放在 fenced `bash` 代码块中并明确标注“可选本地路径（非纯 MCP 模式跳过）”——这样既不丢本地老用户的一键脚本便利，又符合 `test-aw-skills.mjs` 的 inline 路径存在检查，也不会误导纯 MCP 外部 Agent。
- 保留每个 skill 的核心领域智慧（必问清单、四层限界、SP/PV 判定、`manual` 首绑、Gate A/B/C 三门人审、`SELF_APPROVAL_FORBIDDEN`、write_intent + HITL 双闸、60s/300s 节拍、beat 网格对齐、broker 端口偏移知识作为“排障解释”而非手算要求——因为现在 `aw_sim_start` 已代码强制窗口）。
- 行数控制：正文 ≤210 行（留 10 行余量），`### 0.` 至 `### N.` 编号步骤 ≥4（注意 `test-aw-skills.mjs` 正则 `^### \d+\.` 要求阿拉伯数字加点），含 `## 验收清单` 与 `## 治理红线`（或含红字段落），无 `TODO/FIXME/TBD`。
- 同步 `.agents/skills/<dir>/SKILL.md`（7 个已存在目录）字节一致，`references/` 一并同步。

### 7.2 各 skill 与 MCP 工具的映射重点

| Skill | 纯 MCP 主执行链（替代本地脚本硬依赖） |
| --- | --- |
| `aw-plc-sim-twin` | `aw_status` → `aw_sim_twin_build`（模式 A `lineId` 或模式 B `blueprint`，`autoStart:true` 自动拉起托管影子 + 活性自检 + export 返回）→ 或 `aw_sim_start` + `aw_sim_twin_build({simBase})` → `aw_daq_create`/`aw_dcw_create`（用返回的 `driverConfig`）接入平台 → `aw_daq_samples`/`aw_dcw_write`/`aw_dcw_read` 抽查 |
| `aw-line-onboarding` | 文档提炼+必问 → `aw_daq_test_driver`/`aw_mes_test_read`/`aw_dcw_test_driver` 连通预检 → `aw_sim_start`+`aw_sim_twin_build`（无真实端点时先建孪生）→ `aw_sim_export` 取真值 `driverConfig` → `aw_onboarding_provision`（或分步 `aw_line_create`/`aw_daq_create`/`aw_dcw_create`/`aw_product_create`/`aw_recipe_create`/`aw_line_update`）→ `aw_channel_forge`（或模板实例化+绑定）→ `aw_line_verify` → `aw_daq_export` 入库/导出验证 → 交接声明 |
| `aw-node-bind` | `aw_status` → `aw_daq_list`/`aw_dcw_snapshot` 盘点 → 绑定/重绑节点参数 `aw_dcw_create`/`aw_daq_create`/`aw_param_update`/`aw_daq_update` → `aw_recipe_create/update` → 频道/成员绑定 `aw_agent_tool_bind`/`aw_agent_tool_bindings` → 回环 `aw_param_read`/`aw_param_write`（限界内）与 `aw_daq_samples` |
| `aw-protocol-onboarding` | 协议矩阵识别 → 模拟端点 `aw_sim_start`+`aw_sim_twin_build` → `aw_sim_export` 取 `driverConfig` → `aw_daq_test_driver`/`aw_mes_test_read` 验证 → `aw_onboarding_provision` 建节点 → `aw_daq_samples`/`aw_daq_frames`/`aw_daq_export` 验证入库与导出 → 协议不支持时的插件兜底（`aw_plugin_scaffold`/`aw_plugin_write_file` + `aw_plugin_reload` + `aw_plugin_list`）→ 割接真实设备用 `aw_daq_update`/`aw_dcw_update` 只换 `driverConfig`（停线/快照/新批次纪律保留） |
| `aw-doc-to-project` | Gate A（澄清原文 `clarifications`）→ Gate B（五清单蓝图审签）→ `aw_sim_twin_build`（模式 B 影子孪生）→ `aw_onboarding_provision`/`aw_sim_export`/`aw_line_verify` → 多频道 `aw_channel_forge`（或模板实例化）→ Project 编组 `aw_project_create`/`aw_project_channel_add`/`aw_project_deliverable_add`/`aw_project_work_item_add`（依赖链 `dependsOn`）→ `aw_project_activate`/`aw_project_plan_request_approval`/`aw_project_approval_decide`（需 owner/admin 人类批准门如实处理）→ `aw_project_work_item_dispatch`/`aw_project_observability`/`aw_project_result_*` 验收链 → Gate C 投用裁决交人 |
| `aw-opt-channel` | `aw_channel_template_list`/`aw_channel_template_instantiate` → `aw_team_provision`/`aw_channel_agents` → `aw_agent_tool_bind`（探索/manual 治理）→ `aw_twin_profile_get/patch`（`optimizationMode`/`controlPolicy`/`boundModelId`）→ `aw_model_list`/`aw_model_promote`（AML 门禁）→ `aw_agent_tool_invoke`（`optimization_explore`/`mpc_optimize` 等）→ `aw_optimization_judge`/`aw_recipe_update` → 验收清单 |
| `aw-plugin-dev` | 读插件契约（`references/plugin-ctx-api.md` 保留并核正路径）→ `aw_plugin_scaffold`/`aw_plugin_write_file`（需平台开启 `plugins.mcp-adapter.enable_plugin_file_write` 或为 admin 且 `confirm:true`）或本地文件工具写 project 目录 → `aw_plugin_reload` → `aw_plugin_list`/`aw_plugin_get`（`enabled` 且宿主 `failures` 无本插件）→ `aw_tools_list` 验证 `ctx.omp.registerTool` 工具注册 → `aw_agent_tool_invoke` 或 `aw_request` 实测插件 API/工具 → 发布清单与 `ctx.onDispose`/driver 热重载语义 |
| `aw-system-acceptance` | 明确双执行模式：**本地源码模式**（Agent 有 shell 且 cwd 为 AWS 仓库）按 T0–T5 命令矩阵执行；**外部纯 MCP 模式**执行 MCP 实机验收子集（`aw_system_health` 栈健康与鉴权 401 探测、`aw_tools_list` 工具注册表统计与 `aw_plugin_list` failures 检查、`aw_line_*`/`aw_daq_*`/`aw_dcw_*`/`aw_param_*` 只读与限界负例、隔离模拟测试线的治理写回环、本体只读 `ontology_*`、AML `aw_model_list`/`aw_model_get` 门禁查询、`aw_channel_*`/`aw_project_*` 编排面只读核验），报告**必须逐项标注未执行的本地静态/单测/打包层为 NOT-RUN（未执行），不得宣称全量 T0–T5 通过**（诚实交付铁律） |
| `aw-live-acceptance-round` | L1 栈健康 `aw_system_health`/`aw_status` → L2 产线治理 `aw_line_*`/`aw_param_*`/`aw_hitl_*`（隔离测试线）→ L3 采集与数采 `aw_daq_controller`/`aw_daq_samples`/`aw_daq_frames` → L4 本体 `ontology_scene_inspect` 等 → L5 AML `aw_model_*`/`aw_aml_*` → L6 优化 `aw_twin_profile_*`/`aw_agent_tool_invoke`/`aw_optimization_judge` → L7 Project 编排 `aw_project_*` → L8 跨频道邮箱/消息 `aw_mailbox_list`/`aw_message_send` → 插件面 `aw_plugin_list`/`aw_tools_list` → 缺陷回归负例；需重启/杀进程项只在用户明确授权的隔离实例由本地维护流程执行，纯 MCP 不杀进程 |

### 7.3 独立 Git 仓库（`D:\codes\ABO\aw-mcp-skills`）

目录布局：
```
aw-mcp-skills/
├── .gitignore                  # node_modules, *.log, .DS_Store, tmp/
├── package.json                # name: "aw-mcp-skills", private:true, type:"module", scripts:{ test:"node scripts/validate-skills.mjs" }
├── README.md                   # 中文完整指南：是什么、前置条件、启用插件、mcp.enabled 总闸、四种客户端 MCP 配置、安装 skills 方法、9 个 skill 场景索引、安全红线、工具分组速查、纯 MCP vs 本地脚本边界
├── mcp-tools.json              # 导出时从真实 buildCatalogTools() 生成的 { generatedAt, count, tools:[{name,group,description,inputSchema,annotations}] }（供校验器与外部用户查阅；同时可作外部 MCP 工具参考文档）
├── configs/
│   ├── mcp.json                # 标准 Streamable HTTP mcpServers.aw 样例（占位 token，README 说明替换）
│   ├── codex-config.toml       # Codex config.toml 片段样例
│   └── stdio.mcp.json          # stdio 直连样例
├── scripts/
│   ├── validate-skills.mjs     # 零外部依赖自包含校验器：frontmatter/命名/描述/行数/编号步骤/红线/验收/至少3个工具且全部命中 mcp-tools.json/无 aw_ 幽灵工具/references 引用文件在本 skill 目录内存在
│   └── install.mjs             # 把 skills/* 复制安装到指定目标（--target claude|agents|qoder|cursor|opencode 或 --dest <dir>），支持 --project 当前目录或默认打印路径预览 + --force 覆盖确认，避免误覆盖用户已有同名目录
└── skills/
    └── <9 个 skill 目录>       # 完整复制（含 SKILL.md 与 references/）
```

Git 提交：
- `git init -b main` → 配置局部 user（仅当仓库未配置时设 `user.name`/`user.email` 为本地占位如 `AgentWorkShop Bot` / `mcp-skills@local`，不改全局 git config）→ `git add .` → `git commit`（本地提交，不 push）。
- 导出脚本 `scripts/export-mcp-skills.mjs` 在 AWS 仓库可重复执行（幂等同步 `skills/` → 目标仓库 `skills/`，刷新 `mcp-tools.json`，跑目标仓库 `scripts/validate-skills.mjs` 验证通过），这样以后 AWS 内 skills 更新可一键同步到独立仓库。

---

## 8. 并行下发作业划分（实施阶段）

主 agent 先完成共享底座并自测（子任务启动前必须就位）：
- `mcp/catalog/helpers.mjs`（含 `rest` 的 `pathKeys/query/routes` 自动处理与 `confirm` 剥离）
- `mcp/catalog/http.mjs`（`apiCall`/`doLogin`/`AuthRequiredError`/`LoginError` + `requestFromCaller`）
- `mcp/sim-twin.mjs` 的纯 hook 生成部分放 Job C 自己文件，主 agent 不与其冲突。

并行 4 个 Job（每个只写自己名下文件，不得改 `index.mjs`、`helpers.mjs`、他人文件）：
- **Job A**：`mcp/catalog/agent-config.mjs`（`buildAgentConfigTools`）、`mcp/catalog/team-config.mjs`（`buildTeamConfigTools`）、`mcp/catalog/channel-config.mjs`（`buildChannelConfigTools`）。
- **Job B**：`mcp/catalog/line-config.mjs`（`buildLineConfigTools`）、`mcp/catalog/node-config.mjs`（`buildNodeConfigTools`）、`mcp/catalog/mes-config.mjs`（`buildMesConfigTools`）、`mcp/catalog/onboarding-flows.mjs`（`buildOnboardingFlowTools`）。
- **Job C**：`mcp/sim-manager.mjs`（`SimManager` 等导出）、`mcp/sim-twin.mjs`（孪生纯函数）、`mcp/catalog/sim-tools.mjs`（`buildSimTools`）。
- **Job D**：`mcp/catalog/project-tools.mjs`（`buildProjectTools`）、`mcp/catalog/governance-tools.mjs`（`buildGovernanceTools`）、`mcp/catalog/aml-tools.mjs`（`buildAmlTools`）、`mcp/catalog/system-tools.mjs`（`buildSystemTools`）、`mcp/plugin-dev.mjs`、`mcp/catalog/plugin-dev-tools.mjs`（`buildPluginDevTools`）。

主 agent 同期完成：
- `mcp/catalog/legacy-tools.mjs`、`mcp/catalog/index.mjs`、`mcp/aw-mcp-server.mjs` 薄壳重构、`mcp/stdio-runtime.mjs`（或放 `http.mjs` 内）；
- `server/plugins-builtin/mcp-adapter/` 全部（`index.mjs`、`lib/mcp-server.mjs`、`lib/runtime.mjs`、`client.mjs`、`i18n.json`）；
- 单测（catalog 契约 + 路由文件静态映射 + 插件 HTTP 服务鉴权/会话隔离/门禁/截断单测）；
- skills 原地改造 + `.agents/skills` 同步 + `scripts/export-mcp-skills.mjs` + 独立 git 仓库生成与提交；
- 文档更新与 `docs:check` / `test:mcp` / `test:skills` / eslint / 实机 E2E / 真实外部 Agent CLI harness 实测 / 面板浏览器截图自验。

---

## 9. 测试与验收矩阵（全过才宣告交付）

### 9.1 离线/单元层
1. **Catalog 契约测试**：
   - 工具名唯一、符合命名规则、无数字（除 legacy `ontology_*`）、`inputSchema.type === 'object'`、`required` 中的 key 都在 `properties` 内；
   - 所有非纯模拟器/本地文件工具声明的 `routes` 均命中 `server/api/` 下真实 Nitro 路由（非 `[...path]` 兜底 404），HTTP method 一致；
   - 危险操作工具（名称含 `delete` 或标记 destructive）在 `inputSchema.required` 中包含 `confirm`（或显式列入白名单豁免并说明）。
2. **插件服务单测**（临时 `http` 端口 0 + 真 SDK `Client`）：
   - 无 token 401；错误 token 401；正确 `access_token` initialize 成功；
   - 会话劫持防护：A 会话建立的 `sessionId` 换另一个 Bearer token 访问 → 403；
   - `mcp.enabled=false`：仅 `aw_status` 可调，其他工具 `isError`；切为 true 后立即可调（用 stub `rt.request` 或 mock loopback）；
   - 会话间 `aw_login` token 隔离（会话 A login 不影响会话 B）；
   - 大结果截断逻辑生效且带 `_truncated`；
   - `tool_groups` 过滤生效，未暴露工具调用被拒。
3. **纯函数单测**：
   - 端口窗口 `[4006,4056]`（`4010` 拒绝，`4057`/`3990` 拒绝）；
   - `sim-twin` 未解析 `follows.sp` 在物化前抛错、引号转义安全、hook 禁用标识符拒绝；
   - `plugin-dev` 路径逃逸（`../`、绝对路径、symlink、非白名单文件名、`mcp-adapter` 自写、builtin 同名覆盖）全部拒绝，语法错误 `.mjs` 不写盘。
4. **既有回归**：`npm run test:mcp`、`npm run test:skills`、`npm run docs:check`、`npm run i18n:check`、改动文件 `eslint` 0 error；核心单测文件（catalog/plugin tests）全绿。

### 9.2 隔离实例实机 E2E 层（绝不碰共享生产实例与用户正在跑的服务）
- 纪律：使用全新临时目录 `AW_HOME=<freshTempDir>` + **强制 `AW_MODE=home`** + 独立空闲 `PORT`（如自动选 35xxx 空闲端口）+ `NUXT_SESSION_PASSWORD=<随机≥32字符>` + `AW_MCP_ENABLED` **不设**（专门验证通过设置热开启 `mcp.enabled`）+ 独立 MCP 端口（如 13920）启动 `node .output/server/index.mjs`；结束只杀本脚本 spawn 的子进程 PID（Windows `taskkill /PID <childPid> /T /F` 针对本测试自起子进程，且记录其启动归属）并清理临时目录。
  - 由于 `.output` 为既有构建，需验证运行时 `initPluginHost` 能从包根找到 `server/plugins-builtin/mcp-adapter` 并动态 import 它（不经 Nitro 打包）。若 `.output` 内 `packageRoot` 探测依赖编译期路径，用 `packageRoot` 实际探测逻辑验证；若 `.output` 陈旧导致找不到 `mcp.enabled` schema 或其他新依赖，则执行 `npm run build` 后重测（先确认构建不破坏用户现有 `.output` 之外文件——build 更新 `.output` 是正常构建产物，且在 `.gitignore` 内）。
- 实机断言链（全经真 MCP SDK `Client` 走 HTTP 连插件端口）：
  1. **装载与默认态**：`/api/workshop/plugins` 含 `mcp-adapter`、`enabled: true`、`failures` 为空；插件 `GET /api/plugins/mcp-adapter/status`（admin Bearer）返回监听运行中；未带 Bearer 调 `http://127.0.0.1:<mcpPort>/mcp` → 401；带接入 token 连上后 `aw_status` 返回 `mcpEnabled=false`，调 `aw_line_list` 被拒并含指引。
  2. **热开启总闸**：调 `aw_login` 登录首注册 admin → 或用 admin token 调管理 API `enable-integration` → `aw_status.mcpEnabled === true`（≤3s）→ `aw_line_list` 成功返回。
  3. **产线节点配置全链（模拟器托管 + 蓝图孪生 + 供给 + 验证）**：
     - `aw_sim_start({})` 自动分配窗口内端口拉起托管影子模拟器，`aw_sim_status` 确认 nonce 归属与运行；
     - `aw_sim_twin_build({ mode:'blueprint', blueprint, autoStart:true, simBase })`（带 SP 温度/功率与 PV 温度跟随/压力一阶滞后/因果）→ 活性自检通过，`exports` 返回真实 `driverConfig`；
     - 对每个信号 `aw_daq_test_driver` / `aw_dcw_test_driver` 连通预检全绿（若 SSRF 环回限制则启动隔离实例时带 `AW_TEST_DRIVER_ALLOW_PRIVATE=1` 并如实记录）；
     - `aw_onboarding_provision`（或分步 `aw_line_create` → `simulated` PATCH → `aw_dcw_create`/`aw_daq_create` → `aw_product_create` → `aw_recipe_create` → `aw_daq_controller`/`aw_line_start`）创建线+节点+配方并开跑；
     - 等采样后 `aw_daq_samples` 返回非空最新样本；`aw_param_list`/`aw_param_read` 正常；越界 `aw_dcw_write`（超量程）被拒（负向断言通过！）；
     - `aw_line_verify` 在 `simulated` 测试线 `test-write` 下 V1–V6 按设计通过（非 simulated 线强制 skip 测试写的负例也验证！）。
  4. **Agent 配置全链**：
     - `aw_harness_list` 与 `aw_harness_models`（选 `mock` 进程内引擎做确定性业务链，另列真实引擎目录）→ `aw_agent_create`（`config:{provider,model}`）→ `aw_agent_get`/`aw_agent_update` → `aw_agent_list` 可见；
     - `aw_team_create` + `aw_team_member_add`（lead/worker）+ `aw_team_deploy` 到 `aw_channel_create` 频道（或用 `aw_team_provision`）→ `aw_channel_agents` 拿到实例 id；
     - `aw_member_llm_bind` 绑定模型且保留原有 config 字段（验证读-合并-写没丢键）→ `aw_member_personalization_patch` 自定义指令 → `aw_member_personalization_get` 回读一致；
     - `aw_agent_tool_bind` 绑定节点（`manual`）→ `aw_channel_tools_get`/`aw_channel_tools_put` 设置工具策略并回读 → `aw_skill_list`/`aw_skill_discover` 只读成功；
     - 节点割接演练：`aw_daq_update` 更新 `intervalMs`/`semantics` 并回读确认，限界 `stepLimit` 更新不越界。
  5. **HITL 与受控写回环**：
     - 通过 `aw_agent_tool_invoke` 触发需要审批的配方提议或参数写（或按平台真实治理流触发 HITL 卡）→ `aw_hitl_pending` 查到卡 → 测试线上 `aw_hitl_respond`（`confirm` 测试语义）→ 轮询至完成并 `aw_dcw_read` 回读验证（若引擎 mock 不支持自主工具回合，则用平台支持的 HITL 触发路径真实造卡并如实记录路径，不伪造通过）。
  6. **Project 编组与生命周期**：
     - `aw_project_create` → `aw_project_channel_add` → `aw_project_deliverable_add` → `aw_project_work_item_add`（含 `dependsOn`）→ `aw_project_lifecycle { action:'activate' }` → `aw_project_observability` 可查 → 计划审批门按真实权限返回预期（400/403/200 如实记录，不篡改结果）。
  7. **插件热加载闭环（MCP 自举扩展能力）**：
     - 开启 `enable_plugin_file_write` 后 `aw_plugin_scaffold`/`aw_plugin_write_file` 写入一个注册只读工具的测试插件（名如 `mcp-e2e-probe`）→ `aw_plugin_reload` → `aw_plugin_list` 显示已启用且 `failures` 无新增 → `aw_tools_list` 找到该插件工具 → 清理测试插件（删除目录文件 + touch 重载后确认消失；测试插件由测试脚本清理自身目录）。
  8. **安全负向断言**：
     - 无 Bearer 401、错误 Bearer 401、跨主体 `Mcp-Session-Id` 403；
     - `aw_sim_start({ port: 4010 })` 与 `aw_sim_start({ port: 4060 })` 被拒（端口窗口守卫）；
     - `aw_sim_stop` 对非托管端口（如共享 4010）拒绝；
     - 删除类工具不传 `confirm: true` 一律被拒且资源仍在；
     - `aw_plugin_write_file` 路径逃逸 `../evil` 被拒；
     - 插件热重载测试：`POST /api/workshop/plugins/mcp-adapter/disable` 再 `enable` → 旧监听释放、新监听按设置恢复、工具调用恢复成功；测试结束调用 `aw_sim_stop({ port, confirm:true })` 停止托管模拟器，确认影子模拟器进程退出而插件主进程无恙。
  9. **stdio 一致性与插件端到端对照**：用 stdio spawn `node mcp/aw-mcp-server.mjs`（env 指向隔离实例 URL/token + `AW_MCP_ENABLED=true`）跑 `initialize`/`tools/list`（工具集与 HTTP 插件 `all` 完全一致）/抽测 `aw_status` 与 `aw_line_list`。
  10. **UI 面板浏览器自验**：用 Playwright/Puppeteer 打开隔离实例 Web → 登录 → 进入插件页找到 `mcp-adapter` 面板 → 截图检查布局无重叠、按钮可点击（启停、复制配置 Tab 切换、工具搜索过滤）、控制台无报错；截图存入证据目录。

### 9.3 外部 Agent Harness 实测与证据交付
- 将独立 skills 仓库安装/软链到一个**干净临时工作区**（不含 AWS 源码脚本），配置外部 Agent CLI（如 `claude` / `codex` / `opencode` 中本机可用且已鉴权者）的 MCP 指向插件 `http://127.0.0.1:<port>/mcp`（Bearer 用户 token 或接入 token + `aw_login`）：
  - 给它一个简短业务任务（例如“使用 `aw-plc-sim-twin` 与 `aw-node-bind` 技能，通过 MCP 在隔离测试环境创建一组模拟孪生并查询状态/样本”），验证外部 harness 自主调用 MCP 工具完成任务并返回真实 `lineId`/节点 id；
  - 若某 CLI 因本机模型额度/登录态不可用而无法完成 LLM 回合，**如实记录原始错误与已尝试 CLI**，同时用确定性外部 MCP harness 驱动器（加载 skills 步骤映射、纯外部进程通过 MCP 协议执行完整业务流）作为协议级外部 harness 证据，**绝不把脚本直连 REST 冒充外部 Agent harness 成果**。
- 证据落盘：`evidence/2026-12-29-mcp-adapter/`（`report.json`、`e2e-results.json`、外部 harness 原始输出日志、UI 截图、工具清单快照、commit hash）。最终向用户汇报时明确区分：已实测通过项、外部依赖未覆盖项、模拟器证据非物理 HIL 边界。

---

## 10. 风险与回滚

| 风险 | 缓解 |
| --- | --- |
| 插件在打包 `.output` 下找不到 `mcp/catalog` 或 `@modelcontextprotocol/sdk` | 全部走相对路径上溯包根（与 `aw-plugins.ts` 探测 packageRoot 同理，`mcp` 与 `server/plugins-builtin` 同在包根且都在 `files`）；SDK 在 `dependencies`，插件文件从包根位置向上解析 `node_modules`；实机 E2E 在真实 `.output` 实例上验证而非仅 dev |
| 插件热重载后旧 MCP HTTP 端口未释放导致 EADDRINUSE | `dispose` 注册进 `ctx.onDispose`：关闭所有 transport、关闭 `http.Server` 并 `closeAllConnections()`，promise await 端口关闭后再 resolve；重载默认绑定原端口并带短重试（最多 10×300ms） |
| 外部 Agent 误写物理产线 | 平台四层限界/频控/HITL/`requireLineMode` 原生强制（用用户 token 非 agent token 且治理端点 `HUMAN_REQUIRED` 照样拦自动审批）；组合验收工具代码级检查 `simulated===true` 才做测试写；`aw_sim_*` 默认只读共享实例，写需 confirm 与开关 |
| 工具数过多增加外部模型负担 | Schema 描述精炼；`annotations.readOnlyHint` 准确标注；提供 `tool_groups` 设置（`'all'` 默认全开，`'core'` 精简核心面或自定义逗号列表）供轻量模型选用 |
| 仓库工作区已有用户未提交改动 | 不执行任何 `git checkout/reset/clean/stash`；只新增文件和做最小精确 Edit；独立 skills 仓库建在 `D:\codes\ABO\aw-mcp-skills` 独立目录，绝不嵌套进 AWS git 跟踪，也不 push 远程 |

## 11. 已完成的设计期实证清单（非纸面假设）

- `@modelcontextprotocol/sdk@1.30.0` 低层 `Server` + `StreamableHTTPServerTransport` + `Client` 端到端 spike：通过（`tools/list` 带 JSON Schema 与 `annotations`、`tools/call`、Bearer 头、`Mcp-Session-Id` 复用全通）。
- SDK 1.30 低层 `Server` 已无 `setToolRequestHandlers`：已核实源码，改用 `setRequestHandler(ListToolsRequestSchema/CallToolRequestSchema)`。
- `ctx.route` 转发层会 `readBody` 到 `event.awBody` 且 JSON 序列化返回：已核实，因此管理 API 从 `event.awBody` 取参，MCP SSE 流走独立 `node:http` 监听而非 `ctx.route`。
- `ctx.api.setToken` 为共享闭包态：已核实，因此运行时使用会话独立 `rt.token` 直接 fetch 自环 origin，不用共享 `ctx.api` token 态。
- 插件 `index.mjs` 为动态 `import(fileURL + '?t=')` 非 Nitro 打包：已核实，因此禁 `@/` import，只用相对路径与 `dependencies` 包。
- `validatePluginSettings` 要求 `default` 必填、`key` 匹配 `[A-Za-z0-9_-]+`、`configGroups` 自动加前缀 `plugin-<name>` 而 `settings[].group` 写原始 id：已核实。
- `test-aw-skills.mjs` 的全部 12 类规则（含 `\baw_[a-z_]+\b` 数字截断陷阱、`skills/` 与 `.agents/skills` 字节一致、inline 仓库路径存在、≤220 行等）：已逐行核实并内化为 skills 改造规则。
- `SimManager` 依赖的模拟器端点与 env：`/api/attestation`（返回 `nonce`/`pid`/`simPort`，读 `AW_SIM_ATTEST_NONCE`）、`SIM_PORT`、`SIM_HOST`、`MQTT_BROKER_PORT`、`DATA_DIR=<simDir>/data` 按 `import.meta` 相对定位天然随影子目录隔离：全部源码核实。
- 孪生 hook 作用域参数 `now, dt, prev, state, vars, min, max, rand`、`vars` 以信号 **name** 为键、禁用标识符正则：已读 `engine/signals.ts` 与 `runtime.ts` 核实。

---

## 12. 实施期安全与运行时校准记录（设计稿之后的实证修正，均已代码落地）

以下 4 项是在代码实现与实机验收中，依据仓库既有安全测试或宿主源码时序对设计稿做的**收紧性修正**（没有放宽任何安全边界）：

1. **外置本体写面收口（最终 catalog 工具数定为 297 而非初版 301）**：
   初版 Job D 按通用 REST 生成了 9 个 `aw_ontology_*` 工具，随后被既有安全契约测试 `tests/ontology-tools-surface.test.ts` 与 `mcp/aw-mcp-server.mjs` 原注释钉住的安全原则纠正——外置用户身份 MCP 无 channel 上下文，本体草稿状态变更不具频道引用面/HITL 治理，平台刻意只暴露只读面。
   - **处理**：从共享 catalog 中剔除 `aw_ontology_draft_create / update / delete / publish` 4 个状态写工具；保留只读清单/版本/草稿详情（`aw_ontology_list`、`aw_ontology_versions`、`aw_ontology_draft_get`）与**不落库**的校验/编译预览（`aw_ontology_draft_validate`、`aw_ontology_draft_compile`，均标 `risk:'read'`、`readOnlyHint:true`），连同 4 个 `ontology_*` 只读工具全部通过 `readOnlyHint` 断言。外部流程确需本体写时引导走 `aw_agent_tool_invoke` 调频道宿主工具（带完整 channel 治理链）。
   - **测试强化**：`tests/ontology-tools-surface.test.ts` 的外置面检查由“读源文件字符串 grep”升级为直接断言运行时 `buildToolDefs()` 工具名集合与 `readOnlyHint` 注解（布局无关，且额外覆盖 `aw_` 前缀状态写工具禁入），安全强度更高。
2. **透传 Bearer 建会话前预检 `/api/users/me`**：
   设计稿原允许任意非空非接入令牌 Bearer 先握手再在业务 REST 时报 401。传输单测发现这允许持有无效 token 者刷占 `max_sessions` 会话配额，且 `aw_status.authed` 会误报 `true`。
   - **处理**：`McpAdapterServer` 增加 `verifyBearer` 依赖（调自环 `/api/users/me`，60 秒正缓存上限 512 条）；透传 Bearer 在 `initialize` 建会话前先校验，无效直接 HTTP 401 `MCP_TOKEN_INVALID`，有效则预置 `session.user` 使 `aw_status` 即刻准确。权限边界仍由每次业务 REST 平台侧复核兜底。
3. **监听器热收敛与 `boundConfigSig` 幂等重启判定**：
   首轮隔离实机验收发现：宿主在插件 `setup()` 之后才把 `plugins.*` overrides 同步进 `config.effective` 且该初始同步发生在 `relayConfigEvents` 接线之前（不发 `config:changed`）。这会导致监听器先按默认值 3920 启动、后续无关设置（如 `mcp.enabled` 总闸）变更触发 `reconcile` 时才发现端口差并重启，打断已建会话。
   - **处理**：① `McpAdapterServer.start()` 记录本次启动请求的 `boundConfigSig`（`host|port|path`），`reconcile` 只在 `running` 且目标签名不等于 `boundConfigSig` 时才重启——`mcp.enabled`、`tool_groups` 等非监听设置变更**绝不重启监听**；② `setup` 末尾经 `ctx.timer` 登记 1.5s 延迟幂等 `reconcile`（纳入宿主回收队列），启动后自动收敛到持久化预设端口。第二轮实机验证监听器一次收敛到指定端口、总闸热开启同一 MCP 会话直接生效无需重连。
4. **会话级 URL `?groups=` 工具子集过滤**：
   全量 297 工具的 `tools/list` 序列化约 180+ KB JSON。除全局 `tool_groups` 设置外，`McpAdapterServer` 支持在 Streamable HTTP 连接 URL 上追加 `?groups=...`（分组 id 逗号列表、`core` 或 `all`），在会话创建时解析并绑定到该会话的 `tools/list` 与 `tools/call` 过滤表，与全局设置和其它会话完全隔离。`aw_status` 返回本会话实际 `exposedTools` 与 `groupsFilter`。
