# v0.26.11 内部问题复现与修复（2026-12-05）

版本：`0.26.11`；基线 `main@1ede4f5c`；运行实例 `:4096`（home `D:/tmp/aw-v269-full/home-final`）；BOPET-1 孪生 4760（20×）。

## 结论

用户列出的 6 个问题里，**没有一个是外部配额不足导致的**：外部配额只解释了“LLM 团队任务无法复跑”，不解释检索/审计/预算/审批/知识库这些内部行为。本轮逐项复现并修复了 6 个内部问题，做了单元测试与实机复核；产线保持 HS2 233 / 膜厚 25.0 / 线速 302 / 长度 24900。

## 逐项复现与修复

### 1. `scope=line` 经验检索未命中（P2）

**复现**：BOPET 频道（唯一同线频道）内，`search_memory(query="HS2 234", scope=line)` 返回无命中；同查询 `scope=auto/channel` 命中 validated 经验 `de3a9d71`。

**根因（两层）**：
1. `searchSharedExperience` 只查 `otherSameOwnerChannels`，从不包含当前频道自身；单频道产线因此整档为空。
2. `line` 档强制要求 `channelSessionScopeOfAgent` 有会话快照；channel 级 base lead/worker 无 session，直接被 `!ownScope` 拒绝。

**修复**：
- line/product/global 知识池纳入当前频道自身（仅当本频道本身是 `production_line_integrated`，generic 请求方不能借 self 绕过模式闸）。
- `line` 档允许无 session：使用频道自身的 `line_id` 作可信锚点；`product` 仍要求服务端会话快照。
- 新增单频道自身命中、无 session base lead 命中两个测试。

**实机复核**（0.26.11 `:4096`）：
```
跨频道检索结果(1 条, scope=line):
  [cross-channel · BOPET-1 拉幅机工艺优化频道 · scope=line:ln-8c2b98fc · outcome=positive · status=validated · task=cb11ea44]
  完成：HS2 234 下发→5分钟观测→233 复位
```

### 2. 取消任务产生负经验候选（P3）

**复现**：`0b9e74a2` 因外部模型配额被取消，经验收集器落 `未完成：...`、`outcome=negative` 的 candidate。

**根因**：`distillTaskFact` 对 `state!=='COMPLETED'` 一律 negative；`collectTaskFact` 未读取 `close_reason`，无法区分外部/人工取消与业务失败。

**修复**：
- `CANCELED` 任务不再蒸馏经验（取消不是学习单元；取消原因仍由 episodic memory 的 `closeReason` 保留）。
- `FAILED` 经验正文加入 `收口原因`。
- 新增取消任务不产经验测试。

**实机复核**：在 mock 频道提交任务并立即以 `external budget quota exhausted` 取消；取消前 `candidate=2`，8s 后仍 `candidate=2`，无新增 `未完成：cancel exp probe` 候选。

### 3. 子任务 `history_json` 为空（P2）

**复现**：`cb11ea44`、`52e2cf02`、`e5467289` 等长回合 worker 任务 COMPLETED、artifact 正常，但 `history_json=[]`；有过程 status 消息的任务（如 `6773591d`）history 141KB。

**根因**：`history_json` 只在 `status` 事件带 `message` 时追加；worker 长回合直接 `complete_task`，没有 status 消息，完成迁移也不补历史。

**修复**：`TaskEngineLifecycle.complete` 在完成时若 history 为空，补一条 `x-aw-system=task-completed` 审计条目（摘要来自 artifacts/title）；已有过程历史不追加。

**实机复核**：mock 频道任务 `c53bca6f-6885-4be8-8e1f-bcc0291a3e16` COMPLETED，`history` 长度 1，首条文本为 `任务完成：...`。

### 4. 预算过期 `complete_task` 被拒 + `deadline_at` 未回写（P2）

**复现**：BOPET 根任务 20min deadline 01:15:42 到期；01:23:06 `complete_task` 返回 `ROOT_BUDGET_EXHAUSTED`；01:24:13 仍完成，但 DB `deadline_at` 仍是 01:15:42。

**根因**：
1. 过期判定只在 `runRound` 开头执行；lead 监督回合长时间持有 `execLock` 时，本轮一直 await，期间没有 deadline 巡检（注释所称“锁外”只覆盖回合开始）。
2. `complete_task` 的 `assertActive` 把完成当成新的派发/写入，过期即拒绝。

**修复**：
- `runRound` 在等待 `execLock` 期间挂 15s 独立 deadline 巡检（不依赖 lead 锁），回合结束清除；巡检会按进度/审批续期并 `refreshDeadline` 落库。
- `complete_task`（工具与 manager 两路）调用 `assertActive({ allowBudgetExhausted: true })`：只校验租约有效性，不再因预算过期阻断收口；派发/设备写仍 fail-closed。
- 现有 root-budget/scheduler 30 个测试全绿。

### 5. `recipe_apply` 整批副作用（P2）

**复现**：上轮 v3 整批下发把 LCS08 线速 302→300、单卷长度 24900→24000 一并拉回配方值，审批卡只显示 `from:null`，看不到真实 diff。

**修复**：
- `recipe_apply`/`recipe_trial` 的 HITL detail 与 payload 改用**设备当前值** `from`，并标记 `changed`；apply 额外列出“设备当前值与配方不一致 N 项”。
- 审批人可直观看到整批会变更哪些漂移项，而不是只看到目标参数。

**实机复核**：发起 `recipe_trial` HS2 234（不批准），HITL 卡 detail 为 `PLC04·定型区 HS2 温度设定 233→234°C`（设备当前 233，不是配方存档值）；拒绝后 HS2 仍 233/233。

### 6. `kb_agent` 内部 kb-mcp 权限墙（P2）

**复现**：`kb_agent` 回复“本会话 kb-mcp 只读工具全部被权限墙拦截”，回退为直接读文件，向量检索未执行。

**根因**：RAG 知识库内部 Agent 的 `kb-mcp` 权限是**外部服务部署配置**；平台此前只回传失败，不自动降级。

**修复**：`kb_agent` 检测到权限墙后，自动调用平台直连 `/api/search/two-stage`（只读、不经内部 Agent 回合），返回 `doc_path/score/片段`；ingest 仍走 HITL 且不降级。

**实机复核**：0.26.11 上 `kb_agent` 返回：
```
✅ 知识库 Agent 内部 kb-mcp 工具被权限墙拦截，已自动降级为平台直连 two-stage 检索（kb=aw-docs，非 Agent 回合）：
status=ok mode=two-stage hits=5
1. doc_path=aw-docs/BOPET-验收记录-bopetpbide.md score=8.5201 chunk=0
```

## 门禁

- typecheck：通过；ESLint + RSI 红线：通过。
- 文档一致性：102 通过 / 0 失败；README lint：通过。
- 全量单测：2817 tests / 2812 pass / 1 fail / 4 skipped；唯一失败为 `memory-graph-bench` 的性能断言（并发负载下 114–723ms > 75ms），**单独复跑 1/1 通过**；非产品逻辑失败。
- 生产构建：0.26.11 `.output` 构建成功；`:4096` 重启后 `version=0.26.11`。
- 无会话 base lead 的 line 经验检索、取消任务不产经验、完成 history 补审计、KB 降级、recipe diff 卡面均已在 0.26.11 实机复核。

## 发布

- `main@b2f78f9a`（PR #377），annotated tag `v0.26.11`、GitHub Release：https://github.com/kingdol666/AgentWorkShop/releases/tag/v0.26.11
- Release 资产：
  - `agentworkshop-0.26.11.tgz` 47,492,944 B，SHA-256 `5273f0e56c17bb2906de45cec10d6fc1a8b3da4472c30865dfd9503774655e33`
  - `AgentWorkShop-Setup-0.26.11-win-x64.exe` 521,311,792 B，SHA-256 `14cbd1839674ca46d53df102fac31d4738d48abf7175c761d83f42a424e4052b`
  - `SHA256SUMS.txt`（两项校验）
- npm：`latest=0.26.11`，`dist.shasum=84b6939bde9332d85325ab5e41e75edbb2b80f8f`，tarball HTTP 200；用发布 tarball 在干净 prefix 安装后以 `:4097` 启动，`/api/health` 返回 `version=0.26.11`。
- Windows 安装器由干净 npm prefix 构建（`desktop/build.mjs --backend <prefix>/node_modules/agentworkshop`），未做代码签名。

## 说明

- 外部模型配额（USTC `422 ExceededBudget`、ark 无订阅、superapi reset）只影响“LLM 团队任务复跑”，与本轮 6 个内部问题无因果关系；修复不依赖外部模型。
- 本轮不改产线基线：HS2=233、膜厚 25.0、线速 302、长度 24900。
