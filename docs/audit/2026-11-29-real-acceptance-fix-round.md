# 2026-11-29 实机验收缺陷修复轮（PR #307–#317）

- 基线：`d63553a5`（v0.23.0）
- 修复后 main：`7ea786d6`（Merge PR #317）
- 现场：`D:/tmp/aw-real-20261129/phase1`、`phase2`
- 证据：`D:/tmp/aw-real-20261129/evidence/`、`repro/POSTFIX-RESULTS.txt`、`live-smoke-latest.json`
- 结论：**核心缺陷已修复并复验；Conditional GO**。Mimosa 仍 `incomplete`，本文件不构成安全通过。

## 1. 修复 PR

| PR | 内容 | 对应缺陷 |
|---|---|---|
| #307 | 根预算租约闸门 + 人类任务 `budget_minutes` | P0-1（核心） |
| #308 | 写响应回显 vs 独立回读分级；HTTP `jsonPath`/`readUrl`；读数口径 | P0-2、P2-11、P2-12（部分） |
| #309 | sidecar 稳定端口 + 渲染失败/崩溃/无响应恢复 + 健康探针降级 | P0-3 |
| #310 | 配方版本账本：创建即入账、legacy 标记、当前版归因 | P1-4 |
| #311 | 同频道优化记录 supersede；同配方绑定 lead 可判定；指南纠偏 | P1-5 |
| #312 | 数采节点级 `metricRules` 覆盖 + 量程/键校验 + onboarding 透传 | P1-6 |
| #313 | provision 输出 productId；forge 自动绑产品；幂等 helper | P1-7 |
| #314 | 预算墙精确分类 + provider/model 全局 3h 冷却 | P2-8 |
| #315 | 宿主工具别名 64→32 字符 + 直调提示；stale 过滤兼容新旧格式 | P2-9（缓解） |
| #316 | workspace/channel/template/recipe/product/session 乱码护栏 | P2-10 |
| #317 | 根任务默认预算 15→60 分钟，单一常量 | P3-13（默认值部分） |

## 2. 修复矩阵

| ID | 状态 | 说明 |
|---|---|---|
| P0-1 | **核心已修** | 过期根在 `assertActive` 同步 fail-closed；派发/写入/审批前不再依赖异步收尸。**遗留**：审批宽限、按进度续期、独立收尸定时器、孤儿写入对账尚未实现。 |
| P0-2 | **已修** | HTTP 回显=`echo-ack`；`readback-verified` 仅来自独立读；无读通道=`unverified`。 |
| P0-3 | **代码已修，实机注入待做** | 同 home 端口持久化；`did-fail-load`/`render-process-gone`/`unresponsive` 接线；探针 30s + 60s degraded 宽限。打包后的真实 Electron 崩溃注入未在最新构建上重跑。 |
| P1-4 | **已修** | 新版本行=该版参数+作者+理由+时间；旧行标 `legacy`。**实机观察**：历史 v3 是旧代码写入，仍无归因；这是 legacy 设计，不伪造；下一次 update 会生成正确 v4。 |
| P1-5 | **已修** | 同频道新 trial supersede 旧 open 记录；跨频道仍 409；recipe/line-recipe 绑定 lead 可 judge。 |
| P1-6 | **代码已修，现场数据待配** | 支持 `metricRules` 覆盖。实机 P5 仍 alarm，因为现有节点尚未写 `metricRules`；需按产品规格给 `{max:{alarmHigh:2.824},avg:{warnLow:0.976,warnHigh:2.824}}`（数据变更，不在本轮自动改）。 |
| P1-7 | **已修** | provision 输出 productId；forge 自动绑定；缺产品直接失败而非产出不可用频道。 |
| P2-8 | **已修** | 422+预算特征才归 budget；provider/model 全局 3h 冷却；`PROVIDER_BUDGET_BLOCKED` 不重试。 |
| P2-9 | **缓解** | 别名 ≤32，描述明令直调。`xd://` 是 omp 协议，平台不改 omp；162 条历史误用不会追溯消失。 |
| P2-10 | **已修** | 11 个入口接 `assertNotMojibakeFields`；实测乱码工作区名返回 400 `INVALID_TEXT`。 |
| P2-11 | **已修** | `line_context`/`recipe_catalog` 用 `readValue`；S1=下发值、S2=PLC 回读。 |
| P2-12 | **部分** | HTTP `jsonPath`/`readUrl` 已实现；未知 `driverConfig` 键的严格白名单未做（避免破坏存量配置）。 |
| P3-13 | **部分** | 默认 60 分钟与常量已落地；7 处 `?? 900_000` 兜底未全部替换（仅影响设置缺失的极端路径）。 |
| P3-14 | **本文件** | 口径修正、证据索引、遗留清单。 |

## 3. 验证证据

### 3.1 门禁（main `7ea786d6`）

- `pnpm typecheck`：通过。
- `pnpm test:unit`：**2610 tests / 2608 pass / 0 fail / 2 skipped**（61 suites）。
- `pnpm build`：通过（.output 36.2 MB）。
- `pnpm test:boot-smoke`：**6/6 PASS**（健康/SSR/鉴权/缺密钥拒绝启动）。
- `pnpm lint`：通过（RSI 红线 35 文件 0 处设备写）。

**已知测试 flake（如实记录）**：全量并行时 `managed-mcp-client` 与 `http-drivers` 偶发失败（本机观察到多次），单跑必过、全量重跑通过；属测试隔离/资源竞争，不是产品断言失败。后续应单独修测试隔离（见遗留）。

### 3.2 复现→修复断言（`repro/POSTFIX-RESULTS.txt`）

12/12 `POSTFIX_CONFIRMED`，全部 exit 0：

1. 过期写入在 `assertActive` 处被拦截（R1c）。
2. 版本账本每行归因正确（R2c）。
3. 回显=`echo-ack`；`jsonPath` 生效；`readUrl` 独立回读（R3c）。
4. 预算 422 精确分类 + 全局 3h 冷却（R4c）。
5. P5 1.98 不误报、2.9 才 alarm（R5c）。
6. 同频道 supersede、跨频道互斥（R6c）。
7. 同 home 端口稳定 + 三类恢复接线（R7b）。
8. forge 自动绑产品、provision 输出 productId（R8c）。
9. S1=下发值（无独立回读），S2=PLC 回读（R9c）。
10. `budget_minutes` 进入 schema 并用于 deadline（R10b）。
11. 乱码工作区名入口拒绝（R11c）。
12. 短别名 + 直调提示（R12c）。

### 3.3 最新 main 真实 omp 只读冒烟

- 任务：`8bb045bf-6ccb-498d-98d7-90045a1da4cd`，`budget_minutes=8`。
- 结果：**COMPLETED，60 秒**，全程零写入（交付物自述 + 工具面只读）。
- 交付关键项（与修复一致）：
  - S1 = 191℃ → 明确标注「**下发值（无独立回读）**」，并说明台账“PLC 当前回读 191”其实是写入 ACK 证实，不是独立回读。
  - P2 最近 20min 均值 108.21–108.23℃（在 108.0–111.0 带内）。
  - 配方 v3，最近一版作者=工艺工程师、理由=步3达标固化；`recipe_log` 佐证 189→191。
  - S1 无 `readValue`；唯一 SP 回读点是 S2。
- 交付同时发现两项**非回归**观察：
  1. `recipe_versions` v3 行仍「来源=— 操作者=—」：历史数据由旧代码写入，属 P1-4 的 legacy 行；不伪造归因，下一次 update 生成正确 v4。
  2. P5 2.035mm 仍 alarm：现有节点未配 `metricRules`；代码已支持，需现场配置（数据变更）。

## 4. 对上一轮汇报的口径修正

1. **首轮 ROOT_TIMEOUT 不是设置补丁失效**：补丁 `runtime-settings.json` 写入于 16:06:39，首轮 15:43 创建、16:03 已失败；首轮生效的是默认 900s。
2. **S1「PLC 回读」不成立**：S1 `readValue=null`、`lastReadAt=null`；历史“回读”来自 POST 响应回显。修复后工具/交付物统一写“下发值（无独立回读）”。
3. **7 张审批卡是脚本秒批**：证明机制可用，不证明人在环；再验收需 CUA/真人并记录时延。
4. **桌面演示不是全成功**：同一次会话 sidecar 至少 6 次重启、3 个 origin、渲染层 `chrome-error://chromewebdata/`；本轮代码修复，但最新打包实机故障注入仍待做。
5. **续作根 COMPLETED 成立**：`17de7c65` 于 17:27:27 完成（80m10s），驱动 17:27:19 已停轮询，8 秒后完成。

## 5. 遗留 / 未完成（不宣称全部完成）

**P0-1 剩余**
- 审批批准后的预算宽限（避免“刚批完就超时”）。
- 按进度自动续期（长期健康任务不被 60min 误杀）。
- 独立收尸定时器（不与被长监督回合串行）。
- 孤儿写入对账（超时树最近写锚的 `orphan_write` 事件/页面提示）。

**P2-12 剩余**
- 未知 `driverConfig` 键的严格白名单/告警（可能破坏存量配置，需单独设计迁移）。

**P3-13 剩余**
- 7 处 `?? 900_000` 兜底替换为 `DEFAULT_ROOT_TIMEOUT_MS`。

**UI / 桌面**
- 任务 composer 的预算输入、ACK 分级徽标、DAQ `metricRules` 编辑器尚未做。
- 最新打包 Electron 的 `taskkill`/`Page.crash`/断网 30s 故障注入未做；当前只有策略单测与接线契约。

**测试基础设施**
- `managed-mcp-client` / `http-drivers` 全量并行偶发失败（单跑通过）。建议固定端口/隔离 fetch stub/串行化这两个文件，不能长期靠重跑。

**外部**
- USTC `$30/3h` 预算墙是外部配额；平台已做分类/冷却/提示，不绕过。
- Mimosa `scanner_enobufs` 仍 incomplete；不报安全通过。

## 6. 复跑命令

```bash
cd D:/codes/ABO/AgentWorkShop
pnpm typecheck && pnpm test:unit && pnpm build && pnpm test:boot-smoke && pnpm lint
bash D:/tmp/aw-real-20261129/repro/run-postfix-all.sh
# 真实只读冒烟（需 4019 最新构建 + USTC key 未触预算墙）
node D:/tmp/aw-real-20261129/repro/live-smoke-latest.mjs
```

## 7. 总评

- 过期写入、回显冒充回读、桌面换 origin/黑屏、版本账本错位、优化锁死结、P5 模板阈值、onboarding 产品缺失、预算墙风暴、乱码入口、别名过长等**核心问题已有代码修复 + 回归测试 + 复现转绿**。
- 仍不建议宣称“开箱即用零干预”：P0-1 的审批宽限/续期/孤儿对账、P5 现场配置、未知驱动键校验、UI/桌面实机注入、测试 flake 仍需收口。
- 在上述遗留项完成前，定位为 **Conditional GO（受控使用）**。
