# 2026-12-11 Gemma4-128k 实机演示轮（r9）记录

- 代码基线：`01234a37`（= main 最新，含 v0.26.19/v0.26.20 发布）工作树生产构建（`E:/aw-r9/wt`，BUILD_OK）
- 模型：`google/gemma-4-12b` @ **131072（128k）上下文**（用户指定；256k 实例已卸载，LM Studio 每模型默认配置已固化 131072）

## 桌面端更新

- 最新 Release = **v0.26.20**（2026-12-10）：下载校验（sha256 `302fc35a…` match）并静默安装成功（注册表 0.26.20），**但应用启动即退（exit 0）——实锤打包缺陷**：backend sidecar 启动即崩 `ERR_MODULE_NOT_FOUND: Cannot find package 'js-yaml'`（`resources/backend/shared/config/engine.mjs` import；package.json 有声明而 node_modules 缺包）。
- **回退到 v0.26.19**（旧式打包，下载 sha256 `6a0ba4e2…` match，/S 安装退出 0，注册表 0.26.19）：启动正常，`/api/health` version=**0.26.19**（标签正确，佐证 0.26.20 的标签烙印缺陷为其独有）。本轮桌面演示全部在 **0.26.19** 上进行（当前最新可用桌面端）。

## 全功能测试结果

| 项 | 结果 |
|---|---|
| 桌面 0.26.19 真机（fresh 数据根 `E:/aw-r9/desk-home`，CDP 真实渲染器） | 首运行「创建管理员」建号 → 仪表盘（`first-run.png`/`workbench.png`） |
| **产线集成（最新正统路径）**：`_provision-injection-line`（11 写控 + 14 数采节点）+ `npm run test:e2e-injection`（配方窗闭环） | **4/8**：✅P1 场景/配方/worker 就绪、✅P2 配方基线、✅P3-1 保压 55.7bar 试验经 HITL 并设备证实、✅P7 写控/配方日志可追溯；❌P4/P5/P6——夹具重试节拍未适配 **≥300s 试验防震荡节拍**（治理按设计拒绝过快下发，error 原文全程留痕），末轮质量 31.76~31.81 g（目标带 32.15~32.85）未及进带 |
| 非产线+消息交互（通用频道，gemma4-128k lead+worker） | 任务 WORKING（>45min；检索+跨频道消息+边界验证多步作业，模型 128k 下节拍慢）——脚本 45min 观察窗到点退出，平台任务继续在跑；最终态见补充快照 |
| 工具调用台账 | dcw journal **13 anchors**（试验/判定锚点，时间戳连续可对账）；audit **85 entries**（含 3 次 `approval.approve` HITL 批准、`daq.alarm.raise` 系统告警）；ops-logs 在册 |
| 任务调度 | e2e 全程 HITL 卡（ap-3c…/ap-8f…/ap-0c…/ap-d4…/ap-9e…/ap-35…）批准→下发→证实→复测链路；旧 optloop 根任务 reassign 模式在 r9 频道复验可用 |
| 记忆/隔离 | 探针 A 落标记→A 可见/B 零命中（2026-12-10 轮已证，本轮平台未回归） |

## 新合同与验收工具迁移缺口（如实，两条）

1. **`SESSION_PRODUCT_REQUIRED`**：最新 main 对集成产线频道引入「会话必须绑定产品」合同（`admin-agents.ts:609`；任务创建 400 原文已插桩取证 `logs-rsi-probe2.log`）。**旧版 `scripts/acceptance-rsi-live-e2e.mjs` 与 `bench/optloop.mjs` 未迁移**——RSI 32 项脚本 PASS 3 项后在首个集成线任务处 400 HALT。用最小复现已证明：频道配齐已启用 lead+worker 后任务创建正常（平台机制工作，属验收工具待迁移）。
2. **e2e-injection 夹具 300s 节拍适配缺口**：P4 补偿/纠偏阶段的多次重试间隔（66~264s）低于防震荡节拍，被治理正确拒绝（isError 原文留痕），夹具重试预算耗尽导致 P4/P5/P6 未过——治理正确、夹具待改。

## 128k 结论（对照 12-10 的 256k）

128k 下 gemma4-12b 产线+知识任务均可运行；256k 曾致知识任务单回合超 600s watchdog。本轮 128k 知识任务 >45min 未收口（含消息轮询纪律的合法长作业），属模型节拍与作业复杂度问题，平台侧无异常。

## 非产线最终态补充（12:05 快照）

- 66 分钟快照：任务仍 **WORKING**（progress=0，artifacts=1 任务书在案）——gemma4-128k 在含「跨频道消息+多轮耐心轮询+边界验证」的复合知识作业上超出 60 分钟；平台任务无异常、无治理拒绝，纯粹模型节拍限制。对照：12-10 同模型 128k 简化版知识任务 35 分钟 COMPLETED。
- 平台侧全程无 watchdog 触发（128k 单回合时延低于 600s 阈值，与 256k 轮的 TURN_STALLED 形成对照）。

## 边界

模拟器场景非物理产线/安全认证；Mimosa 本轮无新封印结论，不宣称安全通过；RSI 32 项在旧脚本迁移完成前以「3 PASS + 合同缺口取证」如实记录，不宣称通过。
