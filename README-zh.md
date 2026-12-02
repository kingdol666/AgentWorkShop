<div align="center">

<img src="https://raw.githubusercontent.com/kingdol666/AgentWorkShop/main/docs/readme-assets/hero.png" alt="AgentWorkShop —— 让 Agent 团队运行真实产线" width="100%" />

<br />

# AgentWorkShop

**AI Agent 团队与产线在此交汇。**

[![npm version](https://img.shields.io/npm/v/agentworkshop?logo=npm&logoColor=white&label=npm&color=CB3837)](https://www.npmjs.com/package/agentworkshop)
[![npm downloads](https://img.shields.io/npm/dm/agentworkshop?logo=npm&logoColor=white&label=downloads&color=CB3837)](https://www.npmjs.com/package/agentworkshop)
[![GitHub release](https://img.shields.io/github/v/release/kingdol666/AgentWorkShop?logo=github&label=release&color=35e0a0)](https://github.com/kingdol666/AgentWorkShop/releases/tag/v0.25.0)
[![Stars](https://img.shields.io/github/stars/kingdol666/AgentWorkShop?logo=github&label=stars&color=35e0a0)](https://github.com/kingdol666/AgentWorkShop/stargazers)
[![Last commit](https://img.shields.io/github/last-commit/kingdol666/AgentWorkShop?logo=git&logoColor=white&label=last%20commit)](https://github.com/kingdol666/AgentWorkShop/commits)
[![Issues](https://img.shields.io/github/issues/kingdol666/AgentWorkShop?logo=github&label=issues)](https://github.com/kingdol666/AgentWorkShop/issues)
[![License](https://img.shields.io/badge/license-Apache%202.0-8A2BE2?logo=apache&logoColor=white)](./LICENSE)

[![Nuxt 4](https://img.shields.io/badge/Nuxt-4-00DC82?logo=nuxt&logoColor=white)](https://nuxt.com)
[![Vue 3.5](https://img.shields.io/badge/Vue-3.5-42B883?logo=vuedotjs&logoColor=white)](https://vuejs.org)
[![TypeScript 5.7](https://img.shields.io/badge/TypeScript-5.7-3178C6?logo=typescript&logoColor=white)](https://www.typescriptlang.org)
[![Node ≥ 23.4](https://img.shields.io/badge/Node.js-%E2%89%A5%2023.4-3C873A?logo=nodedotjs&logoColor=white)](https://nodejs.org)
[![SQLite node:sqlite](https://img.shields.io/badge/SQLite-node%3Asqlite-003B57?logo=sqlite&logoColor=white)](https://nodejs.org/api/sqlite.html)
[![Modbus · OPC UA · MQTT · HTTP](https://img.shields.io/badge/%E7%8E%B0%E5%9C%BA%E6%80%BB%E7%BA%BF-Modbus%20%C2%B7%20OPC%20UA%20%C2%B7%20MQTT%20%C2%B7%20HTTP-41c8f4?logo=siemens&logoColor=white)](https://kingdol666.github.io/AgentWorkShop/guide/daq-protocols)
[![Harness UI](https://img.shields.io/badge/UI-ChatGPT%20%E5%BC%8F%20Harness-c96442)](https://kingdol666.github.io/AgentWorkShop/guide/harness-ui)
[![Plugins](https://img.shields.io/badge/%E6%8F%92%E4%BB%B6-%E7%83%AD%E9%87%8D%E8%BD%BD-8b5cf6?logo=puzzle&logoColor=white)](./docs/plugins.md)
[![Docs](https://img.shields.io/badge/%E6%96%87%E6%A1%A3-VitePress%20%C2%B7%20%E4%B8%AD%2FEN-ffd75e?logo=vitepress&logoColor=black)](https://kingdol666.github.io/AgentWorkShop)

**[English](./README.md)** · **[在线文档](https://kingdol666.github.io/AgentWorkShop)** · **[版本发布](https://github.com/kingdol666/AgentWorkShop/releases)** · **[更新日志](./changelog.md)** · **[插件 API](./docs/plugins.md)** · **[SDK](./docs/sdk.md)**

<sub><b>源码 v0.25.0（已发布，2026-12-02）</b> · 运行时鲁棒性：aw-pi 在插件工具晚到后重建内核（重启后不再 “Tool not found”）、工具调用被强杀后清理断尾会话（下一回合不再伪造 “No result provided”）、HITL 批准后经持久化 mailbox 补送续作消息（Channel 关闭群聊也可达）、桌面看门狗在有任务/待审批时把重启宽限延长到 10 分钟 · 0.24.5 桌面更新器加固（先判版本/重试/干净重下） · aw-pi 接入操作员 USTC 网关 · 自研 harness aw-pi（第 15 引擎，进程内 pi 1.7.0 内核） · 单测 2,739 / 2,735 通过 / 0 失败 / 4 跳过 · typecheck · lint · docs 102/0 · boot-smoke 6/6 · 双语文档</sub>

<br />

*一个配置驱动的平台：**AI Agent 团队**与工业系统共享同一运行时。Agent 查询遥测数据，并通过受治理路径提出监督参数变更；写入是否需要 HITL 由有效的产线、Channel 与绑定模式共同决定。模拟证据不等于物理 HIL 或生产投用批准。*

</div>

[快速开始](#快速开始) · [看 90 秒系统片](#看-90-秒系统片) · [当前源码](#当前源码-v0243已发布) · [0.24.2 更新内容](#0242-更新内容) · [Agent 团队模型](#agent-团队模型) · [核心能力](#核心能力) · [设计架构](#设计架构) · [验证与验收](#验证与验收) · [文档站](https://kingdol666.github.io/AgentWorkShop)

---

## 看 90 秒系统片

[![AgentWorkShop 0.20.1 —— 90 秒系统片](https://raw.githubusercontent.com/kingdol666/AgentWorkShop/main/docs/readme-assets/promo-poster.jpg)](https://kingdol666.github.io/AgentWorkShop/#film)

真实 0.20.1 桌面实例的作业回放，不是 UI 渲染稿：提交目标 → 取数 → 双口径统计 → 写交付物 → 更新中心。片内数字来自任务 `0c3e927d`，可在任务详情与交付物抽屉里回读。中文字幕驱动，无配音。[在文档站观看](https://kingdol666.github.io/AgentWorkShop/#film) · [MP4](https://kingdol666.github.io/AgentWorkShop/demo/agentworkshop-0.20.1-promo.mp4) · [分镜索引](https://kingdol666.github.io/AgentWorkShop/demo)

---

## 这是什么？

一个配置驱动的平台：**AI Agent 团队**与工业系统共享同一运行时。Agent 可以查询遥测数据，并通过受治理路径提出监督参数变更；写入是否需要 HITL 由有效的产线、Channel 与绑定模式共同决定。模拟证据不等于物理 HIL 或生产投用批准。

- **监督层定位**（SCADA 同位，秒级软实时）：数采、写控、产线/配方/批次、权限、审计一体；
- **Agent 不是聊天装饰**：15 个执行引擎可混编（含进程内 `aw-pi` 内核；omp / codex / opencode / claude / gemini / …），7 态任务机 + 根任务队列 + HITL 审批，并用 **Channel → Session → Agent** 三层对象模型保证团队隔离；
- **交付是一等概念**：**Project 模式**把蓝图变成计划、带依赖的 WBS、L1 技术复核、L2 Owner 验收与真实交付物——交付物不通过，项目不算完成；
- **作业链按治理阶段实现**：读取 → 分析 → 提案 → 按有效策略审批（如适用）→ 下发 → 回读/审计；每份验收证据应注明实际覆盖范围及使用模拟器还是物理设备。

## 当前源码 v0.25.0（已发布）

当前源码版本为 **0.25.0**。本轮把 session 变成每一段对话的唯一依托，并给所有 harness 一个统一的人类在环交互面：

- **每段对话都有 session**：未选中会话时，首条消息/任务经 `POST /channels/:id/sessions/start` 自动建会话并选中；任务、子任务、Agent 回复与任务结果全部带 `session_id`，时间线和任务线按选中会话拉取。
- **会话可共享**：`channel_sessions.visibility`（private|channel）+ `session_members`（owner|member × invited|active|declined|left）。邀请频道成员、接受/拒绝、公开会话加入/离开；active 成员可把频道挂到自己的 workspace。
- **所有 harness 共用一个 HITL 弹窗**：omp / dcw / codex / opencode / dsh / claude / qwen / hermes 的审批、原生 `once|always|reject`、单/多问题、多选/自由文本、策略、超时与队列，统一渲染成 ChatGPT 式弹窗；时间线只保留摘要卡并可重新打开。
- **结构化配方审批**：`recipe-propose` 卡现在会渲染候选方案包，批准时必须携带 0 基 `choice`。没有 choice 时后端按 fail-closed 归一为拒绝；前端不再丢失这个裁决。
- **会话 UI 与实时块**：ChatGPT/Claude 式阅读节奏、人类/Agent/任务/系统/实时五类形态、`?session=` 深链与按会话重挂载；`BlockClusterer` 渲染流式文本/工具/状态块，任务终态后清空（包括迟到的“隐式收口”帧）。
- **可靠性修复**：HITL 快照在浏览器 HttpOnly 会话下也能加载（不再要求 bearer token）；HITL/提交后 composer 回焦；弹窗主按钮使用传送安全的颜色令牌。
- **质量门**：单测 **2,760 / 2,756 通过 / 0 失败 / 4 跳过**；typecheck；eslint；i18n 4,123/4,123；docs 102/0；生产构建。R9C 模拟产线：连通 2/2、供给 9/0、锻造 9/0、V1–V6 11/0（V6 因受保护线夹具缺失 SKIP）、冒烟 HITL 写入 25→27 并 PLC 回读；真实 `ustc/deepseek-flash` 完成 10 分钟 DAQ 分析（TT 均值 49.56°C）、受治理配方提案（`ap-740704b5`）与 27→32% 下发/回读；随后 USTC key 触达 3h/$30 额度（`OMP_LLM_422`，spend $30.0342），后续 USTC 回合如实记为外部配额失败，不计平台通过。确定性 `recipe_propose` 回归卡验证了新的方案选择器，并完成 32→37% 下发、PLC 回读 37%。
- **边界**：以上是模拟产线 + 真实模型证据，不是物理 HIL 或投产批准；USTC 配额失败是外部问题；IDD/RAG 只做了健康检查，本轮未接入作业。

0.24.8 的运行时加固、0.24.5 的桌面更新器、0.24.4 的 aw-pi/USTC 与 omp 监督修复、0.24.3 的记忆生命周期指南仍保留在更新日志中。

0.24.4 的 aw-pi/USTC 与 omp 监督修复、0.24.3 的记忆生命周期指南，仍保留在更新日志中。

## 0.24.3 更新内容

当前源码版本为 **0.24.3**（GitHub Release 已发，2026-12-01；本轮本机无 npm 凭据且账号级 2FA 此前已阻塞 0.24.1–0.24.2，npm 发布未完成）。本轮是文档更新 + 一处热路径优化 + 一次安全扫描处置：

- **记忆生命周期端到端成文**（[指南](https://kingdol666.github.io/AgentWorkShop/guide/memory-lifecycle)）：何时存储（回合落定 → 工作记忆；任务终态 → `task:<id>` 成果/教训；`save_memory` 三档作用域；peer/dialog 行）、何时整理（任务后 45s 手册、30 分钟 Curator 与图谱巡检、6 小时维护）、何时注入（L0 简报 → L0.4 核心块 → L0.5 手册+图谱摘要 → L2 共享区 → L1 引子，统一 500 token 硬顶；RRF 融合向量权重 1.6、MMR、作用域加分；全文走显式 `search_memory`）。README 能力表与 VitePress 侧栏已挂接。
- **召回热路径不再逐行查访问策略**：`inScope` 原先对每个候选行调用 `memoryAccessMode`，每次 prepare+执行两条 SELECT——一次 recall 叠加 FTS/向量/图谱候选可达数百次查询。现在候选收集阶段只解析一次并逐行复用（注入装配阶段保留自己的单次查询）；行为不变（`disabled` 直接短路为空命中）。
- **Mimosa 两轮密封扫描，如实分级**：deep 轮密封为 **inconclusive**（62 条静态 finding，0 条业务逻辑候选），normal 轮 **completed**（35 条静态 finding，`server/` 无 high）。15 条 `server/**` deep 记录逐行核实为误报（argv 数组 + `shell:false`、`safeFetch` 即 SSRF 防护本身、zod 参数解析、数值钳制、预编译语句）。其余 47 条位于 gitignore 的运行时数据、未跟踪论文材料、开发脚本、UI 文案与 bench 脚本。处置表见 [`evidence/2026-12-01-round8-security-docs-release/mimosa-triage.md`](./evidence/2026-12-01-round8-security-docs-release/mimosa-triage.md)。deep 轮仍为 inconclusive，因此本轮**不宣称完整安全通过**。
- **质量门**：单测 **2,732 项 / 2,728 通过 / 0 失败 / 4 跳过**（最终复跑；首轮 1 项 `managed-mcp-client` libuv teardown 抖动，单跑 1/1 通过）；typecheck；eslint；docs 102/0；生产构建与 boot smoke 6/6。

## 0.24.2 更新内容

当前源码版本为 **0.24.2**（GitHub Release 已发，2026-12-01；npm 发布因账号级 2FA 待补发）。本轮为补丁版本，在 0.24.1 的 qwen-code **0.29+ 兼容**（`initialize` 改返回 `authMethods` 并要求 `authenticate` 握手；回合面迁移到标准 ACP v1：`session/new` → `session/prompt` → `session/update` 流式 → `session/cancel`；以及漏掉事件 drain 导致的「回合零事件静默」修复）之上，继续加固 v1 回合路径：终止事件去重（abort 兜底与迟到的 `session/prompt` 响应不会各自收口一次回合），abort 定时器在回合结束时清理。aw-pi 受管网关文件 `<configRoot>/harness/aw-pi/models.json` 已在文档中明确为自定义网关的 provider/model 候选来源（内置 provider 目录仍来自 pi）。实机验收在全新隔离 home 上进行，两条模拟 PLC 产线**仅凭交付文档接入**：DHS-1 换热站（Modbus TCP；连通 16/16、供给 22/0、频道锻造 28/0、接入验收 25/0、冒烟 7/7）与 BOPET-1 薄膜线（8 节点 / 5 协议；连通 241/241、V1–V6 293/0、锻造 11/0、冒烟写 HS2 235.2→236°C 被产线接受并回读）。随后在两条产线上跑真实 `ustc/deepseek-flash` 的 aw-pi 作业：实时样本数采取证；聊天发起的工业写被 §13.3 高危作用域拒绝（fail-closed）；越界直写分别被 `NODE_RANGE_EXCEEDED`（DHS 阀 120%）与 `STEP_LIMIT_EXCEEDED`（BOPET 线速 400 m/min，Δ98 > 单步 2）拒绝；DHS 自主调优任务把二次网供水温度带进 57.5–58.5°C 目标带。手工会话在对话中途把运行实例从 aw-pi 热切换到 omp，omp 回合同时召回了会话历史与共享 `dedup_key` 记忆（暗号与算术续作）。质量门：单测 2732（2728 通过 / 0 失败 / 4 跳过）、typecheck、eslint 0 错误（RSI 红线 PASS）、docs 101/0。

## What's new in 0.21.0

- **手工会话可改名、归档与恢复**：只有手工会话开放 `重命名`、`归档`；归档后必须先关闭才能永久清理，关闭等待最多 150 ms（第二次归档返回 `SESSION_CLOSING`）；直派/项目会话的改名、归档被频道生命周期拒绝；归档列表只经可见频道与属主范围。手工会话才可管理，不把手工会话语义套到直派/项目会话。
- **删除在触发点确认**：移出频道、删除工作区、移除团队与成员、解绑数采节点、移除 Town 设备/频道、删除 DCW 产品/配方/模板、删除 AML 数据集/模型/作业、设置页 Skill/MCP/AgentPrefab/Runtime 分组、归档会话永久删除，全部改为共享 `ConfirmPopover`（标准 `a-popconfirm`）：取消不发请求，确认才执行，危险按钮用红色。多步治理弹窗（解绑预览、角色变更、插件停用、项目完成门）保持不变。普通删除/移除全部就地确认；复杂治理保留弹窗。
- **对话页自身承载全会话**：频道页顶部显示会话条（群聊 / 会话、运行数与总数、状态、新建），同页内嵌会话详情（成员、消息流、Session Context、会话 composer、改名、归档、关闭）；侧栏「会话」列表可回群聊并高亮当前会话。归档当前会话自动选下一个可用会话，没有则回群聊。会话作用域隐藏全局 composer。无需进入独立多会话页。
- **旧多会话入口移除**：`Rail`、视图选项与数字快捷键不再提供多会话；`?view=sessions` 落到 `chat`；项目任务与目录会话打开 `?view=chat&channel=…&session=…` 且只选中目标一次。历史深链不空白、不 404。
- **验证（2026-11-26）**：隔离生产构建 + 真实 Chrome UI：群聊 → 新建会话 → 会话详情 → 发消息 → 回群聊 → 侧栏会话 → 改名 → 归档 → 回群聊；移出频道、归档永久删除的确认/取消；760 px 无溢出、0 页面错误 / 0 失败请求；会话契约 **7/7**、全量单测 **2,371 项 / 2,370 通过 / 0 失败 / 1 跳过**、eslint 0、typecheck、i18n 3,577/3,577 unresolved 0、docs 101/0 与 build 全绿。本轮未跑 Mimosa 扫描，**不宣称安全通过**。
- **剩余 P2**：任务板取消（菜单/拖拽）仍然直接执行；项目归档/完成门保留原生 `window.confirm`；归档会话只能在设置页查看；Host 和侧栏各自拉一次会话清单（后续抽共享 store）；无效 `?session=` 静默回群聊。

## What's new in 0.20.1

- **时序库就绪门成为真屏障**：存储只在适配器初始化完成（或显式降级 SQLite）后才报告就绪；采集、刷盘与验收脚本都等待它。在线恢复、离线重试、旧初始化与旧 rollup 装配由代次守卫，迟到的初始化不能覆盖已恢复的适配器，也不会静默丢样。屏障拒绝会被记录，但不再冻结刷盘缓冲。
- **Timescale 必需 schema 失败即止**：必需表、hypertable、打标列与热路径索引不再吞错；任一失败会让初始化失败并释放连接池，可选索引与压缩策略只告警。SQLite 写入自愈建表；初始化前的 Timescale 写入显式抛 `TSDB_NOT_READY`。
- **CI 覆盖发布路径**：quick-gate 纳入独立 `.mjs` 套件（18 条断言），新增 `build-smoke` 作业——生产构建、隔离端口启动、健康/SSR/401、缺 `NUXT_SESSION_PASSWORD` 拒绝启动。
- **所有引擎子进程统一清洗宿主秘密**：omp、逐行 spawn 与 Claude Agent SDK 共用按名称的清洗规则（`*_TOKEN`、`*_SECRET`、`*_PASSWORD`、`*_API_KEY`、`PGPASSWORD`、`MYSQL_PWD`、provider 前缀），显式 provider key 在清洗后合并。
- **验证（2026-11-25）**：隔离生产构建实机验收——产线接入 V1–V6 **8 通过 / 0 失败**（V6 无受保护线夹具按 SKIP）、REST **73/73**、DAQ **17/17** 且降级路径仍 fail-closed、Prefab 绑定 **15/15**、真实 omp goal 任务 COMPLETED 且交付物有数据实证；全量单测**复跑 2,355 项 / 2,354 通过 / 0 失败 / 1 跳过**（发布审计记录 2,350 通过；复跑首轮 `http-drivers` 出现 1 次 libuv 收尾瞬态，单独 10/10）；typecheck、lint、i18n 3,496/3,496、docs 101/0、quick-gate 与 build-smoke 全绿。Mimosa 扫描仍为 `runStatus=inconclusive`，**不报告为安全通过**。证据：[稳定性审查报告](docs/audit/evidence/2026-11-25-stability-audit/REPORT.md)。

## What's new in 0.20.0

- **用户掌控桌面更新**：自动检查只提示新版本；用户点击「下载更新」，校验完成后再单独点击「安装并重启」。下载完成、普通退出、Esc 与默认「稍后」都不会安装或重启。
- **三种隔离网络线路**：默认跟随 Windows 系统/PAC，也可填写受限的无凭据 HTTP/HTTPS/SOCKS5 手动代理，或选择直连。手动配置只保存协议、主机和端口，不能改变固定 GitHub 仓库与资产名，也不影响 Web/本机服务。
- **可恢复且可验证的下载**：只有强校验器与 `206 Content-Range` 一致才续传；不兼容缓存从头开始。安装包必须与精确版本的 `SHA256SUMS.txt` 完整匹配后才可安装。
- **桌面单一可见品牌 owner**：嵌入的 Web 壳有自己的品牌时，Electron 标题栏收起重复字标；窄屏抽屉和无品牌页面保留简洁备用标识，左上角不再出现两个产品 Logo。

## What's new in 0.19.0

- **一个字标，脚本生成图标**：工作台的 A 只有一条实心剪影 —— 平顶、216 单位基线、三角中宫，字里没有渐变也没有辉光。侧栏、桌面标题栏、启动页、浏览器 favicon、文档站 favicon 与桌面徽标共用同一条路径；`pnpm brand:desktop` 把仓库里的 SVG 母版光栅化成 512 徽标、九档 `icon.ico`（16–64 BMP、128/256 PNG）、180/512 PNG 与 32px 托盘字标，输出逐字节可重现。品牌字标与桌面图标同源，不再手工导出二进制。
- **通电式启动序列**：启动页一格扫描线掠过，薄荷描边画出字标再交给实心字形；品牌横线变成四站信号轨，光点落在真实阶段进度上，装配阶段再复描一次轮廓。进度仍只取后端真实阶段，等待期间没有循环动效，`prefers-reduced-motion` 保留全部状态只去掉运动。启动动画从"进度条 + 清单"改成一次性通电序列。
- **重建关闭会话控件**：会话标题栏改为 26px 语义红浅底 chip（`--tone-danger-bg` / `--tone-danger-dot`），12.5px/600、13px 单线叉号、图标与文字 6px 间距；悬停加深填充并起 32% 描边，关闭中显示旋转指示，确认框的按钮改为实心朱红。此前是组件库默认的 24px 描边红按钮：14px 字、17px 方框叉号压着文字、还是第三支红。
- **按钮族全站清扫**：antd 按钮里的 UnoCSS 内联图标补齐 6px 间距（贴字 20 处 → 0）；关掉 `autoInsertSpaceInButton`，二字中文不再被撑成「部 署 / 刷 新 / 校 验 / 取 消 / 确 定」（14 处 → 0）；`colorError` 改为产品朱红（亮 `#a83f34` / 暗 `#ff8080`）；15 处破坏性确认框的「确定」从品牌绿改为危险色；未配 `scroll.x` 的宽表也能在容器内横扫，1024 宽下 `/tokens` 的操作列不再被裁到视口外。
- **桌面壳**：0.17.5 基线的无边框标题栏、分阶段启动页与托盘集成行为不变；本轮更新图标、启动页视觉与应用内更新资产。实机证据见 `docs/design/desktop-chrome/acceptance.md` 与 `docs/audit/evidence/2026-11-24-close-session-button/REPORT.md`。

## What's new in 0.18.0

- **Console 建频道按工作区归属**：`POST /api/workshop/channels` 把新频道挂到 owner 的默认工作区（按需创建，或使用显式 `workspaceId` 并在建频道前校验归属），REST 建的频道因此在按工作区作用域读取的 console 里可见。console 的「新建频道」弹窗改为把当前 workspace id 随创建请求提交，不再创建后补挂，因此在一个工作区里建的频道不会同时出现在另一个工作区。
- **API 先验身份后查资源**：Agent、Team、Channel 模板与任务的详情/动作路由，DAQ 外部推送与 A2A `message/send` 都先解析调用者，关闭了未鉴权调用者借 404/401 差异枚举 ID 的通道；`security.a2aCardPublic` 开关同时覆盖 JSON-RPC 的 `agent/getCard`。
- **产线查询有界**：`GET /api/workshop/dcw/line/query` 在省略 `from`/`to` 时按最近 24 小时查询；此前无窗口查询对共享 Timescale 聚合耗时 10–15 秒且随时长增长。
- **共享视觉层刷新**：刷新页面的颜色全部走令牌；设置页签键盘完整、侧栏抽屉焦点陷阱与焦点归还、头部控件可访问名称、HITL 浮层语义、窄视口 ≥44px 触摸目标，并重做启动动画（进度跟随真实阶段、支持减少动态效果）。
- **文档对齐**：MCP 指南补全 38 个工具（含 3 个配方工具）、9 个内置 skill 与 14 组 MCP 单测；README 项目页布局描述改为实际的 1180px 列表与两列详情。

## What's new in 0.17.5

- **关闭到托盘**：标题栏关闭按钮改为隐藏窗口，不再杀掉后端；单击/双击托盘图标恢复窗口。需要「关闭即退出」时可在托盘设置里关闭「关闭时最小化到托盘」。关闭窗口默认最小化到托盘，后端与正在运行的任务继续工作。
- **托盘菜单**：实时显示本机服务状态与 `127.0.0.1:<port>`，提供重新加载界面、重启本地服务、检查更新、打开数据/日志目录、诊断信息，以及「设置」子菜单中的 5 项持久化开关：关闭到托盘、开机自动启动、启动后最小化到托盘、托盘通知、自动检查更新。设置保存在 `<home>/electron/settings.json`。
- **启动初始化动画**：启动立即显示无边框 660×440 初始化窗口，按真实阶段（环境 → 数据 → 服务 → 工作台）展示带时间戳的启动日志、耗时与进度；只有 `/api/health` 返回 `status=ok` / `workshop=ready` 且页面加载完成后才显示主窗口。失败时提供重试、打开日志与退出，而不是静默失败。
- **验收证据**：托盘在后端之前创建，`desktop-status.json` 记录 phase/port/trayCreated/windowVisible/settings。源码模式 E2E 覆盖：初始化动画 → 就绪、关闭 → 隐藏且后端健康、二次启动恢复窗口、启动即最小化、关闭即退出、自动退出后无残留后端。见 `docs/design/desktop-chrome/acceptance.md`。

## What's new in 0.17.4

- **独立页面返回主界面**：`/town`（数字孪生，town 布局）与 `/workshop/w/:id`（裸 console 布局）新增本地化 `AppBackToMain` 控件，`NuxtLink` 指向仪表盘 `/`（default 布局，带侧栏导航）；640px 以下只显示箭头，`aria-label`/`title` 保留。数字孪生与裸控制台新增「返回主界面」入口，桌面端不再被困在全屏页面。
- **项目页**：`/projects/:id` 保留「返回项目中心」(`/projects`) 与「返回 Agent 工作台」(`/workshop`)，两者均带导航栏，并由同一契约测试覆盖。
- **回归测试**：静态契约断言控件指向 `/`、TownTopNav 与控制台 Topbar 均渲染该控件、中英 locale 均有文案、项目页保留返回链接。新增静态契约测试（4/4）。
- **验证**：生产构建经 HTTP 检查 `/town`；安装版 0.17.4 实测显示该控件并能返回仪表盘。生产构建与安装版实测。

## What's new in 0.17.3

- **更新安装助手（历史说明）**：旧 0.17.x 文案曾描述固定延迟 WSH 助手。当前桌面更新器等待本进程 PID 实际退出，并且必须经过原生明确确认；下载完成、普通退出、Esc 与「稍后」都不会自动安装或重启。
- **历史验收说明**：旧的 `AW_UPDATE_AUTOINSTALL` 绕过已从当前桌面代码删除，不得用于新的实机演示。

## What's new in 0.17.2

- **更新安装助手（已被取代）**：第一次修复改用独立 PowerShell 助手，因为此前的 `cmd.exe` 命令串内嵌带引号路径、会被 Node 的 `\"` 转义破坏。但 PowerShell 以 `DETACHED_PROCESS` 启动时立即退出，该版同样未能安装任何内容，已由 0.17.3 的 WSH 助手取代。该版 PowerShell 助手在分离启动时立即退出，已由 0.17.3 取代。
- **回归测试**：助手调用不得把路径拼进命令行；缺失安装包/可执行文件路径必须拒绝。
- **验证**：安装版 0.17.1 实测检查发布 → 经 API 端点下载安装包（416,549,162 字节，SHA-256 与 `SHA256SUMS.txt` 一致）→「重启安装」；该轮复现了旧 `cmd.exe` 助手缺陷（无安装进程、安装目录未变）。随后 0.17.2 的 PowerShell 方案被复现为静默空操作。安装版实测：检查 → 下载 → SHA-256 → 安装 → 重启。

## What's new in 0.17.1

- **更新端点加固**：下载改用 GitHub API 资产端点（`/releases/assets/:id` + `Accept: application/octet-stream`），不再从 `github.com` 的 `browser_download_url` 起步；重定向仍只允许固定 `release-assets.githubusercontent.com`，SHA-256 校验不变。受限网络下 `github.com` 不可达而 `api.github.com` 可用时仍可更新。
- **传输预算**：安装包下载预算从 60 秒提升到 30 分钟，约 500 MB 的资产在慢速链路也能完成；校验文件仍限长。
- **验证**：真实 0.17.0 资产经 API 端点下载并通过 `SHA256SUMS.txt` 校验；0.17.1 的「下载到就绪」流程见发布证据，安装步骤本身在 0.17.2/0.17.3 修复。

## What's new in 0.17.0

- **一体化桌面壳**：无边框 Electron 窗口，40px 产品标题导轨（Logo、实时页面标题、服务状态、自绘最小化/最大化/关闭），内容区是独立视图并原样加载 Nuxt/Nitro 页面。亮暗主题同步、双击标题栏最大化、优雅停机；渲染器不暴露 Node/IPC。标题栏只在页面标题只是产品名时隐藏标题，不重复品牌。
- **统一数据目录**：桌面、Web、CLI 默认共用 `~/.AgentWorkShop`，用户、Channel、Session、任务、记忆、插件和 AML 状态互通；单写者锁阻止两个后端同时写同一目录。桌面或 Web 只能同时运行一个，切换时先停止另一个。
- **应用内更新**：启动后与每 30 分钟检查 GitHub Releases；有新版本时标题栏出现「更新 vX.Y.Z」，点击下载安装包、校验 `SHA256SUMS.txt`，确认后静默运行 NSIS 安装器并重启。下载仅允许四个 GitHub HTTPS 主机，逐跳校验重定向、拒绝凭据/非常规端口/非公网 DNS，并限制大小。
- **本轮验证**：全量单测 **2,267 pass / 0 fail / 1 skip**（2,268 项，1 个条件跳过）；focused 桌面/更新套件 **20/20**；共享 home 的 Web↔Desktop 双向互通；真实 `omp` Channel 作业在真实 `~/.AgentWorkShop` 下完成并产出 `端到端演示成功`；安装器安装/启动与在线更新以发布证据为准。

## What's new in 0.16.0

- **Leader 自主管理 Worker 的 AgentPrefab（#262）**：`create_team_agent` 支持已发布 revision 选择器（`prefabId`/`revision`/`slotValues`），创建即原子固定绑定；`update_team_agent` 可切换 revision（传 selector）或解绑（`prefab: null`）；`list_team_agents` 展示每个成员固定的 revision/哈希与 `manageable`/`protected`。仅当前 Leader 自己经 `lead_team` 创建的 Worker 可管理——人类绑定 Worker、其他 Leader 的 Worker、Lead、Project Leader 与未关闭 Session 克隆均受保护，且移除不再连带删除全局 Agent 模板。
- **创建来源持久化（#262，契约 v10）**：`channel_agents.created_by_kind/created_by_id/created_via/created_reason` 在所有创建路径落库；存量行保守迁移为 `system`/`protected`，不继承 Leader 管理权。移除 Worker 时回收排队/执行中任务、同事务取消待投递聊天消息并清理实例节点绑定。
- **运行时 fail-closed 边界（#264）**：native/REST/MCP/Project 派发先验证成员在所属 Channel 存活；损坏或哈希不匹配的 Prefab 绑定不再回落 legacy；Prefab 闸先于 Project 工具提前返回；Worker 无法获得 lead-only 基线工具；固定 capability 版本必须与 registry 精确匹配。
- **Prefab profile、Skill 别名与 Project 重试快照（#265）**：已发布 profile 按字段应用到受支持 harness（provider/model/effort；OMP thinking level 经 `set_thinking_level` RPC 下发，不改启动参数）；唯一 Skill 别名 canonical 化为 revision id；Project 工作项重试复用首次固定的 Prefab 快照（CAS/哈希/成员漂移校验），不再读取当前模板绑定。
- **存量家目录启动修复（v9，来自 0.15.1）**：0.7 时代旧家目录启动即崩（契约 SQL 在补列前建 `idx_chat_deliveries_retry`）；v9 把该索引移出契约 SQL、补列后幂等创建——已在真实旧库副本上实证。

**v0.16.0 验证**：#262/#264/#265/#263/#266 PR quick-gate 全绿；focused 套件 **38/38**、合并后 **22/22** 与 **13/13**、Project/Prefab/Session 回归集 **235/235**；发布构建实机隔离验收——Leader/Prefab 全链 **30/30 ×2**（创建带 Prefab 的 Worker → SQLite 来源核验 → 名册标记 → 目录收窄 → dispatch 放行/拒绝 → 用户路径 Worker 保护 → lead 自改拒绝 → revision 切换即收窄 → 解绑 → 移除保留模板与 revision → REST 删 lead 409），官方 L10 全新实例 **21/21**，AgentTeam CRUD/部署/派发 **25/25**，前端 SSR 路由 200。Mimosa 深扫有封印（`sha256:a91957e0…`，54 findings，依赖风险 0）——findings 如实呈报，不作安全通过声明。边界：外部 MCP 正向实网联通、Prefab 指导下的真实 OMP 模型作业、浏览器 UI 点击验收为 NOT_RUN。见[全流程验收报告](docs/audit/evidence/2026-11-21-fullflow-round/REPORT.md)与[Prefab/Skills/MCP 实机报告](docs/audit/evidence/2026-11-21-agent-prefab-acceptance/REPORT.md)。

## What's new in 0.15.0 — 历史发布说明

- **技能管理（#253）**：Agent Skills 标准发现目录与不可变受管副本（`<configRoot>/skills/<name>/<hash>/`，导入默认未启用）；设置页支持发现/导入/启用/停用/删除与 SKILL.md 读取；同名多来源保留冲突提示；`allowed-tools` 仅为实验性 metadata，不授予工具权限。
- **外部 MCP 管理（#254）**：HTTPS-only Streamable HTTP 清单（`<configRoot>/mcp/servers/<id>.json`）、`AW_MCP_*` 环境凭据引用（不落文件/界面/日志）、发现 → pending → 管理员评审（`dataSharing=shared-safe` 且 `classification=read` 才可批准，首版不开放写工具）、endpoint/凭据代际/协议/工具名/schema 变化或超过 `maxDiscoveryAgeMs` 自动回到 pending、出口防护（私网/环回/保留地址拒绝 + 固定 DNS 解析 + 同源重定向 + 超时不自动重试）。
- **MCP 入口身份加固（#252）**：每个请求重新鉴权 Bearer token、会话与认证主体绑定（换主体 403 `MCP_SESSION_PRINCIPAL_MISMATCH`）、设备面按授权工作区收窄（`device.list`/`device.read`/`device.bind_agent` 仅限自绑定）。
- **AgentPrefab 修订与绑定（#255）**：草稿校验（危险槽键 command/env/token 等 fail-closed、必填槽缺失拒绝）→ CAS 发布不可变 revision（含 content hash）→ Channel 成员固定绑定；能力目录把内置工具、插件工具、托管 Skill、已批 MCP 工具投影为统一开关面。
- **运行时装配（#256）**：有效能力 = 预制体选择 ∩ 系统启用/评审 ∩ 频道/项目策略 ∩ 角色/工业门 ∩ harness 受管面，每次调用重新授权；预制体提示词以低信任声明包裹注入上下文前缀；`activate_skill` 仅限固定且启用的受管 Skill；Session 克隆、任务实例频道与 Project 工作项在创建时冻结快照，重试复用原快照；必需能力缺失或绑定损坏时新作业 fail-closed（409）。
- **打包与文档（#257/#258）**：`skills/` 随生产构建分发（含 zod 重复依赖修复）；双语指南 + 可复用 L10 实机验收腿。
- **双语文档**：[AgentPrefab、Skills 与 MCP 指南](https://kingdol666.github.io/AgentWorkShop/guide/agent-prefabs)覆盖发现范围、导入语义、MCP 评审规则、预制件生命周期与快照边界。

## What's new in 0.14.0 — 历史发布说明

- **不可变经验版本（#241）**：`experience_versions` 只插不改（内容/证据快照哈希）、CAS 指针（`EXPERIENCE_VERSION_CONFLICT`）、事务化幂等回填（旧行 → `legacy-unverified`，永不自动注入）、跨 kind 同键隔离（`EXPERIENCE_KEY_CONFLICT`）。
- **统一治理解析器（#241）**：授权 epoch → 作用域 → 用途三段闸；`automatic` 读取要求 `validated` + `canary/active` 部署；overlay 缓存键含 epoch，撤权/换产品下一回合即停止注入。
- **宿主来源发布门（#243）**：晋升 `active` 必须引用 `host-evaluation` 台账行；台账只写真实 C−B 测量（未做显著性检验即 `pValue: null`——伪造显著性被拒绝），发布 = pending → 审计确认 → CAS，maker-checker 分离；撤销只停注入、不改写事实。
- **持久写尝试账本（#244）**：每次产线写围绕 prepared/dispatched/verified/rejected/not_sent/unknown 记账；重启对账分类未闭合尝试且绝不重发；代次/租约/上下文/载荷任一不符即拒绝复用旧批准，HITL 行同步补关联列。
- **计划进度与待批围栏（#244）**：项目 observability 新增 `planProgress` 投影（`pending_approval/applied/rejected/attention_required`），待批计划冲突的手工建项被 `PLAN_CHANGE_PENDING` 拒绝。
- **依赖健康与证据质量（#244）**：提供方/RPC/进程/预算/队列/进展产出有界动作（`continue/wait/retry/fallback_readonly/attention_required/failed`，未知效果→attention）；批次质量按覆盖率/缺口闸控制证据与训练；外部任务忠实记录上游终态、产物有效性单独闸验收；OMP ready 超时回收自启子进程。
- **本体三态与工件复用（#245）**：缺声明边 = `unknown`（不是否证），关键护栏可观测性与产品/配方谱系闸工件复用，本体候选带证据来源且仍走现有人工发布门。
- **验收 runner 与主干检查器（#245）**：模拟清单任一项不满足（环境/revision/目标/归属证明/臂根）即在任何写之前 BLOCKED；主干检查器要求精确 SHA、祖先合并提交、干净检出与完整证据摘要矩阵。
- **双语文档**：[受治理产品经验指南](https://kingdol666.github.io/AgentWorkShop/guide/governed-learning)覆盖版本生命周期、解析器用途、发布流程、写账本与审计边界。

## What's new in 0.13.0 — 历史发布说明

- **diag-bridge v2.4**：`external/v1` 为主契约，提交前 `GET /capabilities` 定轨（5 分钟指纹缓存）+ 显式 `contract=legacy` 回退；六态生命周期，`awaiting_input` 占产线单飞锁并按老化上限转 `expired`；新增 `diag_chat` / `diag_stop` / `diag_deposit`；全 7 意图与 ontology / preprocessing / report-language 透传；9 类错误码映射为可读处方。
- **rag-bridge v2.3**：`kb_doc_create` / `kb_doc_search` / `kb_doc_read` / `kb_catalog` 四工具落在 `aw-docs`（与 `aw-industrial` 经验库分键）；two-stage 主检索 + 带标注的关键词降级；创建幂等，并用 `index-document`（向量 + BM25 增量）建索引——整库 reindex 不会刷新后端进程内 BM25。
- **一条闭环入库**：`diag_deposit` 取已完成 run 的报告 → 写 `aw-docs` → 建索引 → 打标签 → 两段检索自查；报告为空时如实失败、不落半截文档。
- **写安全与可观测**：`isPolicyWriteTool` = 静态写名单 ∪ 已注册插件 `riskClass='write'`（实时注册表，无缓存窗口）；插件 health 暴露逐工具 ok/err 计数，写类工具留 ops 审计。
- **双语指南**：[IDD / RAG 插件集成](https://kingdol666.github.io/AgentWorkShop/guide/idd-rag-plugins)覆盖工具清单、契约定轨、生命周期、错误码、降级与灰度。

## What's new in 0.12.0 — 历史发布说明

0.12.0 引入 claim-token CAS、恢复保留处置面、DCW transport-ack 写验证与模拟器归属证明；完整列表见[更新日志](./changelog.md)。发布后第二轮加固（`900ad228`，PR #228）修复了第二轮测评复现的四个缺陷：消息看门狗改为活动窗口（HITL 等待不再误杀健康长回合——上一轮被 abort+重放 3 次的 16 分钟治理回合本轮一次投递、0 次 abort）、HITL 到期权威收口并发终态通告、rag-bridge kb_agent 失败分类（401→轮换 token，不再误导"检查 web"）、verify-line V6 对未预置夹具的 fresh home 记 SKIP。门禁：lint、typecheck、unit **1799/1799**、build、docs **101/101**、Skills **176/176**、MCP **14/14**、插件 **22/22**、SDK、twin 5/5。全新五协议实测：onboard 首跑 25/25 + 冒烟 7/7；omp + `ustc/deepseek-flash` 频道治理步（HITL → run `readback-verified` 1/1、journal 锚点）；IDD `industrial-optimizer-loop` R001 31.7875→32.5611 g（incumbent，D=0.825）+ R002 GP-EI 落 CI 内、gate 13/13；RAG 入库后检索排名第 1。见[第二轮测评报告](docs/audit/2026-11-16-round2-fixes-full-acceptance.md)。物理 HIL 未验证；RAG 内部 agent 仍不稳定（外部）；Mimosa inconclusive；USTC key 两次触及 3h 预算（外部配额）。

## 0.11.2 历史发布快照（不是当前主干验收）

这是在 PR #185、PR #186 合并后收口最终验收发现的补丁版本。

- **recipe_trial 挂卡前预检**：确定性超量程与配方窗口越界候选在 HITL 前拒绝，不创建审批卡、不调用驱动、不建执行批次、设备值不变。
- **严格 recipe 输入校验**：null、布尔值、空字符串、NaN、Infinity 与非数字字符串整批 fail-closed；有限数字与数字字符串保持兼容。
- **AML 最近邻独立回归**：偏移时间戳、精确时间戳优先、容差边界与超容差缺失均锁定生产 helper。
- **最终 main 验收**：报告时 main `6af25a8b`，unit 1516/1516、PLC 11/11、Agent 9/9、API 75/75、Project 14/14、RSI 32/32、多轮 RSI 10/10，另有 6 页生产式 UI 截图。证据：`docs/audit/evidence/2026-11-12-final-main-acceptance/`。

- **边界**：PLC 为隔离数字孪生，编排为确定性 mock harness；Mimosa 完整扫描仍因 `scanner_enobufs` 未完成，本版本不宣称安全通过。
- **UI 观察项**：最终截图矩阵 `/dcw` 记录 1 条 hydration mismatch warning；无页面崩溃，overflowX=0。该项列为 P3 后续观察，不伪装为零控制台告警。

- **取消/终止硬停**（#176）：canceled 项目不可变——全部写/审批/提案入口 fail-closed；runtime 取消能力缺失时终止以 503 回滚而非静默跳过；孤立任务实例频道在同一事务内取消并回收；解绑先停 runtime 再单事务收口数据库。
- **RSI 证据完整性**（#180）：bench pValue 由服务端按 perSeed 重算；经验晋级必须锚定真实已完成的本频道任务；Harness Profile pin 只渲染本频道 validated 且 scope 匹配的行；生命周期迁移全部 expected-state CAS。
- **Session 幂等与停机**（#181）：会话消息获得 actor 维度的持久 `clientMessageId`（原子 INSERT 冲突回读；载荷变化确定性 409）；DAQ 帧全链携带 `lineId`；runtime stop 等待消费循环与 dispose，停机不再与数据库关库竞态。
- **升级安全**（#182）：存量库平滑升级——messages 幂等索引改为补列之后再建（此前会让 0.11.1 之前的库启动即崩）。
- **UI P0 三批**（#177–#179）：壳层/令牌/导航无障碍、ChatGPT 式群聊节奏、仪表盘班次状态带 + 真实告警队列。
- 同批合入：AML 数据集最近邻对齐（#166）、动作证据按 MV 收窄（#167/#168）、锁外根任务过期收口（#169）、agent.block 协议面端到端（#170/#172/#173）、harness 能力声明对齐事实（#171）、OMP identity 补 harness（#174）、ACP HITL 应答映射抽纯函数（#175）。

验证：unit **1516/1516**，lint/typecheck/i18n/docs 0 失败；最终 main 生产式隔离验收——PLC 孪生 **11/11**、Agent 治理写 **9/9**、REST/WS/MCP **75/75**、Project 跨频道派发 **14/14**、RSI 演化 **32/32**、多轮 RSI **10/10**。证据：`docs/audit/evidence/2026-11-12-final-main-acceptance/`。

## 0.11.0 新增了什么

三处结构性变化：Project 有了真正的门面、RSI 把"经验"变成可晋升可回滚的资产、真实模型 harness 跑通了 Channel 与 Project。

### 项目中心：交付层终于有了门

`/projects` 不再是"知道 URL 才进得去"的孤岛——侧栏、工作台首页、命令面板、路由元数据四处可达。

- **项目列表**：统计带、搜索、状态筛选、每项目进度、频道/交付物/审批 chips；`GET /api/workshop/projects` 服务端附带 `summary`（工作项、已签核交付物、绑定频道、待审批、最近活动），列表零 N+1。
- **项目详情**：频道全部显示人类可读名（绑定选择器、工作项表、交付物）；五列执行看板（就绪 / 执行中 / 等待 / 阻塞 / 完成与验收链）；交付物三级门（内容 → 技术验收 → 业务签核）；决策与事件统一时间线（游标分页）。
- **没有死路**：列表走平台壳层，详情保留回平台的面包屑，两页都能直达 Project Leader 办公室频道。

<p align="center">
  <img src="docs/audit/evidence/2026-11-09-project-landing/ui-projects-list.png" alt="项目中心——统计、筛选与进度卡" width="49%" />
  <img src="docs/audit/evidence/2026-11-09-project-landing/ui-project-plan.png" alt="项目详情——执行看板与验收链" width="49%" />
</p>

→ [Project 模式指南](https://kingdol666.github.io/AgentWorkShop/guide/projects) · 实机验收：**39/39**（蓝图 → technical 409 门 → L1/L2 → completed）+ omp / `ustc/deepseek-flash` **13/13**。

### RSI：经验是挣来的，不是声明的

运行时把自身经验闭成 **capture → gate → promote → share → verify** 一圈：

- **沉淀**：任务完成或评审终态写入带任务证据的 scoped 经验行；治理写入落干预台账。
- **门禁**：单个任务永远不够——晋升 `validated` 需要独立证据（如两个任务），否则 fail-closed。
- **共享**：同产线的 validated 经验可被其他 Channel 读回，异产线零命中。
- **演化**：配对评测 → Harness Profile `pin → shadow → active`，带回滚与元层成功率视图。
- **证实**：独立回读验证器把设备 mismatch 变成 409，直接阻断 L1 复核——设备不同意时"完成"不算数。

→ [RSI 指南](https://kingdol666.github.io/AgentWorkShop/guide/rsi) · 实机验收：**32/32**（生产构建；沉淀、fail-closed 门、HITL 写入、回读阻断、跨频道隔离、Profile 晋升/回滚、元层统计、学习环零设备写）。

### 真实模型实证：omp + `ustc/deepseek-flash`

Channel 与 Project 不只用确定性 mock，也跑了**真实 LLM harness**：

- 同一 Channel 的两个会话各自收到不同的模型回执（`ALPHA-…` / `BETA-…`），**零跨会话串扰**；
- Project 工作项派发到自己的任务实例 Channel，由模型在 **619 秒**内交付 artifact（`PROJECT-SINGLE-OK`），随后对账、提交、L1 复核、L2 签核并完成。

→ [Channel 多会话](https://kingdol666.github.io/AgentWorkShop/guide/channels-sessions) · 证据：[`docs/audit/evidence/2026-11-09-full-acceptance/REPORT.md`](docs/audit/evidence/2026-11-09-full-acceptance/REPORT.md)

## 0.10.0 基线：Harness 控制台、多会话、Project 交付

0.10 定义了控制台的形态；0.11 在它之上补上了交付层的门面。

### 为阅读而生的 Harness 控制台

Channel 控制台与 Project 详情按 ChatGPT 式 harness 布局重排——**800px 阅读列**、Agent 通栏块、用户右侧浅泡、**每条回复带 harness 标识**、26px 圆角输入卡。工业外壳还在，只是不再和内容抢注意力。

<p align="center">
  <img src="docs/readme-assets/harness-channel.png" alt="Channel 控制台 —— ChatGPT 式 harness 布局" width="49%" />
  <img src="docs/readme-assets/harness-project.png" alt="Project 详情 —— 面包屑、Leader 对话、频道绑定" width="49%" />
</p>

- **Channel**：Agent 通栏阅读块、用户右侧浅泡、harness / 角色 / 时间元信息、中性 Composer、hover 显影的频道操作；
- **Project**：面包屑头部、工作区 + 快照栏两列布局、频道名替代 UUID 墙、Leader 输入框 2 行；
- **入口页**：项目列表 1180px + 三列新建表单，Workspace 列表 1240px；
- **行为零删除**：全部 `data-testid`、快捷键、@ 提及、HITL 语义与 API 原样保留——由 12/12 UI 交互套件验证。

→ [Harness UI 指南](https://kingdol666.github.io/AgentWorkShop/guide/harness-ui) · [设计画布与前后对比](docs/design/2026-11-08-harness-ui/README.md)

### Channel 多会话：同一支团队，各自独立的世界

Channel 是协作单元（成员、工具、记忆、任务机）；**Session** 是隔离执行环境：它克隆频道的基础成员——每个 clone 拥有独立的 runtime、mailbox、执行锁、引擎进程与记忆域——同时共享频道级团队记忆与节点绑定。

```
Channel（基础成员）── 会话 A ── 克隆 lead + workers → 独立 mailbox / runtime
                   └─ 会话 B ── 克隆 lead + workers → 独立 mailbox / runtime
```

- `POST /api/workshop/channels/:id/sessions` → `{ sessionId, members }`；每个 clone 都是真实 agent 行，`agentId` 唯一；
- 会话之间**并行**；会话内部保持串行（每 clone 一把执行锁）；
- **关闭会话 B**：取消其在飞任务树、卸载 clone、禁用成员；会话 A 与基础成员不受影响；
- 基础成员永不离开；已关闭会话的 clone 被禁用且 invoke 被拒；
- 模板 → 频道 → 会话：Channel 模板实例化整支团队（场景、工具档位、控制策略、产线绑定），会话实例化执行环境。

→ [Channel 多会话指南](https://kingdol666.github.io/AgentWorkShop/guide/channels-sessions) · 实机验收：**多会话 20/20**、**多 harness 隔离 24/24**

### Project 模式：是交付契约，不是聊天记录

Project 把**带 Project Leader 的办公室频道**与一个或多个**成员频道**绑定在同一份计划下。工作是带依赖的工作项；交付物是完成度的分母。

```
蓝图 ─▶ 计划批准 ─▶ WBS（dependsOn）─▶ 技术 L1 ─▶ Owner L2 ─▶ completed
  │         │              │                │            │
  └ 频道     └ 计划版本      └ attempts       └ reviewed   └ 已验收交付物
```

- **蓝图一键实例化**：`POST /api/workshop/projects/instantiate`，传模板名或蓝图文档（频道 + 交付物 + 工作项 + 路由策略 + 模式）；
- **模式**：`observe`（影子，只记录）/ `supervised`（默认；计划审批 + 破坏性动作审批）/ `auto`（自动派发，replan 仍需审批）；
- **工作项状态机**：`DRAFT → DISPATCHING → DISPATCHED → RUNNING → COMPLETED`，另有 `BLOCKED / REWORK / FAILED / CANCELED / SUPERSEDED`；状态是对 attempts 与根任务的投影对账；
- **交付物**：`planned → active → submitted → approved / rejected / waived`；先 L1 技术复核，再 L2 Owner 验收，证据必须引用真实 task / artifact / analysis report；
- **持续开发**：completed 项目收到 Owner 的补充需求后自动重开，Leader 先读现状态，再提增量计划（plan vN+1），不需要新建项目；
- **CAL-3 历史产线证据**：2026-11-08 的四期场景（只读分析 → HITL 写入 → 数据集 → 有界自主优化）报告记录 **78/78**，含 300s / 60s 节拍闸与设备回读；此条是报告时对应真实产线的历史证据，不代表本次模拟验收或当前其他环境。

→ [Project 模式指南](https://kingdol666.github.io/AgentWorkShop/guide/projects) · 证据：[`docs/audit/evidence/2026-11-08-industrial-acceptance/REPORT.md`](docs/audit/evidence/2026-11-08-industrial-acceptance/REPORT.md)

## Agent 团队模型

| 层 | 是什么 | 带来什么 |
|---|---|---|
| **Channel** | 协作单元：lead + workers、harness/provider/model、工具、节点绑定、任务机、HITL | 一支身份稳定、授权面清晰的团队 |
| **Session** | 从频道基础成员克隆出的隔离执行环境 | 并行作业，不共享 mailbox、执行锁与记忆 |
| **Agent** | 可克隆对象，拥有唯一 `agentId`、独立生命周期与记忆域 | 创建 / 激活 / 停用 / 删除，不波及其他频道 |
| **Project** | 交付契约：办公室频道 + Leader + 成员频道 + 计划 + 交付物 | WBS、技术复核、Owner 验收、可审计的完成 |
| **Attempt** | 工作项针对频道任务的一次执行 | 重试、返工、替代，历史不丢 |
| **Deliverable** | 一个或多个 attempt 的已验收结果 | 完成由证据定义，不由一条聊天消息定义 |

四条边界是刻意设计的：Project Leader 永远不能替 Channel 提高写权限；Agent 看不到其他频道成员；关闭 Session 永远不碰基础团队。

## 核心能力

| 能力域 | 一句话 | 深入 |
|---|---|---|
| **Agent 团队运行时** | lead 编排 + worker 交付，7 态任务机、根任务 FIFO 队列、执行租约、过程记忆（FTS5+向量）、群聊与定时任务 | [设计架构](#设计架构) |
| **Channel 多会话** | 模板 → 频道 → 会话；克隆基础成员并给独立 runtime / mailbox / 执行锁 / 记忆；关一个，其余照常作业 | [Channel 多会话](https://kingdol666.github.io/AgentWorkShop/guide/channels-sessions) |
| **Project 交付** | 蓝图 → 计划审批 → 带依赖 WBS → 技术 L1 → Owner L2 → 交付物；observe / supervised / auto；**项目中心**提供入口、进度与执行看板 | [Project 模式](https://kingdol666.github.io/AgentWorkShop/guide/projects) |
| **RSI 经验演化** | 任务/评审证据沉淀 → fail-closed 晋升门 → 同产线经验共享 → 配对评测 Harness Profile（pin → shadow → active）→ 回读验证的 L1 门 + 回滚 | [RSI 指南](https://kingdol666.github.io/AgentWorkShop/guide/rsi) |
| **记忆生命周期** | 存储 / 整理 / 注入三分离，分层预算（L0 简报 → L0.4 核心块 → L0.5 手册+图谱 → L2 共享区 → L1 引子，≤500 tok），任务后 45s 汇整、30 分钟 Curator/图谱巡检、注入留痕与效果归因 | [记忆生命周期](https://kingdol666.github.io/AgentWorkShop/guide/memory-lifecycle) |
| **工业栈** | 五族现场协议（Modbus TCP/RTU · OPC UA · MQTT · HTTP）+ 串口插件 + MES REST（镜像/直连双路径）；数采三节拍、写控四层限界、逐参数 ACK | [协议指南](https://kingdol666.github.io/AgentWorkShop/guide/daq-protocols) |
| **Agent × 设备绑定** | 节点级授权三轨（dcw 点位收窄 / recipe 单配方 / line-recipe 产线管理权），语义卡注入提示词，直写恒拒；是否要求 HITL 取决于有效产线、Channel 与绑定策略 | [HITL 指南](https://kingdol666.github.io/AgentWorkShop/guide/hitl) · [产线集成](https://kingdol666.github.io/AgentWorkShop/guide/line-integration) |
| **模型闭环** | AML 自动建模（物理先验+残差+conformal UQ）→ 晋级门禁 → HITL 采纳 → production 投用 → 模型驱动试验 | [AML 手册](./docs/aml.md) |
| **优化器** | 过程模型 → OSQP 求解 → recipe_trial 试验 → 进步才固化 → 统一回退（PLC 整批恢复） | [配方版本](https://kingdol666.github.io/AgentWorkShop/guide/recipe-versions) |
| **治理与可观测** | 产线三态权限、结构化审计与错误台账、/operations 操作流水与系统监控；60s / 300s 写节拍闸按配置生效 | [产线权限](https://kingdol666.github.io/AgentWorkShop/guide/line-permissions) |
| **插件生态** | 热重载插件：自定义驱动/处理器/节点模板/Agent 工具/HTTP 路由/浏览器面板/Twin Provider，`aw plugin` CLI + MCP `list_changed` | [插件与扩展](#插件与扩展) |

## 设计架构

<p align="center">
  <img src="https://raw.githubusercontent.com/kingdol666/AgentWorkShop/main/docs/readme-assets/architecture.png" alt="AgentWorkShop 架构:前端 → 四个入口 → Agent 运行时 → 工业栈 → 时序存储" width="92%" />
</p>

<details>
<summary><b>完整架构图源(mermaid,点开)</b></summary>

```mermaid
flowchart TB
    subgraph FE["前端 — Nuxt 4 / Vue 3"]
        UI["Harness 控制台 · 3D 孪生 · 大屏"]
        WS["AEP 客户端 — seq 续传"]
    end
    subgraph SRV["服务端 — Nitro / h3"]
        REST["REST /api/workshop/**"]
        HUB["WS Hub — AEP v1"]
        A2A["A2A JSON-RPC"]
        MCP["MCP Server"]
        subgraph RT["运行时"]
            MGR["AgentChannelManager"]
            SCH["SchedulerLoop — lead 监督"]
            TE["TaskEngine — 7 态任务机"]
            AR["AgentRuntime × N"]
            MEM["AgentMemory — FTS5 + 向量"]
            BUS["ManagerBus — per-channel seq + 环形缓冲"]
            SESS["Session clones — 独立 runtime / mailbox / 记忆"]
        end
        subgraph PJ["项目层"]
            PS["ProjectService — 生命周期与绑定"]
            PK["Project kernel — 对账 + 派发"]
            DEL["交付物 · 工作项 · 审批"]
        end
        subgraph IND["工业"]
            DAQ["数采网关 — 逐节点边缘运行时"]
            DCW["数控网关 — 写控"]
            BR["队列 — inproc / MQTT"]
            TSDB["时序库 — SQLite / Timescale"]
        end
        subgraph HB["Harness 适配器 — 15 个引擎"]
            MOCK["mock · claude · aw-pi — 进程内"]
            OMP["omp — RPC 子进程"]
            CDX["codex — app-server"]
            DSH["dsh · qwen · hermes — ACP"]
            OC["opencode — serve"]
            FAM["gemini · copilot · cursor · crush · goose · pi — 无头 CLI"]
        end
        DB[("SQLite — channels · agents · tasks · sessions
messages · memories (FTS5) · projects · deliverables · events")]
    end
    UI <--> WS
    WS --> BUS
    REST & A2A & MCP --> MGR
    MGR --> SCH & TE & AR & SESS
    PS --> PK --> DEL
    PK --> MGR
    AR --> MEM
    AR --> MOCK & OMP & CDX & DSH & OC & FAM
    MGR & TE & MEM & BUS & PS & DEL --> DB
    DAQ <--> BR --> TSDB
    DCW --> BR
    DAQ & DCW --> BUS
```

</details>

**Agent × 机器之桥**（值得读源码的部分）：

```
agent ──绑定──▶ 节点（DAQ 取数 / 受治理写入）
  │                    │
  │  my_industrial_nodes  ◀── 语义卡：物理含义 · 单位 · 安全量程 · 配方窗口
  │  daq_query             ◀── 标量历史、统计 + 语义
  │  daq_frames            ◀── 向量/图像帧
  │  recipe_propose        ──▶ 结构化候选 + 提案审批卡
  │  recipe_trial/apply    ──▶ 有效策略闸门（含可选下发审批）
  │  line_start/stop       ──▶ HITL 审批
  │                           ──▶ 设备写入 → 回读 → ACK + 写 journal
  ◀── Agent 可引用数值的结果文本
```

## 快速开始

```bash
node -v                            # ≥ 23.4.0（需要内置 node:sqlite）
npm install -g agentworkshop       # → `aw` / `agentworkshop` 进入 PATH（含预构建产物，无需构建）
aw start                           # → http://localhost:3001，一切初始化进 ~/.AgentWorkShop
```

不想全局安装：`npx agentworkshop start`。源码运行：`git clone … && pnpm install && pnpm dev`（→ 3000）；生产：`pnpm build && pnpm start`。更新：`aw update`。

> **内置 PLC 模拟器（源码检出）**：五协议虚拟设备位于 `plc-node-simulator/`，随主仓库一起克隆，无需单独拉取。根 `pnpm install` 会安装其 workspace 依赖（含 `tsx`），onboarding 脚本以独立影子实例启动它。npm 发布包不包含该目录。其许可独立，见下方说明。

> 真实 Agent harness 需要对应 CLI 在 PATH 中（`omp` / `codex` / `opencode` / … 任选子集，同 Channel 可混用；`mock` 与 `claude` 进程内运行无需 CLI）。可选数采基础设施（MQTT broker + TimescaleDB）在 Docker 可达时自动拉起。

**第一次「Agent × 产线」会话（约 2 分钟）：**

> 首次请从隔离模拟器开始：使用全新的 `AW_HOME`、独立平台/模拟器端口和 `simulated=true` 测试线。本流程会供给并启动测试线，配方提案也可能向该模拟器写入；不要连接共享模拟器或真实生产设备。操作前阅读[产线集成指南](https://kingdol666.github.io/AgentWorkShop/guide/line-integration)。

1. **登录** —— 在隔离测试实例注册；该实例首个账号成为 admin。
2. **搭建模拟线** —— 根据审签蓝图运行模拟器 onboarding，再在隔离测试线上创建 DAQ/DCW 节点、产品和配方。
3. **创建团队与 Session** —— 将 Agent 团队部署到 integrated Channel，并让 Session 绑定可信产品快照。
4. **绑定节点** —— 只授予必要的 DAQ 与配方/写入范围；不能只凭某一个绑定的 `auto` 或 `manual` 推断最终审批行为。
5. **提交目标** —— 请求有界分析；只有证据支持变更时才提出受治理配方候选。
6. **核对结果** —— 仅当有效策略要求时处理 HITL；验证模拟设备回读、后续 DAQ 数据和 journal。通过只代表模拟器证据，不代表物理 HIL 或生产验收。

想直接体验交付流程？打开 **Projects → 新建项目 → 继续开发**，或实例化一个蓝图：

```bash
curl -X POST http://localhost:3001/api/workshop/projects/instantiate \
  -H "authorization: Bearer <token>" -H "content-type: application/json" \
  -d '{"template":"line-optimisation","nameOverride":"CAL-3 复跑"}'
```

<details>
<summary><b>配置驱动 · 认证 · 产线权限 · 执行模式 · 定时任务（点开）</b></summary>

一个运行时，一个事实来源：**`config.yml`**（默认）< **`runtime-settings.json`**（运行时）< 环境变量 / CLI；每个键在 `shared/config/schema.json` 声明一次，前端设置页与 CLI 消费同一份描述符。

**认证**：邮箱+密码签发 bearer token（多 token、可单独吊销）；`POST /api/users/register` → `authorization: Bearer <token>` 调 `/api/workshop/**`。

**产线三态权限**（管理员在 `/permissions` 维护）：无权（默认，后端不返回数据）/ 仅查看（只读）/ 可操控（读+写）。Agent 写授权三轨：`dcw` 点位绑定=写授权兼下发收窄；`recipe`=单配方操作权；`line-recipe`=产线全部配方管理权。直写恒拒；所有写入经过量程、配方、步长、运行门与 ACK；`manual` 按策略等待 HITL，`auto` 不等同于绕过联锁/审计。

**执行模式**：`goal`（lead 分解→判定→补发至满意）/ `loop`（固定间隔重放）/ `pipeline`（有序阶段）。

**定时任务**：`interval`（60s 下限）/ `daily` 双模式；忙等守卫、逐次历史、连续失败熔断；`/workshop/schedules` 页面或 REST 管理。

**四个入口**：WS（AEP v1，seq 续传）· MCP（进程内服务）· A2A（JSON-RPC 2.0 + AgentCard）· REST（完整管理面）。

**任务状态机**：`SUBMITTED → ASSIGNED → WORKING → WAITING → COMPLETED`（任一态可转 `CANCELED / FAILED`；FAILED 可改派重试并重置执行预算，根任务受预算守卫）。

</details>

<details>
<summary><b>部署 · 项目结构 · 开发指南（点开）</b></summary>

**部署**：TLS 终结在前置反代；可选基础设施 `docker compose up -d`（MQTT + Timescale + MinIO）；`pnpm build && pnpm start`（端口取 `config.yml` → `server.prod.port`）。数据全部落配置根，跨版本迁移在启动时自动执行。

**项目结构**：`app/`（Nuxt 前端）· `server/`（API 与服务：agents/daq/dcw/aml/projects/sessions/plugins）· `shared/`（前后端共享契约：配置 schema、协议目录）· `scripts/`（验收与工具脚本）· `bench/`（工业基准管线）· `docs/`（文档与验收证据）。

**开发**：`pnpm dev` 热更；`pnpm typecheck && pnpm lint` 门禁；`npm run test:unit`（自带 server tsconfig 与 force-exit）；文档站 `npm run docs:dev`（VitePress，中/英）。

</details>

## 插件与扩展

插件是平台的一等扩展面：一个目录 + `index.mjs` 即可获得 **Agent 工具注册（`ctx.tools`）、自定义数采驱动（`ctx.daq.registerDriver`）、处理器与节点模板、HTTP 路由、浏览器面板、设置项与 i18n、Twin Provider（`ctx.twin`）、产线权限钩子（`ctx.permissions`）**；启停即时热重载，单插件失败隔离不影响主服务。内置示例覆盖全家桶：自定义驱动+降额处理器（`aw-matrix-plugin`）、向量帧（`daq-vector-demo`）、知识库桥（`rag-bridge`）、诊断桥（`diag-bridge`）、串口（`serial-bridge`）、孪生 Provider（`twin-injection-default`）。外部仿真程序（如 MATLAB/Simulink）可经「Twin Provider 注册」或「插件工具 spawn」接入，仿真输出直接作为优化依据。→ [插件 API](./docs/plugins.md) · [SDK](./docs/sdk.md) · [MCP](./docs/mcp.md)

## AgentPrefab、Skill 与 MCP

系统设置（0.15.0）用三个页签管理**能力供应链**：

- **技能管理**：按 Agent Skills 标准发现 `SKILL.md`（内置 `skills/`、受管 `<configRoot>/skills`、`~/.agent/skills`（npm 标准）、`~/.agents/skills`、XDG、`AW_SKILL_ROOTS`）；导入生成不可变受管副本（按内容哈希落盘，默认未启用），启用/停用/删除留审计；发现/导入/激活**全程不执行 Skill 包内脚本**，`allowed-tools` 仅为实验性 metadata。
- **外部 MCP**：管理员登记 HTTPS Streamable HTTP 服务（凭据只走 `AW_MCP_*` 环境引用）；「发现工具」只产生 pending 清单，须管理员显式评审为 shared-safe 只读才可调用；目标地址/凭据/协议/schema 变化或超时即失效回 pending；出站经 SSRF 出口防护（私网/环回/保留地址拒绝、同源重定向、不自动重试）。
- **Agent 预制件**：把角色提示词、场景提示词、多维自定义插槽（key/标题/默认值/必填/成员可覆盖/长度上限）与逐能力开关（内置工具/插件工具/受管 Skill/已批 MCP 工具）保存为草稿，CAS 发布为不可变 revision（含 content hash）；在 Channel 内给成员固定绑定 `(prefabId, revision, slots)`。

运行时：绑定成员的作业按「预制体选择 ∩ 系统启用/评审 ∩ 频道/项目策略 ∩ 角色工业门 ∩ harness 受管面」在**每次调用时**重新授权；Session 克隆、任务实例与 Project 工作项在创建时冻结快照，重试复用原快照；`activate_skill` 以低信任文本注入受管 Skill 正文；撤销工具/Skill/MCP 后下一次调用立即被拒。实机验收 **21/21**（发现→导入→启用→发布→绑定→收窄→激活→拒绝→快照→不自动升级→撤销→MCP 校验），见[验收报告](docs/audit/evidence/2026-11-21-fullflow-round/REPORT.md)。→ [AgentPrefab、Skill 与 MCP 指南](https://kingdol666.github.io/AgentWorkShop/guide/agent-prefabs)

## 文档导航

| 上手 | 开发 | 运维 |
|---|---|---|
| [快速开始](https://kingdol666.github.io/AgentWorkShop/guide/getting-started) · [第一次会话](https://kingdol666.github.io/AgentWorkShop/guide/first-session) | [插件 API](./docs/plugins.md) · [SDK](./docs/sdk.md) · [CLI](./docs/cli.md) | [配置系统](https://kingdol666.github.io/AgentWorkShop/guide/configuration) · [HITL](https://kingdol666.github.io/AgentWorkShop/guide/hitl) · [产线权限](https://kingdol666.github.io/AgentWorkShop/guide/line-permissions) |
| [Harness UI](https://kingdol666.github.io/AgentWorkShop/guide/harness-ui) · [Channel 多会话](https://kingdol666.github.io/AgentWorkShop/guide/channels-sessions) · [Project 模式](https://kingdol666.github.io/AgentWorkShop/guide/projects) | [DAQ 协议](https://kingdol666.github.io/AgentWorkShop/guide/daq-protocols) · [DCW 读写](https://kingdol666.github.io/AgentWorkShop/guide/dcw-read-write) · [配方版本](https://kingdol666.github.io/AgentWorkShop/guide/recipe-versions) · [产线集成](https://kingdol666.github.io/AgentWorkShop/guide/line-integration) | [AML](./docs/aml.md) · [本体](https://kingdol666.github.io/AgentWorkShop/guide/ontology) · [EDA 工坊](https://kingdol666.github.io/AgentWorkShop/guide/eda) · [AgentPrefab / Skill / MCP](https://kingdol666.github.io/AgentWorkShop/guide/agent-prefabs) |

## 验证与验收

验收按 **aw-system-acceptance 六层流程**执行：T0 静态门禁 → T1 单元与契约 → T2 实机核心闭环 → T3 回归面 → T4 插件/工具面 → T5 发布产物冒烟。

**本轮（2026-11-25，v0.20.1 源码）**：全量单测复跑 **2,355 项 / 2,354 通过 / 0 失败 / 1 跳过**；隔离生产构建实机验收——产线接入 V1–V6 **8/0**（V6 跳过）、REST **73/73**、DAQ **17/17**（降级路径仍 fail-closed）、Prefab 绑定 **15/15**；真实 omp goal 任务在桌面构建上完成，交付 5,153 字节且有数据实证的报告；typecheck、lint、i18n 3,496/3,496、docs 101/0 与生产启动冒烟全绿。Mimosa 保持 `inconclusive`。见[稳定性审查报告](docs/audit/evidence/2026-11-25-stability-audit/REPORT.md)。

**历史验收证据（2026-11-08 至 2026-11-12；各报告注明对应构建与 commit）：**

#### 历史验收矩阵（2026-11-08 至 2026-11-12）

| 套件 | 结果 | 证据 |
|---|---|---|
| **RSI 经验演化**（沉淀 → 门禁 → 共享 → Profile → 回滚，生产构建） | **32/32** | [`2026-11-09-rsi-live-e2e/report.md`](docs/audit/evidence/2026-11-09-rsi-live-e2e/report.md) |
| **项目中心**（蓝图 → technical 409 → L1/L2 → completed，真实 Chrome） | **39/39** | [`2026-11-09-project-landing`](docs/audit/evidence/2026-11-09-project-landing/project-landing-live.md) |
| **omp / `ustc/deepseek-flash`**（真实 LLM 交付 Project 工作项，619s） | **13/13** | [`omp-single-report.json`](docs/audit/evidence/2026-11-09-full-acceptance/omp-single-report.json) |
| **Session 隔离**（双会话、真实模型回执、零串扰） | ✔ | [`2026-11-09-full-acceptance/REPORT.md`](docs/audit/evidence/2026-11-09-full-acceptance/REPORT.md) |
| CAL-3 四期产线闭环（只读分析 → HITL 写入 → 数据集 → 有界优化） | **78/78** | [`docs/audit/evidence/2026-11-08-industrial-acceptance/REPORT.md`](docs/audit/evidence/2026-11-08-industrial-acceptance/REPORT.md) |
| 多 harness 隔离（mock / omp / dsh / codex / opencode） | **24/24** | [`harness-isolation.json`](docs/audit/evidence/2026-11-08-full-acceptance/harness-isolation.json) |
| Channel 模板多会话（并行会话 + HITL 写入） | **20/20** | [`channel-multisession.json`](docs/audit/evidence/2026-11-08-multisession-opt/channel-multisession.json) |
| Project 模式（记账软件交付，3 频道 / 3 工作项） | **58/58** | [`bookkeeping.json`](docs/audit/evidence/2026-11-08-final-acceptance/bookkeeping.json) |
| UI 交互（真实 Chrome，12 条断言） | **12/12** | [`ui-results.json`](docs/audit/evidence/2026-11-08-full-acceptance/ui/ui-results.json) |
| 单测 / typecheck / lint | **1356 通过 · 0 失败 · 2 跳过** / ✔ / 0 error | [`docs/audit/evidence/`](docs/audit/evidence) |

历史轮次仍可复跑：2026-10-29 全量轮（**24 项套件/核查、约 1100+ 断言全绿**）、真实设备联动矩阵（`e2e-golive-matrix`）**21/21**——五族真实协议栈接通、平台样本=设备侧真值、四协议写穿、Agent 令牌批量落穿、断链如实失败与自愈；安全加固 **29/29**；对抗性错误处理 **26/26**；2026-10-31 可执行测试卡全层轮：静态论文-代码一致性 **100%**（20 锚点）· 真实五协议层 **13/13** · E1a 治理四臂消融理论模式全对 · api-live **75/75** · 对 20260914 冻结基线逐位复现 ×2。

| 验收层 | 代表套件 |
|---|---|
| 实机核心闭环 | 产线治理 44/44 · 本体 87/87 · 模型闭环 53/53 · 优化器 105/105 · 注塑闭环 6/6 · 设备联动矩阵 21/21 · CAL-3 78/78 |
| 团队与交付 | 多 harness 24/24 · Channel 多会话 20/20 · Project 58/58 · UI 12/12 |
| 回归面 | api-live 75/75 · auth-matrix 29/29 · 模板隔离 38/38 · 鲁棒性 ALL · agent-team 25/25 · 错误处理 26/26 |
| 专项 | 安全加固 S1-S16 29/29 · 生产硬门 8/8 · 节点授权 52/52 · 三模式真机 42/42 · 冻结基线复现 ×2 |

证据与复现命令见 [`docs/audit/evidence/`](./docs/audit/evidence) 与 [`docs/full-test-plan.md`](./docs/full-test-plan.md)；历史基线（约 1100+ 条，2026-09-24）见 [验收波次归档](./docs/audit/e2e-2026-09-24-full-coverage.md)。

## 路线图

已交付：Channel 运行时与四入口、工业五族协议数采/写控、节点绑定与 HITL、配方版本化与回退、AML 建模闭环与优化器、本体服务、插件系统 v2、3D 孪生、定时任务、多 Harness（14 引擎）、**ChatGPT 式 Harness 控制台**、**Channel 多会话**、**Project 交付模式**、**项目中心**、**RSI 经验演化**、双语文档——完整清单见 [更新日志](./changelog.md)。

进行中/规划：**绑定生命周期**（项目完成自动释放）· **持久化项目工作流**（outbox + 幂等消费 + saga）· **节拍感知调度** · **HITL 意图 TTL/幂等** · **harness 监管与卡死实例回收** · **SLO 看板与告警** · **报警外送**（邮件/webhook）· **边缘部署形态**（edge-agent + 中心 broker）· 更多场景模板与基准。

## 研究论文

治理机制已写成投稿级论文——**《Agent-Mediated Online Data Acquisition and Governed Setpoint Control in Industrial Production Lines》**（IEEE TII 匿名评审稿）。源文件与编译稿见 [`paper/tii/TII-SUBMISSION-PACKAGE-20261112/`](./paper/tii/TII-SUBMISSION-PACKAGE-20261112/)；每条机制主张由仓库证据支撑（[`docs/benchmarks/`](./docs/benchmarks) · [`docs/experiments/`](./docs/experiments) · [`docs/audit/`](./docs/audit)）。

## 参与贡献

欢迎 Issue 与 PR。提 PR 前：① 先读要改的契约（[插件](./docs/plugins.md) / [SDK](./docs/sdk.md) / [CLI](./docs/cli.md)）；② 本地过门禁（`pnpm typecheck && pnpm lint`，行为改动补真实 E2E）；③ 提交信息走约定式（`commitlint` 钩子强制）；④ 报 bug 前先跑 `aw doctor`。

## 安全

发现漏洞请**不要**开公开 Issue，通过 [GitHub Security Advisories](https://github.com/kingdol666/AgentWorkShop/security/advisories/new) 私下报告。把系统指向真实设备前，先复核 `config.yml` 的联锁、安全量程与 HITL 设置——默认姿态是建议性的，产线侧逻辑始终拥有最终否决权。

## 许可证

[Apache 2.0](./LICENSE)（宽松许可，允许商用与生产部署）。

**内置模拟器例外**：`plc-node-simulator/` 采用 PolyForm Noncommercial License 1.0.0（见 [`plc-node-simulator/LICENSE`](./plc-node-simulator/LICENSE)），**不适用**上述 Apache-2.0 许可，且必须保留其 Required Notice。商业用途须先取得其版权人的商业授权。

---

<div align="center">

**如果这个项目对你有用，点一个 ⭐ 能让更多人找到它。**

当前源码版本：**v0.25.0（已发布 2026-12-02）** —— [v0.25.0 发布页](https://github.com/kingdol666/AgentWorkShop/releases/tag/v0.25.0) · [桌面更新说明](./docs/desktop.md#更新通道) · [更新日志](./changelog.md) · [在线文档](https://kingdol666.github.io/AgentWorkShop)

<a href="https://star-history.com/#kingdol666/AgentWorkShop&Date">
  <img src="https://api.star-history.com/svg?repos=kingdol666/AgentWorkShop&type=Date" alt="Star history" width="70%" />
</a>

</div>
