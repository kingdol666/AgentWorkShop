<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="./docs/design/readme-hero-dark.svg">
    <img src="./docs/design/readme-hero-light.svg" alt="AgentWorkShop — Agent 团队、会话与产线 I/O" width="100%">
  </picture>
</p>

<h1 align="center">AgentWorkShop</h1>

<p align="center"><b>可自建的 AI Agent 团队工作台：从一条聊天任务，到一条受治理的产线。</b><br>
会话隔离 · 证据先于结论 · 现场控制器保留最终否决权</p>

<p align="center">
  <a href="https://github.com/kingdol666/AgentWorkShop/releases/latest"><img src="https://img.shields.io/github/v/release/kingdol666/AgentWorkShop?label=release&color=465c32" alt="版本"></a>
  <a href="./LICENSE"><img src="https://img.shields.io/badge/license-Apache--2.0-465c32" alt="许可证：Apache-2.0"></a>
  <img src="https://img.shields.io/badge/node-24.11%2B%20(24.x)%20%7C%2026%2B-465c32" alt="Node.js 24.11+ on 24.x, or 26.0.0+">
  <a href="https://github.com/kingdol666/AgentWorkShop/actions/workflows/ci.yml"><img src="https://img.shields.io/github/actions/workflow/status/kingdol666/AgentWorkShop/ci.yml?branch=main&label=CI&color=465c32" alt="CI"></a>
  <a href="https://kingdol666.github.io/AgentWorkShop/"><img src="https://img.shields.io/badge/docs-%E4%B8%AD%E6%96%87%20%C2%B7%20English-465c32" alt="文档"></a>
</p>

<p align="center">
  <a href="#快速开始"><img src="https://img.shields.io/badge/%E5%BF%AB%E9%80%9F%E5%BC%80%E5%A7%8B-CLI_%C2%B7_Windows-465c32?style=for-the-badge" alt="快速开始"></a>
  <a href="https://kingdol666.github.io/AgentWorkShop/"><img src="https://img.shields.io/badge/%E9%98%85%E8%AF%BB%E6%96%87%E6%A1%A3-kingdol666.github.io-465c32?style=for-the-badge" alt="文档站"></a>
  <a href="https://kingdol666.github.io/AgentWorkShop/demo.html"><img src="https://img.shields.io/badge/%E8%A7%82%E7%9C%8B-90_%E7%A7%92%E6%BC%94%E7%A4%BA-465c32?style=for-the-badge" alt="演示"></a>
</p>

<p align="center"><sub><b>简体中文</b> · <a href="./README.md">English</a></sub></p>

<a name="快速开始"></a>

## 快速开始

当前源码版本：**v0.39.18（已发布 2027-01-03）**。[下载安装包和校验清单](https://github.com/kingdol666/AgentWorkShop/releases/tag/v0.39.18)。

**0.39.18 更新**　aw-pi 普通限流改为可重试分类并延长默认重试耐心，供应商错误文本去除凭据标识，上下文窗口耗尽单独报告且压缩参数按模型窗口缩放；会话 Lead 代表可在本会话内分发节点权限。

**0.39.15 更新**　[产线控制迁移说明](./docs/site/guide/settling.md)涵盖批次与设备分开操作、场侧信号质量和固定窗口判读。升级前请核对原有启停流程。

**0.39.13 更新**　[团队交接确认](./docs/site/guide/channels-sessions.md)可按任务启用。工业交班区分历史统计、实时读数与稳态策略。详见[产线交班](./docs/site/guide/settling.md)。

**0.39.11 更新**　控制节点换绑后隔离旧回执。等待审批或设备执行结果时，任务保留在进行中。可按测点配置[最大采样间隔](./docs/site/guide/settling.md)。关闭批次会停止该线采集，设备是否停机须单独确认。[变更记录](./changelog.md)

生产包默认在启动阶段预加载 Agent 与通信模块。首次启动可能较慢，请等待工作台就绪再派单。

**桌面端无需 Docker。** Windows 安装包自带 Node.js，默认用 SQLite、进程内队列和磁盘文件存储数据。更新时请预留采集中断窗口，重启后核对运行批次、在线点数和最新采样时间。已有外置库断线时请先恢复原服务。切换存储不会迁移历史数据。外部模型仍需对应服务，Python 训练任务需另备运行环境和模型文件。[选择部署模式](./docs/site/guide/getting-started.md)

1. **安装并启动。** CLI 需要 Node.js 24.x（24.11.0 起）或 26.0.0+，且内置的 `node:sqlite` 须支持 FTS5。从同一发布页下载 tarball 和 `SHA256SUMS.txt`。先核对 SHA-256，再运行下列命令，把 `X.Y.Z` 替换为下载文件上的版本号。

   ```bash
   npm install -g ./agentworkshop-X.Y.Z.tgz
   aw start
   ```

2. **打开工作台。** 访问 [http://localhost:3001](http://localhost:3001)。新实例的首个注册账号为管理员。默认数据目录为 `~/.AgentWorkShop`；独立试用请在启动前将 `AW_HOME` 指向一个全新的目录。
3. **发出第一条消息。** 在工作流工作区新建普通频道，把 Leader 的引擎设为 `mock`，打开**新对话**并发一条消息。不需要模型凭据、Docker 或设备。普通消息由会话 Leader 回复；切到任务模式或输入 `/task` 才会创建可跟踪的任务。

**Windows 桌面端：** 如果发布页提供 x64 安装器，可从同一发布页下载，核对校验值后运行。安装器自带运行时。npm 上的版本可能与 GitHub 不同；详见[安装与更新指南](https://kingdol666.github.io/AgentWorkShop/guide/getting-started.html)。macOS/Linux 可通过 npm 包（`aw start` / `aw desktop`）使用，对应桌面安装包需在对应平台构建和验收。

<details>
<summary><b>从源码运行 / 试用隔离模拟产线</b></summary>

安装 [`package.json`](./package.json) 声明的 pnpm 版本，再运行：

```bash
git clone --depth 1 https://github.com/kingdol666/AgentWorkShop.git
cd AgentWorkShop
pnpm install
pnpm dev
```

开发服务默认在 [http://localhost:3000](http://localhost:3000)。生产配置见[安装指南](https://kingdol666.github.io/AgentWorkShop/guide/getting-started.html)；桌面端使用独立的[更新通道](./docs/desktop.md#更新通道)。

[模拟产线流程](https://kingdol666.github.io/AgentWorkShop/guide/first-session.html)描述了使用全新 `AW_HOME`、独立平台与模拟器端口、以及 `simulated=true` 测试线的隔离做法。当前接入供给受限，该文档仅供了解。[五协议 PLC 模拟器](./plc-node-simulator/)随源码检出，不在 npm tarball 中，[采用独立许可](#许可证)。

</details>

## 工作流工作台

**工作流工作区 → 频道 → 会话。** 工作区收纳频道，频道定义团队与权限，会话隔离一次作业的执行和私有记忆。选中频道后，其侧栏会把绑定到同一个已登记工作目录的会话归在一起；未绑定登记目录且不属于平台项目的会话归入频道默认目录。列表按页加载，点击**加载更多会话**才会追加下一页。参见[工作台指南](https://kingdol666.github.io/AgentWorkShop/guide/harness-ui.html)。

桌面端默认进入 IDE 工作区视图：左侧文件树自动展开当前会话目录或已登记项目文件夹（可切换项目或登记其他文件夹），中间多标签编辑器支持搜索、面包屑、保存与 revision 冲突保护，右侧 Agent 对话 dock 会把当前打开文件的工作区相对路径与选区行号注入会话提示词。除文本与代码外，IDE 还支持真实文档：DOCX/PPTX 原生 OOXML 编辑、PDF 页面编辑（旋转/增删/调整顺序）、XLSX 单元格与公式编辑，以及 PNG/JPEG/GIF/WebP/BMP 预览，所有格式保存都带 revision 冲突保护。工具调用汇总已读取/已执行/已修改项，并可点击查看带行号的文件内容或差异。

<p align="center">
  <img src="./docs/site/public/workbench/workbench-0382.webp" alt="AgentWorkShop 桌面工作台（v0.38.2）：频道与会话侧栏、IDE 文件树中打开的 Agent 开发的小游戏、带任务线与主管验收说明的 Agent 对话 dock" width="92%">
</p>
<p align="center"><sub>v0.38.2 桌面端实机截图（非产线工作区）：Agent 团队在会话工作目录里开发出 <code>game2/index.html</code>（单文件 Canvas 小游戏），主管核对文件后把验收结论沉淀到频道共享记忆。<a href="./evidence/2026-12-28-r68-persistence-acceptance/REPORT.md">证据</a></sub></p>

## 目录

[这是什么](#这是什么) · [设计架构](#设计架构) · [核心能力](#核心能力) · [快速开始](#快速开始) · [Agent 团队模型](#agent-团队模型) · [验证与验收](#验证与验收) · [项目结构](#项目结构) · [文档导航](#文档导航) · [参与贡献](#参与贡献) · [许可证](#许可证)

## 这是什么？

AgentWorkShop 是**配置驱动的 AI Agent 团队监督层**，与 SCADA 同层，面向秒级软实时。Agent 团队在同一运行时里读取遥测、分析证据并提出变更，产线侧控制器保留最终否决权。是否需要人工审批（HITL）取决于有效的产线、Channel 与绑定策略。治理路径是：

```text
读取 → 分析 → 提案 → 按需审批 → 下发 → 回读验证与审计
```

**Channel** 定义团队成员与权限，**Session** 隔离团队内的执行与私有记忆，**Project 模式**用同一份计划协调多个 Channel：带依赖的工作分解（WBS）、L1 技术复核、L2 业主验收，以及有证据的交付物。

它不是提示词包装器。工作台本身就是团队工作的地方：隔离信箱与记忆的会话、可跟踪的任务、实时事件、审批、交付物和完整的审计面。同一套运行时既能处理普通工程对话，也能驱动受治理的产线，而控制面不变。

## 设计架构

<p align="center"><img src="./docs/design/readme-architecture-zh.svg" alt="工作台连接 Channel 运行时；项目协调多个频道；会话使用执行引擎、分域记忆和可选的产线 I/O" width="600"></p>

Nuxt/Vue 工作台通过 Nitro 连接 Agent 与项目运行时。REST、WebSocket（AEP）、MCP 和 A2A 共用平台契约；DAQ 与 DCW 网关负责现场 I/O，遥测存入 SQLite 或 Timescale。

<a name="agent-团队模型"></a>

### Agent 团队模型

| 层 | 是什么 | 带来什么 |
|---|---|---|
| **Channel** | 协作单元：lead + workers、harness/provider/model、工具、节点绑定、任务机、HITL | 一支身份稳定、授权面清晰的团队 |
| **Session** | 从频道基础成员克隆出的隔离执行环境 | 并行作业，信箱、执行锁和私有记忆隔离 |
| **Agent** | 可克隆对象，拥有唯一 `agentId`、独立生命周期与记忆域 | 创建 / 激活 / 停用 / 删除，不波及其他频道 |
| **Project** | 交付契约：办公室频道 + Leader + 成员频道 + 计划 + 交付物 | WBS、技术复核、Owner 验收、可审计的完成 |
| **Attempt** | 工作项针对频道任务的一次执行 | 重试、返工、替代，历史不丢 |
| **Deliverable** | 一个或多个 attempt 的已验收结果 | 完成由证据定义，不由一条聊天消息定义 |

Project Leader 不能扩大 Channel 的写权限；关闭一个 Session 不影响基础团队或其他会话；会话私有记忆与频道共享记忆分开。

### Agent × 机器之桥

```text
agent ──绑定──▶ 节点（DAQ 取数 / 受治理写入）
  │                    │
  │  my_industrial_nodes  ◀── 语义卡：物理含义 · 单位 · 安全量程 · 配方窗口
  │  daq_query             ◀── 标量历史、统计 + 语义
  │  daq_frames            ◀── 向量/图像帧
  │  daq_wait_stable       ◀── 写后稳定窗等待（写入后先凑满两个窗口再比较）
  │  custom_api_query      ──▶ Postman 式契约调用外部 REST（固定参数 / Agent 参数分离）
  │  recipe_propose        ──▶ 结构化候选 + 提案审批卡
  │  recipe_trial/apply    ──▶ 有效策略闸门（含可选下发审批）
  │  line_start/stop       ──▶ HITL 审批
  │                           ──▶ 设备写入 → 回读 → ACK + 写 journal
  ◀── Agent 可引用数值的结果文本
```

<details>
<summary><b>运行时细节：配置 · 认证 · 产线权限 · 执行模式 · 任务状态机</b></summary>

**一个运行时，一个事实来源：**`config.yml`（默认）< `runtime-settings.json`（运行时覆盖）< 环境变量 / CLI。每个键在 `shared/config/schema.json` 声明一次；前端设置页与 CLI 消费同一份描述符。

**认证：**邮箱 + 密码签发 bearer token（多 token、可单独吊销）；`POST /api/users/register` 后以 `Authorization: Bearer <token>` 调用 `/api/workshop/**`。

**产线权限：**每个用户对每条产线处于无权（默认，后端不返回数据）/ 仅查看 / 可操控（读 + 写）三态之一，其上还有 `manager` 档（产线创建者自动成为 owner 并持有 manager，可在本线编辑 / 删除 / 分配权限）和不受授权约束的超级管理员。Agent 写授权三轨：`dcw` 点位绑定（写授权兼下发收窄）、`recipe`（单配方操作权）、`line-recipe`（产线全部配方管理权）。直写恒拒；所有写入经过量程、配方、步长、运行门与 ACK。`manual` 按策略等待 HITL，`auto` 不等同于绕过联锁或审计。

**执行模式：**`goal`（lead 分解 → 判定 → 补发至满意）/ `loop`（固定间隔重放）/ `pipeline`（有序阶段）。

**任务状态机：**`SUBMITTED → ASSIGNED → WORKING → WAITING → COMPLETED`（任一态可转 `CANCELED / FAILED`；FAILED 可改派并重置执行预算）。

**四个入口：**WebSocket（AEP v1，seq 续传）· MCP（进程内服务）· A2A（JSON-RPC 2.0 + AgentCard）· REST（完整管理面）。

</details>

<a name="核心能力"></a>

## 核心能力

| 能力域 | 一句话 | 深入 |
|---|---|---|
| **Agent 团队运行时** | lead 编排 + worker 交付；7 态任务机、根任务 FIFO 队列、执行租约、过程记忆（FTS5 + 向量）、会话与定时任务 | [执行引擎](https://kingdol666.github.io/AgentWorkShop/guide/multi-harness.html) |
| **Channel 多会话** | 模板 → 频道 → 会话；克隆基础成员并给独立 runtime / mailbox / 执行锁 / 记忆；关一个，其余照常作业 | [Channel 多会话](https://kingdol666.github.io/AgentWorkShop/guide/channels-sessions.html) |
| **Project 交付** | 蓝图 → 计划审批 → 带依赖 WBS → 技术 L1 → Owner L2 → 交付物；observe / supervised / auto；项目中心提供入口、进度与执行看板 | [Project 模式](https://kingdol666.github.io/AgentWorkShop/guide/projects.html) |
| **RSI 经验演化** | 任务/评审证据沉淀 → fail-closed 晋升门 → 同产线经验共享 → 配对评测 Harness Profile（`pin → shadow → active`）→ 回读验证的 L1 门与回滚 | [RSI 指南](https://kingdol666.github.io/AgentWorkShop/guide/rsi.html) |
| **记忆生命周期** | 存储 / 整理 / 注入三分离，分层预算（L0 简报 → L0.4 核心块 → L0.5 手册+图谱 → L2 共享区 → L1 引子），任务后 45 秒汇整、Curator/图谱巡检、注入留痕与效果归因 | [记忆生命周期](https://kingdol666.github.io/AgentWorkShop/guide/memory-lifecycle.html) |
| **工业栈** | 五族现场协议（Modbus TCP/RTU · OPC UA · MQTT · HTTP）+ 串口插件 + MES REST（镜像/直连双路径）；数采三节拍、写控四层限界、逐参数 ACK | [协议指南](https://kingdol666.github.io/AgentWorkShop/guide/daq-protocols.html) |
| **自定义 API 集成** | Postman 式标准化接口：管理员写死的固定参数（认证头、租户等，Agent 不可见不可改）与带类型/必填/枚举/描述的 Agent 参数分离；POST/GET + JSON/form/multipart；`custom_api_query`（list / describe / stats / rows / raw / export）走严格公网出网；连通测试提供请求/响应查看器 | [自定义 API 指南](https://kingdol666.github.io/AgentWorkShop/guide/custom-api.html) |
| **持久化与存储** | 每类数据都落在数据目录并跨重启保留：频道/会话/消息/记忆/审计进 SQLite，遥测进时序库且累计样本统计从库中恢复，配方/批次/写 journal/HITL 历史进 JSON + SQLite；可配置 `storage.dataDir`，保留期清理前先按 UTC 日分块 gzip 归档，缓存/导出清理与自动备份 | [数据持久化与存储](https://kingdol666.github.io/AgentWorkShop/guide/storage.html) |
| **Agent × 设备绑定** | 节点级授权三轨（dcw 点位收窄 / recipe 单配方 / line-recipe 产线管理权），语义卡注入提示词，直写恒拒；是否要求 HITL 取决于有效产线、Channel 与绑定策略 | [HITL 指南](https://kingdol666.github.io/AgentWorkShop/guide/hitl.html) · [产线集成](https://kingdol666.github.io/AgentWorkShop/guide/line-integration.html) |
| **模型闭环** | AML 自动建模（物理先验 + 残差 + conformal UQ）→ 晋级门禁 → 按策略采纳 → 模型驱动试验 | [AML 手册](./docs/aml.md) |
| **优化器** | 过程模型 → OSQP 求解 → `recipe_trial` 试验 → 进步才固化 → 统一回退（PLC 整批恢复） | [配方版本](https://kingdol666.github.io/AgentWorkShop/guide/recipe-versions.html) |
| **治理与可观测** | 产线三态权限、结构化审计与错误台账、`/operations` 操作流水与系统监控 | [产线权限](https://kingdol666.github.io/AgentWorkShop/guide/line-permissions.html) |
| **插件生态** | 热重载插件：自定义驱动 / 处理器 / 节点模板 / Agent 工具 / HTTP 路由 / 浏览器面板 / Twin Provider，`aw plugin` CLI + MCP `list_changed` | [插件](./docs/plugins.md) · [SDK](./docs/sdk.md) |

<a name="看-90-秒系统片"></a>

## 实际运行

2026 年 11 月的系统片取自真实 v0.20.1 桌面实例的模拟线任务：查询数采历史、做双口径统计并生成可复核交付物。中文字幕、无配音，是历史演示，不是当前界面的操作指南，也不是物理 HIL 的证据。

[观看并查看分镜](https://kingdol666.github.io/AgentWorkShop/demo.html) · [直接播放 MP4](https://kingdol666.github.io/AgentWorkShop/demo/agentworkshop-0.20.1-promo.mp4)

<a name="current-source"></a>
<a name="当前源码-v0243已发布"></a>
<a name="0242-更新内容"></a>
<a name="验证与验收"></a>

## 验证与验收

验收按 **aw-system-acceptance 六层流程**执行：T0 静态门禁 → T1 单元与契约 → T2 实机核心闭环 → T3 回归面 → T4 插件/工具面 → T5 发布产物冒烟。

- **内置 MCP 适配插件与 MCP 原生技能（#459，2026-12-29）。** 新增随包内置插件 `mcp-adapter` 在进程内自启 Streamable HTTP MCP 服务（默认 `http://127.0.0.1:3920/mcp`），支持接入令牌或平台用户 token Bearer 鉴权、`mcp.enabled` 总闸与热重载会话交接；与 stdio `aw mcp` 共享 297 工具 `mcp/catalog`，覆盖 Agent/Prefab/Skill/提示词配置、产线/DAQ/DCW/配方/MES 配置、托管影子模拟器与孪生、Project/HITL 治理与受控插件热重载。9 个内置 skills 全部适配纯 MCP 主路径并同步独立仓库 [aw-mcp-skills](https://github.com/kingdol666/aw-mcp-skills)。隔离实机 70/70、外部 Claude Code harness 14/14 通过（模拟器证据，非物理 HIL）。[报告](evidence/2026-12-29-mcp-adapter/REPORT.md) · [手册](docs/mcp-adapter.md)
- **R72 / v0.39.1 真实场景闭环优化实机验收（2026-12-29）。** 在安装版桌面 0.39.0（隔离 home）+ 真实 OpenPLC Runtime v4.4.1 + PlantSim SIL + `ustc/qwen-flash` 下完成真实寄存器 PLC 节点创建、配方 v1 开跑 3/3 独立回读、两轮受治理闭环试验（冷启动查史 → Z3 216→218 keep；查史与共享记忆学习 + 非空 `historyRefs` → 218→219 诚实 uncertain）、人工裁决 `recipe_update` 固化 v2 与 `recipe_apply` 3/3 独立回读；调控档案/查询回执/7 条语义记忆在执行中与事后可检索，HITL 审批通过桌面端 Computer Use 完成。仅为 SIL 软件控制器在环证据，不是物理 HIL 或生产准入。[报告](evidence/2026-12-29-r72-full-scenario/REPORT.md) · [HTML 可视化](evidence/2026-12-29-r72-full-scenario/REPORT.html)
- **v0.39.0 发布验收（2026-12-29）。** R70 新增按工况分组的调控档案、独立回读、处置与人工备注，以及受限只读查史工具 `tuning_history_query`；RSI v3 新增中英提示词与仅载入草稿的预制件模板；可靠性修复补齐只读漂移检测与人工确认恢复、归档/索引与计数持久化、签名游标、会话任务/mail 隔离、产线开跑与恢复批次门控。统一工业工作台刷新导航、明暗主题、响应式布局、流式会话恢复、审批复核与写回执来源。合并候选在隔离 OpenPLC Runtime v4.4.1 + PlantSim SIL 上完成 L1 16/16、E3 基准、L2 定义-only/direct/整批回读、L5 四断点与重启、L6 授权、L7 真实漂移与 14/14 恢复、L8 中英 390/1440 UI 与模板生命周期；真实模型 L4 在前序构建完成带非空 `historyRefs` 的获批试调（`th-f1d141e0`），最终候选模型重试受阻于上游 404，Mimosa 扫描仍未完成。以上仅为软件控制器在环/SIL 证据，不是物理 HIL 或生产准入。[最终验收报告](evidence/2026-12-29-r70-final-acceptance/REPORT.md) · [调控历史指南](docs/site/guide/tuning-history.md) · [隔离 SIL 作业记录](evidence/2026-12-28-r70-acceptance/REPORT.md) · [Windows 候选验证记录](evidence/2026-12-28-r70-desktop-acceptance/REPORT.md)
- **v0.38.3 发布修复（2026-12-28）。** 存储保留期清理先归档再删除：默认配置下每 30 min 的保留期清理抢在每 6 h 的归档之前删除过期样本，现先把完整 UTC 日归档为 gzip JSONL（分页让出事件循环、迟到行增量块、归档失败保留源数据）再删，并修正归档 manifest 只看日起点导致当日剩余部分永不归档的问题；设置页写入的存储路径（storage.dataDir）生效；persistedStats 改为进程内缓存 + 写入增量，不再每 30 s 全表 COUNT（PR #430）。入库计数按时序库真实插入行数累计，队列重投的重复样本不再让累计量虚高（PR #431）；仪表盘样本量规并排显示「+N 本次运行」；新增中英指南「自定义 API 集成」「数据持久化与存储」并收录 v0.38.2 验收报告（PR #432）。新增回归测试 11 项（旧代码 0/11）。
- **v0.38.2 发布修复（2026-12-28）。** 数采样本统计持久化：仪表盘「累计采集样本」与数采控制卡「入库」此前读进程内计数器（每次启动归零），重启后显示值变化；现改为读取时序库已持久化真实行数（跨重启累计恢复，写库成功递增、30s TTL 刷新），本次运行入库计数保留为 samplesStoredSession 供管线漏斗对比（PR #428）。
- **v0.38.1 发布修复（2026-12-28）。** 修复桌面 0.38.0 实机验收发现的僵尸任务：断线续跑重投一个预算早已到期的任务时，回合启动前被拒绝后任务滞留 WORKING(0%)；现按永久性失败落 FAILED（原因入 history，可延长预算后重派），新增回归测试（PR #426）。
- **v0.38.0 发布验收（2026-12-27）。** 自定义 API 升级为 Postman 式标准化接口：固定参数（认证头/租户等，平台装配、Agent 不可见不可覆盖）与 Agent 参数分离，支持 POST/GET 与 JSON/form/multipart 请求体、describe 入参契约、连通测试请求/响应查看器及数据管理台参数表（PR #423）；修复实机发现的 aw-pi 主管任务回合 dispatch_task 被误拒与 search_memory 长记忆正文截断（PR #424）。
- **v0.37.1 发布修复（2026-12-27）。** 修复 0.37.0 实机 UI 验证发现的问题：设置页 RuntimePane 未显式导入 `PromptEditorPanel`/`StorageMaintenancePanel`（Nuxt 自动导入命名为 `Settings*`），导致「模式提示词管理」「数据存储与归档/清理」面板不渲染；显式导入并新增 `tests/r66-settings-panels.test.ts`（PR #422）。
- **v0.37.0 发布验收（2026-12-27）。** 新增自定义 API 数据源（参数/输出字段/描述可配置、严格公网出网、kind=api 绑定自动注入 custom_api_query，支持 stats/raw/export 文件与 sha256 manifest）、可配置存储路径与旧时序 gzip JSONL 归档/缓存清理、产线+频道 observe 物理零写与三模式可编辑提示词 md（mode-auto/manual/observe.md）、产线-用户权限 manager 档与超级管理员全权（PR #419/#420）。
- **v0.36.5 发布验收（2026-12-27）。** 修复 R64 实机暴露的 `daq_wait_stable` 写后保护缺口：调用时必须提供 `since`（写入完成时间）或 `min_wait_seconds>0`，`since` 后强制凑满两个完整窗口才开始比较，避免下发后立即调用拿写入前两窗误判“已稳定”并 0 秒返回；同步更新中英文工具 schema 与工业调控提示词（PR #417）。
- **v0.36.4 发布验收（2026-12-27）。** 修复 R63 评估确认的五类缺陷：任务完成证据与隐式收口（`output` 等框架过程工件不再算交付物；工具型 harness 中间状态文本不再自动 COMPLETED；worker 不能绕过 assign 收口排队任务）、任务指派信箱优先级、平台化 `daq_wait_stable` 稳定等待、`dcw_judge` 目标指标统计判读接入参数经验/改进提案、AML 内置训练器 `standardize` 兑现。新增五组 R64 回归测试；发布门禁以发布提交 CI 与本地验收记录为准。
- **v0.36.3 发布验收（2026-12-26）。** 修复 R57 发现的 DAQ 查询 P1 性能缺陷：`daq_query` 在大库（476 万行 / 1.66 GB SQLite）上每次调用都对全表执行 `GROUP BY`（实测约 18.5s），阻塞事件循环并导致健康探针失联/后端重启；现通过 `TsdbPort.latest(nodeIds?)` 在 SQLite/Timescale 适配器按节点走 `(node_id, ts_ms DESC) LIMIT 1` 索引，并由 `daq_query` 传入目标节点（实测 11–19ms、6 并发 39ms、health 6ms），新增回归测试，保留无参兼容路径。R57 实机验证覆盖 OpenPLC 性能孪生、qwen-flash 多智能体两轮闭环优化、HITL 批准、配方固化 v2 及 14/14 参数回读。发布门禁（typecheck、ESLint/RSI 红线、全量单测、unit-mjs、i18n、CSS 变量、docs 同步、README lint、VitePress 构建、生产构建与启动冒烟）以发布提交的 CI 与本地验收记录为准。

**真实控制器在环验收（v0.38.0–v0.38.2，2026-12-27/28）。** 桌面端在同一 live-home 静默升级到 0.38.2 后复测：持久化审计 11/11（修复前 8/11，逐项核对采集样本、数采节点、Agent–节点绑定、频道/消息/记忆/审计库、配方与下发批次、HITL 历史、日志追加、运行窗恢复）；采集进行中强制重启，累计入库量 457,509 → 463,248 与时序库行数一致（drift 0），最早样本仍在；自定义 API 套件 10/10（httpbin.org 真实回显：固定参数装配、固定参数覆盖被拒、describe/list 不泄露固定值）；非产线工作区游戏开发任务 COMPLETED（主管 + 前端工程师，单文件 Canvas 小游戏 7.4 KB）；产线 D1 候选评估由主管裁定不发起 trial、质量专家独立复核同意；操作员授权的单参数实体 trial（Z4 191→189）走完 dispatch → recipe_trial（HITL 批准、ACK 1/1、回读 verified）→ daq_wait_stable → dcw_judge keep → 配方 v4 全链，TS_MD 实测 232.31 对预测 232.27；桌面 UI 9/9。报告见 [evidence/2026-12-28-r68-persistence-acceptance/REPORT.md](./evidence/2026-12-28-r68-persistence-acceptance/REPORT.md)。

**真实控制器在环验收（v0.36.1–v0.36.3，2026-12-24/26）。** 在隔离数据目录中连接真实 OpenPLC Runtime v4.4.1（IEC 61131-3 程序 50 ms 扫描，Modbus TCP + OPC UA）与 SIL 过程模型：连通性预检 52/52、产线供给 110/110、频道锻造 33/33、V1–V6 接入验收 70/0；手工创建频道/Worker 并绑定 AgentPrefab、提示词、工具白名单与 12 个写控节点；运行时元数据热切换下一回合生效；manual（2 张 HITL）/ 产线 manual 总闸（3 张 HITL）/ 产线+绑定全 auto（0 张 HITL）三组受治理参数优化作业闭环并逐参数回读；非产线工作区真实生成 28.8 KB 前端页面。EDA、AML 数据集构建、数据分析、配方版本与数采导出均实机跑通到平台门禁（AML 单批次短数据集训练后被 G1/G4 门槛如实拒绝注册）。

**边界。** 真实控制器在环 + SIL 过程模型，不是物理 HIL；不宣称无人值守物理 PLC 写控或替代硬接线安全联锁；Mimosa 完整扫描未完成，不宣称安全通过。

<details>
<summary><b>历史验收证据</b></summary>

#### 历史验收矩阵（2026-11-08 至 2026-11-12）

各报告注明对应构建与 commit，汇总见[验收归档](./docs/audit/evidence/)。更早轮次（真实设备联动矩阵、安全加固、对抗性错误处理、冻结基线复现）也可从同一归档复跑。

</details>

## 项目结构

```text
app/         Nuxt/Vue 工作台
server/      API 与服务：agents、DAQ、DCW、AML、projects、sessions、plugins
shared/      前后端共享契约：配置 schema、协议目录
scripts/     验收、接入与工具脚本
bench/       工业基准管线
docs/        指南、设计说明与验收证据
evidence/    按日期归档的验收报告与截图
desktop/     Electron 外壳与安装器构建
```

## 文档导航

| 上手 | 开发 | 运维 |
|---|---|---|
| [快速开始](https://kingdol666.github.io/AgentWorkShop/guide/getting-started.html) · [第一次会话](https://kingdol666.github.io/AgentWorkShop/guide/first-session.html) | [插件 API](./docs/plugins.md) · [SDK](./docs/sdk.md) · [CLI](./docs/cli.md) | [配置系统](https://kingdol666.github.io/AgentWorkShop/guide/configuration.html) · [HITL](https://kingdol666.github.io/AgentWorkShop/guide/hitl.html) · [产线权限](https://kingdol666.github.io/AgentWorkShop/guide/line-permissions.html) · [数据持久化与存储](https://kingdol666.github.io/AgentWorkShop/guide/storage.html) |
| [Harness UI](https://kingdol666.github.io/AgentWorkShop/guide/harness-ui.html) · [Channel 多会话](https://kingdol666.github.io/AgentWorkShop/guide/channels-sessions.html) · [Project 模式](https://kingdol666.github.io/AgentWorkShop/guide/projects.html) | [DAQ 协议](https://kingdol666.github.io/AgentWorkShop/guide/daq-protocols.html) · [DCW 读写](https://kingdol666.github.io/AgentWorkShop/guide/dcw-read-write.html) · [连接协议与频道绑定](https://kingdol666.github.io/AgentWorkShop/guide/connection-protocol.html) · [配方版本](https://kingdol666.github.io/AgentWorkShop/guide/recipe-versions.html) · [自定义 API](https://kingdol666.github.io/AgentWorkShop/guide/custom-api.html) | [AML](./docs/aml.md) · [本体](https://kingdol666.github.io/AgentWorkShop/guide/ontology.html) · [AgentPrefab / Skill / MCP](https://kingdol666.github.io/AgentWorkShop/guide/agent-prefabs.html) |

完整双语站点：**[kingdol666.github.io/AgentWorkShop](https://kingdol666.github.io/AgentWorkShop/)**。版本变更见[更新日志](./changelog.md)。

## 参与贡献

欢迎提交 [Issue](https://github.com/kingdol666/AgentWorkShop/issues) 与 [PR](https://github.com/kingdol666/AgentWorkShop/pulls)。提 PR 前：先读要改的契约（[插件](./docs/plugins.md) / [SDK](./docs/sdk.md) / [CLI](./docs/cli.md)）；本地过门禁（`pnpm typecheck && pnpm lint`，行为改动补真实 E2E）；提交信息走约定式；报 bug 前先跑 `aw doctor`。

## 安全

发现漏洞请**不要**开公开 Issue，通过 [GitHub Security Advisories](https://github.com/kingdol666/AgentWorkShop/security/advisories/new) 私下报告。把系统指向真实设备前，先复核 `config.yml` 的联锁、安全量程与 HITL 设置——默认姿态是建议性的，产线侧逻辑始终拥有最终否决权。

## 许可证

[Apache 2.0](./LICENSE)（宽松许可，允许商用与生产部署）。

**内置模拟器例外：**`plc-node-simulator/` 单独采用 PolyForm Noncommercial License 1.0.0（见 [`plc-node-simulator/LICENSE`](./plc-node-simulator/LICENSE)），不适用 Apache-2.0，必须保留其 Required Notice，商业用途须先取得版权人的商业授权。

<p align="center"><sub>简体中文 · <a href="./README.md">English</a> · <a href="https://kingdol666.github.io/AgentWorkShop/">文档站</a> · <a href="https://github.com/kingdol666/AgentWorkShop/releases">版本发布</a></sub></p>

