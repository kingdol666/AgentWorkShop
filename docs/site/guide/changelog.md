## v0.24.4 — aw-pi on the operator's USTC gateway, omp settle race fix and defect triage（2026-12-02）

- **aw-pi now runs on the operator's existing USTC credentials**: the key was read from the existing omp/cc-switch configuration and written to the managed `<configRoot>/harness/aw-pi/auth.json` (`ustc` / `deepseek-flash` / 1M context). Live: a data-analyst worker produced a `daq_query`-grounded report (36×15 s buckets per node, TT-101 49.12 °C latest, sd≈0.17 °C); a lead produced a supervision decision (60 s-bucket mean 49.354 °C, +0.91 °C over 37→42 %, back-solved 72–84 % valve, staged 47→77 % plan); and a governed write completed — `recipe_propose` → approval `ap-10552806` → batch `rr-a0f5a` **ACK verified 1/1** → valve 47.0 % with PLC readback 47.0 %. aw-pi 接入操作员现有 USTC 网关，worker/lead 真实作业与 47% 治理写回读全部实机通过。
- **omp supervision no longer writes history after a turn settles**: late stdio events had been triggering `agent turn is no longer active` log storms after hard timeout / abort. The event callback now returns early once resolved (queued history writes still flush within 2 s), and root-ended/lease-invalid retirement paths settle the pending supervision explicitly instead of waiting for the child exit event (which could hang to the 900 s timeout) (`tools-steer.ts`). 修复 omp 监督收口后的迟到事件与退役不收口两个竞态。
- **Historical defect triage**: omp 900 s timeout is upstream fail-closed; aw-pi missing local key was configuration; simulator cold-boot/SP drift is external and now repaired by `evidence/2026-12-02-round9-line-acceptance/tools/r9-prepare-line.mjs`; SUBMITTED root queue follows the 5-min rescue / 30-min busy-stuck thresholds; local gpt-oss-20b prompt echo is a model limitation. 历史缺陷逐项归因，外部问题脚本化恢复。
- **Known open issue**: sustained aw-pi heavy turns can starve the in-process event loop; the desktop sidecar watchdog restarted the backend 3 times during the round with consistent data. Needs CPU profiling; not claimed fixed. 已知性能项如实记录。
- **Verification**: unit 2,732 / 2,728 pass / 0 fail / 4 skip; typecheck; eslint; docs 102/0; production build; boot smoke 6/6.

## v0.24.3 — 记忆生命周期成文、召回热路径优化与密封扫描处置（2026-12-01）

- **记忆生命周期中英双语成文**（新页 `guide/memory-lifecycle`）：存储（回合落定 → 24 小时工作记忆；任务终态 → 幂等 `task:<id>` 成果/教训；`save_memory` 三档作用域与共享近邻/证据门；peer/dialog 行）、整理（任务后 45s 手册 + 10 分钟陈旧门；30 分钟 Curator 单飞巡检，每轮 2 频道、回收 stale run；独立 30 分钟图谱巡检；6 小时维护）、注入（L0 简报 → L0.4 核心块 → L0.5 手册+图谱摘要 → L2 共享区 → L1 引子，统一 500 token 硬顶；RRF 向量权重 1.6、team k=40、MMR λ=0.7、作用域加分；全文走显式 `search_memory`）。README 能力表与侧栏已挂接。
- **召回热路径不再逐行查访问策略**：`inScope` 原先对 FTS/向量/图谱的每个候选行调用 `memoryAccessMode`（每次 prepare+执行两条 SELECT）；现在候选收集阶段只解析一次并逐行复用（注入装配阶段保留自己的单次查询），`disabled` 直接短路为空命中，行为不变。
- **两轮 Mimosa 密封扫描如实分级**：deep 轮 `inconclusive`（62 条静态 finding，0 条业务逻辑候选）；normal 轮 `completed`（35 条，`server/` 无 high）。15 条 `server/**` deep 记录逐行核实为误报（argv 数组 + `shell:false`、`safeFetch` 即 SSRF 防护、zod 参数解析、数值钳制、预编译语句）。处置表：`evidence/2026-12-01-round8-security-docs-release/mimosa-triage.md`。deep 轮覆盖缺口仍在，本轮不宣称完整安全通过。
- **质量门**：单测 **2,732 项 / 2,728 通过 / 0 失败 / 4 跳过**（最终复跑；首轮 1 项 libuv teardown 抖动，单跑通过）；typecheck；eslint；docs 102/0；生产构建与 boot smoke 6/6。桌面端 0.24.2→0.24.3 就地升级并完成记忆生命周期实操验收（注入 → 45s 手册 → 下一任务注入 curated）。

## v0.14.0 — 受治理产品经验：不可变版本、统一解析器、围栏写入（2026-11-20）

- **不可变经验版本**：`experience_versions` 只插不改（内容/证据快照哈希）、CAS 指针（`EXPERIENCE_VERSION_CONFLICT`）；事务化幂等回填，旧行 → `legacy-unverified`（不自动注入）；跨 kind 同键隔离（`EXPERIENCE_KEY_CONFLICT`）。
- **统一治理解析器**：授权 epoch → 产品/配方作用域 → 用途三段闸；`automatic` 只认 `validated` + `canary/active`；overlay 缓存键含 epoch，撤权/换产品即时停止注入。
- **宿主来源发布门**：晋升 `active` 必须引用 `host-evaluation` 台账（真实 C−B 测量，`pValue: null` = 未做显著性检验）；发布 = 待发布 + 审计 outbox → CAS 激活，maker-checker 分离；客户端自报台账只读展示；撤销只停注入。
- **产线写尝试账本**：`prepared/dispatched/verified/rejected/not_sent/unknown` 持久记账；重启对账不自动重发；旧批准按代次/租约/上下文/载荷拒绝复用；HITL 行补关联列。
- **计划进度与待批围栏**：`planProgress` 投影 + `PLAN_CHANGE_PENDING` 拒绝待批冲突建项。
- **依赖健康与证据质量**：分域决策（未知效果 → attention）；批次质量闸控制证据/训练；外部任务终态与产物有效性分开出账。
- **本体三态与工件复用**：缺声明边 = `unknown`；护栏可观测性/谱系/校准/漂移闸工件复用；本体候选带证据来源走人工发布门。
- **验收 runner 与主干检查器**：模拟清单预检 BLOCKED 先于任何写；主干审计绑定精确 SHA + 证据摘要矩阵。

## 兼容性边界（v0.14.0）

- 受治理经验的部署必须经人工发布门：新版本为 candidate/none，自动注入只认 validated+canary/active，回填旧行 legacy-unverified 不继承部署。
- 未闭合产线写尝试对账为 not_sent/unknown 且绝不自动重发；unknown 须人工独立核实。
- 晋升 active 必须引用宿主来源评测；客户端自报台账只读展示、不能授权发布。
- 既有 validated 行回填后不再自动注入，需经审阅面查看或走新发布门重新发布。
- agent-token 回程桥缺少可信回合来源，过滤并拒绝危险工具及授权/派发工具；插件工具必须显式声明 `riskClass: 'read'` 才能通过该层，其他治理门仍生效。
- `dispatch_task` 拒绝随任务的 `grant_node_ids` / `grantNodeIds`；先单独 `team_grant_nodes`，再派发，失败后检查并按需撤销授权，两步不具原子性。委派默认 `manual`，`auto` 须显式 `confirm: true`。
- 原生 omp 的工作或监督回合中止时退役进程；正常完成后的迟到帧逐回合来源仍未解决。无新增物理 HIL 或安全通过声明。
- 已保存的 Channel 场景提示词、成员配置及自定义 prompt 不会因默认提示词更新而自动改写；请检查并手动迁移旧的随任务授权指令，保留原有定制。
- 结构化配方审批卡的 `choice` 为方案集 0 基下标；越界或缺失一律按拒绝收敛（fail-closed）。
- 仿真器进程重启会清空预设设备；平台写入前需重新物化蓝图设备（配方与台账独立保留）。

## v0.13.0 — IDD/RAG 插件 v1 契约与三系统验收（2026-11-18）

- **diag-bridge v2.4**：`external/v1` 为主契约，提交前 `GET /capabilities` 定轨（5 分钟指纹缓存）+ 显式 `contract=legacy` 回退；六态生命周期，`awaiting_input` 占产线单飞锁并按老化上限转 `expired`；新增 `diag_chat` / `diag_stop` / `diag_deposit`；全 7 意图与 ontology / preprocessing / report-language 透传；9 类错误码映射为可读处方。
- **rag-bridge v2.3**：`kb_doc_create` / `kb_doc_search` / `kb_doc_read` / `kb_catalog` 落在 `aw-docs`（与 `aw-industrial` 分键）；two-stage 主检索 + 带标注的关键词降级；创建幂等并用 `index-document`（向量 + BM25 增量）建索引。
- **一条闭环入库**：`diag_deposit` 取已完成 run 的报告 → 写 `aw-docs` → 建索引 → 打标签 → 两段检索自查；空报告可读失败、不落半截文档。
- **写安全与可观测**：`isPolicyWriteTool` = 静态写名单 ∪ 已注册插件 `riskClass='write'`（实时注册表）；插件 health 暴露逐工具 ok/err 计数；写类工具留 ops 审计。
- **验证**：lint、typecheck、build；unit 2059/2060（1 skip）。全新 home 三系统验收：供给 9/9、频道锻造 11/11、V1–V6 11/11；142 宿主工具（127 内置 + 15 插件，schema 增量 ≈965 tokens）；真实模型回合原生调用 `kb_doc_search → kb_doc_read → diag_run → diag_status`；受治理闭环 SP 156→150→144→138 °C（每步 HITL、设备证实 1/1），PV 复测 3/3 落 [138,142]（均值 139.68）。详见 [IDD / RAG 插件集成](/guide/idd-rag-plugins)。
- **边界**：IDD quick-screen/stability 在 60min/2,312 行导出数据集上 40min 未落终态（外部技能/引擎）；deposit 链路以明确标注的 mock 报告证明；云端模型供应商当日不可用，真实回合使用本机模型；Mimosa 深扫封印但 inconclusive，不宣称安全。

## v0.12.0 — round-3 agent safety boundaries（2026-11-17）

- Claim 令牌全生命周期：持久化每认领 UUID token,认领/释放/重投/消费/隔离全部按精确 token CAS（`messages.claim_token`,schema 契约 v3）;steer 结算前复检资格,恢复保留联动改为隔离不重放。
- 旧任务恢复保留新增管理员处置面：`GET /api/workshop/tasks/recovery-holds` 与 `POST /api/workshop/tasks/:id/recovery-disposition`（审计留痕;释放连接树标记、按重投预算复位在飞消息、绝不自动重放、任务状态不动）。
- DCW transport-ack 写验证（`holdObserve`）：broker 受理的写须等独立 DAQ 观测跟随目标才解除保写锁；超时或未声明显式写 `lastError`,不再静默停心跳；观测轮询滑动读窗并按写代际取代。
- 模拟器归属证明端到端：模拟器暴露 `/api/attestation` 回显拉起方注入的 nonce；`sim-attest.mjs` 拉起即失败关闭；全部接入入口在任何平台请求前核验 nonce+环回+pid+端点绑定；verify-line V2/V3 写验收对已证明模拟器解封。
- 孤儿任务引用不再永久阻塞空闲卸载（引用任务全部不存在才豁免）,原始行留作证据。
- bugbot 加固：holdObserve 观测滑动窗、治理审计 driver_start↔end 全配对、接入端点扫描器只认显式端口/URL 键。
- 验证：lint/typecheck/build;unit 2015/2017;多轮实机验收（FA 端到端、RSD 闭环、论文算子 optimization_explore、双场景派遣/记忆）;Mimosa deep 有 seal（43 findings 已定性,不宣称安全通过）。
- 边界：仅仿真证据非物理 HIL;omp 上游在并发负载下不稳定（PROCESS_EXIT 重建循环+15 分钟硬超时收口,平台侧防线零丢失零误执行）;RAG 内部 kb_agent 写路径仍不可靠（直连 API 已证）;Mimosa inconclusive 不构成安全通过。

## v0.11.3 — 已发布版本与历史产线集成快照（2026-11-16）

- 已发布的 0.11.3 中 `markConsumed` 只按 `state='consuming'` 守卫：消息处于 pending/dead 时不会被消费，但重新认领为 consuming 后旧回合仍可能消费它，并非按执行次数隔离的 CAS。

- 新增双语产线集成指南，覆盖 Channel 模式、product-bound Session、记忆/经验作用域、DAQ/DCW 工具顺序与向量 raw/normalized 契约。
- 更新 onboarding、协议、PLC twin、文档到 Project、全系统验收 Skills；校验 `skills/` 与 `.agents/skills/` 双副本一致。
- 当时扩充文档双语同构与新页面检查；README/VitePress 区分当时的 v0.11.2 发布证据与源码状态。
- 以下为发版前源码与文档适配的历史记录；v0.11.3 已发布，历史门禁和模拟验收不证明当前未合并改动已通过验证。
- **2026-11-16 隔离模拟演示**：全新 `AW_HOME` + 五协议影子模拟器完成 1 线/5 DCW/9 DAQ 供给、V1–V6 25/25、两步 HITL 批准下发（52→54→56 MPa）与回读证实；门禁 unit 1787/1787、MCP 14/14、docs 101/101、Skills 176/176。证据见 [`2026-11-16-line-integration-skill-demo-acceptance.md`](https://github.com/kingdol666/AgentWorkShop/blob/main/docs/audit/2026-11-16-line-integration-skill-demo-acceptance.md)。V6 记录受保护线 journal 无新增锚点，不证明物理零扰动。仅模拟器证据，不是物理 HIL；seed task 在本轮窗口内未自主收口。

## v0.11.2 — 最终验收收口：recipe_trial 预检 × AML 回归 × 严格输入（2026-11-12）

- recipe_trial 在 HITL 前复用统一限界谓词，超量程与活动配方窗口越界候选不再消耗人工审批或产线窗口。
- recipe_trial 输入严格 fail-closed：null、布尔、空串、NaN、Infinity 与非数字字符串整批拒绝；有限数字与数字字符串保持兼容。
- AML 最近邻生产 helper 增加独立偏移时间戳回归：精确值优先、容差边界接受、超容差计缺失。
- 最终 main `6af25a8b` 生产式隔离验收：unit 1516/1516、PLC 11/11、Agent 9/9、API 75/75、Project 14/14、RSI 32/32、多轮 RSI 10/10；UI 6 页 overflowX=0/pageErrors=0。
- 边界如实声明：PLC 为数字孪生，编排使用 mock harness，Mimosa 完整扫描因 `scanner_enobufs` 未完成。


> 完整发布产物与逐版本说明见 [GitHub Releases](https://github.com/kingdol666/AgentWorkShop/releases)。
> 以下为核心版本节点——每个节点对应一轮可验收的能力跃迁,验收证据收录于 `docs/audit/`。

## v0.11.1 — 加固收口：取消硬停 × RSI 证据完整性 × Session 幂等 × 升级安全（2026-11-12）

- **Project 取消/终止硬停**（#176）：canceled 终态全写面 fail-closed（成员/审批/提案/绑定/成果/回调/对账）；runtime 缺失取消能力时 terminate 以 503 回滚不落终态；孤立任务实例频道事务内取消 + durable 回收；解绑先 runtime 后单事务 DB；派发 catch 分支对 canceled 项目固化 CANCELED。聚焦回归 32/32。
- **RSI 证据完整性**（#180）：bench pValue 服务端按 perSeed 配对符号检验重算；merge/promote validated 必须锚定本频道真实 COMPLETED 任务（空/伪造/跨频道/未完成一律拒绝）；pin 过滤 validated + 本频道 + line/product/channel scope + 过期 fail-closed；memory 生命周期 expected-state CAS（validated 仅自 candidate）；profile promote/rollback CAS 失败零副作用；pValue 边界（0/0.05/1/null/NaN/Infinity）单测锁定。
- **Session 幂等**（#181）：`messages` 增 `actor_user_id`/`client_message_id` 与部分唯一索引；mailbox 原子 INSERT→冲突回读，同载荷并发回放原 messageId、异载荷 409 `SESSION_MESSAGE_IDEMPOTENCY_CONFLICT`；前端 SessionManageView 生成并复用幂等键；DAQ 帧 `lineId` 贯穿 ingest→REST→WS→前端。
- **停机屏障**（#181）：`AgentRuntime.stop()` 等待消费循环/回合收尾/`dispose` 后返回；manager shutdown 先停全部 runtime 再关库——shutdown 期 `statement has been finalized` 清零。
- **升级安全**（#182）：移除 SCHEMA_SQL 内联的 messages 幂等索引（存量库升级会因列未补齐而启动崩溃），统一由 `ensureSessionIndexes` 在补列后创建；新增存量库迁移回归测试。
- **UI P0 三批**（#177/#178/#179）：壳层与设计令牌 + skip link/aria-current、群聊 ChatGPT 式节奏 + a11y、仪表盘班次状态带 + 未确认告警队列（ackAlarm 回拉）。
- **同批加固**（#165–#175）：派发后 CAS + 任务树 abort + 开工栅栏（#165）；AML 数据集最近邻对齐（#166）；real 动作证据按 MV 节点收窄（#167/#168）；锁外根任务过期收口（#169）；agent.block 协议面/前端硬化/工具用量 API（#170/#172/#173）；harness 能力声明对齐（#171）；OMP identity 补 harness（#174）；ACP HITL 三族应答映射抽纯函数（#175）。
- **质量门**：unit **1508 pass / 0 fail / 0 skip**；lint 0、typecheck ✔、i18n PARITY、docs 87/0；生产式隔离验收 **9 套件 0 FAIL**——PLC V1–V6 14/14、Agent 治理写 8/8、REST/WS/MCP 75/75、Project 跨频道派发 14/14、RSI 演化 32/32（含多轮持续学习 10/10）。证据 `docs/audit/evidence/2026-11-12-main-acceptance/`。

## v0.11.0 — 项目中心 × RSI 经验演化 × 真实模型实证（2026-11-09）

- **项目中心（Project center）**：`/projects` 成为一等入口——侧栏、工作台首页、命令面板、路由元数据四处可达；列表页统计带 / 搜索 / 状态筛选 / 每项目进度 / 频道与审批 chips；`GET /api/workshop/projects` 追加 `summary`（零 N+1）；详情页真实频道名、五列执行看板、交付物三级门、决策事件统一时间线（游标分页）、`?tab=` 深链、移动端不裁切。实机验收 **39/39**（蓝图三频道 → 真实 artifact → technical 409 门 → L1/L2 → completed，真实 Chrome）。
- **RSI 经验演化**：沉淀（任务/评审/治理写）→ fail-closed 晋升门（单任务拒晋级）→ 同产线跨 Channel 共享（异线零命中）→ 配对评测 Harness Profile `pin → shadow → active` → 回读验证（mismatch 409 阻断 L1）→ 回滚 → 元层成功率；学习环 0 设备写。实机验收 **32/32**。
- **真实模型实证（omp / `ustc/deepseek-flash`）**：同 Channel 双会话真实回执 `ALPHA-…` / `BETA-…` 且零串扰；Project 工作项派发到任务实例，619 秒交付 artifact，对账 → 提交 → L1 → L2 → completed，**13/13**。
- **修正与文档**：手工项目默认 `draft`，派发前须 `activate` + 已批准 plan v1（激活本身不要求计划）；计划体不要带 `work_items/deliverables`（避免 plan alignment 重复物化）；复核权限为 owner/admin/project leader（`role=user` 403）；README 中英与 VitePress 新增 [RSI 指南](/guide/rsi)，Project 指南补齐项目中心/数据面/五面与 API。
- **质量门**：unit **1356 pass / 0 fail / 2 skip**；lint 0、typecheck ✔、docs 87/0、i18n 3293/3293、auth-matrix 29/0、REST 鲁棒 ALL PASS；插件 11/11、工具 148（127 builtin + 21 plugin）全 available。

## v0.10.0 — Harness 控制台 × Channel 多会话 × Project 交付(2026-11-09)

- **ChatGPT 式 Harness UI**:Channel 控制台、Project 详情与入口页统一重排——800px 阅读列、Agent 通栏块、用户右侧浅泡、每条回复带 harness 标识、26px 圆角 Composer、黑白发送钮;全部 `data-testid`、快捷键、@ 提及、HITL 语义与 API 保留(PR #107 / #108 / #109)。
- **Channel 多会话**:模板 → 频道 → 会话;每个会话克隆基础成员,拥有独立 runtime / mailbox / 执行锁 / 引擎进程 / 记忆域;会话内串行、会话间并行;关闭一个会话会取消其在飞任务树并卸载 clone,基础成员与其他会话不受影响。
- **Project 交付模式**:蓝图一键实例化、计划审批、带 `dependsOn` 的 WBS、技术 L1 复核、Owner L2 验收、交付物与成果台账;`observe / supervised / auto` 三模式;completed 项目可持续开发(plan vN+1)。
- **产线实证**:CAL-3 四期递进(只读分析 → HITL 写入 → 训练数据集 → 有界自主优化)真实产线 **78/78**;Channel 多会话 **20/20**;多 harness 隔离 **24/24**;Project 交付 **58/58**;UI 交互 **12/12**;unit **1253 pass / 0 fail / 2 skip**;typecheck ✔ / lint 0。
- **文档**:README(中/英)重写;新增 [Harness 控制台](/guide/harness-ui)、[Channel 多会话](/guide/channels-sessions)、[Project 模式](/guide/projects) 三篇双语指南;README 设计画布 `docs/design/2026-11-09-readme/canvas/`。

## v0.9.x — 科学探索闭环(2026-11)

- **v0.9.5(2026-11-03)** — **全功能多场景验收收口(T0–T5 + H1–H8)**:①**静态响应面数据集不再参与动态 G6 动作覆盖门**——`static_response@1` 按窗口聚合稳态样本,不做时间维因果识别,原实现把连续扫描判成"纯阶梯"而拒绝训练(优化器 live 105/105 复绿);②**Twin Provider Registry 改全局单例**——dev/多模块图下插件宿主的注册与工具面解析不再分属两份实例(`TWIN_PROVIDER_UNAVAILABLE` 消除,模型闭环 live 53/53);③HITL 审批超时 timer 保持引用(空闲事件循环不再让 Promise 永久 pending);④CI 增加 `pnpm/action-setup` 引导;⑤本体/模型/优化器实机套件夹具对齐 G6 与异步插件装载。验收:T0 静态五门全 0 · T1 单测 1017/1015/0 + MCP/插件/SDK/孪生/skills 全绿 · T2 科学 21/21·闭环 20/20·产线 44/44·本体 57/57·本体真机 87/87·模型闭环 53/53·优化器 105/105·异构 MES 23/23 · T3 api-live 71/鉴权 29/0/REST 鲁棒/时区 · T4 11 插件 failures=[]、工具 129(108 builtin)全 available · T5 build/冒烟/pack · UI 8/8;注塑闭环因演示实例无「工艺优化」worker 未跑(如实声明)。证据 `docs/audit/evidence/2026-11-03-full-acceptance-v094/`。

- **v0.9.4(2026-11-03)** — **多源异构数据与 MES 接入面全量落地(H1–H8)**:①**MES 历史 → 平台 TSDB 桥**——Agent 工具 `mes_bridge` + `POST /api/workshop/mes/bridge`,scalar 入 `daq_samples`、vector/image 入 `daq_frames`(像素入对象存储),按批次窗口打标、`(node,ts)` 幂等、批次窗外只打线标、窗口 ≤7 天/单次 ≤5000 行;`aml_dataset_build` 与 `aml_node_catalog` 接受 mes-rest 点位,打通"MES 数据 → 数据集 → 训练";②**向量网格按点位可配**——节点 `driverConfig.resamplePoints`/`sinkOverrides` 覆盖模板 resample,创建/修改期校验坏配置;③**导出 environment 列**——MES 与 DAQ 导出 `with_context=true` 追加 `line_id,run_id,product_id,recipe_id`(默认关闭保持列契约,manifest/README 始终带环境摘要);④**监督中止决策纯函数化**并补单测(`abortToCancelDecision`);⑤**MES 图像帧统一检索面**——`mes_fetch` 内联图像自动归档到 `daq_frames`/对象存储,frames API 接受 mes-rest 点位(`lineIdOf` 按真实产线鉴权,无缩略图回退主图);⑥**mes-rest 限速/并发配置化**——按目标 origin 的令牌桶 + 并发闸,节点 `rateLimitPerSec`/`maxConcurrent` 覆盖;⑦**DAQ 导出流式分页**——逐页解出即写盘,内存只留一页;⑧**MES 映射模板库**——6 个模板 + `GET/POST /api/workshop/mes/templates`,接入从"写三段 JSON"降为"选模板+填端点"。验收:单测 1017 项 / 1015 通过 / 0 失败 · lint 0 · typecheck 通过 · 异构/MES 验收 23/23 · 科学全链 21/21。详见 `docs/plans/2026-11-03-heterogeneous-mes-plan.md`。

- **v0.9.3(2026-11-03)** — **复验遗留四缺陷收口(P2–P5)**:①真实线 DoE 计划创建/执行前新增**步限可达性校验**——水平间隔与当前值到最近水平的距离超过有效单步限制(节点/参数/配方三层取最小,与写联锁同口径)即 422 拒绝,不再浪费一次 HITL 批准与产线窗口;执行器步序改为**蛇形可行遍历**(控制量内单调、repeat 边界变化为 0,跨控制量仍种子交织打散,满足 G6 来回阶梯);②向量/图像 DAQ 帧成功解析即**清除陈旧 `lastError`**(与标量路径同自愈语义;warn/alarm 仍由模板警告带/指标规则正确判定);③Lead 监督回合被中止(外部取消/硬超时)时,在办任务自动转 **cancel 决策**收口(带原因、可重派),不再滞留 WORKING 需人工取消;④**增益估计只信可辨识步**——新增 `estimateGainFromRows`(欠功效/混杂/负结论/Δ=0 一律排除并如实给 excluded 分母),试验结果透出 `estimatedGain/gainSamples/gainExcludedSteps`。另:`e2e-hitl-live`/`e2e-auth-matrix` 支持 `AW_BASE`。多源异构数据与 MES REST 接入面核查与优化计划(H1–H8)见 `docs/plans/2026-11-03-heterogeneous-mes-plan.md`。验收:单测 998 项 / 996 通过 / 0 失败 · lint 0 · typecheck 通过 · 科学全链 21/21 · 产线治理 44/44 · 本体 57/57 · 注塑闭环 6/6。

- **v0.9.2(2026-11-03)** — **真实作业演示驱动的三处写控修复**:①执行器在真实线首步前等待 60s 在线写间隔(刚开线/刚手动写过的节点不再让整份计划白失败);②写间隔被拒改为**同一步有上限重试**(安全联锁不绕过,但不再直接判计划失败);③**保写心跳与 60s 间隔活锁修复**——节点新增 `lastChangeAt`,60s 间隔只以"值发生变化"为基准,同值心跳不再推进;试验计划校验拒绝启用 `holdIntervalMs` 的控制节点(要求先置 0)。演示:PLC 模拟器孪生(modbus-tcp)+ 真实线 DoE → 基线 31.736g → 3/3 步执行 → 判定回填 + 证据 3 条 → 由实测增益下发 SP 60.6 → **重量 32.088g 入窗 [32.00,32.30]**,15/15 PASS(证据 `docs/audit/evidence/2026-11-02-e2e-optimization-demo/`)。

- **v0.9.1(2026-11-02)** — **上线前安全加固(DoE 与下发互审)**:①真实线试验计划创建/执行双重复核节点归属——跨线注入、节点不存在、targets 指向数控节点、水平越安全量程一律 422 拒绝(批准后执行器以平台身份直写,归属校验必须前移);②**运行中可取消**(每步前感知 cancelled,状态 `cancelled`,已执行步台账保留);③真实线每步驻留强制 ≥60s(与写联锁同口径,避免第 2 步被 429 打回白跑产线时间);④僵死 `running` 超预算+5min 自动置 failed;⑤**双通道互审接入下发路径**:渠道绑定 ARX 模型的工况下,`optimization_explore` 在 auto 模式被"模型有效应 + 本体明确无耦合"确证冲突直接拒(带可证伪说明),unknown 不拦,`AW_CROSSCHECK_GATE=0` 逃生;⑥干预台账判定态收敛为联合类型(修两处类型漏洞)。验收:单测 992 项 / 990 通过 / 0 失败 · lint 0 · typecheck 通过 · 科学探索闭环 E2E **20/20** · 文档一致性 89/0。
- **v0.9.0(2026-11-02)** — **可证伪的探索闭环:可辨识性门禁 · 干预台账 · 正交 DoE · 本体证据回灌**。新增 `aml/identifiability.ts`(主导扰动周期 / 建议窗 3×周期 / bootstrap CI / MDE / 共线诊断;窗口充分的无效应 = 可辨识负结论,欠功效时禁止声称有效应)并接入探索前置门与判读文案(`AW_IDENT_GATE=0` 逃生);新增全路径**干预台账** `intervention_events`(手动/Agent/配方/回退在 DCW 写咽喉单点入行,判定回填);新增 **G6 动作覆盖门**(控制水平数 ≥3、与时间 \|r\| ≤0.9,另用连续段判据抓 2 水平纯阶梯)+ ARX 阶跃仿真动作敏感度;`process_model_experiments` **真实线分级解锁**(仿真线直跑;真实线 HITL 单卡 + 成本核算;随机化步序种子 = 计划 id、跨控制量打散、告警中止、预算上限、逐步关闭记录并判读);新增**双通道互审**(模型增益 vs 本体耦合边;确证冲突自动拒,unknown 不拦)与**审批卡科学载荷**(效应/CI/MDE/覆盖/证据边/可证伪方式);判定回灌 `ontology_evidence`(幂等,support/refute 计数);KB 入库审批卡标注无证据锚因果断言(anecdotal)并留审计。新工具 `daq_identifiability` / `intervention_history`(宿主工具 105→107),设置 138→140(aml 组 19)。验收:单测 986 项 / 984 通过 / 0 失败 · lint 0 · 全链路验收 19/19(`scripts/acceptance-scientific-loop.ts`)· 文档一致性 89/0。详见 `docs/plans/2026-11-02-scientific-exploration-acceptance.md`。

## v0.8.x — 知识与闭环(2026-10 下旬)

- **v0.8.8(2026-10-31)** — **时序存储治理与生命周期健壮性收口 + bench v2 写面**:压缩 chunk 上 `ctid` 批删必炸(TimescaleDB 2.29 实证)改为时间分片普通 DELETE;rollup SQL 三层修复使 1m/1h 聚合首次真正落行(运行期新线免重启);历史截断保最新段;逐线保留期 PUT 部分更新不再抹覆写;裁剪上界受聚合水位钳制。任务生命周期四修(停滞误杀/救援竞争/HITL 顺延/孤儿派发);Agent 工具面六修(终态诚实回执/进度钳位/授权回滚/消息校验);插件宿主 home 模式路径回归修复;MQTT 多字段(fields/jsonTemplate);bench v2 写面收尾复绿。验收:单测 913/913 · PIPELINE 执行卡全层(静态 100% · plc 13/13 · E1a 消融 · api-live 75/75 · 冻结基线逐位复现 ×2)· IDD/RAG 集成链真机全通 · P12 真实 harness episode。
- **v0.8.7(2026-10-29)** — **错误台账 error-ledger 全链 + /logs 日志页生产化**:全异常入账三入口、限流去重、对抗套件 26 断言;/logs 采集-检索-脱敏;README 双语重设计。
- **v0.8.6(2026-10-28)** — **多专家设计审查整改(P0×2 + P1×11)**:Modbus `little` 字节序纠正为**标准 DCBA**(旧实现实际解出 BADC,真实设备会静默读成 1e-41 量级);掩码凭据回写不再覆盖真实口令(入口单点剔除);帧指标告警跨帧保持;停线补种以补种时刻入库;外部 ingest 与驱动共用 sink 管线;系统兜底回退 await 后重验;配方频控在飞占位;委派 auto 必须显式确认 + 审计;`recipe_update` 审批期定义指纹比对;停机窗口不再假送达;人类调用作用域失败路径收口;工具活性信号覆盖 omp 原生;Timescale `queryTagged` 补 state/ingested_at 与分页;owner-FK 老库迁移补齐 8 列不再丢数据。验收:单测 739/739、API 61/61、产线治理 44/44、真实场景(Qwen3.5-9B + omp,worker 身份)17/17。详见 `docs/audit/2026-10-28-multiexpert-remediation-acceptance.md`。
- **v0.8.5(2026-10-28)** — **频道执行三模式**(observe / manual / auto)+ MQTT 结构化解码(jsonPath 单字段入库 / jsonKey 封装下发 / readTopic 回读)+ 安全加固 S1–S16(启动屏障、未知驱动 fail-loud、未来时间戳、MQTT 身份、告警产线隔离、Modbus 范围、单实例数据锁等)。
- **v0.8.4(2026-10-26)** — 3 分钟英文界面宣传片(README / VitePress / 独立播放页)+ EDA 管道标题、在线查看器高度与本体基线 i18n 修复。
- **v0.8.3(2026-10-26)** — 结果库复验收尾(L1/L2/L4)+ 净树发布准备;全局零态实测修正。
- **v0.8.2(2026-10-25)** — 结果库 reviewer 修复:PATCH 角色闸门、热开关、绝对 URL 与证据链。
- **v0.8.1(2026-10-25)** — **diag-bridge 分析结果库**:`diag_results` / `diag_result_get` / `diag_result_annotate` 三工具 + `/plugins` 结果面板 + 五项治理开关,默认关闭,可见面 = 诊断 Token 属主。模型**可读元数据**与本体草稿**一键自修复**;本体图 tab 升级为**节点-边可视化**(1/2 跳邻接抽屉)。同轮全量验收 821 检查全绿。
- **v0.8.0(2026-10-24)** — **本体服务 + AI 先行模型闭环**:10 类实体 × 8 种封闭关系 × 三级证据 × 五态生命周期;编译四工件(过程模型 / ProblemIR 增量 / 场景契约 / 控制守卫)带只收紧不变量与 Rule Trace;Agent 亲手建虚拟模型并经 `optimizer_profile_propose` 提议采纳,HITL 批准即发布+自动重绑——真机两轮 v1→v2→v3 零设备写入。72/72 本体 e2e · 46/46 模型闭环 e2e。详见[本体与 AI 先行模型闭环](./ontology.md)。

## v0.7.6x–7x — 治理与优化(2026-10)

- **v0.7.71(2026-10-24)** — **工艺优化器与求解器**:过程模型 → AML 训练(G1–G3 门禁)→ Profile 冻结 → ProblemIR 哈希锁定 → OSQP/SLSQP 求解 → TS 独立重算交叉核验 → 治理下发;**工具面声明式治理**(104 宿主工具全显式 references 声明)。
- **v0.7.70(2026-10-21)** — **数据管理台 + EDA 工坊**(`/data` · `/studio`):复合查询、批量导出、golden 轨迹、FDC/SPC(Nelson 1-8 / EWMA / CUSUM)、OCAP、虚拟量测、派生数据集。详见[数据管理台与 EDA 工坊](./eda.md)。
- **v0.7.66(2026-10-17)** — **工具调用统一预检**(tool-verify:参数形状 + 引用归属面 + 链式谱系回溯)。
- **v0.7.63–65(2026-10-15/16)** — 数据分析台账定稿(`analysis_reports` + `/analysis` 页 + IDD 六意图目录),死工具摘除。详见[数据分析台账](./analysis-reports.md)。
- **v0.7.62(2026-10-13)** — **数据分析系统**:`analysis_save` / `analysis_query` 一等记录,产线级权限隔离。
- **v0.7.58(2026-10-11)** — **生产化硬化**:保写心跳生命周期、mock 静默兜底封堵、帧指纹 + 对象 GC、Timescale 按天 chunk + 列存压缩、堆水位自动重生。

## v0.7.4x–5x — 平台底座(2026-09)

- **v0.7.54(2026-09-30)** — 全协议矩阵回归(Modbus/OPC UA/MQTT/HTTP/串口)与 MES 集成收尾。
- **v0.7.52(2026-09-28)** — 团队知识库开关、lead→worker 节点委派、通用闭环优化模板。
- **v0.7.50(2026-09-28)** — **双模式优化闭环**(production 影子/投用)、任意场景孪生建模、`aw mcp` 网关、产线操作页、时区底座。
- **v0.7.45(2026-09-21)** — 定时任务调度、DCW 写入保持窗、真实场景合并验收全绿。
- **v0.7.42(2026-09-19)** — 全站中英 i18n 补全与端到端验收。

## 升级说明

语义化版本;`aw start` 每次启动校验配置根并迁移旧版 `data/` 布局(以最新文件为准),数据可跨版本存活;SQLite schema 迁移在服务端启动时执行。
