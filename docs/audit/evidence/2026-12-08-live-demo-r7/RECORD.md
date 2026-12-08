# 2026-12-08 实机演示记录（live-demo-r7）

- 代码基线：`8fb3210c`（= tag `v0.26.14`）工作树生产构建（`.output`，与发布 tarball 同源同内容）
- 实例：全新数据根 `E:/aw-demo-r7/home`（home 模式，隔离 SQLite/锁/运行时设置），平台 `127.0.0.1:3456`，PLC 节点模拟器 `127.0.0.1:4011`（六场景预设，影子私有数据目录）
- 测试账号：`admin@awshop.local`（隔离新库首注册即管理员）

## 一、RSI 闭环端到端（真实 HTTP + 真实 SQLite + 真实 DCW/DAQ mock 驱动）

`scripts/acceptance-rsi-live-e2e.mjs`（AW_REPO=tag 工作树）：**32/32 PASS**（`rsi-e2e/report.md`）。
覆盖：任务作业→line 经验自动沉淀（candidate+taskIds）→经验门 fail-closed（单任务证据拒绝晋级）→项目任务实例→write_intent+HITL 双批准→line_start/recipe_trial 真实下发且参数设备证实→回读 mismatch 阻断成果 review→回读 match 通过→证据合并→validated 后同产线跨 Channel 可读、**异产线零命中**→Profile shadow→active 门→回滚→元层成功率→审计/DB 事实复核→RSI 红线（35 个学习环文件 0 设备写调用）。

## 二、真实模型闭环（optloop，注入场景，25 分钟预算）

- 模型腿如实记录：用户指定 ustc/deepseek-v4-flash-ascend，实测该 key 预算耗尽（422 `Budget has been exceeded! Current cost: 100.143, Max budget: 100.0`；`k3` 对该 key 403 不可用）；deepseek 官方 402 Insufficient Balance；ark 402/订阅失效。**全部云端 key 均无余额，仅 zhipu-coding-plan 可用**，改用 `glm-5.3-flash` 完成作业（工作树 optloop 增加 AW_OL_PROVIDER/AW_OL_MODEL 环境变量直通 agent config，unset 时与主线一致）。
- 第一次运行（ustc 模型）：13 秒即 FAILED——双 Agent 首个模型调用即 422 预算耗尽（0 写 0 轮）。平台侧链路（模拟器自举→建线 dcw=11/daq=14 节点→Channel/团队/worker 绑 25 节点→全量治理工具面挂载）全部正常，失败纯因外部模型账号。
- 第二次运行（glm-5.3-flash）：`agent-c3.csv` = **BUDGET_TIMEOUT · pv 31.26→31.44（目标带 32.15~32.85）· writes=14 · rounds=14 · 25min**。退出码 0（已执行并落盘，属基准口径有效运行）。
- 过程要点（`optloop-run/injection-timeline.jsonl` 全录）：
  - worker 真实数采→归因（克重缺+缩痕超标同源=保压补缩不足）→受治理小步写入（45→46.8 bar、6→6.2 s）→设备证实→复测（+0.11 g）→判定 keep 入册；
  - lead 用**独立设定曲线**审计出"步 2 试验窗下发未固化且被回退"，要求 worker 用 dcw_journal+回读自证；worker 据此**实测出系统兜底哨兵语义**（T+2min01s 自动 rollback、同向重写冷却 ~300 s、单步硬限幅严于任务书），并按 lead 协议改为"先手 judge 抢哨兵→步进连打→否则 recipe_update 抬基线"的对抗节奏；
  - 25 分钟内 PV 31.26→31.44，未及进带（worker 估全程需 ~45 min，受 5min/轮冷却节奏限制）。
- **经验与记忆**：worker 自行 `save_memory` 沉淀《注塑线recipe_trial三铁律:2分钟哨兵回退/整批语义/单步限幅》（`optloop-run` 时间线 + 实例 `channels/{r2}/memories` 可查）；失败运行（r1,FAILED）由反射器自动沉淀**负经验** candidate（`channels/{r1}/memories/experience-stats`：total=1, byOutcome={negative:1}）。BUDGET_TIMEOUT 终态本轮未沉淀 line 经验（如实记录，与 FAILED 路径不同）。
- **记忆隔离**：向 r1 频道写入隔离标记记忆 → r1 列表 7 条含标记、r2 列表 3→5 条**不含标记**（频道作用域隔离实测通过；与 RSI 腿 E-F 的"同产线跨频道可读/异产线零命中"互证）。

## 三、测试账号全景扫描

`sweep.mjs`（登录后只读 GET 全景）：2 频道、14 Agent、5 团队、DCW 产线/配方/台账/参数/运行全 200、DAQ 总控（controller/nodes/drivers/infra）200、HITL pending=0（写绑定 auto，无人工卡滞）、审计/操作日志可查（`sweep-*.json`）。

## 四、边界

- 被控对象为 PLC 节点模拟器（生产型模拟场景），非物理产线；软件闭环 PASS ≠ 安全认证。
- 模型腿因外部账号预算所限以 glm-5.3-flash 完成；USTC 模型的等价复现命令：充值/提额后在同一环境块执行 `node bench/experiment/agent-multiround.mjs --scenarios injection --runs 1 --budget 25`（不加 AW_OL_* 即回默认 ustc）。
- Mimosa：本轮仍未取得新的封印扫描结论（扫描器不在本发布环境），不宣称安全通过。

## 五、桌面端真机轮（20:23–20:56，最新版 0.26.14）

- 本机正式安装由 0.26.12 静默升级到 **0.26.14**（NSIS /S，退出码 0，注册表 DisplayVersion=0.26.14）。
- 以 `AW_DESKTOP_HOME=E:/aw-demo-r7/desk-home`（全新数据根，不触碰用户真实数据）+ `AW_DESKTOP_PORT=3391` 启动真应用，`--remote-debugging-port=9335` 供真实渲染器驱动；后端 health = 0.26.14。
- **真实渲染器 UI 操作（CDP，非 mock）**：首运行「创建管理员账号」对话框 → 创建测试管理员 deskadmin@awshop.local 并进入仪表盘（截图 `first-run.png`）；侧栏实点进入数采中心（`daq-clicked.png`：`TSDB · sqlite-emulated / QUEUE · inproc`、采集→队列→时序库全链路文案、未确认报警）、Agent 工作台（`workbench-live.png`：用户级隔离声明）、编组库（`groups-lib.png`）。
- **桌面后端 gamma4 产线闭环**（optloop --base http://127.0.0.1:3391，lm-studio/google/gemma-4-12b，128k 上下文）：`agent-c3.csv` = **BUDGET_TIMEOUT · writes=4 · rounds=4**（`desk-gamma4/optloop-run/`）。如实分两段记录：第一次启动（未带桌面实例管理员凭据）`✘ 平台鉴权失败` 快速失败，属脚本凭据问题非平台缺陷；修正凭据后重跑，lead 实测用独立曲线**教练式纠错** worker 的工具协议（点名打错的工具名、指路 recipe_trial 授权通道与 dw-* node_id 参数），worker 完成真实「写入 45→46.8 bar / 6→6.2 s → 复测 +0.13 g → 判定 keep」闭环 4 轮；本地 12B 模型节拍慢（含冷却约 5–6 min/轮），25 分钟预算内 PV 31.24 g 未进带。
- **gamma4 非产线知识作业**（3456 实例，通用频道，无产线工具）：首轮 0 写即收口被记为模型能力负样本；修复 lead 缺失（`NO_LEAD_AGENT`）并 reassign 后，worker 经约 35 分钟完成《注塑克重寻优复盘报告》任务：**state=COMPLETED progress=100**，交付物 `report_injection_optimization.md`（task artifacts 3 件），频道记忆 11 条（任务生命周期 + 监督 watchdog）。
- **gamma4 模型能力结论（如实）**：gemma-4-12b 可以在治理框架内完成受控读写循环与知识任务（有 lead 教练纠错时），但独立作业时工具协议易错、首跑曾 0 写即收口；产线收敛速度不适合 25 分钟窗口。平台机制（授权门、哨兵、冷却、判据、任务收口）全程按设计工作，与模型强弱无关。
