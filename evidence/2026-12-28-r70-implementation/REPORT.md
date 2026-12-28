# R70 调控历史与 RSI 闭环：代码实施与集成验证记录（2026-12-28）

> 范围：按 `docs/plans/2026-12-28-rsi-closed-loop-tuning-history-plan.md` §6 实施 PR A–E 并合并到 `main`。本报告只记录已经执行的代码、测试与 CI 事实；**未执行** §7 的真实 OpenPLC/SIL/桌面端 L1–L8 验收、真实模型两轮演示、npm/GitHub Release 发布或桌面升级。

## 1. 合并的 PR

| PR | 内容 | 合并提交 |
|---|---|---|
| #435 PR-A | 调控历史事件账 `tuning_events`、可重建投影 `tuning_records`、refs/lookups 迁移、DCW 控制器写入/定义/判定/评估/回退捕获、授权列表/详情 API、回填服务与脚本 | `dcd0a163` |
| #436 PR-B | 只读工具 `tuning_history_query`、查询回执/历史引用校验与 30 分钟同域约束、`history_lookup_id/history_record_ids` 写入档案、人工备注 API（operate + 幂等 + 审计） | `3f0de4ae` |
| #438 PR-C | `rsi-loop.md` / `rsi-loop.en.md` 与工业作业环加载/回退、mode 提示词补强、`dcw_judge` 等工具口径统一、2 个 AgentPrefab 模板与只读目录 API/UI 载入 | `e934ea78` |
| #439 PR-D | 产线详情调控历史面板（按工况分组、详情、回读/统计/证据、人工备注）、中英 i18n、双语用户指南与站点导航 | `c9d2c5de` |
| #437 PR-E | 只读设备漂移看门狗 + 人工确认恢复入口 + Agent 渐进计划提示；自定义 API 面板完整 i18n；SQLite `ts_ms` 索引；写计数与运行窗打标数持久化 | `a0e09795` |

五个 PR 各自的 `quick-gate` 与 `build-smoke` 均通过后 squash 合并；合并后 `main` 无未关闭 PR。

## 2. 已执行的集成验证（合并后 `main` @ `a0e09795`）

- 类型检查：`node scripts/typecheck.mjs --skip-prepare` 通过。
- 本机合并版测试（`tsx --test`）：R70 全部新测试 + 工具目录/质量、prompt-i18n、r12 语义/本体、组件契约、r69 入库/归档、参数经验作用域共 **81 passed / 0 failed**。
  - R70-A 记录/恢复/API：14 项；
  - R70-B 工具/引用/备注：10 项；
  - R70-C 提示词/Prefab：6 项；
  - R70-D UI/文档：2 项；
  - R70-E 可靠性/索引/计数/漂移/i18n：5 项；
  - 其余既有回归 44 项。
- 国际化：`_i18n-verify-keys.mjs` 通过（zh/en 键数一致、无未解析 key；合并后为 4610/4610，具体以运行输出为准）。
- 文档一致性：`check-docs-sync.mjs` 通过（130/0）。
- 各 PR 的 CI 记录：`quick-gate`（typecheck/lint/全量单测/unit-mjs/i18n/CSS/前端生命周期）与 `build-smoke`（生产构建/启动冒烟/dev 冒烟）。
- 合并后 `main` push CI（run `52235955050`，基于 `a0e09795`）：`quick-gate` 与 `build-smoke` **success**；Deploy Docs run `52235955325` success。

## 3. 本次实际修复范围

- **事实档案与治理关联**：控制器在首次设备动作前写事件意图，写后记录逐节点 transport ACK/独立回读/状态与 run；判定、评估、回退分别追加；部分/未知不会伪装为全证实；处置与统计效果分离；R68 的 `no_resolvable_effect` 与 `keep` 分别呈现。
- **作用域隔离**：REST 与工具都按服务端 principal/频道绑定/线产品配方节点白名单 fail-closed；混合节点权限记录整条隐藏；游标绑定查询；备注仅人类 operate。
- **查询注入**：历史查询回执持久化，过期/换域/伪造引用不记已复用；工具返回严格参数校验、字节预算、显式不可信数据标签；有效引用写入 `historyRefs`。
- **软层**：双语 RSI v3 提示词与回退；`dcw_judge` 停止指向已禁用节点回退；Prefab 模板只给角色化建议，能力仍取交集。
- **可靠性**：漂移检测只读、区分 `in_sync/drifted/unknown/controlled` 并去重告警；恢复入口经人工确认走既有治理链；Agent 部分整批下发附 stepLimit 渐进建议但不放宽联锁；SQLite 时间索引；计数/打标从权威存储派生。

## 4. 未执行或仍需补验的事项（发布阻断项）

以下属于计划 §7 的真实环境验收，完整 L1–L8 本次**仍未完成**，不能宣称生产就绪或安全通过：

- **2026-12-28 已完成局部隔离 SIL 实机作业**（`main` @ `04d42447`，连续使用 `94bec7ee`/`04d42447` 两版构建；详见 [R70 隔离 SIL 实机作业记录](../2026-12-28-r70-acceptance/REPORT.md)）：
  - 旧库回填备份/应用及幂等 dry-run；漂移检测 8 项与人工恢复 14/14；真实 `qwen-flash` 查史 `tuning_history_query` 调用的空回执/命中回执；
  - L4 第一轮 manual trial `th-90303098`（`rr-d1fdb255`，独立回读 1/1）；第二轮同频道查史 `status=ok` 并做出 no-op 决策（无写入）；
  - 实机发现并修复 PR #441（提示词近期档案跨频道越界、`tuning_` 工具分类、回填脚本 tsconfig）与 PR #442（可信 `taskId`/定义捕获归属）。
- **未执行**：L1 完整 14 项/50 万样本基准、L2 定义 update/rollback/统计评估/负例、L3 Lead/Worker 协作故障矩阵、L4 第二轮候选获批+非空 `historyRefs` 完整闭环与跨工况重查、L5 四断点崩溃注入/投影重建对照、L6 完整实机跨域矩阵、L7 离线/陈旧回显/去重/换段/部分恢复负例、L8 Web/桌面双语实拍与安装版桌面复验；以上仍需单 SHA 冻结候选完成。
- 版本号仍为 **0.38.3**；按计划 F 的 0.39.0 版本面、npm/GitHub Release 产物、Windows 桌面构建/安装包、桌面静默升级均未执行；发布前需先通过完整实机验收并明确授权发布。
- Mimosa 本轮环境返回 `scanner_enobufs`，未完成完整安全扫描；不宣称安全通过。

## 5. 生产边界

当前证据包括单测、组件/契约测试、类型检查、文档检查、仓库 CI（含生产构建/启动冒烟）以及 2026-12-28 在隔离 home 上使用 OpenPLC Runtime v4.4.1 软件控制器 + PlantSim SIL + 真实 `qwen-flash` 的局部真实作业。上述实机仍属软件控制器在环/SIL，不是物理 HIL、非标定、非生产准入；上线前须按计划 §7 在隔离环境完成完整 L1–L8，并对任何真实的写控、审批、联锁和现场职责保持既有治理链。
