---
name: aw-live-acceptance-round
description: AgentWorkShop 实机集成验收轮(TSA) workflow。当用户要求对当前构建做完整真实作业演示测试——产线数采数控、Channel 治理下发、RSI/经验记忆、AML、Project 编排、跨频道通讯、缺陷回归——按 L1–L10 分层执行并产出证据化报告,支持 MCP 适配插件工具主路径与本地轮次脚本补充。触发词:实机验收轮、集成实测、TSA、真实作业测试、全功能演示测试。单产线接入见 aw-line-onboarding,静态+单元六层回归见 aw-system-acceptance。
---

# AgentWorkShop 实机集成验收轮(TSA) workflow(MCP 插件适配版)

本 workflow 是「系统真实功能演示作业测试」的可复用流程:每轮以实际执行输出、commit 和 `evidence/` 目录为唯一真值;历史基线只作日期化参考。分层覆盖 L1–L10(含产线治理下发、RSI 与经验记忆、AML、Project 编排、跨频道通讯、write-attempt 写尝试台账对账、缺陷回归、插件工具面与 AgentPrefab/Skills/MCP)。

## 执行模式与 MCP 连接

- **模式 A(本地源码 + MCP 双驱动)**:cwd 为 AWS 源码检出且有 shell。主证据优先用 MCP 工具采集,重启对账、进程级探针与长剧本用本地轮次脚本(`scripts/experiments/` 下 `tsaN-*.mjs` 随轮次演进,新轮克隆最新一轮脚本只改「轮次常量」小节标识符)。
- **模式 B(外部纯 MCP 远程)**:外部 harness 只连 MCP 服务与独立 skills,无本地脚本权限。所有能在平台/模拟器侧完成的 L 层用 MCP 工具实做;**依赖本地重启进程、文件级 home 目录直读、专用 CLI 压测脚本的步骤如实标 `NOT_RUN(需本地受控实例环境)`**,绝不伪造结果或宣称整轮 TSA 通过。
- 工具命名:正文 `aw_status` 等名字是 MCP 工具原名;外部 harness 带 `mcp__<服务名>__` 前缀时按完整工具名调用。内置插件 `mcp-adapter` Streamable HTTP(默认 `http://127.0.0.1:3920/mcp`)与 stdio `aw mcp`(`mcp/aw-mcp-server.mjs`)工具面一致。

## 环境与实例纪律(先于一切)

- **隔离工作树与实例(模式 A)**:隔离 git worktree 基于明确 SHA 构建;实例以 `AW_MODE=home`、`AW_HOME=<持久隔离 home>`、`AW_ALLOW_PRIVATE_OUTBOUND=1`(缺它 diag-bridge 对 127.0.0.1 的健康检查被 SSRF 防护拒绝,属设计行为)、`BACKUP_DISABLED=1`、`NUXT_SESSION_PASSWORD=<≥32字符,不回显>` 经 `scripts/_audit/detached-start.mjs` 真分离启动。缺 `AW_MODE=home` 时 repo 检出内会静默忽略 `AW_HOME` 挂共享库。
- **共享服务纪律**:共享服务(IDD `:3210`、RAG `:8770`/`:6789`、MQTT `1883`、Timescale `5432`)只复用不重启;共享平台实例(`3001`/`3300`/`4001`)与共享模拟器 `4010` 禁杀禁写。
- **进程与凭据纪律**:模式 A 本地杀进程前必须用 PowerShell `Get-CimInstance` 核对 `CommandLine` 与工作目录属于本轮进程树,只杀本轮拥有的进程;托管影子模拟器只准用 `aw_sim_stop`(`confirm:true`)由 `SimManager` 按 nonce+pid 归属证明停止。对 `127.0.0.1` 调用带 `NO_PROXY='127.0.0.1,localhost'`。凭据只从环境变量/私有目录文件读取,不写入源码、对话与证据文件。
- **MCP 前置**:平台「系统设置 → MCP 集成 → 启动 MCP 集成」打开(或 MCP 插件面板一键开启,或 env `AW_MCP_ENABLED=true`);调 `aw_status` 确认 `base`/`mcpUrl` 与 `mcpEnabled=true`;未鉴权先 `aw_login`;用 `aw_user_me` 记录验收账号角色(admin 便于建节点/授权;非 admin 提前记录权限受限项)。业务模拟/测试线统一用本轮专用 `simulated:true` 线或 `PROTO-`/`TSA-` 前缀线,不碰既有生产资源。

## 轮次常量(每轮必改并写入证据 manifest)

`BASE`(实例 REST 端口,从 `aw_status.base` 取)、`MCP_URL`(`aw_status.mcpUrl`)、`AW_HOME`(仅模式 A)、本轮频道/线/配方/节点 id 清单、证据目录(`evidence/` 下按 `日期-tsa-轮次-短SHA` 命名的子目录(模式 A 也可放仓库约定的 audit evidence 日期子目录,勿与旧轮次混写))、私有工作目录。建模三元组从 `aw_recipe_list` / `aw_dcw_snapshot` 查询解析,不手改 home 下的 JSON 文件(纯 MCP 也绝不直读改数据库/JSON 资产文件)。

## 标准轮次步骤(L1–L10)

### 0. 轮次初始化与基线快照(只读)

1. 记录 `commit`(模式 A `git rev-parse HEAD`;模式 B 记 `aw_system_health` 返回的 `version` 并注明无本地 commit)、`aw_status`、`aw_user_me`、`aw_plugin_list` 快照。
2. 建本轮证据目录(有文件工具时)与资源登记表 `createdIds`(线/节点/配方/频道/团队/成员/Project/数据集/托管模拟器 `port` 全部实时登记,供收尾逆序清理与责任追溯)。

### 1. L1 栈健康与桥接

**MCP 主路径**:
- `aw_system_health` 断言 `healthy=true`、`health.status='ok'`、记录 `version` 与 `workshop` 就绪态;若本轮有构建号预期(如隔离 worktree 已知版本),比对 `version` 与 `package.json` 一致。
- 鉴权负例:`aw_request({ method: 'GET', path: '/api/workshop/experience-stats', auth: false })` 或等价受保护端点(如 `/api/workshop/aml`)不带 token 必须 `401`;`experience-stats` 具体路径先经 `aw_agent_tool_invoke` 或已存在路由确认,避免把 404 当 401 假通过。
- 模拟端点归属:本轮托管影子用 `aw_sim_status` 确认目标实例运行且归属自证(`noncePrefix`/`status='running'`),绝不用无归属证明的端口实例。
- 桥接与工具面:`aw_plugin_list` 断言 `failures=[]`;`aw_tools_list` 统计工具总数与 bridge/通讯/记忆相关工具注册与 `available`;IDD/RAG token 重铸或桥配置属于改系统配置动作——在隔离实例且用户授权下用插件设置或管理接口执行并记录前后配置 diff(脱敏),共享实例上不热改他人桥配置。

**模式 A 可选轮次脚本**(仅本地隔离环境):
```bash
node scripts/experiments/tsa4-phase-s.mjs
```

### 2. L2 产线治理下发作业

**MCP 主路径(在专用 `simulated:true` 测试线 + 托管影子孪生上)**:
1. **C0 装备**:用 `aw_sim_twin_build` 建因果孪生(SP 可写、PV 跟随 SP)并接入平台(`aw_onboarding_provision` + `aw_line_start`),或明确复用本轮已就绪模拟测试线;`aw_daq_controller({ action: 'start' })` 确认采集总控 running(生产共享总控原状态先核对,不盲停)。
2. **C1 只读巡检**:用 `aw_agent_tool_invoke` 由频道 lead 实例(`agentId` 取 `aw_channel_agents` 的实例 `id`)真实调 `daq_query` 或参数读取工具取数并保存判读回执,不拿 REST 直读冒充 Agent 巡检。
3. **C2/C3 受控治理下发**:`aw_agent_tool_invoke` 调 `recipe_propose` 或参数写工具发起提案 → 挂起 HITL → `aw_hitl_pending` 查全局待审队列拿卡 id → 测试语义批准 `aw_hitl_respond`(`confirmed: true`,仅本模拟线测试卡)→ await 调用回执 → `aw_dcw_read` + `aw_dcw_snapshot`/`aw_param_read` 回读一致 + `aw_daq_samples` 独立镜像跟随核对。
4. **强制防 no-op 断言**:受控步必须满足「目标值 ≠ 写前实读值」且步长 ≤ `stepLimit`;指令以**设备实读值**为基准(不是配方存储参数)。回读一致但 7→7 是空操作假通过(F-TSA4-1 教训)。

```bash
node scripts/experiments/tsa4-phase-c.mjs
```

### 3. L3 重启对账与写尝试(write-attempt)台账

- **MCP 可做的只读部分**:重启前用 `aw_dcw_journal` 与 `aw_optimizations_list` 导出当前写尝试(write-attempt)/优化留痕条数、`outcome` 分布与未闭环项 id 清单,保存为 before 快照。
- **重启与 after 对账**:实例进程重启属本地受控实例动作——模式 A 在确认无在飞作业后按维护流程重启本轮隔离实例(用本轮启动脚本重启,不碰共享实例),重启后**先用 `aw_daq_controller({ action: 'start' })` 显式拉起采集总控**(内存态设计,重启不自动采样)再取 after 快照:核对台账行数与 `outcome` 分布前后一致、对账日志出现,且**平台绝不自动重发任何未闭环写**(发现自动重发即 FAIL!)。
- **模式 B**:未获本地重启权限时 before 快照可做,after 重启段标 `NOT_RUN(纯 MCP 不重启宿主)`,未闭环分类路径由单测覆盖,本层不伪造中断写。

```bash
node scripts/experiments/tsa4-reconcile.mjs before
node scripts/experiments/tsa4-reconcile.mjs after
```

### 4. L4 治理评测门(harness profile 晋升门禁)

**MCP 主路径**(在隔离测试频道上做,先用 `aw_channel_create` 建专用 `TSA-bench` 频道或本轮测试频道):
1. `aw_harness_profiles_get({ id: channelId })` 读 `{ active, versions, preview }` 基线。
2. `aw_harness_profile_create({ id: channelId, overlay?, pins? })` 建 `candidate` profile → 记录 `profileId`。
3. **负向门禁断言(必做,报错才是对的)**:
   - `aw_harness_profile_promote`(`id` 传频道 id,配 `profileId`/`to`)尝试 `to: 'active'` **不带 `benchRunId`** 必须被拒(返回 `BENCH_PROVENANCE_REQUIRED` 或 400/409 治理拒绝;注意部分端点是 `decision-in-body` 语义——**断言响应体 `ok`/`approved` 布尔与拒绝码,而不是只看 HTTP 状态码**)!
   - 伪造汇总值或引用客户端未 provenance 的 `benchRunId` 晋升 active 必须被拒(伪报汇总 400、`BENCH_NOT_HOST_PROVENANCED` 类拦截);生命周期不合法跳级(如直接跨态激活)被拦。负例请求参数形状以 `aw_harness_profile_promote` 的 Schema 为准,构造语义等价负例并原样记录服务端拒绝 message。
4. 正路验证(可选,视 bench 数据成本):按平台评测流程落真实 per-seed 测量 benchRun 后 `candidate→shadow` 晋升成功;无真实 bench 证据时只断言到 shadow/拒绝边界,不虚报 active 晋升成功。

```bash
node scripts/experiments/tsa4-bench-gate.mjs
node scripts/experiments/tsa4-bench-hostgate.mjs
```

### 5. L5 AML 腿

**MCP 主路径**(专用模拟测试线):
1. **完结批次准备**:`aw_line_stop`(owner 操作,若挂 HITL 按测试线测试语义经 `aw_hitl_pending`/`aw_hitl_respond` 处理,零写关闭当前 run)→ `aw_line_start` 重开新批次 → 运行足够时长积累 beat 网格数据(`beatMs` × 步数,给 history+horizon 留足余量)→ 结束前关批次(`aw_run_close` 或 `aw_line_stop` 后再开下一批次),确保数据集所用批次为**已完结批次**。
2. **数据集构建与质量门**:`aw_aml_dataset_create` 按工具 Schema 传 `{ lineId, productId, recipeId, nodes(含 target 角色 2~64 节点), beatMs, window:{ historySteps, horizonSteps }, split:{ valRatio, testRatio, seed }, purpose, fromMs?, toMs? }`(具体必填项以工具 Schema 为准;注意时间参数是 `fromMs/toMs` 毫秒数) → 用 `aw_aml_dataset_get` 与 `aw_aml_dataset_preview` 核对质量报告(覆盖率/缺口门/manifest 合格才训练;不合格如实判 FAIL 或修复数据窗口重采,不改阈值放水)。同规格去重熔断返回既有 ds-id 是设计行为,核对返回 ds-id 后用 `aw_aml_datasets` 确认归属本轮线。
3. **训练作业与终态分离记录**:`aw_aml_job_create` 提交内置参考训练器(如 `hybrid_residual`,小预算配置按 Schema)→ 用 `aw_aml_job_get` 与 `aw_aml_job_logs` 轮询到终态(轮询间隔 5~10s,不轰炸)→ **终态状态(job status)与产物注册(是否生成注册模型 id、ONNX 产物是否就绪)分开记录**:作业完成但产物未落盘/注册未完成要如实分开写,不合并成一句「训练成功」。随后只读查 `aw_model_list({ lineId })` 与 `aw_aml_model_get` 验证注册记录(若要推进 `aw_model_promote` shadow 须按 `aw-opt-channel` 门禁另测,本轮未授权范围不越级晋升)。

```bash
node scripts/experiments/tsa4-aml.mjs
```

### 6. L6 Project 编排腿

**MCP 主路径**(基础频道先于或独立于项目编排建立,注意 `production_line_integrated` 绑定矩阵):
1. `aw_project_create`(`leaderHarness` 按本轮验证目标选 `mock` 确定性骨架或真实 LLM harness,在报告注明引擎)→ `aw_project_channel_add` 把 2 个基础频道编入项目(带各自 `charter`)→ `aw_project_deliverable_add` 建交付物 → `aw_project_work_item_add` 建带 `dependsOn` 的 W1→W2 依赖工作项。
2. `aw_project_lifecycle({ id: projectId, action: 'activate' })` 激活;如需计划审批,`aw_project_plan_request_approval` 后由有权限身份在 `aw_project_approvals`/`aw_project_approval_decide` 批准(若需人类裁决且无授权代批,标 `PENDING_HUMAN` 并记录 planProgress 快照,不代签)。
3. **依赖门是资产**:在 W1 未完成时直接派发 W2(`aw_project_work_item_dispatch`),断言被 `DEPENDENCY_NOT_READY` 拦截——**被拒属正确治理证据,不是 FAIL**;因上游失败/重试满卡死的历史缺口项,正解是新建工作项(同 deliverable/channel,换新的 resultKey/dedupeKey 标识)再派发,不是硬改库。
4. 派发 W1 → `aw_project_observability` 轮询实例 Channel(`instanceChannelId`)与成果物化 → `aw_project_results` 跟踪成果状态 → 验收链(submit → 独立人 review → request-acceptance → 独立人 `aw_project_approval_decide` `approve: true`):**评审/批准与提交须不同用户身份,缺独立身份时如实标 `PENDING_HUMAN` 不代自审自批**;项目级推进可用 `aw_project_kernel_tick` 在需要手动驱动编排 tick 时触发并记录回执。任务终态与 `aw_task_list` 及 `planProgress` 一致性交叉核对。

```bash
node scripts/experiments/tsa4-project-dispatch.mjs
node scripts/experiments/tsa4-planwatch.mjs
node scripts/experiments/tsa4-projectwatch.mjs
```

### 7. L7 跨频道通讯与经验记忆(RSI)

**MCP 主路径**:
1. **跨频道通讯**:
   - 方式一(消息路由 API):用 `aw_message_send` 从一个测试频道的 lead 向另一测试频道发消息——注意 body 字段是 `text`(必填)、目标单数 `toAgentId` 与 `toChannelId` **互斥**,跨频道必须显式传本频道 lead 的 `fromAgentId`(`fromAgentId` 取 `aw_channel_agents` 里 lead 的实例 `id`;参数细节先核 `aw_message_send` Schema)→ 在目标频道用 `aw_messages_list` 核对消息到达与来源标识 → 回执核对。
   - 方式二(Agent 工具通讯):用 `aw_agent_tool_invoke` 代 lead 调 `send_cross_channel_message`(工具存在性先用 `aw_agent_tools_list` 确认),验证目标频道到达与回执。
2. **RSI 治理语义(经验记忆)**:用 `aw_agent_tool_invoke` 代成员实调经验/记忆工具(名称先用 `aw_agent_tools_list` 查实际注册名,如经验统计、记忆保存/检索/晋升相关工具):核对 `experience-stats` 治理投影、单条晋升门;**负证据合并后不得晋升 validated**、负结论可断言、欠证据晋升被人拒——这三条是 RSI「学得好」红线。会话级记忆用 `aw_sessions_list` 定位测试会话并用 `aw_agent_tool_invoke` 实调记忆写入/检索工具,再用 `aw_channel_agents`/`aw_agent_tools_list` 核对工具可见性;跨频道读他人记忆或越量程 400、跨用户 403 负例在专用测试资源上验证(被拒为通过)。
3. `aw_request` 只读补证如需走管理查询路径(如 `/api/workshop/channels/:id/...` 记忆统计接口,先用 `/api` 前缀白名单内真实存在的只读端点)做交叉核对,不把 404 当治理拒绝。

```bash
node scripts/experiments/tsa4-xchannel.mjs
```

### 8. L8 缺陷回归探针

- **纯 MCP 可做的基线与观测**:针对本轮关注的已知缺陷(在「轮次常量」登记缺陷 id 与上轮状态),用 `aw_system_health`(lagMs/memory 水位)、`aw_daq_samples`/`aw_daq_frames`(采集连续性、冻结检测)、`aw_daq_alarms`/`aw_daq_alarm_ack` 基线与 `aw_dcw_journal` 留痕做基线读 → 在隔离模拟测试线做有界并发/突发参数读取与配置查询(`aw_daq_list`/`aw_param_list` 小并发批次,不对设备做突发写入)→ 延迟复读对比。**不得对共享服务或物理设备做压测/突发写入**。
- **本地受控复现探针(模式 A)**:如 Modbus RTU 池 pending 泄漏等特定底层缺陷复现依赖专用脚本,在隔离实例运行:
  ```bash
  node scripts/experiments/tsa4-rtu-probe.mjs
  ```
- 输出缺陷对照:缺陷 id / 上轮状态 / 本轮实测证据 / 判定(已修复/仍存在/未覆盖)。若探针导致测试实例楔死,仅按已核实的本轮隔离实例恢复流程处理并记入报告,绝不拿生产实例试恢复。

### 9. L9 插件工具腿(纯 MCP 全可验)

验证插件注册的自定义 Agent 工具四断言(参考实现样例目录在源码仓库 `sdk/examples/mes-tool-bridge/`):
1. **跨构建/重载持久装载**:`aw_plugin_list` 中目标插件 `enabled=true`、`failures=[]`(可用 `aw_plugin_reload` 触发热重载后再查一次确认仍稳定)。
2. **注册表包含工具**:`aw_tools_list` 核对插件声明的全部工具在注册表且来源标识为该插件;`aw_agent_tools_list({ agentId })` 核对目标频道成员可见性(注意 Channel 插件开关 `aw_channel_plugins_get`/`aw_channel_plugins_put` 未开启该插件时工具不注入成员是正确行为,先核对开关再判缺陷)。
3. **未配置时 fail-closed**:在隔离测试环境让插件处于未配置必需连接参数状态(用测试专用插件或隔离配置,不改生产桥配置),用 `aw_agent_tool_invoke` 调用它——必须返回明确拒绝与**可操作修复指引文本**且**零外呼成功结果**(若返回看似成功的假数据即 FAIL)。
4. **角色边界**:对声明 `roles: ['lead']` 的工具,用 `role==='worker'` 的成员实例 `agentId` 经 `aw_agent_tool_invoke` 调用必须被拒(注入层工具面收窄 + 执行层 dispatch 双重 `roles` 硬校验);只读工具在 worker 面可见且可调用成功。结果全部落证据 JSON。

### 10. L10 AgentPrefab / Skills / MCP 腿(纯 MCP 主路径)

在**全新隔离实例或本轮专用隔离命名空间**执行 Skill 生命周期与成员绑定治理(全程可用 MCP 工具完成;Web UI 截图在模式 A 补):
1. **Skill 发现 → 导入 → 启用**:`aw_skill_discover` 拿目录可发现项(`catalogId` 等字段以返回为准)→ `aw_skill_import({ catalogId })` 导入不可变 revision(注意导入后**默认未启用**)→ 取 revision `id`(形如 `name@hashPrefix`)→ `aw_skill_toggle({ id, enabled: true })` 启用 → `aw_skill_list` 与 `aw_skill_file({ id, path: 'SKILL.md' })` 核对正文可读;未启用前绑定引用应受平台限制(按源码规则核对)。
2. **Prefab 草稿与发布**:`aw_prefab_create` 建草稿(`name`、`capabilities` 含 `{ kind: 'skill', id: 受管skillId }` 与所需 `tool` 能力,描述含提示词/profile)→ `aw_prefab_publish` 传 `{ id, expectedHead }`(先查 `aw_prefab_get`/`aw_prefab_revision_get` 核对草稿与 `head` 版本号)→ 记录发布后的 `revision` 整数与 immutable 标识。
3. **成员固定 revision 绑定与能力收窄**:在测试频道选成员 `agentId`(`aw_channel_agents`)→ `aw_member_prefab_patch({ id: channelId, agentId, prefabId, revision })` 绑定固定版本 → 用 `aw_agent_tools_list({ agentId })` 核对**工具目录已按 Prefab `capabilities` 收窄**(未选能力不在面或被拒)→ `aw_agent_tool_invoke` 调 `activate_skill` 激活该 skill,核对返回 low-trust 正文(带不可信内容标记/边界,不把 skill 正文当系统级指令)。
4. **拒绝与不可变性负例(核心判据,报错才是对的)**:
   - **未选能力拒绝**:让成员调用 Prefab 未声明的写类工具/技能(经 `aw_agent_tool_invoke`)必须被拒(工具未启用或能力未授权),`dispatch` 面拦截断言记 `ok:false`/`isError` 真实回执。
   - **Session clone 跟随**:为该成员开启测试会话(`aw_sessions_list` 查看绑定;clone 的 personalization 不可直改,直改报 `AGENT_SESSION_CLONE` 也属正确保护证据)核对 clone 运行时跟随基础成员配置。
   - **新 revision 不自动升级**:修改草稿并再次 `aw_prefab_publish` 发 `revision + 1` → 查成员当前 prefab 绑定仍为原固定 `revision`(**固定版本不自动追新**)→ 重新 `aw_member_prefab_patch`(`id` 为频道 id) 显式升级到新 revision 后才生效(若已绑定成员平台要求先 `clear: true` 解绑再绑新版本,按工具返回的 `PREFAB_ALREADY_BOUND` 指引先解绑再绑定,并如实记录这一步平台语义)。
   - **Skill 撤销即时拒绝**:`aw_skill_toggle({ id, enabled: false })` 停用受管 revision 后,再调 `activate_skill` 必须立即被拒(fail-closed);测完若该 revision 仅本轮使用可按清单清理(`aw_prefab_delete` 需 `expectedUpdatedAt` + `confirm:true`,被 pin 引用的 Skill 删除会被平台 fail-closed 拦,先解绑成员引用)。
   - 全过程记录 Prefab 界面状态(模式 A 补截图)、绑定/未绑定成员作业差异、外部 MCP 连接证据与所用模型环境;**没有专用本地模型环境时不自动加载共享模型、也不回退云端模型**。

```bash
# 模式 A 可选完整本地脚本(自带数据目录与回环实例,不接管现用服务):
node scripts/experiments/prefab-acceptance.mjs --target web --evidence <新目录>
```

## 受控步断言与 override 语义(每轮必守)

- **回读一致 ≠ 步进有效**:受控步验收必须加「目标值 ≠ 写前实读值」断言;指令以设备实读值为基准。
- **人工 override 三处留痕**(Agent 证据性反驳方案时):审批注释写「知情 override(测试语义,责任在人工)」+ 方案依据 + 关联证据三处留痕;**Agent 的反驳原文必须保留在记录中,绝不抹掉**。
- **整包审批卡不挂发起频道**:按 `channelId` 过滤 `/hitl/pending` 会漏卡(F-TSA5-2),`aw_hitl_pending` 轮询用**全局队列**(不按发起频道硬过滤);同配方单飞互斥与 60s 下发频控会拒绝重复提案(返回指引文本不算系统故障,但也别靠重复提案刷通过)。

## 裁决纪律与报告

- **分层收敛**:L1–L10 每层 `0 FAIL` 才继续下一层;红了修复后**从该层起重跑**,不做选择性补测。被拒/超时/400 负例断言通过是治理资产,不是噪音。
- **逐层状态字段**:每层只准写 `PASS` / `FAIL` / `PARTIAL` / `NOT_RUN` / `PENDING_HUMAN` 五种之一;`NOT_RUN`/`PARTIAL`/`PENDING_HUMAN` 必须附一句具体原因。模式 B(纯 MCP)缺重启对账、进程级探针或第二人审批时,**整轮总结论写「已完成 MCP 可达 L 层子集,未做整轮 TSA 全绿判定」**。
- **报告四能力问题**:报告正文必须逐一回答——①产线数采与数控治理是否闭环;②Project 依赖编排是否按治理跑通;③Channel 内部与跨频道通讯是否到达可证;④经验记忆(RSI)治理与负证据边界是否生效。
- **缺陷回归对照表**:表格列 `缺陷 id | 上轮状态 | 本轮实测证据 | 是否修复(是/否/未覆盖)`。
- **证据双证与清单**:每层落独立 JSON 文件 + 汇总 `report.json` 与 `manifest.json`(记录每个证据文件的相对路径、字节数与 sha256 digest,参考 `scripts/experiments/tsa4-report-manifest.mjs` 的 digest 风格);模式 A 另生成 `REPORT.md`。项目面核对 `aw_task_list` 终态与 `planProgress` 一致。
- **边界声明(报告固定段落)**:`NOT_RUN`/`PENDING_HUMAN` 清单;**模拟器证据不是物理 HIL 验收;软件 PASS 不是安全认证**;测试自动裁决不代用户宣告投产;Mimosa 等安全扫描结论只报封印值、命中计数与 run status,未跑不宣称安全。收尾清理仅针对 `createdIds` 登记表按逆序执行(删除需 `confirm:true`,受保护与非本次资源零触碰;托管模拟器用 `aw_sim_stop` 停或按用户要求保留并在交接写明)。

## 验收清单

- [ ] `aw_status.mcpEnabled=true` 且会话鉴权角色明确;全程未重启/杀共享实例、未写共享模拟器 4010
- [ ] L1–L8 在选定模式下各层结论已填;模式 A 目标为各层 0 FAIL,模式 B 所有未执行本地项已如实标 `NOT_RUN` 而非省略不提
- [ ] L2 治理下发有真实 HITL 卡与回读证据且「目标值 ≠ 写前值」;L4 伪报/无 benchRunId 晋升负例被拒;L10 Prefab 固定 revision、未选能力拒、Skill 撤销即拒负例通过
- [ ] 报告回答了四能力问题(产线数采数控 / Project 编排 / 频道内部与跨频道通讯 / 经验记忆管理)
- [ ] 缺陷回归对照表含缺陷 id/上轮状态/本轮实测/是否修复;证据目录含逐层 JSON + `report.json` + `manifest.json`(sha256 清单)
- [ ] `NOT_RUN`/`PARTIAL`/`PENDING_HUMAN` 全部显式标注原因;模拟与物理 HIL、软件 PASS 与安全认证边界声明齐全
- [ ] Project 面 `aw_task_list` 终态与 `planProgress` 已交叉核对;收尾只清理 `createdIds` 且全部经过确认

## workflow 更新(维护规则)

1. 新发现或新修复 → 先改轮次脚本或 MCP 契约测试(TDD:先红后绿),再纳入对应 L 层小节;不要为让某轮好看而放宽负例断言。
2. 改动本 `SKILL.md` 后:必须保证 `skills/` 与 `.agents/skills/` 双位置逐字一致(模式 A 本地运行 `node scripts/test-aw-skills.mjs` 与 `tests/live-acceptance-workflow.test.ts` 验证),并同步独立 skills 仓库(用导出脚本 `scripts/export-mcp-skills.mjs` 同步后在其目录跑自包含校验器)。
3. 每轮结束把本轮「轮次常量」、模式(A/B)、构建 SHA/版本与证据路径写进下一轮克隆说明;旧轮脚本保留不删(保证历史轮可复现)。
