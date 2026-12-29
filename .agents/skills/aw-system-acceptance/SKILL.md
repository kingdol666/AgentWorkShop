---
name: aw-system-acceptance
description: AgentWorkShop 全系统验收测试 skill。当用户要求全功能回归验收、发布前判定、集成测试或新功能合入后确认「系统无回归」时使用,按六层收敛——静态门禁/单元与契约/实机核心闭环(产线治理·本体·模型闭环·优化器·注塑闭环·IDD 结果库·科学探索闭环)/回归面/插件装载与工具注册面/发布产物冒烟。支持纯 MCP 实机验收子集与本地源码全量两种执行模式,强制区分已执行与 NOT_RUN。触发词:全功能验收、系统测试、回归测试、发布前验收、全栈验收、集成测试、从抓到下发到学。不适用于:单产线接入验收(见 aw-line-onboarding)、插件开发自验(见 aw-plugin-dev)。
---

# AgentWorkShop 全系统验收测试(MCP 插件适配版)

六层各 `0 FAIL` 才能宣告「系统无回归」;任一层红,修复后**从该层起全量重跑**,不做选择性补测。每轮以实际执行输出、commit 和证据目录为唯一真值,历史基线只作日期化参考,绝不复制历史数字冒充本轮结果。

## MCP 连接与两种执行模式(先选模式再定裁决口径)

- 正文 `aw_status` 等名字是 MCP 工具原名;外部 harness 带 `mcp__<服务名>__` 前缀时按完整工具名调用。支持内置插件 `mcp-adapter` Streamable HTTP(默认 `http://127.0.0.1:3920/mcp`)与 stdio `aw mcp`(`mcp/aw-mcp-server.mjs`)。
- **模式 A — 本地源码全量模式**:当前执行环境有 shell 且 cwd 为 AgentWorkShop 源码检出根(含 `package.json`/`node_modules`/`tests/`),T0–T5 六层全部执行,T4 与实机探针同时用 MCP 工具交叉取证。
- **模式 B — 外部纯 MCP 远程模式**:外部 Agent harness 只连了 MCP 插件、本地无 AWS 仓库(或用户要求不动本地构建)。此时只执行 MCP 可达的实机/配置/治理探测层(T2 子集、T4、部分鉴权与负例),**T0、T1、T2 本地套件与 T5 构建发布冒烟必须逐项标 `NOT_RUN(需本地源码 shell)`**,最终结论只能写「MCP 实机子集通过(X 项通过, Y 项跳过);全量 T0–T5 未裁决,不可据此宣称全系统无回归」。
- **诚实交付铁律**:禁止把模式 B 的子集 PASS 写成「六层全绿」;禁止把模拟器证据写成物理 PLC/HIL 验收;外部依赖(IDD/RAG/大模型额度)缺失时如实标 `NOT_RUN`/`PARTIAL` 与原因,不静默跳过。

### 0. 环境与实例纪律(先于一切套件)

- **隔离实例首选**:本地起全新隔离实例必须用 `AW_MODE=home` 显式强制——repo 检出目录内启动时 repo 模式优先,缺 `AW_MODE=home` 会把 `AW_HOME` **静默忽略**挂到共享 `<repo>/.AgentWorkShop` 库(识别特征:`needsSetup:false` 且 `activeChannels>0`,2026-10-28 实测坑)!命令模板(仅本地隔离测试用):
  ```bash
  AW_MODE=home AW_HOME=<全新临时目录> PORT=<空闲端口> NUXT_SESSION_PASSWORD=<随机≥32字符> node .output/server/index.mjs
  ```
  生产模式缺 `NUXT_SESSION_PASSWORD` 会拒绝启动(安全屏障不是缺陷)。长隔离实例用本地 `scripts/_audit/detached-start.mjs --port <port>` 真分离。
- **共享/生产实例红线**:端口纪律 3001=`aw start`、3300=演示、4010=共享模拟器(托管影子绝不指向它,工具窗口 `4006..4056` 非 4010);不重启、不杀共享/生产进程,不清库、不删既有线。对 `127.0.0.1` 调用带 `NO_PROXY='127.0.0.1,localhost'`。
- **MCP 前置与总闸**:`aw_status` 确认 `base`/`mcpUrl`、鉴权与 `mcpEnabled=true`(未开启引导用户到「系统设置 → MCP 集成 → 启动 MCP 集成」或 MCP 插件面板开启,或 env `AW_MCP_ENABLED=true`);未鉴权先 `aw_login`;用 `aw_user_me` 记录本轮验收用户 `id/role`。
- 特殊运行开关(本地实例级):注塑闭环若需取消试验节拍门设进程 env `AW_TRIAL_INTERVAL_MS=0`(重启进程才生效,仅隔离实例);`AW_BENCH_MODE=1` 必须配 `AW_BENCH_ACK=1` 才生效,生产验收绝不开;UI 走查(Puppeteer/Playwright)等页用 `domcontentloaded`(SSE 长连接下 `networkidle` 永不触发),dev 实例大内存可带 `NODE_OPTIONS=--max-old-space-size=6144`。

### 1. T0 静态门禁层(模式 A 本地执行;模式 B 标 NOT_RUN)

```bash
npm run lint && npm run typecheck && npm run docs:check && npm run i18n:check && npm run readme:lint
```

任一红即止。`docs:check` 同时校验文档版本号=package.json、宿主工具数、设置项数(live/restart 拆分)、站点副本与源文档引用一致;改 `shared/config/schema.json` 设置描述符后不同步文档计数必红(本插件 `mcp-adapter` 的设置走插件 manifest 声明,不占 `schema.json` 静态计数)。

### 2. T1 单元与契约层(模式 A 本地执行;模式 B 标 NOT_RUN)

```bash
npm run test:unit
npm run test:mcp
npm run test:plugin-lifecycle
npm run test:sdk-surface
npm run test:twin-provider
npm run test:skills
```

单测须用 `npm run test:unit`(自带 `--tsconfig .nuxt/tsconfig.server.json --test-force-exit`),裸 `tsx --test` 会因路径别名解析挂掉。与本轮 MCP 改动直接相关的定向套件:

```bash
npx tsx --tsconfig .nuxt/tsconfig.server.json --test --test-force-exit tests/mcp-adapter-server.test.ts tests/mcp-catalog-contract.test.ts tests/live-acceptance-workflow.test.ts
```

MCP 纯 MCP 远程模式下也能通过 MCP 侧核对「工具目录契约」:用 `tools/list`(客户端原生 MCP 列表能力)核对工具名唯一、全部 `inputSchema.type==='object'`、与 `aw_tools_list`(宿主 host-tool 注册表,注意这是频道 Agent 工具面,和 MCP 业务工具面是**两个不同目录**,数量不相等是设计差异,不得混为一谈)区分记录。

### 3. T2 实机核心闭环层(发布判定主证据;区分纯 MCP 探测与本地套件)

#### 3.1 纯 MCP 可执行的实机子集(模式 A/B 均做,负向断言是核心资产)

按顺序在**本次隔离实例或专属模拟测试线**上执行,全部记录真实返回摘要与 id:
1. **栈健康与安全屏障**:
   - `aw_system_health`:`healthy===true`、`health.status==='ok'`、`workshop` 就绪状态与 `version` 记录;`aw_status` 记录 `mcpEnabled=true`。
   - 鉴权负例:`aw_request({ method: 'GET', path: '/api/workshop/aml', auth: false })` 不带 token 必须返回 HTTP `401` 错误(isError 且文本含 `401`)——未鉴权返回 200 即安全事故!
   - 宿主治理屏障抽查:调 `aw_request` 访问不存在路径应 404(`workshop` 统一 NOT_FOUND 信封);插件管理路由不带权限访问应 401/403。
2. **插件装载与内置面**:跑第 5 节 T4 的 MCP 检查项(`aw_plugin_list` `failures` 为空、`mcp-adapter` 为 `builtin` 且 enabled)。
3. **产线治理闭环(仅模拟测试线)**:
   - 用 `aw_sim_twin_build` 起隔离托管影子孪生(模式 B 小蓝图:1 个温度 SP + 1 个温度 PV `dynamics.follows` 跟随温度 SP + 1 个独立压力 PV)→ 确认 `liveness.pass=true` 且拿到 `exports` `driverConfig`。
   - 用 `aw_onboarding_provision` 建 `simulated:true` 测试线 + DCW/DAQ 节点(`stepLimit` 显式小步幅,如 1~2,`holdIntervalMs` 设 0 或 120000 避免保写干扰测试节拍)+ 产品与配方 → `aw_line_start` 开跑 → 等采样后用 `aw_daq_samples` 确认样本落库。
   - 跑 `aw_line_verify`(`mode:'test-write', confirmTestWrite: true` 于该 `simulated` 线):核对越界 V2 被拒且点名约束层、合法写 V3 回环偏差在精度内、V6 journal 非空与保护线未扰动;读 `overallPass`。若因 60s 频控导致测试写节拍未满足,记录 `message` 区分「频控保护生效」与「功能缺陷」。
   - **四层限界与写咽喉负例**:超量程写必被 400 拒;跨线参数核对用 `aw_param_list({ lineId: 另一线 })` 确认按 `lineId` 隔离;停线(`aw_line_stop` 按治理)后核对停线态写拒绝(物理线绝不做这些写测试!)。`write-attempt` 类台账核对看 `aw_dcw_journal` 与 `aw_optimizations_list` 实际留痕。
4. **本体只读面**:`aw_ontology_list` / `ontology_scene_inspect({ lineId })` / `ontology_node_neighbors` / `ontology_rule_explain` / `ontology_version_compare` 对目标已发布线查询——未发布本体的线如实标「无已发布本体,本体负向守卫未覆盖」,不假装测过;草稿编译/发布属治理写操作,须按本体审批链在隔离环境由有权限用户确认后执行(不越权自批)。
5. **模型闭环与优化器只读/门禁面**:`aw_model_list` 按 `stage` 统计模型,`aw_aml_model_get` 抽查门禁摘要,`aw_aml_twin_providers` 确认 Provider Registry 可用与 Provider 健康;`aw_twin_profile_get` 核对频道 `toolProfile/optimizationMode/controlPolicy/boundModelId` 一致性;`aw_optimizations_list` 查探索/优化留痕结构。跨阶段晋升负例:对 candidate 模型尝试不合规 `aw_model_promote` 到 `production`(跳级/未过门禁)应被 400/409 fail-closed 拒(在隔离实例已有 candidate 模型时执行;没有 candidate 模型则标未构造前置,不硬造失败数据)。
6. **科学探索/科学闭环本地套件**:完整的 DoE 分级、动作覆盖 G6、互审阻断等统计链依赖本地脚本与较长采样窗口,放下面本地套件表执行;纯 MCP 模式标 `NOT_RUN`。

#### 3.2 本地源码套件(模式 A 按需/全量执行;模式 B 全部标 NOT_RUN)

执行前核对仓库 `package.json` scripts 与 `scripts/` 实存文件(脚本清单随版本演进,以实存为准,不臆造命令):

```bash
npm run test:e2e-line
npm run test:e2e-scientific
npx tsx --tsconfig .nuxt/tsconfig.server.json --test tests/identifiability.test.ts
npx tsx --tsconfig .nuxt/tsconfig.server.json --test tests/intervention-ledger.test.ts
npx tsx --tsconfig .nuxt/tsconfig.server.json --test tests/action-coverage-g6.test.ts
npx tsx --tsconfig .nuxt/tsconfig.server.json --test tests/experiment-plan-p4.test.ts
npx tsx --tsconfig .nuxt/tsconfig.server.json --test tests/cross-check-p5.test.ts
npx tsx --tsconfig .nuxt/tsconfig.server.json --test tests/ontology-learning-p6.test.ts
```

注塑闭环(本地隔离实例配好节拍 env 后):`npm run test:e2e-injection`;本体与模型/优化器本地专项脚本(`scripts/e2e-ontology.mjs`、`scripts/e2e-ontology-live.mjs`、`scripts/e2e-model-loop-live.mjs`、`scripts/e2e-optimizer-live.mjs` 等)先确认文件存在再执行。裁决双证 = 脚本尾行结论 `PASS(n/n)` + 本轮 `evidence/` 或 `docs/audit/evidence/` 下按「日期-套件」命名的 `report.json`/结果文件;只认本轮新产物。

#### 3.3 三段式能力验收(「看到 → 控制 → 学得好」)

| 段 | 判据 | 取证来源 |
| --- | --- | --- |
| 看到(抓取) | DAQ 实采进 TSDB 可按批次/时窗取回并带物理语义;数据集 manifest 含动作覆盖/质量报告 | MCP `aw_daq_samples` + `aw_aml_dataset_preview`(已建数据集时)+ 本地 `action-coverage-g6` 单测(模式 A) |
| 控制(下发) | 下发全过写咽喉:量程/步长/60s 频控/保持窗联锁;`manual` 挂 HITL;`auto` 必带 hypothesis;真实线 DoE 单卡批准与节点归属校验 | 模拟线 `aw_line_verify` + `aw_hitl_pending`/`aw_hitl_history` + 本地 `test:e2e-line`/`experiment-plan-p4` |
| 学得好(经验) | 每步判定回填台账;负结论可断言;证据回灌本体;互审能拦「模型有效应但本体无路径」 | `aw_optimizations_list`/`aw_optimization_judge` 留痕 + 本地 `cross-check-p5`/`ontology-learning-p6`(模式 A) |
| 失败即证据 | 跨线拒/欠功效(UNDERPOWERED)不声称效应/未批准执行拒/冲突下发拒/无证据因果断言标 anecdotal | 各套件负例断言必须真红转绿(即负向用例按预期被拒绝) |

红线:**不得以「AI 说有效应」代替统计判定**;窗口不足 `UNDERPOWERED` 时正确输出是「不可辨识」,不是「无影响」也不是「有影响」。

### 4. T3 回归面(模式 A 抽跑;模式 B 只跑 MCP 消息/协作冒烟)

本地回归套件(先确认文件存在,用全新隔离实例运行,命令见各脚本头注):
```bash
npm run test:api-live
node scripts/_audit/aw-mcp-live-e2e.mjs
node scripts/e2e-agent-team.mjs
node scripts/e2e-hitl-live.mjs
node scripts/e2e-auth-matrix.mjs
```

纯 MCP 模式在隔离测试频道做轻量协作冒烟:`aw_workspaces_list` → `aw_channel_create`(或选本次专用测试频道)→ `aw_message_send` 发一条测试工作消息(记录返回消息/task id)→ `aw_messages_list` 回读确认到达与标识一致 → 收尾按清单清理测试频道(`aw_channel_delete` 传 `confirm:true` 前征得用户同意)。注意**不向陌生/生产频道乱发测试消息**,跨频道消息检查用 `aw_messages_list` 只读核对。

### 5. T4 插件装载与工具注册面(纯 MCP 完整可做,模式 A/B 必跑)

1. `aw_plugin_list`:全部 `enabled` 插件核对,宿主返回 `failures` 必须为 `[]`(或有明确基线已知项且逐项解释来历——目标 0 新增 failure);确认 `mcp-adapter` 在内置 `builtin` 列表中 `enabled=true`、有 `client` 与设置分组(`aw_plugin_get({ name: 'mcp-adapter' })` 复核)。
2. `aw_tools_list`:记录本轮工具注册表总数、builtin/plugin 来源分布与 `available=false` 工具清单——**不使用历史固定数字(如旧文档 108)做断言**;`available=false` 若在隔离实例出现,核对构建版本与插件装载状态,不要重启共享实例,需要重建只重建本次 disposable 隔离实例或交维护窗口。
3. 工具面抽真:用 `aw_agent_tools_list({ agentId })` 查指定测试成员可见工具,再用 `aw_agent_tool_invoke` 实调 1~3 个**只读**工具(按本轮实际已注册工具选,如 `daq_query` 或可用的诊断查询工具)回包结构合法;插件自定义 API 用 `aw_request` 只读抽查返回非空且鉴权符合声明。
4. MCP 适配插件自验:MCP 客户端原生 `listTools` 拉到的工具数与插件 `tool_groups` 设置一致,`aw_status` 返回 `transport` 与实际连接方式吻合(HTTP 插件模式为 `streamable-http` 且带 `mcpUrl`)。

### 6. T5 发布产物冒烟(模式 A 本地执行;模式 B 标 NOT_RUN)

```bash
node bin/aw.mjs build
npm pack --dry-run
```

在 fresh 临时 `AW_HOME` 上以 `AW_MODE=home`、`NUXT_SESSION_PASSWORD` 启动 `.output/server/index.mjs` 后核对:
- `GET /` 返回 200;`GET /api/workshop/aml` 不带 token 返回 401(鉴权正确);缺 `NUXT_SESSION_PASSWORD` 的生产启动被安全屏障拒绝。
- `npm pack --dry-run` 文件清单含 `.output`、`skills`、`mcp`、`server/plugins-builtin`(以及 `.AgentWorkShop/prompts`),确保 `mcp-adapter` 插件与共享 catalog 均随包分发。
- 内置插件随包冒烟:fresh 实例插件清单中 `mcp-adapter` 可装载并自启监听(`GET /api/plugins/mcp-adapter/status` 用 admin 会话查看 `running` 与实际端口)。

发版发布与打 tag 推送属对外动作,本 skill 只给出核验,不代用户执行 `npm publish` 或 `git push`(须用户明确指令与凭据)。

### 7. 裁决与报告纪律(输出模板)

报告必须包含以下固定字段(机器可读 JSON 或结构化表格落证据目录):
1. `mode`: `'local-full'` 或 `'mcp-remote-subset'`;`commit`/`version`(本地可 `git rev-parse HEAD`,纯 MCP 从 `aw_system_health` 的 `version` 记录平台版本)、实例 `base`/`mcpUrl`、证据目录路径与起止时间。
2. 每层一行:`{ layer: 'T0'..'T5', status: 'PASS'|'FAIL'|'NOT_RUN'|'PARTIAL', suites: [...], evidence: [...], note }`。`NOT_RUN` 必须写具体原因,`PARTIAL` 必须列未覆盖套件名。
3. **结论公式**:
   - 模式 A 六层全 `PASS` 且 `0 FAIL` 才写「本轮全量 T0–T5 系统无回归」;
   - 模式 B 一律写「MCP 实机验收子集: PASS a / FAIL b / SKIPPED c;T0/T1/本地套件/T5 为 NOT_RUN,**未做全量系统无回归判定**」——只要 `FAIL>0` 就写存在失败并列出原始失败证据。
4. 负向断言是资产:越界 400 点名约束层、跨线/跨用户 403、未鉴权 401、停线后写被拒、无 benchRunId 晋升被拒——**报错才是对的**。
5. 边界声明:模拟器证据不是物理 PLC/HIL 验收,软件测试 PASS 不是安全认证;Mimosa 等安全扫描未跑不宣称安全(如本地跑过只报本轮改动文件命中与存量基线口径)。

## 验收清单

- [ ] 明确声明本轮模式(`local-full` 或 `mcp-remote-subset`),测试全部在隔离实例或专属 `simulated` 测试线进行,共享/生产实例零重启零破坏
- [ ] 模式 A:T0–T5 每轮实际输出落证据目录,0 FAIL;模式 B:T0/T1/本地套件/T5 如实标 `NOT_RUN`,未宣称全量无回归
- [ ] 鉴权负例(无 token 401)与模拟线越界限界负例通过;被拒不伪装成系统缺陷,功能失败不伪装成环境噪声
- [ ] 三段式(看到/控制/学得好)各有本轮证据或明确的 `NOT_RUN` 标注;欠功效不声称效应红线守住
- [ ] `aw_plugin_list` 无新增 failures;`aw_tools_list` 计数为本轮实测值而非历史固定数字;`mcp-adapter` 工具面与 MCP `tools/list` 一致
- [ ] 结论一句话包含:模式 × 各层 PASS/FAIL/NOT_RUN 统计 × 外部依赖状态 × 模拟/物理边界声明

## 治理红线

- 测试自动 HITL 裁决仅限 `simulated` 隔离测试线的测试语义;绝不代用户宣告投产或批准生产变更。
- 共享/演示实例禁破坏性操作(清库/删线/停总控/改他人绑定);回归套件一律自带隔离实例。
- 环境污染(陈旧进程/锁/端口占用)先按证据归因,不把环境污染当系统缺陷,也不把真实功能缺陷当污染掩盖。
- 禁止「删测试/放宽断言保绿」:断言数下降或套件被移除必须逐条解释来历并经用户知情。
