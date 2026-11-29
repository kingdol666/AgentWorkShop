# 全功能实机验收（Channel / AgentRuntime / 任务编排 / 智能体通信 / 产线集成）— 2026-11-29

隔离实例，`AW_MODE=home`，构建产物 `.output`，mock harness（确定性替身；无外部 LLM 依赖）。
两套环境：泛作业 `home=D:/tmp/aw-acc-20261129/generic`（端口 3996）；
产线集成 `home=D:/tmp/aw-acc-20261129/integrated-home`（旧 B3 模拟线 home 的一致性快照，端口 3997，
模拟器进程 4032/4502/4841/40830 在线）。

## 1. 泛作业 Channel（12/12 场景全绿）

原始结果：`generic-acceptance.json`

| # | 场景 | 验证点 | 结果 |
|---|------|--------|------|
| 1 | Channel 创建/改名/成员 | lead+2 worker；改名即时生效；名册 3 人 | ✅ |
| 2 | 简单任务 | lead 直接交付（`lead-direct-answer`），不拆子任务 | ✅ COMPLETED |
| 3 | 复杂任务 | `[mock:complex]` → 拆 2 子任务（2 个 worker）→ 全部 COMPLETED → lead 验收总结 | ✅ COMPLETED |
| 4 | pipeline | 两阶段严格串行：`Stage 1: 采样` → `Stage 2: 分析` → 汇总收口 | ✅ COMPLETED |
| 5 | loop | `maxIterations=2` → 2 个根轮回（每轮回 1 个子任务），全部 COMPLETED | ✅ COMPLETED |
| 6 | 群聊 @Agent | `@调度主管` → 投递台账 + Agent 公开回执（`replyToId` 关联原消息） | ✅ |
| 7 | 会话 @worker | `@工艺工程师·session·2` → `toAgentId` 即该 clone；回执 `consumed` + sessionId 对齐 | ✅ |
| 8 | 忙碌中 @worker 补充 | worker2 busy 时投补充消息：任务不打断照常 COMPLETED；补充消息排队后处理并回执，状态 `consumed` | ✅ |
| 9 | Runtime 热重载 | PATCH `runtimePrompt` → `revision 0→1`、`effectiveAt=next_turn`、下一回合仍正常回执；随后 reset 回继承 | ✅ |
| 10 | 多会话隔离 | 会话 B 的 clone 与 A 不同；A 时间线 0 条 B 消息泄漏 | ✅ |
| 11 | 任务树健康 | 6 root / 6 child，全部 COMPLETED，无悬挂子任务 | ✅ |
| 12 | 会话时间线 | 人类/任务派发/任务结果/Agent 回执同屏，`已消费` 状态正确 | ✅ |

## 2. 产线集成 Channel（8/8 全绿）

原始结果：`integrated-acceptance.json`、`dcw-follow.log`

| # | 场景 | 验证点 | 结果 |
|---|------|--------|------|
| 1 | 产线资源 | 3 条线、9 个 DAQ 节点、5 个 DCW 节点、产品目录 | ✅ |
| 2 | 数采实时读取 | `daq/query` 最近 5 分钟 30s 桶；两个节点各 6 点，最新点 < 5 分钟 | ✅ 21.49 bar / 105.67 ℃ |
| 3 | 数控写（合法） | `dcw/:id/write` 186.5→188.0：`ack=readback-verified`，返回 `anchorId` | ✅ |
| 4 | 写间隔护栏 | 紧接第二次写 → HTTP 429 `WRITE_INTERVAL_NOT_ELAPSED`（还需 60s） | ✅ |
| 5 | 量程护栏 | 310 ℃ → HTTP 400 `NODE_RANGE_EXCEEDED`（层：节点安全量程） | ✅ |
| 6 | 读能力诚实 | 该 HTTP 节点为只写通道：`read.ok=false` + 明确原因（不伪造读数） | ✅ |
| 7 | 写控留痕 | journal anchor：`prev 186.5 → new 188`，`source=manual`，actor 落真实用户 | ✅ |
| 8 | 集成通道编排 | 建 `production_line_integrated` 通道（绑 `ln-4ed680cd`）→ 绑产品 `pd-4e675dd3` → 会话快照（hash+revision）→ 会话内任务 COMPLETED → 时间线落「任务结果」 | ✅ |

### 因果闭环补测（受治理逐步写）

`dcw-follow.log`：S1 模头温度 SP 每次 +2 ℃（单步限制），间隔 ≥60s 连续 4 步（188→196，4 次均
`readback-verified`），等待 2.5τ 后比较 P2 瓶坯温度 PV 的 30s 桶均值：

```
pvBeforeMean 105.687 → pvAfterMean 110.149  (Δ +4.462 ℃)
expectedΔ    0.6 × 8 = 4.8 ℃  →  causalFollow: true
```

另：一次性 +10 ℃ 跳变被 `STEP_LIMIT_EXCEEDED` 正确拒绝（单步 2 ℃），说明步限不是纸面配置。

## 3. 设计语义与边界（如实记录）

- 会话人工消息固定 `requireReply=true`：平台按设计**不 mid-turn steer**，而是进信箱、在当前回合
  结束后立即处理（保证回执可归因、不打断执行中的回合）。真正的 mid-turn steer 仅对
  `requireReply=false` 的即时消息 + 支持 steer 的引擎生效（平台单测
  `agent-runtime-interruption`/`multiexpert-p1-runtime` 覆盖；本轮 mock 无法证明）。
- 集成 Channel 的 channel 级任务（assignee=基础 lead）不自动归属某个 session；会话内作业应指派给
  该会话的 lead clone（任务行/assign 消息带 session 戳），本轮按此口径验收。
- 模拟线 HTTP DCW 节点为只写通道；写后物理跟随由 PV 观测证明，不依赖节点 read。

## 4. 复现

```
# 泛作业
AW_MODE=home AW_HOME=<fresh> PORT=3996 ... node .output/server/index.mjs
BASE=http://127.0.0.1:3996 node generic-acceptance.mjs

# 产线集成（模拟器在线 + 含线/节点的 home）
AW_MODE=home AW_HOME=<line-home> PORT=3997 AW_TEST_DRIVER_ALLOW_PRIVATE=1 ... node .output/server/index.mjs
BASE=http://127.0.0.1:3997 node integrated-acceptance.mjs
node dcw-follow.mjs
```

脚本与原始日志位于验收工作目录（含账号凭据的原始 JSON 不提交；本目录 JSON 已删除 token）。
