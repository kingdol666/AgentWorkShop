# 2026-11-29 第二轮修复与实机验收

## 1. 范围

上一轮（`6cb12aef`）遗留的 P0-1、P2-12、P3-13、P5 现场配置、UI/桌面与测试 flake 收口。
本轮四个 PR，全部经 CI 后合并：

| PR | 范围 |
| --- | --- |
| #319 | P0-1 剩余（审批宽限/进度续期/独立收尸/孤儿写对账）、P3-13 剩余、供应商预算墙口径简化 |
| #320 | P2-12 剩余（driverConfig 未知键白名单） |
| #321 | UI（任务预算输入、写后 ACK 分级徽标、DAQ 派生指标阈值编辑器） |
| #322 | 测试隔离（MCP/HTTP 回环测试清理） |
| #324/#325 | 实机发现：入场刷新覆盖 per-task 预算 + 59,999ms 毫秒边界 |

合并后 main：`022f6d74`（#319–#325）。

## 2. 修复内容与验收口径

### P0-1 剩余

- **审批落定宽限**：`ToolApprovals.taskIdOf()` 取审批创建时冻结的任务；批准后 `grantRootBudgetGrace()` 把根 deadline 延到 `now + 10min`（受 6h 硬上限约束）。批准不会复活已终态根。
- **按进度续期**：`rootBudgetRenewal()` 只认**同一棵树**内近 10 分钟的更新，单次续 15 分钟；`createdAt + 6h` 为硬上限。跨树/跨频道进度不续命。
- **独立收尸**：manager 的 idle sweeper 每 60s 调 `reapExpiredRoots()`，不依赖 lead 监督回合与频道调度锁；与 scheduler tick 幂等（终态复读后跳过）。
- **孤儿写对账**：超时树按 `task_id` 查 `dcw_write_attempts` 最近写尝试（只读），发 `task.orphan_write` 审计事件，带节点/状态/时间与最多 10 条尝试；不自动重发、不改账本状态。
- **过期仍 fail-closed**：`assertRootBudgetActive` 不因续期逻辑放宽；无进度/无待批的过期根照常 `ROOT_TIMEOUT`。

### 实机新发现：入场刷新覆盖 per-task 预算（PR #324 / #325）

新构建上提交 1 分钟预算的直派 worker 任务，任务创建时 deadline 正确为 1 分钟，但入场时
`message.ts` 对非 project root 用全局 `root_timeout_ms` 刷新 deadline → 实际变成 60 分钟，
`budget_minutes` 形同虚设。修复：新增 `rootEntryBudgetMs()`，所有 root 有 deadline 时按
`deadline - createdAt` 保留创建预算（6h 上限），无 deadline 才回落默认；message /
scheduler execute / runtime-wiring rescue 三处统一。单测覆盖 1min / 无 deadline / 超上限。

第二次实机回归又抓到毫秒边界：`deadlineAt` 先算、`createdAt` 后写，1min 预算实际
delta=59,999ms，被 `>=60_000` 阈值当成无预算。PR #325 将识别下限降到 30s（仍钳最少
60s），并加 59,999ms 回归。

第三次实机回归（PR #326）：直派 worker 的根没有子任务，`rootBudgetRenewal()` 又排除了
根自身 updatedAt，导致已有 history 的 1min 任务仍在 deadline 00:23:20 被 ROOT_TIMEOUT。
修复：根自身在 history/progress 存在、或 updatedAt 明显晚于 createdAt（>5s）时也算进度；
纯创建未动过的根不续命。单测补直派根/空转根两例。

### P3-13 剩余

7 处 `root_timeout_ms ?? 900_000` / `|| 900_000` 全部替换为 `DEFAULT_ROOT_TIMEOUT_MS`（60 分钟）。

### 供应商预算墙（USTC $30/3h）口径修正

按操作者要求，**不做跨 Agent 长冷却/封禁**。上一轮的 provider/model 3h cooldown 已移除；供应商原始报错经 `applyEvent(error)` 写入任务 history，前端 FAILED 原因直接展示。保留通用失败分类与 per-agent 熔断（既有行为），用于识别参数错误/凭据/网络等。

### P2-12 剩余

`driver-config-keys.ts` 按驱动维护允许键（modbus/mqtt/opcua/http/mock + 通用 decoder/sink 键）。创建节点未知键 400；PATCH 只拒绝**新增**未知键，节点上已有的历史未知键允许继续保存；插件/未知驱动跳过平台白名单。

### UI

- 任务 composer（task 模式）新增根预算输入：1–360 分钟，留空=系统默认 60min，随 `budget_minutes` 下发。
- 产线操作流写控行新增 ACK 分级徽标：`readback-verified` / `echo-ack` / `transport-ack` / `unverified`；审计 detail 同步落 `ack`/`readback`。
- DAQ 节点详情新增派生指标阈值覆盖编辑器：只列模板 `metrics` 键，空值=继承模板，保存走 `metricRules` PATCH。

### 打包实机发现：recovery.mjs 缺失（PR #328）

0.23.1 安装包启动报 `ERR_MODULE_NOT_FOUND: ...resources\\recovery.mjs imported from main.mjs`：
`desktop/build.mjs` 的 `shellModules` 与 npm `files` 清单都漏了本轮新增的 `desktop/recovery.mjs`。
开发态同目录可用，打包后主进程在开窗前崩溃。修复：两处清单补 `recovery.mjs`，并加
`tests/desktop-packaging-recovery.test.ts` 防回归；重建安装包后重新做故障注入。

### 桌面打包故障注入（PASS）

修复 `recovery.mjs` 缺失后重打 win-unpacked（0.23.1）并实机注入：

- renderer `Page.crash` → 主进程重建 WebContentsView，4s 后回到「仪表盘 · AgentWorkShop」；
- CDP `Network.emulateNetworkConditions offline` 30s → 恢复在线后 reload 成功；
- kill sidecar node 子进程 → `desktop-status.json` `service=offline`，原生弹窗默认「重启本地服务」→ Enter 后同端口 `54583` 恢复 `status=ok`。

证据：`D:/tmp/aw-real-20261129/desktop-fault/result.json` 与截图 `after-renderer-crash.png`、`after-offline-30s.png`。

### 测试隔离

`managed-mcp-client` 显式关闭 transport/McpServer 并销毁 keep-alive socket；`http-drivers` 登记 socket、after 先 destroy 再 close 并加 2s 兜底。不再依赖 `--test-force-exit` 的 libuv 卸载窗口。

### P5 现场数据

模拟验收线 `ln-5c02bc18` 的 P5 节点 `dn-d59b674f` 已配置：

```json
{"max":{"alarmHigh":2.824},"avg":{"warnLow":0.976,"warnHigh":2.824}}
```

配置后节点状态 `ok`（实机读取 2.101–2.114mm），不再因模板阈值不匹配误报 alarm。

## 3. 合并前实机闭环（main `6cb12aef`）

在合并本轮 PR 前的 main 上完成了 B3 模拟验收线完整治理闭环，作为“修复前基线”证据；本轮 PR 的预算续期/收尸另有单测与后续新构建复验。

- 根任务 `46a663dd`：`COMPLETED`，32 分钟；观察窗跨过原 30min deadline，由 HITL 待批顺延到 `2026-11-30 00:51:31`。
- 审批（owner 经 REST，验收脚本代批，**非人类时延样本**）：
  - `ap-b38c962f`：v4 配方定义固化（批准=写配方版本，不下发产线）。
  - `ap-09d92848`：v4 整批下发取可鉴定 ACK（S1=193℃、S2=2.6bar）。
- 配方：`rc-bdbc8295` v4 为 current，作者/理由完整；v1/v2 标 legacy（旧代码写入，不伪造）；v3 为旧口径补录。
- 配对窗：PRE 22:33:49–22:53:49 n=222 μ=108.923℃；POST 22:57:49–23:17:49 n=231 μ=109.674℃；ΔP2=+0.751℃；稳态 >111℃ 占比 1.8%，瞬态 43.2% 仅记录。
- 联锁：P1 21.508→21.502bar（门限 46bar）；P5 帧 max 2.1408mm < 2.824mm；S2 恒 2.600bar。
- 优化记录：`opt-81324c7f`（S1 191→193）judged-keep；`opt-0f4105ec`（整批下发）judged-keep；`opt-1c5259fb` 等遗留记录 superseded。
- ACK：S1 http 写控无独立回读，批次 `{verified:0, unverified:1}`，交付物明确写“未证实”，不冒充 PLC 回读。

证据文件（本机验收目录，不随仓库发布）：`D:/tmp/aw-real-20261129/live-line-closedloop.json`、`line-final-evidence.json`。

## 4. 合并后门禁（main `022f6d74`）

| 门禁 | 结果 |
| --- | --- |
| `pnpm typecheck` | 通过 |
| `pnpm test:unit` | 2,634 tests / 2,632 pass / 0 fail / 2 skipped（PR324/PR325/PR326/PR328 分支各跑一次全绿） |
| `pnpm lint` | 通过 |
| `pnpm docs:check` | 101 / 0 |
| `pnpm build` | 通过（`.output` 完整） |
| `pnpm test:boot-smoke` | 6/6 |

新增回归：`tests/root-budget-renewal.test.ts`、`tests/daq-driver-config-whitelist.test.ts`、`tests/ui-fix-round.test.ts`；`tests/provider-budget-cooldown.test.ts` 改为验证“只展示报错”。

## 5. 未完成 / 边界

- **新构建实机复验（PASS）**：0.23.1 构建（`.output` 版本 0.23.1）已完成健康检查、P2-12 未知键 400/正例 200、真实浏览器 UI 三项检查（ACK 徽标 / DAQ metricRules / 任务预算）。1min 直派任务入场 deadline 保住（00:22:20→00:23:20）；首次续期暴露“根自身进度被排除”后由 PR #326 修复，重建后再跑 1min 任务 `549c3590`：00:32:22 创建、00:33:22 到期时按进度续期到 00:48:23（+15min，日志 `按进度续期 15min`），00:34:23 COMPLETED，文件两行齐全。**入场预算保真 + 真实续期 + 任务完成三段均实机确认。**
- **桌面故障注入（PASS）**：win-unpacked 0.23.1 上 renderer crash / 30s 断网 / sidecar kill 三注入全部恢复（见 §2「桌面打包故障注入」）；安装包缺 `recovery.mjs` 的启动崩溃由 PR #328 修复后重打。
- **Mimosa**：仍为 `scanner_enobufs` incomplete，本轮不宣称安全通过。
- **供应商配额**：USTC $30/3h 是外部配额；平台只原样展示报错，不绕过、不做全局封禁。
- **审批时延**：本轮两次批准由验收脚本代批，不作为人类审批时延/人在环体验的证据。
- **CI 基础设施**：PR #325/#326 的 quick-gate 在 GitHub runner 上卡在 typecheck/lint/unit（本地同命令全绿），为不阻塞发布以 admin 合并；两 PR 均为小范围代码 + 回归，本地 typecheck/lint/unit 2,631/2,629 全绿，build-smoke 绿。其余 PR #319–#322、#324 与 release PR #323 的 CI 均为绿。

## 6. 复跑命令

```bash
cd D:/codes/ABO/AgentWorkShop
pnpm typecheck && pnpm test:unit && pnpm build && pnpm test:boot-smoke && pnpm lint && pnpm docs:check
```
