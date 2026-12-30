# aw 工业 MCP 服务(mcp/)

> 面向外部 skill / MCP 客户端 / 工程师工作台的集成入口:把平台关键 REST 方法暴露为
> 一等 MCP 工具,并**自动发现本机运行实例的端口**——挂上就能用,不要求手填端口。

## 一、它解决什么

平台共有四个 MCP 面,分工如下:

| MCP 面 | 位置 | 面向 | 鉴权 |
| --- | --- | --- | --- |
| **内置插件 MCP 适配服务**(推荐外部接入) | `server/plugins-builtin/mcp-adapter/`(进程内自启 Streamable HTTP,默认 `http://127.0.0.1:3920/mcp`) | 外部 Agent harness(Claude Code/Codex/Qoder/Cursor…)、桌面 MCP 客户端 | 插件接入令牌 `access_token` 或平台用户 token Bearer |
| **aw 工业 MCP stdio**(共享工具面) | `mcp/aw-mcp-server.mjs`(stdio,`aw mcp`) | 本地 stdio MCP 客户端、CI 脚本 | 用户 token(`AW_TOKEN` 或 `AW_EMAIL`/`AW_PASSWORD`,或 `aw_login`) |
| host tools 回程桥 | `server/harness/aw-mcp-bridge.mjs`(stdio) | 频道内 harness 引擎(codex/dsh/opencode…) | agent 实例 token |
| Workshop MCP(Streamable HTTP) | `POST /api/mcp/workshop` | 平台内任务/消息/协作 | Agent Bearer token |

**单一工具事实源 `mcp/catalog/`**:内置插件 `mcp-adapter` 的 Streamable HTTP 与 stdio `mcp/aw-mcp-server.mjs`
**共用同一个 297 工具目录**(Agent 配置、产线与节点配置、模拟器托管与影子孪生、供给/锻造/验收组合、
Project 编排、HITL/权限/审批、AML/本体生命周期、受控插件开发热重载等),工具名、参数 Schema 与返回结构完全一致。
外部 harness 接入内置插件与 skills 的完整手册见 **`docs/mcp-adapter.md`**(设计文档见 `docs/mcp-adapter-design.md`);
配套外部化 skills 可用 `node scripts/export-mcp-skills.mjs --dest <独立目录> --commit` 同步到独立 git 仓库。

工业 MCP 暴露的是**业务与工程配置操作面**,与频道内 agent 的 host tool 面(`.AgentWorkShop/prompts/host-tools.json`)互补。

## 二、快速开始

```bash
aw mcp --doctor        # 诊断:自动发现过程 → 健康 → 鉴权,一次讲清
aw mcp --print-config  # 打印 MCP 客户端配置 JSON
aw mcp                 # 启动 stdio 服务(由 MCP 客户端作为子进程拉起)
```

客户端配置(claude_desktop_config.json / codex config.toml 通用形态):

```json
{ "mcpServers": { "aw": { "command": "node", "args": ["<仓库>/mcp/aw-mcp-server.mjs"], "env": {} } } }
```

## 三、端口自动发现(核心机制)

发现优先级(逐级 `GET /api/health` 探活,`data.status==='ok'` 才算命中;全失败才报错):

1. `AW_BASE_URL` —— 显式平台地址
2. `AW_PORT` —— 多实例并存时钉住端口
3. 锁文件 `<configRoot>/.runtime/aw.lock`(`{pid,port,mode}`,`aw start` 端口顺延后回写,
   是实例真实端口的唯一权威记录):
   - 显式 `AW_HOME` 时:先 `AW_HOME/.runtime/aw.lock` 与 `AW_HOME/.AgentWorkShop/.runtime/aw.lock`,
     再 cwd 向上找 repo 锁(**显式 AW_HOME 压过隐式发现,且不回落全局 home 锁**——多实例隔离语义)
   - 未设 `AW_HOME` 时:cwd 向上找 `.AgentWorkShop/.runtime/aw.lock`,再 `~/.AgentWorkShop/.runtime/aw.lock`
4. `PORT` / `NUXT_PORT`(启动惯例变量)
5. `config.yml` 的 `server.dev.port` / `server.prod.port`(零依赖轻量解析)
6. 默认端口 3000(dev)/ 3001(prod)

**断线与重试**　公开状态查询可以重新发现本地实例。实例地址或端口发生变化时，请先核对
`aw_status` 返回的地址，再为该实例显式登录。原实例的令牌和密码不会自动转交给新地址。
收到 401 时，如有可用的登录凭据，只在原地址尝试重新登录一次。

**任务提交**　为同一笔 `aw_task_create` 保留唯一的 `clientTaskId`。若提交后连接中断，
先到原实例的目标频道核对任务。确需重试时使用相同标识与相同内容。不要在其他实例上重放，
也不要把超时当成设备没有执行。设备写入结果不明确时，先核对审批、执行日志和独立回读。

## 四、鉴权

- `AW_TOKEN`:直接携带(优先)。
- `AW_EMAIL` + `AW_PASSWORD`:首次鉴权调用时懒登录 `POST /api/users/login`,token 会话内缓存。
- 都没有:工具返回带补救指引的错误;客户端也可在会话里调 `aw_login` 工具显式登录。
- 实例从未初始化管理员:先走 Web `/setup` 注册(首注册即 admin),MCP 不代注册。

## 四点五、集成开关(系统设置)

- 设置项:`系统设置 → MCP 集成 → 启动 MCP 集成`(`mcp.enabled`,live 键,默认**停用**)。
  也可用环境变量 `AW_MCP_ENABLED=true` 覆盖(CI/无人值守场景)。
- 语义:停用期间,除 `aw_status`(自诊断)外的**所有 MCP 工具调用被拒绝**,返回指引文本;
  平台 REST 与频道内 agent 的 host tools 不受影响。切换 ≤3s 传导到 MCP 服务,无需重启。
- 三个项目 skill(`skills/`)的前置步骤 0 都会检查该开关(`aw_status` 的 `mcpEnabled` 字段)。
- 注意:设置页出现「MCP 集成」分组需要实例运行带该描述符的构建(`shared/config/schema.json`,
  2026-09-27 加入);文件路径(写 `<configRoot>/runtime-settings.json`)与 env 路径不依赖构建。

## 五、工具面(共享目录 297 个;下表为核心经典子集,完整分组与全量清单见 `docs/mcp-adapter.md` 与 `mcp-tools.json`)

内置插件默认 `tool_groups='all'` 暴露全部 297 个工具;stdio 同样暴露全部 297 个工具。除下表经典工具外,
还包含:Agent CRUD/Prefab/受管 Skill/系统提示词、Team/成员/个性化/LLM 绑定/频道工具白名单、节点 PATCH/连通预检/参数限界、
模拟器托管(`aw_sim_start/stop/twin_build` 等 16 个)、供给/锻造/验收组合(`aw_onboarding_provision`/`aw_channel_forge`/`aw_line_verify`)、
Project 全生命周期与工作项依赖链、HITL/审批/权限/审计、AML 数据集/训练/门禁与本体草稿生命周期、受控插件文件写入与热重载等。

| 分组 | 代表工具 |
| --- | --- |
| 连接 | `aw_status`(发现+健康+鉴权状态+传输信息)、`aw_login`、`aw_user_me`、`aw_token_create` |
| 产线/产品/配方 | `aw_line_list/create/start/stop`、`aw_line_get/update/delete`、`aw_product_create/list/update`、`aw_recipe_create/list/update/mark_good/apply/versions` |
| DCW 节点与参数映射 | `aw_dcw_snapshot/create/read/write`、`aw_dcw_get/update/delete/test/test_driver/journal`、`aw_param_list/write/read/create/update` |
| DAQ 数采 | `aw_daq_create/list/get/update/delete/test/test_driver/samples/frames/alarms`、`aw_daq_controller` |
| 模拟器与影子孪生 | `aw_sim_start/stop/status/twin_build/export/nodes_list/node_create/node_update/preset_apply` 等 16 个(端口窗口 `4006..4056` 非 4010,nonce+pid 归属自证) |
| 组合接入 | `aw_onboarding_provision`、`aw_channel_forge`、`aw_line_verify`(代码强制仅 `simulated` 线做测试写) |
| Agent/团队/频道 | `aw_agent_list/get/create/update/delete`、`aw_harness_list/models`、`aw_prefab_*`、`aw_skill_*`、`aw_team_*`、`aw_channel_update/tools/products/plugins/line_bind`、`aw_member_llm_bind/personalization_patch` |
| Project 与治理 | `aw_project_create/channels/deliverables/work_items/lifecycle/dispatch/observability/results…` 40 个;`aw_hitl_pending/respond`、`aw_approvals_list`、`aw_permissions_put` 等 |
| 插件与系统 | `aw_plugin_list/get/toggle/scaffold/write_file/reload`、`aw_tools_list`、`aw_system_health` |
| 逃生舱 | `aw_request`(通用 REST,path 必须以 `/api/` 开头;拒绝 `/api/system/shutdown`) |

`aw_agent_tool_invoke` 使用用户鉴权调用频道成员实例的宿主工具；工具是否可执行仍取决于用户权限、角色、Channel 策略及相应治理门，不能假定全部工具均可用。

**agent-token 回程桥兼容性（未发布、未合并，待审查）**：`aw-mcp-bridge.mjs` 使用的 agent token 只能标识 agent，不能证明调用来自可信回合。因而其列表过滤且执行时拒绝观察模式阻断的危险工具，以及 `team_grant_nodes`、`team_revoke_nodes`、`dispatch_task`、`create_team_agent`、`update_team_agent`、`remove_team_agent`。插件工具仅在显式声明 `riskClass: 'read'` 时通过这一层；缺省、`write`、`admin` 被过滤和拒绝。`read` 不是绕过其他权限检查的许可，也不应标注给有副作用的工具。此限制不等同于用户 token 的工业 MCP 路径，但该路径仍受自身权限和治理约束。

以下派发与 omp 限制同属未发布、未合并且待审查的源码，不代表已发布的 0.11.3：受支持的 lead 调度路径中，需要授权时先单独调用 `team_grant_nodes`，确认成功后再调用不带 `grant_node_ids`（或 `grantNodeIds`）的 `dispatch_task`；随任务携带非 `null` 的授权值会被拒绝。两步不是原子操作，派发失败后已授予的权限不会自动回滚，应检查并按需撤销。`team_grant_nodes` 默认 `manual`，显式授予 `auto` 需 `confirm: true`。

原生 omp 的工作或监督回合中止后会退役对应进程；正常完成回合后，同一进程迟到帧的逐回合来源仍未解决。以上为当前源码行为，不构成物理 HIL 或安全通过的证明。

### 长任务列表与状态核对

同一批次需要连续复核时，先用 `aw_sessions_list` 查找本频道内可写的活动会话，核实任务上下文，再将其 `sessionId` 传给 `aw_task_create`。省略该字段会请求新建会话。达到活动会话上限时先核对已有任务，不要自动重试或关闭其他会话。

先用 `tools/list` 检查 `aw_task_list` 是否声明 `taskId`、`limit` 和 `offset`。支持这些字段的版本可按以下方式查询。

- 已知任务 ID 时传 `{"channelId":"…","taskId":"…"}`。结果只包含当前调用者在该频道可见的匹配任务。
- 逐页查询时传 `{"channelId":"…","limit":20,"offset":0}`。用响应的 `nextOffset` 作为下一页的 `offset`，直到值为 `null`。每页最多 100 条，长记录可能导致页长缩短。分页结果不提供一致性快照。任务增删或重排时，请重新扫描并按 ID 去重。
- 仅传 `channelId` 仍返回数组。结果过长时，带有 `_summary: true` 的条目只提供状态摘要。摘要仍超限时请分页。

0.39.7 的列表有单次响应长度限制，可能遗漏尾部记录。请保存创建时返回的任务 ID。若任务未出现在列表中，请在有权访问的频道或项目会话中按 ID 核对。不要据此重复创建任务或下发控制命令。

### host tools 目录与 Channel 工具治理

- 内置工具与插件 `ctx.omp.registerTool` 注册的工具都会投影到 `tool_registry`(SQLite);
  `GET /api/workshop/tools`(admin)可查看来源、插件、参数 Schema、可用性与被哪些 Channel 停用。
- `aw-mcp-bridge.mjs` 的 `tools/list` 仍从 `/api/workshop/agent-tools/list` 实时拉取(10s 缓存),
  并声明 `tools.listChanged=true`;每 10s 对比名称/描述,变化时向客户端发
  `notifications/tools/list_changed`。引擎不响应通知时,下一次 `tools/list`/新会话仍会拿到新清单。
- 每个 Channel 可在「设置 → 工具」按 `all`(默认全开)或 `selected`(仅勾选)选择工具;
  `GET|PUT /api/workshop/channels/:id/tools` 是同一数据源。
- **执行面复核**:`aw-mcp-bridge` 的 `tools/call` 回程到 `manager.invokeHostTool` 后,
  会再检查该 Channel 是否停用该工具;即使引擎缓存了旧工具列表,直调被停用工具也返回 `isError`。
- 硬规则(角色/profile/写守卫/插件总开关)不可被 Channel 选择绕过;插件被卸载后
  其工具在目录中标记 `available=0`,MCP 列表与直调同时失效。

## 六、与 skills 的集成

九个项目级 skill 以本服务为执行底座(`skills/` 目录):

- `skills/aw-node-bind/` —— 真实场景节点参数绑定(建线→绑执行点→参数映射→配方开跑→回环验收)
- `skills/aw-opt-channel/` —— 场景优化闭环频道(模板实例化→剧组→探索→AML 门禁→绑定→投用)
- `skills/aw-plugin-dev/` —— 插件开发(脚手架→setup(ctx)→热重载验证→发布清单)
- `skills/aw-line-onboarding/` —— 产线接入与作业频道锻造(建线/节点/上下限/连通性→配方绑定 Agent)
- `skills/aw-protocol-onboarding/` —— 协议与异构数据接入(按厂家文档生成数采/写控节点→模拟端点跑通镜像采集→入库与导出验证)
- `skills/aw-plc-sim-twin/` —— PLC 模拟器孪生生成(按既有节点或文档协议生成模拟生产数据)
- `skills/aw-doc-to-project/` —— 工况文档→可作业 Project(影子模拟器→供给/锻造→蓝图审签→投用裁决)
- `skills/aw-live-acceptance-round/` —— 实机集成验收轮(L1–L10:栈健康/产线治理/重启对账/治理评测/AML/Project/跨频道/缺陷探针/插件/Prefab)
- `skills/aw-system-acceptance/` —— 全系统验收(T0–T5 六层:静态门禁→单元契约→实机闭环→回归面→插件工具面→发布产物冒烟)

规范校验:`npm run test:skills`(含"skill 引用的工具必须真实存在于 MCP 工具面"的一致性检查)。

## 七、测试

```bash
npm run test:mcp         # stdio 单测(14 断言组):锁解析/发现优先级/RPC 面/懒登录/断线重发现/逃生舱守卫
npm run test:mcp-adapter # 插件与共享目录测试:Streamable HTTP 传输/鉴权/会话隔离/总闸/?groups= + 全工具路由映射 + 安全单测
npm run test:mcp-live    # 真实实例 e2e(34 断言):隔离 home 实例 + 零端口提示自发现 + 全链业务
```

live e2e 的隔离纪律:临时 `AW_HOME` + 端口 3461,结束 `taskkill //T` 清场,不碰真实库。

## 八、已知边界(有意为之)

- `GET /api/workshop/plugins` 等少数端点是裸 `defineEventHandler`(无统一信封),服务端已做信封嗅探兼容。
- 模拟器访问现在**通过 `aw_sim_*` 16 个 MCP 工具暴露**(`aw_sim_export`/`aw_sim_preset_blueprint`/`aw_sim_twin_build` 等),外部 Agent 不再需要直连 `:4010`;托管影子模拟器与共享 `4010` 隔离(端口窗口与 nonce 归属硬保护)。非托管共享模拟器默认只读。
- `aw_request` 限制 method 白名单与 `/api/` 前缀,不代理任意外网,并拒绝 `/api/system/shutdown`。
