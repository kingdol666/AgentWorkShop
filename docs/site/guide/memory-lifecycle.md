# 记忆生命周期：存储 / 整理 / 注入

记忆不是聊天记录，而是**可治理的作业知识资产**：Agent 在一次任务里得到的东西，要在下一次任务开始前以极小的 token 代价回到它的上下文里。平台把这件事拆成三个互不越界的动作——**存储（Store）**、**整理（Curate）**、**注入（Inject）**——并让每一步都有明确的触发时机、预算、作用域与审计。

## 设计理念

- **三权分立**：存储只追加事实（回合、任务终态、主动沉淀）；整理只在既定来源上合成手册/图谱；注入只读摘要。任何一层都不能改写另一层的权威。
- **任务导向**：自动注入只带"线索级摘要"（默认整块 ≤500 token），完整正文由 Agent 在需要时用 `search_memory` 主动抓取。上下文留给当前任务，而不是历史。
- **证据优先**：跨频道经验必须带 `taskId` 锚点，进入 `candidate` 后经验证才能被自动注入；自动学习不自动晋升，也不自动改配方。
- **人工权威**：人工修订、锁定、验证过的行对 Agent 写入是受保护的；整理不会覆盖人工内容。
- **失败不影响作业**：存储、整理、注入的异常都只记日志，绝不改变任务状态机。

## 何时存储

### 回合落定时：工作记忆

worker/消息回合结束（且未被中断）时，运行实例写入一条 `runtime_working_memory`（`key=last_turn`，正文截断 1200 字符，TTL 24 小时）。它只服务当前任务的跨回合连续性，不参与长期排名；注入时最多取 4 条、每条 160 字符。说明：lead 的 supervise 调度回合不写工作记忆（该路径只做终态 harvest）。

### 任务终态：成果与教训

任务进入终态时按 `task:<id>` 幂等落一条过程记忆：优先 `deliverable`/`summary` 交付物，其次任务描述；`FAILED`/`CANCELED` 额外并入 `closeReason` 与最近一条失败回执（"失败任务沉淀的是教训"）。成功任务重要度 0.8，失败 0.55；有会话落 `session` 分区，无会话落 `channel` 分区。

回合被中断（取消/看门狗中止）或任务树被整体收口时，manager 的终态钩子会补一次 `harvestTerminalTaskMemory`，保证失败教训不会因为"没走到回合末尾"而丢失。

### Agent 主动沉淀：save_memory

Agent 在作业中判断"这条结论可复用"时调用 `save_memory`：

- `scope=private`：本人语义记忆，默认带当前会话作用域；`session_scope=false` 显式落频道级；
- `scope=shared`：Channel 公共记忆（`__team__` 域），写入前做近邻治理——标题高度重合且数值一致则并入既有条目，数值矛盾则新条目标 `[contested]`；
- `scope=line|global`：跨频道经验，必须同时满足工业模式、会话 `memoryPolicy=shared`、带 `taskId` 锚点，落 `status=candidate`。

内部键（`task:`/`brief:`/`dialog:`/`curated:` 等）由平台独占；Agent 传入同名 `dedup_key` 会被收进 `agent-save:` 命名空间，避免顶掉平台行。

### 共享域与经验行

点对点消息落 `episodic-peer`；人类↔Agent 对话回合落 `episodic-dialog`（会话域、30 天后转 `retired`、**不进自动注入**，只能显式检索）。所有写入在 `disabled/readonly` 策略下被拒绝；受保护行（人工/已验证/已发布）返回 `protected` 而不是覆盖。

## 何时整理

### 任务收口后 45 秒

任务成功收口后安排一次"即时汇整"：同频道 45 秒去抖（lead 与 worker 收口只算一次），并且只在**还没有手册**或**上一轮手册超过 10 分钟**时触发。这样下一个任务开始前就能拿到 L0.5 手册，而不是等半小时；高频任务下也不会每次都重写。

### 30 分钟巡检

Curator 每 30 分钟扫一轮（`AW_MEMORY_CURATOR_INTERVAL_MS`，最小 5 分钟；`AW_MEMORY_CURATOR_DISABLED=1` 关闭），每轮最多处理 2 个频道（`AW_MEMORY_CURATOR_SWEEP_LIMIT`），启动后 60 秒跑首轮，单飞不叠加，并把超过 30 分钟仍 `running` 的运行标记为 `stale_run`。知识图谱有独立的 30 分钟调度（`AW_MEMORY_GRAPH_*`），同样单飞、60 秒首轮、启动回收 stale run。

Curator 的来源是受控的：只吸收 `semantic`（团队域）、`episodic-task`、`episodic-peer`、`episodic-team-task`（无会话归属）与已部署的 `experience`；输出是一份 `kind='curated'` 的五段式手册（当前结论 / 流程与约定 / 已验证经验与有效条件 / 争议与未决 / 来源），有 LLM 端点时用 LLM 写作，失败回退确定性模板并记录 `fallback_reason`。

### 6 小时维护

维护定时器（默认 6 小时）覆盖：过期/容量驱逐（`retired` 不物理删除）、空闲反思（有 busy runtime 就整轮跳过）、干预经验补扫与独立回读验证、注入日志 90 天清理，以及操作证据补采与群聊层台账维护。人工恢复的经验 30 天内不再被自动退役。

## 何时注入

### 分层与预算

每次 `run`/`supervise` 回合开始前，`recall()` 按固定层序装配记忆，所有层共享一个总硬顶（默认 500 token）：

| 层 | 内容 | 预算 |
|---|---|---|
| L0 会话简报 | 每次会话的确定性摘要（`brief:agentId:sessionId`） | 计入总预算 |
| 提示与标题 | 使用提示 + 注入块标题 | 计入总预算，永不超卖 |
| L0.4 核心块 | Core Blocks ≤6 条、工作记忆 ≤4 条、`/memories` 索引 ≤8 条 | ≤260 token |
| L0.5 知识手册 | 汇整手册 ≤2 条（每条摘要 100 字符）+ 图谱摘要（1 条事实 + 社区） | ≤200 token（两者共用） |
| L2 共享区 | owner 级 `global` 行，人工/已验证/pin 优先 | ≤150 token，topN=3 |
| L1 相关性引子 | 混合检索 + MMR 多样性选择 | ≤300 token |

层序是刻意的：先给"身份与稳定事实"（简报/核心块），再给"整理过的知识"，再给"共享经验"，最后才是检索引子。L2 先选、再从 L1 候选中剔除，避免同一条记忆以两个身份重复注入。

### 混合检索与排序

L1 用 RRF 融合四条榜：FTS 单字榜、CJK 相邻二元短语榜、向量榜、知识图谱榜。

- RRF 常数 `k=60`；向量榜权重 **1.6**（语义命中是强信号，1.0 时会被"新鲜但无关"的过程行挤出窗口）；二元短语榜权重 1.4；图谱榜权重 0.8、最多 10 条、超过 75ms 直接跳过。
- team 向量分区取 `k=40`：向量表按 `agent_id` 分区，`__team__` 行来自所有频道，k 太小会被别的频道占满。
- 排序再叠加：任务关联 +0.3、当前会话 +0.15、同产线经验 +0.2、同产品经验 +0.1；最后用 MMR（λ=0.7）做多样性选择，防近重复挤占。

### 作用域与排除

- `auto`：私有 + 团队域 + 当前会话行（工业模式再加 line/product）；`isolated` 不读 line/product/global；`disabled` 不读不写；`readonly` 只读。
- 自动注入**排除**：`brief/chronicle/reflection/curated`（这些走确定性层，避免双份）、`episodic-dialog`、`episodic-team-task`、`retired`、未验证/未部署的 `experience`、已软删/已失效行。
- 人工对话要参与作业时，让 Agent 显式 `search_memory`，而不是把聊天记录塞进每回合上下文。

## 一次作业的完整时序

```text
任务创建 ──► recall() 装配 L0→L0.4→L0.5→L2→L1（≤500 tok）
              │
              ├─ 回合执行（工具调用，可随时 search_memory 取全文）
              │
              └─ 回合落定 ──► working memory（24h）
                              ├─ 任务终态 ──► task:<id> 成果/教训
                              ├─ 点对点 ──► peer:<msgId>
                              └─ 人类对话 ──► dialog:<msgId>（30 天，不自动注入）
                                      │
                                      ├─ 45s 去抖 ──► 知识手册（仅当无手册或 >10min）
                                      ├─ 30min 巡检 ──► Curator / 知识图谱
                                      └─ 6h 维护 ──► 过期/反思/归因/清理
                                                    │
下一次任务 ◄── recall() 读到新的 L0.5 手册与图谱摘要 ◄──┘
```

## 配置

| 环境变量 | 默认 | 作用 |
|---|---|---|
| `AW_MEMORY_PRIMER_TOKENS` | 300 | L1 引子预算 |
| `AW_MEMORY_INJECT_TOTAL` | 500 | 单次注入总硬顶 |
| `AW_MEMORY_SHARED_TOP_N` / `AW_MEMORY_SHARED_TOKENS` | 3 / 150 | L2 共享区条数与预算 |
| `AW_MEMORY_CURATOR_INTERVAL_MS` | 1800000 | Curator 巡检间隔（最小 5 分钟） |
| `AW_MEMORY_CURATOR_INITIAL_DELAY_MS` | 60000 | 首轮延迟 |
| `AW_MEMORY_CURATOR_DISABLED` | 未设置 | `1` 关闭定时汇整 |
| `AW_MEMORY_GRAPH_INTERVAL_MS` | 1800000 | 图谱整理间隔（最小 60 秒） |
| `AW_MEMORY_GRAPH_RETRIEVAL` | 开 | `0` 关闭图检索 |
| `AW_MEMORY_MAINTENANCE_MS` | 21600000 | 维护定时器周期 |
| `AW_MEMORY_EXPIRE_DAYS` / `AW_MEMORY_EXPIRE_SESSION_DAYS` | 180 / 14 | 情景/会话记忆保留天数 |

## 可观测与归因

- **注入留痕**：每次注入写 `memory_injection_log`（只记 refs，不复制正文），记忆中心的「注入追踪」可还原到具体记忆/文档。
- **效果归因**：任务终态按 `task_id` 归因一次；只有 `experience` 行进入效果统计。channel 档经验 `uses≥8` 且失败率 ≥60% 自动 `withdrawn` 并写审计；line/product 档只标记待人工处置；人工恢复后 30 天内不再自动退役。
- **健康与修复**：`GET /api/workshop/memory/health` 汇总图谱/向量/注入状态，`POST /api/workshop/memory/repair`（admin）可做定向修复。

## 边界

- 自动注入是**线索级**的，不承诺把完整历史放进提示；完整内容永远走 `search_memory`。
- Curator 的 LLM 写作是可选增强；未配置端点时手册质量受模板与来源限制。
- 图谱是派生索引，可重建；记忆/经验/claim 才是事实源。
- 本页描述的是当前源码行为；配置项以 `config.yml` 与 `server/services/workshop/settings.ts` 为准。
