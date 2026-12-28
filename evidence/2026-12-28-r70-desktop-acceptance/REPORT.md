# R70 真实桌面端 0.39.0 候选升级与实机验收记录（2026-12-28）

> 范围：按用户要求启动真实安装版 AgentWorkShop 桌面端、升级到包含当前 `main`（R70 改动）的最新候选版本并做实机操作/真实作业观察。环境为隔离 home `D:/tmp/aw-r70/home` + OpenPLC Runtime v4.4.1 软件控制器/PlantSim SIL + 真实 `qwen-flash`。**不是物理 HIL、不是生产准入；Mimosa 扫描仍因 `scanner_enobufs` 不完整。**

## 1. 版本与升级事实

- 验收前已安装桌面端：`AgentWorkShop 0.38.3`（官方最新发布同为 0.38.3，但 0.38.3 安装包不含 R70 改动，`tuning_history_query` 路由/组件均不存在）。
- 当前源码主线：`254490ed`（已含 R70 PR #435–#444）。
- 因 npm/GitHub 尚未发布 0.39.0，本轮构建**本地候选**：
  - 版本：`0.39.0`（在 `254490ed` 上临时覆盖 `package.json` 与 `config.yml` 版本，未改主线版本面、未公开 npm/GitHub 发布）；
  - 后端 `npm pack` tarball SHA256：`a8415bbfb45718395fc719979d58d2d564300569510c12b441567132129b716b`；
  - 安装器：`AgentWorkShop-Setup-0.39.0-win-x64.exe`，`438,968,383 B`，SHA256 `0474d1143229f924be3f23f1c9ef35aaf7cb2a6201ebfcd9156a819098fa30be`；
  - 静默升级：`/S` 启动 `18:48:12` → 退出码 **0** `19:11:55`；注册表 `DisplayName=AgentWorkShop 0.39.0`、`DisplayVersion=0.39.0`（[install-result.json](data/install-result.json)、[installer-meta.json](data/installer-meta.json)）。
- 升级后启动真实安装路径 `C:\Users\87287\AppData\Local\Programs\agentworkshop\AgentWorkShop.exe`（隔离 home `AW_DESKTOP_HOME=D:/tmp/aw-r70/home`，sidecar `127.0.0.1:59660`，CDP 9350）：
  - `desktop-status.json`: `phase=ready`、`service=online`、`version=0.39.0`、`backend.version=0.39.0`（[installed-status.json](data/installed-status.json)）；
  - `/api/health` 返回 `version=0.39.0`；桌面侧栏与设置页显示 `v0.39.0`。
- 桌面端最终保持运行（pid 71464，port 59660，隔离 home），供继续查看；未触碰用户默认 `C:\Users\87287\.AgentWorkShop` 数据。

## 2. 桌面验收中发现并修复的真实缺陷（PR #444）

首个 0.39.0 候选在真实 Electron 窗口加载 `/dcw/ln-46b49cc0` 时，**调控历史面板完全不渲染**；排查为页面模板写作 `<TuningHistoryPanel>`，而 Nuxt 组件注册名为 `DcwTuningHistoryPanel`（目录前缀），生产构建退化为 `resolveComponent` 动态解析失败。另发现 `/data` 页签把「自定义 API」硬编码中文，英文界面残留。均已修复并合入 PR #444（main `254490ed`）：

- `app/pages/dcw/[id].vue` 改用 `<DcwTuningHistoryPanel>`；
- `app/pages/data/index.vue` 改用 `$t('data.tab.apis')`，中英 locale 新增 `自定义 API` / `Custom API`；
- `tests/r70-tuning-history-ui.test.ts` 增加挂载名与 i18n 回归断言；
- PR #444 `quick-gate`（6m3s）+ `build-smoke`（3m3s）通过；随后用修复后的 main 重新构建最终 0.39.0 候选并安装。

## 3. 安装版桌面 UI 实机操作结果

在**已安装 0.39.0** 的真实 Electron 窗口中通过 CDP 做实际页面点击/表单/下拉操作并截图（截图为安装版窗口实际渲染）：

| 操作 | 结果 | 证据 |
|---|---|---|
| 打开 `/dcw/ln-46b49cc0`，切换配方到 `rc-5fd3765f` | `调控历史` 面板正常渲染，显示 11 条记录按工况分组；`th-90303098` 可见（trial / 189→190 / unassessed / dispatched / complete / 回读证实 1/1）；还有 `th-32dfff56` 等 14/14 恢复记录 | [02-tuning-history-zh.png](shots/02-tuning-history-zh.png) |
| 点击 `th-90303098`「查看详情」 | 详情显示 `dw-42926931 189→190`、独立回读 `verified/readback-verified`、`run: rr-d1fdb255`、判定/统计分开展示 | [04-note-saved.png](shots/04-note-saved.png) |
| 在详情 textarea 追加人工备注并点「添加备注」 | 保存成功，备注在「人工备注与复盘」出现并写入数据库；两次 UI 操作累计 `lessons=2`（重启后仍为 2） | [04-note-saved.png](shots/04-note-saved.png)、[installed-api-check.json](data/installed-api-check.json)、[restart-check.json](data/restart-check.json) |
| 切换 English 后重开产线页 | 历史面板切换为英文标签（Tuning history / Details / Outcome 等），记录与分组仍正确 | [05-tuning-history-en.png](shots/05-tuning-history-en.png) |
| 切换 English 打开 Data Studio → Custom API | 页签为 `Custom API`（不再出现中文标签），面板标题/说明/按钮/参数标签均为英文；预置 API 名称及描述因是真实数据仍为中文 | [06-data-custom-api-en.png](shots/06-data-custom-api-en.png) |
| 系统设置 → Agent 预制件 → 展开模板下拉并选 `RSI 闭环主管` → 点击「载入模板草稿」 | 下拉提供 `RSI 闭环工艺专家`/`RSI 闭环主管`；载入后新建表单填出名称 `RSI 闭环主管` 与含 `tuning_history_query`、`lookupId/th-*`、`history_lookup_id`、`history_record_ids` 的作业提示；既有列表仍只有 R50 一条（仅载入草稿，未创建/发布/绑定） | [07-prefab-draft.png](shots/07-prefab-draft.png)、[prefab-installed.json](data/prefab-installed.json) |
| 重启安装版桌面（停止后重新启动同 home | 新 pid 71464 恢复 `ready/online/0.39.0`；`th-90303098` 与两条人工备注仍在，已完成任务仍为 `COMPLETED`，活动产线仍运行 | [restart-check.json](data/restart-check.json)、[final-ui-check.json](data/final-ui-check.json) |

## 4. 真实桌面作业与观察结果

### 4.1 首个 0.39.0 候选（安装前在 staged win-unpacked 上以修复后的 `.output` 预验证）上的真实作业

- 经桌面 sidecar 创建新会话 `cs-56d2efd8`（克隆 `7b7451c4-36d4-482f-9c31-c7013a73c350`），任务 `ece99759-b8a1-4bf8-9e06-9ce9978f6d71`，真实 `qwen-flash` 于 18:14:47→18:16:53 完成（约 2 分钟）。
- 真实调用 `tuning_history_query(recipe_id=rc-5fd3765f, include_other_conditions=true, limit=5, detail=brief)`：
  - `lookupId=tlookup-6ff20d0a-3c2`、`status=ok`、匹配 1 条 `th-90303098`（同工况 `ck_v1_c2a4b7b618cf1b17157f7f32`）；
  - 交付物如实声明历史为不可信参考数据、未调用任何写工具（[desktop-job.json](data/desktop-job.json)、[desktop-job-result.json](data/desktop-job-result.json)）。
- 安装版桌面会话页面可见该任务时间线、工具活动 `tuning_history_query`、任务结果和交付摘要（[09-workshop-session-done.png](shots/09-workshop-session-done.png)）。

### 4.2 最终安装版 0.39.0 上的真实查史复验

- 在已安装升级且重启过的桌面 sidecar 上，对同一会话 `cs-56d2efd8` 提交任务 `e09614ca-ef69-42cb-ad35-7c2f8d2fc744`（「R70 安装版 0.39.0 桌面查史复验」），19:18:06→19:18:46 完成：
  - 真实 `tuning_history_query(... include_other_conditions=false ...)` 返回 `lookupId=tlookup-ffb5c57a-291`、`status=ok`、命中同工况 `th-90303098`（189→190、回读证实 1/1、判定 pending/未评估）；
  - 只读、无写工具调用，`task_id` 与 `session_id` 在查询回执中正确落库（[desktop-job-installed-meta.json](data/desktop-job-installed-meta.json)、[desktop-job-installed-result.json](data/desktop-job-installed-result.json)、[desktop-lookups-tasks-record.json](data/desktop-lookups-tasks-record.json)）。
- 重启桌面后该任务仍为 `COMPLETED`，`th-90303098` 两条人工备注仍在，健康版本 `0.39.0`。

## 5. 未完成与边界

- 本轮安装的是基于 `main 254490ed` 的**本地 0.39.0 候选**；主线版本面、CHANGELOG/README/站点发布面、npm 0.39.0、GitHub Release v0.39.0 与官方更新中心均**未发布/未变更**（官方最新仍为 0.38.3）。如需正式公开发布，应在完成完整 §7 L1–L8 后另行明确授权并走发布校验/传播检查。
- 桌面 UI 操作通过安装版 Electron 窗口的 CDP 自动化完成（真实页面点击、下拉选择、textarea 输入、按钮提交、截图），真实 Agent 作业通过安装版 sidecar API 提交并在桌面会话时间线观察；未使用物理鼠标人工演示，也未在真实 PLC/现场环境操作。
- 本轮覆盖桌面 L8 的主要 UI/模板/双语交互与真实查史作业、重启持久化；**未覆盖**完整 L1 全量审计/性能基准、L2 定义 update/rollback/统计评估负例、L3 多 Agent 协作故障矩阵、L4 第二轮获批候选写入非空 `historyRefs` 的完整闭环、L5 四断点崩溃注入、L6 完整跨域实机矩阵、L7 全部漂移负例。OpenPLC/PlantSim 仍为软件控制器在环/SIL，不构成生产准入。
