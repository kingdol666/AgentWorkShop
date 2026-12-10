# 2026-12-10 Gemma4 全功能验收轮（r8）记录

- 代码基线：`9213493f`（= main，含 v0.26.15–v0.26.18 发布）工作树生产构建（`E:/aw-r8/wt`，BUILD_OK）
- 桌面端：正式安装由 0.26.14 静默升级到 **0.26.18**（安装器从 Release 下载，sha256 `5bb02bfd…` 与 GitHub digest 一致；NSIS /S 退出 0，注册表 DisplayVersion=0.26.18）
  - **发现发布管线缺陷（如实）**：安装包 backend `package.json`=0.26.18、代码为 12-09 构建，但 `/api/health` 与 UI 烙印的 `runtimeConfig.version` 仍为 **0.26.15**——v0.26.18 发布产物的版本标签未随构建更新（与 12-08 记录的 auto-update 缺陷同族，建议上游修复）。
- 模型：`google/gemma-4-12b` @ **262144（256k）上下文**（`lms load --context-length 262144`，LM Studio 本地 GPU，PARALLEL=4）；首次推理预热 4m8s。用户指定 qwen4（`qwen/qwen4-35b-a3b` 已在位 128k）后改令用 Gemma4 256k，按令执行。

## 全功能测试结果

| 项 | 结果 |
|---|---|
| RSI 闭环端到端 32 项（最新代码 9213493f） | **32/32 PASS，0 fail**（`rsi-e2e/report.md`） |
| 桌面 0.26.18 真机（全新数据根 `E:/aw-r8/desk-home`，CDP 驱动真实渲染器） | 安装→首运行「创建管理员」建号→仪表盘/工作台截图（`first-run.png`/`workbench.png`） |
| Gemma4-256k 产线集成（optloop→桌面后端 3391，注塑场景，30min 预算） | **BUDGET_TIMEOUT · rounds=6 · writes=6 · PV 31.21→31.36**（目标带 32.15~32.85）；worker R0 基线严谨（12min 均值/σ/守卫逐项实测），此后完成 6 轮「写入 45→46.8bar/6→6.2s → 复测 +0.13g → 判定」真实闭环；**worker 自沉淀 2 条频道记忆**：《注塑线写入路径治理》《注塑线试验节拍与单步限制实测(ln-ac76344a)》 |
| Gemma4-256k 非产线集成（通用频道，lead+worker+reassign） | **FAILED——TURN_STALLED**：worker 单回合 >600s 无 omp 事件，平台监督 watchdog 按设计 fail-closed（消息落账、后续消息继续）。失败沉淀**负经验 candidate**（experience-stats byOutcome={negative:1}） |
| 记忆频道隔离（隔离探针 A/B） | A 落标记→A 可见（1 条）、B 零命中 ✓ |

## 128k vs 256k 对照（Gemma4-12b，同一台机器）

| | 128k（12-08） | 256k（12-10） |
|---|---|---|
| 首推理延迟 | 数秒~十秒级 | 4m8s（KV 预热） |
| 产线闭环 | 4 轮 4 写 | **6 轮 6 写**（PM 后半段提速） |
| 非产线知识任务 | COMPLETED 100%（~35min） | TURN_STALLED（单回合 >600s 触发 watchdog） |
| 结论 | 可用 | 产线可用且写入轮次更多；**单回合时延超平台 600s 停滞阈，知识作业不可用**——需模型端提速（GPU/并行/上下文裁剪）或平台 watchdog 可配置化后才能在 256k 下跑知识任务 |

## 边界（红线口径）

- 被控对象为 PLC 节点模拟器（生产型模拟场景），非物理产线/安全认证。
- Mimosa 本轮无新封印扫描结论，不宣称安全通过。
- 版本标签缺陷（health=0.26.15）已如实记录，功能验证不受影响（代码/包均为 0.26.18）。
