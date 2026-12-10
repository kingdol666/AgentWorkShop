/**
 * 建表 SQL(SCHEMA_SQL:全部表/索引/触发器)
 * (由 server/services/workshop/db/database.ts 按职责拆出;内容逐行原文搬运)
 */

/**
 * 建表 SQL(与 schema.sql 保持同步;内联字符串而非运行时读文件,
 * 避免 Nitro 打包后相对路径失效——schema.sql 保留为源码文档)。
 */
export const SCHEMA_SQL = `CREATE TABLE IF NOT EXISTS channels (
  id             TEXT PRIMARY KEY,
  name           TEXT NOT NULL,
  description    TEXT NOT NULL DEFAULT '',
  scenario_prompt TEXT NOT NULL DEFAULT '',  -- v6:channel 级作业场景 prompt(全员注入)
  llm_json       TEXT NOT NULL DEFAULT '',  -- v11:channel 级默认 LLM({provider,model,effort};空=用引擎默认)
  lead_agent_id  TEXT,
  workspace      TEXT NOT NULL DEFAULT '',
  enabled        INTEGER NOT NULL DEFAULT 1,
  created_at     TEXT NOT NULL,
  updated_at     TEXT NOT NULL,
  channel_mode   TEXT NOT NULL DEFAULT 'generic' CHECK (channel_mode IN ('generic', 'production_line_integrated'))
);
CREATE TABLE IF NOT EXISTS agents (
  id          TEXT PRIMARY KEY,
  name        TEXT NOT NULL,
  harness     TEXT NOT NULL,
  config_json TEXT NOT NULL DEFAULT '{}',
  enabled     INTEGER NOT NULL DEFAULT 1,
  visibility  TEXT NOT NULL DEFAULT 'private',  -- 'private' | 'public'(owner_user_id NULL = 内置公共,不可变更)
  created_at  TEXT NOT NULL,
  updated_at  TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS channel_agents (
  id          TEXT PRIMARY KEY,                -- 实例身份 id(每次放入 channel 独立生成)
  channel_id  TEXT NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
  template_id TEXT REFERENCES agents(id) ON DELETE SET NULL,  -- 来源模板(可空)
  name        TEXT NOT NULL,                   -- 从模板复制
  harness     TEXT NOT NULL,                   -- 从模板复制
  config_json TEXT NOT NULL DEFAULT '{}',      -- 从模板复制
  role        TEXT NOT NULL DEFAULT 'worker',  -- 'lead' | 'worker'(按 channel 独立)
  agent_kind  TEXT NOT NULL DEFAULT 'channel_agent', -- 'channel_agent' | 'project_leader'
  created_by_kind TEXT NOT NULL DEFAULT 'system', -- 'system' | 'user' | 'leader'
  created_by_id   TEXT,                         -- leader 来源只记录频道实例 id，不关联模板
  created_via     TEXT NOT NULL DEFAULT 'protected',
  created_reason  TEXT NOT NULL DEFAULT '',
  token       TEXT NOT NULL,                   -- MCP 身份凭证(实例级 UUIDv4)
  enabled     INTEGER NOT NULL DEFAULT 1,
  created_at  TEXT NOT NULL,
  updated_at  TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_channel_agents_token ON channel_agents(token);
CREATE INDEX IF NOT EXISTS idx_channel_agents_channel ON channel_agents(channel_id);
CREATE TABLE IF NOT EXISTS messages (
  id            TEXT PRIMARY KEY,
  channel_id    TEXT NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
  task_id       TEXT,
  session_id    TEXT,
  actor_user_id TEXT,
  from_agent_id TEXT,
  to_agent_id   TEXT,
  role          TEXT NOT NULL,                -- 'ROLE_USER' | 'ROLE_AGENT'
  parts_json    TEXT NOT NULL,
  metadata_json TEXT NOT NULL DEFAULT '{}',   -- x-aw-target-agent / x-aw-task-kind
  client_message_id TEXT,                      -- session client idempotency key; NULL for legacy/non-session sends
  state         TEXT NOT NULL DEFAULT 'pending',  -- pending|consuming|consumed|dead(P3-4:重投达上限)
  attempts      INTEGER NOT NULL DEFAULT 0,       -- P3-4:steer 失败重投计数(requeue +1)
  claim_token   TEXT,                             -- unique per consuming claim
  created_at    TEXT NOT NULL,
  consumed_at   TEXT
);
CREATE INDEX IF NOT EXISTS idx_messages_queue ON messages(channel_id, to_agent_id, state, created_at);
-- idx_messages_client_idempotency 不在此处内联：存量库升级时本脚本先于
-- migrateSessionContextColumns 执行，列尚未补齐会让 CREATE UNIQUE INDEX 直接崩溃。
-- 统一由 ensureSessionIndexes（补列后、幂等）创建 —— 新库/旧库同路径。
CREATE TABLE IF NOT EXISTS subscriptions (
  channel_id      TEXT NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
  agent_id        TEXT NOT NULL REFERENCES channel_agents(id) ON DELETE CASCADE,
  target_agent_id TEXT NOT NULL,
  created_at      TEXT NOT NULL,
  PRIMARY KEY (channel_id, agent_id, target_agent_id)
);
CREATE TABLE IF NOT EXISTS tasks (
  id             TEXT PRIMARY KEY,
  channel_id     TEXT NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
  parent_id      TEXT,
  root_queue_seq INTEGER,              -- root FIFO sequence; NULL for children
  assignee_id    TEXT NOT NULL,               -- 实例身份 id(不再 FK 到 agents)
  creator_id     TEXT,
  title          TEXT NOT NULL,
  description    TEXT,
  state          TEXT NOT NULL,               -- SUBMITTED|ASSIGNED|WORKING|WAITING|COMPLETED|FAILED|CANCELED
  progress       INTEGER NOT NULL DEFAULT 0,  -- 0-100
  retry_count    INTEGER NOT NULL DEFAULT 0,  -- 重派次数(SchedulerLoop reassign 时 +1,>=3 停止重派)
  artifacts_json TEXT NOT NULL DEFAULT '[]',
  history_json   TEXT NOT NULL DEFAULT '[]',
  source_chat_message_id  TEXT,
  source_chat_delivery_id TEXT,
  close_reason   TEXT,
  deadline_at    TEXT,
  -- Project 层溯源(2026-11-03):项目派发的 root 与所有子任务都继承这些列
  source         TEXT NOT NULL DEFAULT 'channel', -- channel|project|chat|schedule
  project_id     TEXT,
  project_work_item_id TEXT,
  project_attempt_no   INTEGER,
  session_id      TEXT,
  trace_id       TEXT NOT NULL DEFAULT '',
  -- 显式替代关系:FAILED/CANCELED 分支被 replacement 覆盖后仍保留失败事实,但不再阻塞父任务收口
  superseded_by_task_id TEXT,
  -- 执行交接栅栏(§2.1/§5.1):每次新分配/重分配 generation+1 并换新 lease;
  -- worker 的 message/artifact/progress/complete/failed 事件携带 generation+lease,
  -- 与当前值不符的迟到事件被丢弃,避免旧 worker 覆盖重分配后的新执行结果。
  assignment_generation      INTEGER NOT NULL DEFAULT 0,
  execution_lease_id         TEXT,
  execution_lease_agent_id   TEXT,
  execution_lease_started_at TEXT,
  execution_lease_revoked_at TEXT,
  created_at     TEXT NOT NULL,
  updated_at     TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_tasks_channel ON tasks(channel_id, state);
CREATE INDEX IF NOT EXISTS idx_tasks_assignee ON tasks(assignee_id, state);
-- 调度快照/队列视图热查询:listByChannelAssignee(channel+assignee ORDER BY created_at)
CREATE INDEX IF NOT EXISTS idx_tasks_channel_assignee ON tasks(channel_id, assignee_id, state, created_at);
-- 子任务聚合(dispatch 判重/complete 闸门/onChildCompleted 统计;childrenOf 热查询)
CREATE INDEX IF NOT EXISTS idx_tasks_parent ON tasks(parent_id);
CREATE TABLE IF NOT EXISTS teams (
  id          TEXT PRIMARY KEY,
  name        TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  visibility  TEXT NOT NULL DEFAULT 'private',  -- 'private' | 'public'(owner_user_id NULL = 内置公共,不可变更)
  created_at  TEXT NOT NULL,
  updated_at  TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS team_members (
  team_id     TEXT NOT NULL REFERENCES teams(id) ON DELETE CASCADE,
  template_id TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
  role        TEXT NOT NULL DEFAULT 'worker',  -- 'lead' | 'worker'(部署到 channel 时采用的实例角色)
  created_at  TEXT NOT NULL,
  PRIMARY KEY (team_id, template_id)
);
CREATE INDEX IF NOT EXISTS idx_team_members_team ON team_members(team_id);

-- v6:Agent 持久记忆(agent_memories)+ FTS5 全文索引。
-- per-agent 记忆域(agent_id 过滤隔离);团队共享行 agent_id='__team__'(常量 TEAM_AGENT_ID)。
-- dedup_key 唯一约束去重(含 channel_id:team 哨兵行跨 channel 各自独立):任务 'task:<id>' / 协作 'peer:<msgId>' / 策展 'manual:<uuid>' / 团队任意 / 经验 'exp:*'。
-- kind:episodic-task/episodic-peer(harvest)/semantic(REST 人工策展,衰减豁免)/experience(RSI 证据链条目)。
-- vec0 向量表不在此建:需 sqlite-vec 扩展且维度运行时才知(P1 Task 7 延迟建)。
-- v34(RSI 2026-11-09):outcome/evidence_json/scope_kind/scope_key/status/expires_at —— 经验条目的
-- 证据链与作用域(见 migrations-experience.ts;既有库经 ALTER TABLE 补列,默认值与这里逐字一致)。

CREATE TABLE IF NOT EXISTS agent_memories (
  id               TEXT PRIMARY KEY,
  channel_id       TEXT NOT NULL,
  agent_id         TEXT NOT NULL,
  kind             TEXT NOT NULL,
  title            TEXT NOT NULL,               -- 原文,供展示
  title_fts        TEXT NOT NULL DEFAULT '',    -- CJK 切分副本,FTS 索引用(V8)
  content          TEXT NOT NULL,               -- 已 CJK 切分的存储文本
  importance       REAL NOT NULL DEFAULT 0.5,
  task_id          TEXT,
  session_id       TEXT NOT NULL DEFAULT '',
  dedup_key        TEXT NOT NULL,
  access_count     INTEGER NOT NULL DEFAULT 0,
  last_accessed_at TEXT,
  created_at       TEXT NOT NULL,
  outcome          TEXT NOT NULL DEFAULT 'neutral',   -- positive|negative|neutral|unknown
  evidence_json    TEXT NOT NULL DEFAULT '',          -- ExperienceEvidence(非法 JSON 写入被 repo 拒绝)
  scope_kind       TEXT NOT NULL DEFAULT 'session',   -- session|channel|line|product|global
  scope_key        TEXT NOT NULL DEFAULT '',          -- lineId/productId(其余档为空串)
  status           TEXT NOT NULL DEFAULT 'active',    -- active|candidate|validated|contested|retired
  expires_at       TEXT,
  UNIQUE(agent_id, dedup_key, channel_id)
);
CREATE INDEX IF NOT EXISTS idx_memories_agent ON agent_memories(agent_id, created_at DESC);

CREATE VIRTUAL TABLE IF NOT EXISTS agent_memories_fts USING fts5(
  title, content, agent_id UNINDEXED, memory_rowid UNINDEXED
);
CREATE TRIGGER IF NOT EXISTS trg_agent_memories_ai AFTER INSERT ON agent_memories BEGIN
  INSERT INTO agent_memories_fts(title, content, agent_id, memory_rowid)
  VALUES (new.title_fts, new.content, new.agent_id, new.rowid);
END;
CREATE TRIGGER IF NOT EXISTS trg_agent_memories_ad AFTER DELETE ON agent_memories BEGIN
  DELETE FROM agent_memories_fts WHERE memory_rowid = old.rowid;
END;
CREATE TRIGGER IF NOT EXISTS trg_agent_memories_au AFTER UPDATE ON agent_memories BEGIN
  DELETE FROM agent_memories_fts WHERE memory_rowid = old.rowid;
  INSERT INTO agent_memories_fts(title, content, agent_id, memory_rowid)
  VALUES (new.title_fts, new.content, new.agent_id, new.rowid);
END;

-- v7:用户级隔离(users + workspaces + 资源 owner 列)。
-- owner_user_id 为 NULL 的资源 = 遗留数据(对所有已认证用户只读可见,变更需 owner 匹配)。
CREATE TABLE IF NOT EXISTS users (
  id          TEXT PRIMARY KEY,
  name        TEXT NOT NULL UNIQUE,
  token       TEXT NOT NULL UNIQUE,
  created_at  TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS workspaces (
  id           TEXT PRIMARY KEY,
  owner_user_id TEXT NOT NULL,  -- 归属用户(全局用户系统 id;原 FK 已随全局用户集成移除)
  name         TEXT NOT NULL,
  created_at   TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_workspaces_owner ON workspaces(owner_user_id);
-- v8:AEP 事件持久化(hub publish 同步落库;时间线历史由 server 驱动,与 client 无关)
CREATE TABLE IF NOT EXISTS channel_events (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  channel_id   TEXT NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
  seq          INTEGER NOT NULL,
  type         TEXT NOT NULL,
  at           TEXT NOT NULL,
  agent_id     TEXT,
  task_id      TEXT,
  payload_json TEXT NOT NULL,
  UNIQUE(channel_id, seq)
);
CREATE INDEX IF NOT EXISTS idx_channel_events_channel ON channel_events(channel_id, seq DESC);

CREATE TABLE IF NOT EXISTS workspace_channels (
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  channel_id   TEXT NOT NULL,
  created_at   TEXT NOT NULL,
  PRIMARY KEY (workspace_id, channel_id)
);
-- v10:Channel 模板(场景 + 工作目录 + 团队编组的可复用组合;实例化 = 一键建 channel 并装配成员)。
-- lead_json:内联 lead 定义 {name,harness,config}(空串 = 无 lead);
-- members_json:[{templateId,role}](引用 Agent 模板)或 [{inline:{name,harness,config},role}](内联成员)。
-- owner_user_id NULL = 内置公共模板(visibility 恒 public,任何人不可修改删除)。
CREATE TABLE IF NOT EXISTS channel_templates (
  id              TEXT PRIMARY KEY,
  name            TEXT NOT NULL,
  description     TEXT NOT NULL DEFAULT '',
  scenario_prompt TEXT NOT NULL DEFAULT '',
  workspace       TEXT NOT NULL DEFAULT '',
  lead_json       TEXT NOT NULL DEFAULT '',
  members_json    TEXT NOT NULL DEFAULT '[]',
  visibility      TEXT NOT NULL DEFAULT 'private',
  owner_user_id   TEXT,
  created_at      TEXT NOT NULL,
  updated_at      TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_channel_templates_owner ON channel_templates(owner_user_id);

-- P2 多会话（plan 2026-11-06-channel-multi-session-runtime-plan.md S1）：
-- Channel 内的一阶会话实体。每个 session = 从频道基础成员克隆出的独立 agent 实例组
-- （member_map_json: baseMemberId → cloneInstanceId），拥有独立 AgentRuntime/mailbox/
-- omp 进程与记忆域（session-scoped），同 member 的会话间并行、会话内串行。
CREATE TABLE IF NOT EXISTS channel_sessions (
  id              TEXT PRIMARY KEY,
  channel_id      TEXT NOT NULL,
  title           TEXT NOT NULL DEFAULT '',
  status          TEXT NOT NULL DEFAULT 'active',
  memory_policy   TEXT NOT NULL DEFAULT 'session',
  member_map_json TEXT NOT NULL DEFAULT '{}',
  created_by      TEXT,
  created_at      TEXT NOT NULL,
  closed_at       TEXT,
  -- 项目任务实例（2026-11-07 project 多会话）：任务专属 Channel 的会话行
  project_id           TEXT,
  project_work_item_id TEXT,
  created_by_kind      TEXT NOT NULL DEFAULT 'user',   -- user|project
  instance_kind        TEXT NOT NULL DEFAULT 'manual', -- manual|task|project|auto
  summary              TEXT NOT NULL DEFAULT '',
  brief_json           TEXT NOT NULL DEFAULT '{}',
  last_active_at       TEXT,
  generation           INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_channel_sessions_channel
  ON channel_sessions(channel_id, status);
-- 自动化入口的会话复用锚（2026-12-10）：schedule / 跨频道等无人类 session 的入口
-- 每个 scope 复用一个 active 会话，避免"每次调用新建会话"打满频道上限（R21 429）。
CREATE TABLE IF NOT EXISTS automation_sessions (
  scope_key  TEXT PRIMARY KEY,
  channel_id TEXT NOT NULL,
  session_id TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
-- v11:工具审批历史(S4:HITL 裁决留痕——进程内 pending 之外的持久化,重启可查)
CREATE TABLE IF NOT EXISTS approval_history (
  id           TEXT PRIMARY KEY,
  agent_id     TEXT NOT NULL,
  node_id      TEXT NOT NULL,
  kind         TEXT NOT NULL,               -- 'dcw' | 'daq'
  detail       TEXT NOT NULL DEFAULT '',
  status       TEXT NOT NULL,               -- pending|approved|denied|expired
  comment      TEXT NOT NULL DEFAULT '',
  decided_by   TEXT NOT NULL DEFAULT '',    -- 裁决人(用户 id;空 = 超时/系统收敛)
  decided_name TEXT NOT NULL DEFAULT '',    -- 裁决人名(呈现用)
  created_at   TEXT NOT NULL,
  decided_at   TEXT,
  -- 产线 Co-Pilot P2:结构化审批载荷(整包方案审批单的方案集+预检结果;空串=无载荷)
  payload_json TEXT,
  -- 多方案裁决序号(批准时选定的包下标;NULL=非结构化审批单/未携带)
  choice       INTEGER
);
CREATE INDEX IF NOT EXISTS idx_approval_history_created ON approval_history(created_at DESC);
-- v12:DAQ 报警事件 + ack 闭环(S5:报警持久化/确认/升级)
CREATE TABLE IF NOT EXISTS alarm_events (
  id            TEXT PRIMARY KEY,
  node_id       TEXT NOT NULL,
  node_name     TEXT NOT NULL DEFAULT '',
  metric        TEXT NOT NULL DEFAULT '',   -- 触发量名(如 temp)
  value         REAL,
  rule          TEXT NOT NULL DEFAULT '',   -- 'lt-min' | 'gt-max'
  threshold     REAL,
  acked_by      TEXT NOT NULL DEFAULT '',
  acked_at      TEXT,
  escalation    INTEGER NOT NULL DEFAULT 0, -- 未确认升级通知次数
  notified_json TEXT NOT NULL DEFAULT '[]', -- 外送记录 [{url,ok,at,attempt}]
  created_at    TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_alarm_events_created ON alarm_events(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_alarm_events_open ON alarm_events(created_at DESC) WHERE acked_at IS NULL;
-- v13:结构化审计日志(R1:谁/何时/对什么/做了什么)
CREATE TABLE IF NOT EXISTS audit_log (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  actor       TEXT NOT NULL DEFAULT '',
  actor_name  TEXT NOT NULL DEFAULT '',
  actor_kind  TEXT NOT NULL DEFAULT 'user', -- 'user' | 'agent' | 'system'
  action      TEXT NOT NULL,
  target_kind TEXT NOT NULL DEFAULT '',
  target_id   TEXT NOT NULL DEFAULT '',
  detail_json TEXT NOT NULL DEFAULT '{}',
  at          TEXT NOT NULL,
  -- 运维日志(OpsLog)维度列:按产线/产品/Recipe 隔离查询 + 分类 + 人读摘要
  line_id     TEXT NOT NULL DEFAULT '',
  product_id  TEXT NOT NULL DEFAULT '',
  recipe_id   TEXT NOT NULL DEFAULT '',
  kind        TEXT NOT NULL DEFAULT '',     -- write|manual|alarm|line|recipe|rollback|daq|system
  summary     TEXT NOT NULL DEFAULT '',
  level       TEXT NOT NULL DEFAULT 'info', -- 严重级:info|warn|error(写控 ACK 鉴定;2026-10-08)
  scope       TEXT NOT NULL DEFAULT 'system', -- 显式域标识:line(产线域,必须有 line_id)|system(全局审计)
  project_id  TEXT NOT NULL DEFAULT '',
  trace_id    TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS idx_audit_log_at ON audit_log(at DESC);
-- v14:高危管理操作双人复核(R3:maker-checker;config 开关默认关)
CREATE TABLE IF NOT EXISTS approval_requests (
  id            TEXT PRIMARY KEY,
  action        TEXT NOT NULL,              -- 'recipe.apply' | 'controller.toggle' | 'node.delete'
  target_id     TEXT NOT NULL,
  payload_json  TEXT NOT NULL DEFAULT '{}',
  summary       TEXT NOT NULL DEFAULT '',
  requested_by  TEXT NOT NULL,
  requested_name TEXT NOT NULL DEFAULT '',
  requested_at  TEXT NOT NULL,
  status        TEXT NOT NULL DEFAULT 'pending', -- pending|approved|denied
  decided_by    TEXT NOT NULL DEFAULT '',
  decided_name  TEXT NOT NULL DEFAULT '',
  decided_at    TEXT,
  comment       TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS idx_approval_requests_status ON approval_requests(status, requested_at DESC);
-- v15:AML 自动建模平台(数据集快照 / 训练作业 / 实验谱系 / 模型注册表)
-- 级联:删数据集连带作业与实验行(模型挂实验下随之消失);GC 删除前代码层先查引用,
-- CASCADE 仅作 FK 兜底(杜绝 ws.ts FK 毒化式永久错误)。
CREATE TABLE IF NOT EXISTS aml_datasets (
  id            TEXT PRIMARY KEY,
  line_id       TEXT NOT NULL,
  product_id    TEXT NOT NULL,
  recipe_id     TEXT NOT NULL,
  run_ids_json  TEXT NOT NULL DEFAULT '[]',
  spec_json     TEXT NOT NULL,
  sha256        TEXT NOT NULL,
  row_count     INTEGER NOT NULL DEFAULT 0,
  from_ms       INTEGER,
  to_ms         INTEGER,
  path          TEXT NOT NULL,
  created_by    TEXT NOT NULL DEFAULT '',
  created_by_kind TEXT NOT NULL DEFAULT 'user',
  note          TEXT NOT NULL DEFAULT '',
  created_at    TEXT NOT NULL,
  -- ProcessModelSpec 构建谱系(空 = 旧 AML 数据集,无工艺规格来源;绑定模型资格门据此溯源)
  spec_ref      TEXT NOT NULL DEFAULT '',
  spec_version  INTEGER,
  -- 数据谱系核验(D18):0=未核验(旧/无 confirmed segment;禁优化资格);1=每 run 均有已确认 segment 且版本匹配
  lineage_verified INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_aml_datasets_recipe ON aml_datasets(recipe_id, created_at DESC);
CREATE TABLE IF NOT EXISTS aml_jobs (
  id            TEXT PRIMARY KEY,
  dataset_id    TEXT NOT NULL REFERENCES aml_datasets(id) ON DELETE CASCADE,
  purpose       TEXT NOT NULL DEFAULT 'mpc_surrogate',
  status        TEXT NOT NULL DEFAULT 'queued', -- queued|provisioning|training|evaluating|done|failed|cancelled|timeout|interrupted
  stage         TEXT NOT NULL DEFAULT '',
  progress      INTEGER NOT NULL DEFAULT 0,
  budget_json   TEXT NOT NULL DEFAULT '{}',
  metrics_json  TEXT,
  gates_json    TEXT,
  artifacts_path TEXT,
  error         TEXT,
  retry_count   INTEGER NOT NULL DEFAULT 0,
  agent_id      TEXT NOT NULL DEFAULT '',
  channel_id    TEXT NOT NULL DEFAULT '',
  task_id       TEXT NOT NULL DEFAULT '',
  created_at    TEXT NOT NULL,
  started_at    TEXT,
  ended_at      TEXT
);
CREATE INDEX IF NOT EXISTS idx_aml_jobs_status ON aml_jobs(status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_aml_jobs_dataset ON aml_jobs(dataset_id, created_at DESC);
CREATE TABLE IF NOT EXISTS aml_experiments (
  id            TEXT PRIMARY KEY,
  job_id        TEXT NOT NULL REFERENCES aml_jobs(id) ON DELETE CASCADE,
  dataset_id    TEXT NOT NULL REFERENCES aml_datasets(id) ON DELETE CASCADE,
  parent_experiment_id TEXT,
  change_note   TEXT NOT NULL DEFAULT '',
  config_json   TEXT NOT NULL DEFAULT '{}',
  metrics_json  TEXT NOT NULL DEFAULT '{}',
  gates_json    TEXT NOT NULL DEFAULT '{}',
  status        TEXT NOT NULL DEFAULT 'running', -- running|gates_passed|gates_failed|failed
  seed          INTEGER,
  created_at    TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_aml_experiments_dataset ON aml_experiments(dataset_id, created_at DESC);
CREATE TABLE IF NOT EXISTS aml_models (
  id            TEXT PRIMARY KEY,
  experiment_id TEXT NOT NULL REFERENCES aml_experiments(id) ON DELETE CASCADE,
  dataset_id    TEXT NOT NULL REFERENCES aml_datasets(id) ON DELETE CASCADE,
  product_id    TEXT NOT NULL,
  recipe_id     TEXT NOT NULL,
  purpose       TEXT NOT NULL DEFAULT 'mpc_surrogate',
  stage         TEXT NOT NULL DEFAULT 'candidate', -- candidate|shadow|production|retired
  io_spec_json  TEXT NOT NULL DEFAULT '{}',
  metrics_json  TEXT NOT NULL DEFAULT '{}',
  path          TEXT NOT NULL DEFAULT '',
  artifacts_pruned INTEGER NOT NULL DEFAULT 0,
  created_by    TEXT NOT NULL DEFAULT '',
  promoted_by   TEXT,
  promoted_at   TEXT,
  note          TEXT NOT NULL DEFAULT '',
  -- 人读身份面:label = 场景/产线·配方·优化目标 可读标识;description = 建模意图描述;
  -- line_id/objective_id = 结构化区分(产线/优化目标),配方区分复用 recipe_id。
  label         TEXT NOT NULL DEFAULT '',
  description   TEXT NOT NULL DEFAULT '',
  line_id       TEXT NOT NULL DEFAULT '',
  objective_id  TEXT NOT NULL DEFAULT '',
  created_at    TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_aml_models_lookup ON aml_models(product_id, recipe_id, purpose, stage);
-- v16:定时任务(scheduled_tasks)—— 绑定 Channel 的周期任务编排。
-- mode='interval' 按 interval_ms 固定间隔触发;mode='daily' 按 daily_time(HH:MM,本地时区)每日定点触发。
-- state 为 runtime 视图状态:idle 待命 / waiting Channel 忙等手中任务收口 / running 触发在途 /
-- disabled 已停用 / failed 连续失败熔断。next_run_at 持久化:重启后按此判定补跑(catch-up 一次)。
CREATE TABLE IF NOT EXISTS scheduled_tasks (
  id              TEXT PRIMARY KEY,
  channel_id      TEXT NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
  name            TEXT NOT NULL,                  -- 计划名(列表呈现)
  title           TEXT NOT NULL,                  -- 到点提交给 Channel 的任务标题
  description     TEXT NOT NULL DEFAULT '',       -- 到点提交的任务描述
  mode            TEXT NOT NULL DEFAULT 'interval',  -- 'interval' | 'daily'
  interval_ms     INTEGER NOT NULL DEFAULT 0,     -- interval 模式:触发间隔(毫秒;下限 60s)
  daily_time      TEXT NOT NULL DEFAULT '',       -- daily 模式:每日触发时刻 'HH:MM'(本地时区)
  enabled         INTEGER NOT NULL DEFAULT 1,
  state           TEXT NOT NULL DEFAULT 'idle',   -- idle|waiting|running|disabled|failed
  last_run_at     TEXT,
  next_run_at     TEXT,
  last_task_id    TEXT,
  run_count       INTEGER NOT NULL DEFAULT 0,     -- 累计触发次数(成功+失败)
  fail_count      INTEGER NOT NULL DEFAULT 0,     -- 累计失败次数
  consecutive_failures INTEGER NOT NULL DEFAULT 0,  -- 当前连续失败计数(成功即清零)
  max_consecutive_failures INTEGER NOT NULL DEFAULT 0,  -- 熔断阈值(0 = 不自动停用)
  owner_user_id   TEXT,                           -- 创建者(全局用户系统 id)
  created_at      TEXT NOT NULL,
  updated_at      TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_scheduled_tasks_channel ON scheduled_tasks(channel_id);
CREATE INDEX IF NOT EXISTS idx_scheduled_tasks_enabled ON scheduled_tasks(enabled, next_run_at);
-- v16:定时任务运行历史(每次触发的留痕;保留策略由 repo 层按 schedule 裁剪至最近 50 条)
CREATE TABLE IF NOT EXISTS scheduled_task_runs (
  id            TEXT PRIMARY KEY,
  schedule_id   TEXT NOT NULL REFERENCES scheduled_tasks(id) ON DELETE CASCADE,
  trigger_kind  TEXT NOT NULL DEFAULT 'timer',    -- 'timer' | 'manual'
  task_id       TEXT,                             -- 提交成功的 channel 任务 id(提交失败为 NULL)
  state         TEXT NOT NULL DEFAULT 'RUNNING',  -- RUNNING|COMPLETED|FAILED
  error         TEXT NOT NULL DEFAULT '',
  started_at    TEXT NOT NULL,
  ended_at      TEXT
);
CREATE INDEX IF NOT EXISTS idx_scheduled_task_runs_schedule ON scheduled_task_runs(schedule_id, started_at DESC);
-- v17:人类群聊 / 成员权限 / 用户级通知 / 可靠投递 / HITL 持久化。
-- 约定:user_id 一律为「全局用户系统」的 id(server/repositories/user.repository),
-- 不是本库遗留 users 表。跨库不加外键(见主计划迁移注记),仅建索引。

-- v17.1 channel_members:登录用户作为 Channel 群成员(owner 亦有一条 active 记录)。
-- status: active | left | removed | pending(owner_approve 待批准)
-- generation: 同一用户反复加入/退出时递增;旧审批资格不因重新加入而恢复(§13.7)
CREATE TABLE IF NOT EXISTS channel_members (
  channel_id  TEXT NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
  user_id     TEXT NOT NULL,
  role        TEXT NOT NULL DEFAULT 'member',   -- owner | member
  status      TEXT NOT NULL DEFAULT 'active',   -- active | left | removed | pending
  generation  INTEGER NOT NULL DEFAULT 1,
  joined_at   TEXT NOT NULL,
  left_at     TEXT,
  PRIMARY KEY (channel_id, user_id)
);
CREATE INDEX IF NOT EXISTS idx_channel_members_user ON channel_members(user_id, status);
CREATE INDEX IF NOT EXISTS idx_channel_members_channel ON channel_members(channel_id, status);

-- v17.2 chat_messages:群聊事实表(与 Agent mailbox 双轨,共享关联 ID)。
-- client_message_id 幂等键(同一 channel 内唯一);requester_user_id 为提问者稳定用户 id。
CREATE TABLE IF NOT EXISTS chat_messages (
  id                    TEXT PRIMARY KEY,
  channel_id            TEXT NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
  session_id            TEXT,
  sender_type           TEXT NOT NULL,          -- user | agent | system
  sender_id             TEXT NOT NULL,
  sender_name           TEXT NOT NULL DEFAULT '',
  text                  TEXT NOT NULL,
  mentions_json         TEXT NOT NULL DEFAULT '[]',
  reply_to_id           TEXT,
  requester_user_id     TEXT,
  source_chat_message_id TEXT,
  client_message_id     TEXT NOT NULL,
  created_at            TEXT NOT NULL,
  UNIQUE(channel_id, client_message_id)
);
CREATE INDEX IF NOT EXISTS idx_chat_messages_channel ON chat_messages(channel_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_chat_messages_source ON chat_messages(source_chat_message_id);

-- v17.3 chat_deliveries:群聊 → Agent mailbox 投递台账(同消息同 Agent 唯一)。
CREATE TABLE IF NOT EXISTS chat_deliveries (
  id                  TEXT PRIMARY KEY,
  chat_message_id     TEXT NOT NULL REFERENCES chat_messages(id) ON DELETE CASCADE,
  channel_id          TEXT NOT NULL,
  session_id          TEXT,
  target_agent_id     TEXT NOT NULL,
  mailbox_message_id  TEXT,
  status              TEXT NOT NULL DEFAULT 'pending', -- pending|delivered|consumed|failed|cancelled
  error               TEXT NOT NULL DEFAULT '',
  -- 崩溃恢复(整改计划 2026-10-30 阶段2):pending 且 mailbox 未落库的投递由补偿器重投;
  -- attempts 退避,超限转 failed 死信;mailbox 已落库的 pending(第二窗口)按确定性消息 id 去重,不重复投递
  attempts            INTEGER NOT NULL DEFAULT 0,
  next_retry_at       TEXT,
  claimed_at          TEXT,
  created_at          TEXT NOT NULL,
  updated_at          TEXT NOT NULL,
  UNIQUE(chat_message_id, target_agent_id)
);
-- idx_chat_deliveries_retry(status, next_retry_at) 不在契约 SQL 里创建:
-- 0.7 时代存量库的 chat_deliveries 缺 next_retry_at 列,建契约 schema 时建索引会以
-- "no such column" 中断启动;改为在 migrateAddColumn 补列之后由
-- ensureChatDeliveryRetryIndex 幂等创建(migrations.ts)。
CREATE INDEX IF NOT EXISTS idx_chat_deliveries_message ON chat_deliveries(chat_message_id);
CREATE INDEX IF NOT EXISTS idx_chat_deliveries_agent ON chat_deliveries(target_agent_id, status);
-- Agent 回复关联链热路径:agentReplyToChat 按 mailboxMessageId 反查群聊来源
CREATE INDEX IF NOT EXISTS idx_chat_deliveries_mailbox ON chat_deliveries(mailbox_message_id);
-- 成员撤权:按 (channel, agent) 批量取消 pending 投递
CREATE INDEX IF NOT EXISTS idx_chat_deliveries_channel_agent ON chat_deliveries(channel_id, target_agent_id, status);

-- v17.4 user_notifications:按 recipientUserId 定向的用户通知事实源(游标补发)。
-- event_id 幂等键:同 (recipient, event) 只落一行。
CREATE TABLE IF NOT EXISTS user_notifications (
  id                 TEXT PRIMARY KEY,
  recipient_user_id  TEXT NOT NULL,
  channel_id         TEXT REFERENCES channels(id) ON DELETE CASCADE,
  chat_message_id    TEXT,
  hitl_kind          TEXT,
  hitl_id            TEXT,
  event_id           TEXT NOT NULL,
  type               TEXT NOT NULL,             -- mention | agent_reply | hitl_request | hitl_resolved | member
  title              TEXT NOT NULL DEFAULT '',
  body               TEXT NOT NULL DEFAULT '',
  payload_json       TEXT NOT NULL DEFAULT '{}',
  created_at         TEXT NOT NULL,
  read_at            TEXT,
  UNIQUE(recipient_user_id, event_id)
);
CREATE INDEX IF NOT EXISTS idx_user_notifications_recipient ON user_notifications(recipient_user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_user_notifications_unread ON user_notifications(recipient_user_id, read_at);
-- 发布路径按 eventId 反查刚写入的通知;撤权时按 (channel, recipient) 清理
CREATE INDEX IF NOT EXISTS idx_user_notifications_event ON user_notifications(event_id);
CREATE INDEX IF NOT EXISTS idx_user_notifications_channel ON user_notifications(channel_id, recipient_user_id);

-- v17.5 outbox_events:事务内待发布事件(消息落库与投递同事务;广播失败不回滚消息)。
CREATE TABLE IF NOT EXISTS outbox_events (
  id              TEXT PRIMARY KEY,
  aggregate_type  TEXT NOT NULL,
  aggregate_id    TEXT NOT NULL,
  event_type      TEXT NOT NULL,
  payload_json    TEXT NOT NULL DEFAULT '{}',
  status          TEXT NOT NULL DEFAULT 'pending', -- pending | published | failed
  attempts        INTEGER NOT NULL DEFAULT 0,
  last_error      TEXT NOT NULL DEFAULT '',
  created_at      TEXT NOT NULL,
  published_at    TEXT
);
CREATE INDEX IF NOT EXISTS idx_outbox_status ON outbox_events(status, created_at);

-- v17.6 hitl_requests:HITL 持久化事实源(registry 降级为缓存门面)。
-- status: pending|resolving|answered|approved|rejected|cancelled|expired|failed|delivery_unknown|reconciling
-- policy_snapshot_json:创建时策略快照(资格判定 = 创建时资格 ∩ 当前资格,§13.4)
CREATE TABLE IF NOT EXISTS hitl_requests (
  id                     TEXT PRIMARY KEY,
  kind                   TEXT NOT NULL,          -- providerKind:omp-dialog|dcw-approval|codex-approval|...
  request_type           TEXT NOT NULL DEFAULT 'approval', -- question | approval
  native_request_id      TEXT NOT NULL DEFAULT '',
  channel_id             TEXT NOT NULL,
  agent_id               TEXT NOT NULL,
  agent_name             TEXT NOT NULL DEFAULT '',
  session_id             TEXT NOT NULL DEFAULT '',
  harness                TEXT NOT NULL DEFAULT '',
  mode                   TEXT NOT NULL DEFAULT 'approval',
  title                  TEXT NOT NULL DEFAULT '',
  detail                 TEXT NOT NULL DEFAULT '',
  options_json           TEXT NOT NULL DEFAULT '[]',
  questions_json         TEXT NOT NULL DEFAULT '[]',
  schema_json            TEXT NOT NULL DEFAULT '{}',
  status                 TEXT NOT NULL DEFAULT 'pending',
  policy                 TEXT NOT NULL DEFAULT 'owner_only', -- owner_only | any_member
  policy_snapshot_json   TEXT NOT NULL DEFAULT '{}',
  policy_version         INTEGER NOT NULL DEFAULT 0,
  decision_id            TEXT,
  responder_user_id      TEXT,
  decision_json          TEXT NOT NULL DEFAULT '{}',
  native_confirmed       INTEGER NOT NULL DEFAULT 0,
  error                  TEXT NOT NULL DEFAULT '',
  created_at             TEXT NOT NULL,
  updated_at             TEXT NOT NULL,
  resolved_at            TEXT,
  expires_at             TEXT
);
CREATE INDEX IF NOT EXISTS idx_hitl_requests_status ON hitl_requests(status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_hitl_requests_channel ON hitl_requests(channel_id, status);
CREATE INDEX IF NOT EXISTS idx_hitl_requests_agent ON hitl_requests(agent_id, status);

-- v18: AML Hybrid Twin 核心元数据（additive；legacy AML 表保持不变）
CREATE TABLE IF NOT EXISTS aml_channel_profiles (
  channel_id TEXT PRIMARY KEY REFERENCES channels(id) ON DELETE CASCADE,
  profile TEXT NOT NULL DEFAULT 'legacy', -- legacy | hybrid_twin | aml_training | aml_optimization
  capability_json TEXT NOT NULL DEFAULT '{}',
  scene_id TEXT,
  scene_version TEXT,
  scene_contract_json TEXT NOT NULL DEFAULT '{}',
  objective_json TEXT NOT NULL DEFAULT '{}',
  control_policy TEXT NOT NULL DEFAULT 'recommendation_only',
  provider_id TEXT,
  provider_version TEXT,
  provider_hash TEXT,
  scene_pack_id TEXT,
  provider_generation INTEGER,
  bound_model_id TEXT,
  bound_at TEXT,
  optimization_mode TEXT, -- aml_optimization 子模式:exploration(真实写入探索,无 MPC) | aml(绑定模型,trial/bayes)
  execution_mode TEXT, -- 频道执行模式:observe(只读观察)| manual(频道层强制 HITL)| auto(中性缺省,由线/绑定层判定);NULL 按 auto(零行为变化)
  created_by TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_aml_channel_profiles_scene ON aml_channel_profiles(scene_id, scene_version);

-- v24: AML 解耦 · 工艺优化探索记录(优化 Channel 真实激励写入↔DAQ 响应配对;训练数据回流的事实源)
CREATE TABLE IF NOT EXISTS optimization_explorations (
  id TEXT PRIMARY KEY,
  channel_id TEXT NOT NULL,
  agent_id TEXT NOT NULL,
  goal_json TEXT NOT NULL DEFAULT '{}',
  control_node_id TEXT NOT NULL,
  control_before REAL,
  control_after REAL,
  control_step REAL,
  target_node_id TEXT NOT NULL,
  target_before REAL,
  target_after REAL,
  direction TEXT,
  hypothesis TEXT,
  write_status TEXT NOT NULL DEFAULT 'ok', -- ok | rejected | failed
  write_message TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_opt_explorations_channel ON optimization_explorations(channel_id, created_at DESC);

-- v24: AML 解耦 · 建模任务(AML 界面/训练 Channel 创建;worker 自动检测新批次做修正训练)
CREATE TABLE IF NOT EXISTS aml_training_plans (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  line_id TEXT NOT NULL,
  product_id TEXT NOT NULL,
  recipe_id TEXT NOT NULL,
  scene_id TEXT,
  scene_version TEXT,
  objective_id TEXT,
  purpose TEXT NOT NULL DEFAULT 'mpc_surrogate',
  strategy TEXT NOT NULL DEFAULT 'auto', -- auto(新批次自动修正训练) | manual
  dataset_spec_json TEXT NOT NULL,       -- AmlDatasetSpec(节点角色:control=DCW 输入,target=DAQ 输出)
  training_spec_json TEXT,               -- 固化 PhysicsSpec(修正训练复用;创建时由训练流程固化)
  model_name_prefix TEXT NOT NULL DEFAULT 'AML 自动训练模型',
  params_json TEXT NOT NULL DEFAULT '{}',
  seed INTEGER,
  min_interval_sec INTEGER NOT NULL DEFAULT 3600,
  last_run_count INTEGER NOT NULL DEFAULT 0,
  last_job_id TEXT,
  last_dataset_id TEXT,
  last_model_id TEXT,
  last_status TEXT NOT NULL DEFAULT 'idle', -- idle | training | done | failed
  last_error TEXT,
  last_trained_at TEXT,
  enabled INTEGER NOT NULL DEFAULT 1,
  created_by TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_aml_training_plans_line ON aml_training_plans(line_id, recipe_id);

CREATE TABLE IF NOT EXISTS twin_scenes (
  scene_id TEXT NOT NULL,
  scene_version TEXT NOT NULL,
  schema_version INTEGER NOT NULL DEFAULT 1,
  contract_json TEXT NOT NULL,
  contract_hash TEXT NOT NULL,
  line_id TEXT NOT NULL,
  product_id TEXT NOT NULL DEFAULT '',
  recipe_id TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'draft',
  created_by TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY(scene_id, scene_version)
);
CREATE INDEX IF NOT EXISTS idx_twin_scenes_line ON twin_scenes(line_id, updated_at DESC);

CREATE TABLE IF NOT EXISTS twin_snapshots (
  id TEXT PRIMARY KEY,
  scene_id TEXT NOT NULL,
  scene_version TEXT NOT NULL,
  line_id TEXT NOT NULL,
  product_id TEXT NOT NULL DEFAULT '',
  recipe_id TEXT NOT NULL DEFAULT '',
  phase TEXT NOT NULL DEFAULT '',
  snapshot_hash TEXT NOT NULL UNIQUE,
  watermark_ms INTEGER NOT NULL DEFAULT 0,
  freshness_json TEXT NOT NULL DEFAULT '{}',
  payload_json TEXT NOT NULL,
  created_by TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  FOREIGN KEY(scene_id, scene_version) REFERENCES twin_scenes(scene_id, scene_version)
);
CREATE INDEX IF NOT EXISTS idx_twin_snapshots_scene ON twin_snapshots(scene_id, line_id, created_at DESC);

CREATE TABLE IF NOT EXISTS twin_models (
  id TEXT PRIMARY KEY,
  scene_id TEXT NOT NULL,
  scene_version TEXT NOT NULL,
  model_kind TEXT NOT NULL DEFAULT 'hybrid_twin',
  physics_model_id TEXT,
  residual_model_id TEXT,
  dataset_id TEXT,
  status TEXT NOT NULL DEFAULT 'candidate',
  capability_json TEXT NOT NULL DEFAULT '{}',
  eligibility_json TEXT NOT NULL DEFAULT '{}',
  metrics_json TEXT NOT NULL DEFAULT '{}',
  provenance_json TEXT NOT NULL DEFAULT '{}',
  artifact_path TEXT NOT NULL DEFAULT '',
  model_hash TEXT NOT NULL DEFAULT '',
  created_by TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  promoted_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_twin_models_lookup ON twin_models(scene_id, scene_version, status, created_at DESC);

CREATE TABLE IF NOT EXISTS twin_trials (
  id TEXT PRIMARY KEY,
  snapshot_id TEXT NOT NULL REFERENCES twin_snapshots(id),
  twin_model_id TEXT,
  objective_id TEXT NOT NULL,
  candidate_executed INTEGER NOT NULL DEFAULT 0 CHECK(candidate_executed=0),
  status TEXT NOT NULL DEFAULT 'completed',
  result_json TEXT NOT NULL,
  result_hash TEXT NOT NULL,
  created_by TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_twin_trials_snapshot ON twin_trials(snapshot_id, created_at DESC);

CREATE TABLE IF NOT EXISTS twin_recommendations (
  id TEXT PRIMARY KEY,
  trial_id TEXT NOT NULL REFERENCES twin_trials(id),
  certificate_hash TEXT NOT NULL UNIQUE,
  status TEXT NOT NULL DEFAULT 'issued',
  certificate_json TEXT NOT NULL,
  expires_at TEXT,
  created_by TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS twin_update_runs (
  id TEXT PRIMARY KEY,
  request_id TEXT NOT NULL UNIQUE,
  dedup_key TEXT NOT NULL,
  scene_id TEXT NOT NULL,
  line_id TEXT NOT NULL,
  recipe_id TEXT NOT NULL DEFAULT '',
  state TEXT NOT NULL DEFAULT 'queued',
  cooldown_until TEXT,
  payload_json TEXT NOT NULL DEFAULT '{}',
  error TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  started_at TEXT,
  ended_at TEXT
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_twin_update_active_dedup ON twin_update_runs(dedup_key) WHERE state IN ('queued','running','cooldown');

-- v25: MES REST · CSV 数据集(Agent mes_fetch 异步取数的落盘事实源;铁律:MES 原文不进 prompt,工具面只回 stats+采样)
CREATE TABLE IF NOT EXISTS mes_datasets (
  id TEXT PRIMARY KEY,
  line_id TEXT,
  node_id TEXT,
  node_name TEXT,
  from_ts TEXT,
  to_ts TEXT,
  rows INTEGER DEFAULT 0,
  sha256 TEXT,
  file_path TEXT,
  status TEXT DEFAULT 'ready',   -- running(取数中) | ready | failed
  error TEXT,
  created_by TEXT,
  created_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_mes_datasets_line ON mes_datasets(line_id, created_at DESC);

-- v25: MES REST · 取数作业(进程内异步执行的账本,绝不进调度循环;重启后遗留 running 由查询侧按 failed 呈现)
CREATE TABLE IF NOT EXISTS mes_fetch_jobs (
  id TEXT PRIMARY KEY,
  dataset_id TEXT,
  agent_id TEXT,
  status TEXT DEFAULT 'running',  -- running | done | failed
  rows INTEGER DEFAULT 0,
  error TEXT,
  created_at TEXT,
  updated_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_mes_fetch_jobs_dataset ON mes_fetch_jobs(dataset_id);
CREATE INDEX IF NOT EXISTS idx_mes_fetch_jobs_agent ON mes_fetch_jobs(agent_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_hitl_requests_agent ON hitl_requests(agent_id, status);

-- v26: 数据分析系统 · 分析报告台账(Agent Channel 经 analysis_save 留痕;Agent 面无改删)
-- 归因与产线上下文在保存时快照固化(line_name/产品/批次),产线改名或删除后历史仍可读。
-- v27: 人工修订面 —— 人类用户(产线 operate/admin)可经 REST 编辑,updated_* 固化修订归因。
CREATE TABLE IF NOT EXISTS analysis_reports (
  id TEXT PRIMARY KEY,
  line_id TEXT NOT NULL DEFAULT '',
  line_name TEXT NOT NULL DEFAULT '',
  title TEXT NOT NULL,
  category TEXT NOT NULL DEFAULT 'general',
  summary TEXT NOT NULL DEFAULT '',
  conclusions_json TEXT NOT NULL DEFAULT '[]',
  report TEXT NOT NULL DEFAULT '',
  metrics_json TEXT NOT NULL DEFAULT '{}',
  recipe_id TEXT NOT NULL DEFAULT '',
  recipe_version TEXT NOT NULL DEFAULT '',
  window_from TEXT,
  window_to TEXT,
  data_sources TEXT NOT NULL DEFAULT '',
  context_json TEXT NOT NULL DEFAULT '{}',
  channel_id TEXT NOT NULL DEFAULT '',
  channel_name TEXT NOT NULL DEFAULT '',
  actor TEXT NOT NULL DEFAULT '',
  actor_name TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT,
  updated_by TEXT NOT NULL DEFAULT '',
  updated_by_name TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS idx_analysis_reports_line ON analysis_reports(line_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_analysis_reports_recipe ON analysis_reports(recipe_id);

-- v28: 工具目录 + Channel 级工具治理(2026-10-20)
-- tool_registry 是内置/插件工具定义的元数据快照;执行代码仍在 host-tools.json / 插件进程里。
CREATE TABLE IF NOT EXISTS tool_registry (
  name             TEXT PRIMARY KEY,
  source           TEXT NOT NULL,                 -- 'builtin' | 'plugin'
  plugin_name      TEXT NOT NULL DEFAULT '',
  plugin_scope     TEXT NOT NULL DEFAULT '',      -- 'builtin' | 'project' | 'user'
  label            TEXT NOT NULL DEFAULT '',
  description      TEXT NOT NULL DEFAULT '',
  parameters_json  TEXT NOT NULL DEFAULT '{}',
  roles_json       TEXT NOT NULL DEFAULT '["lead","worker"]',
  group_name       TEXT NOT NULL DEFAULT '',
  metadata_json    TEXT NOT NULL DEFAULT '{}',
  definition_hash  TEXT NOT NULL DEFAULT '',
  available        INTEGER NOT NULL DEFAULT 1,
  first_seen_at    TEXT NOT NULL,
  last_seen_at     TEXT NOT NULL,
  updated_at       TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_tool_registry_source ON tool_registry(source, available);
CREATE INDEX IF NOT EXISTS idx_tool_registry_plugin ON tool_registry(plugin_name);

CREATE TABLE IF NOT EXISTS channel_tool_policies (
  channel_id   TEXT PRIMARY KEY,
  mode         TEXT NOT NULL DEFAULT 'all',       -- 'all' | 'selected'
  updated_by   TEXT NOT NULL DEFAULT '',
  updated_at   TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS channel_tool_settings (
  channel_id   TEXT NOT NULL,
  tool_name    TEXT NOT NULL,
  enabled      INTEGER NOT NULL DEFAULT 1,
  updated_by   TEXT NOT NULL DEFAULT '',
  updated_at   TEXT NOT NULL,
  PRIMARY KEY (channel_id, tool_name)
);
CREATE INDEX IF NOT EXISTS idx_channel_tool_settings_channel ON channel_tool_settings(channel_id, enabled);

-- v29: Optimizer Manager + Process Model Service(2026-10-22 计划 G1)
-- 设计要点:新表全部进主库(不复制 EDA 的独立连接模式),由 backup/retention 统一覆盖。
-- published 的 spec/profile 由服务层拒绝 UPDATE;版本变更 = 新行,不原地改。
CREATE TABLE IF NOT EXISTS process_model_specs (
  id              TEXT NOT NULL,
  version         INTEGER NOT NULL DEFAULT 1,
  line_id         TEXT NOT NULL,
  product_id      TEXT NOT NULL,
  recipe_id       TEXT NOT NULL,
  recipe_version  INTEGER NOT NULL DEFAULT 0,
  content_hash    TEXT NOT NULL,
  spec_json       TEXT NOT NULL,
  status          TEXT NOT NULL DEFAULT 'draft',   -- draft|published|retired
  owner_user_id   TEXT NOT NULL DEFAULT '',
  created_at      TEXT NOT NULL,
  updated_at      TEXT NOT NULL,
  PRIMARY KEY (id, version)
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_process_model_specs_content
  ON process_model_specs(line_id, product_id, recipe_id, recipe_version, content_hash);
CREATE INDEX IF NOT EXISTS idx_process_model_specs_line ON process_model_specs(line_id, created_at DESC);

-- 配方版本/工况谱系:半开区间 [from_ts, to_ts);运行中切换拆段,训练窗口不得跨版本。
CREATE TABLE IF NOT EXISTS process_context_segments (
  id                   TEXT PRIMARY KEY,
  line_id              TEXT NOT NULL,
  run_id               TEXT NOT NULL DEFAULT '',
  from_ts              INTEGER NOT NULL,
  to_ts                INTEGER,
  recipe_id            TEXT NOT NULL,
  recipe_version       INTEGER NOT NULL DEFAULT 0,
  recipe_content_hash  TEXT NOT NULL,
  condition_id         TEXT NOT NULL DEFAULT '',
  source               TEXT NOT NULL DEFAULT 'line_run',  -- line_run|recipe_edit|manual
  confirmed            INTEGER NOT NULL DEFAULT 0,
  created_at           TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_process_context_segments_run_from ON process_context_segments(run_id, from_ts);
CREATE INDEX IF NOT EXISTS idx_process_context_segments_line ON process_context_segments(line_id, from_ts);

CREATE TABLE IF NOT EXISTS process_model_eligibility (
  id                     TEXT PRIMARY KEY,
  spec_id                TEXT NOT NULL,
  spec_version           INTEGER NOT NULL DEFAULT 1,
  scope                  TEXT NOT NULL DEFAULT 'simulation',  -- simulation|real
  condition_id           TEXT NOT NULL DEFAULT '',
  prediction_eligible    INTEGER NOT NULL DEFAULT 0,
  optimization_eligible  INTEGER NOT NULL DEFAULT 0,
  report_json            TEXT NOT NULL DEFAULT '{}',
  evidence_version       TEXT NOT NULL DEFAULT '',
  created_at             TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_process_model_eligibility_spec ON process_model_eligibility(spec_id, created_at DESC);

CREATE TABLE IF NOT EXISTS process_model_experiments (
  id          TEXT PRIMARY KEY,
  line_id     TEXT NOT NULL,
  plan_json   TEXT NOT NULL,
  status      TEXT NOT NULL DEFAULT 'planned',  -- planned|running|done|cancelled|failed
  budget_json TEXT NOT NULL DEFAULT '{}',
  created_by  TEXT NOT NULL DEFAULT '',
  created_at  TEXT NOT NULL,
  updated_at  TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_process_model_experiments_line ON process_model_experiments(line_id, created_at DESC);

CREATE TABLE IF NOT EXISTS optimizer_profiles (
  id                    TEXT NOT NULL,
  version               INTEGER NOT NULL DEFAULT 1,
  name                  TEXT NOT NULL DEFAULT '',
  description           TEXT NOT NULL DEFAULT '',
  model_ref             TEXT NOT NULL,
  model_artifact_hash   TEXT NOT NULL DEFAULT '',
  model_artifact_kind   TEXT NOT NULL DEFAULT '',
  model_interface       TEXT NOT NULL DEFAULT '',
  problem_template_ref  TEXT NOT NULL,
  problem_config_json   TEXT NOT NULL DEFAULT '{}',
  process_spec_ref      TEXT NOT NULL DEFAULT '',
  solver_ref            TEXT NOT NULL,
  solver_version        TEXT NOT NULL DEFAULT '',
  condition_ids_json    TEXT NOT NULL DEFAULT '[]',
  status                TEXT NOT NULL DEFAULT 'draft',  -- draft|validated|published|retired
  owner_user_id         TEXT NOT NULL DEFAULT '',
  problem_ir_hash       TEXT NOT NULL DEFAULT '',
  content_hash          TEXT NOT NULL DEFAULT '',
  created_at            TEXT NOT NULL,
  updated_at            TEXT NOT NULL,
  PRIMARY KEY (id, version)
);
CREATE INDEX IF NOT EXISTS idx_optimizer_profiles_model ON optimizer_profiles(model_ref, status);

-- 作用域 = (workspace, channel, channel_agent, profile);channel_agent_id 是 channel_agents.id
-- (实例身份),绝不用 agents.id 模板 id。多绑定 = 同一实例绑多个 Profile。
CREATE TABLE IF NOT EXISTS optimizer_bindings (
  id                TEXT PRIMARY KEY,
  workspace_id      TEXT NOT NULL,
  channel_id        TEXT NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
  channel_agent_id  TEXT NOT NULL REFERENCES channel_agents(id) ON DELETE CASCADE,
  profile_id        TEXT NOT NULL,
  profile_version   INTEGER NOT NULL,
  capabilities_json TEXT NOT NULL DEFAULT '[]',
  mode              TEXT NOT NULL DEFAULT 'recommendation',  -- shadow|recommendation
  valid_from        TEXT NOT NULL,
  valid_to          TEXT,
  revision          INTEGER NOT NULL DEFAULT 1,
  created_by        TEXT NOT NULL DEFAULT '',
  created_at        TEXT NOT NULL,
  updated_at        TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_optimizer_bindings_agent_profile
  ON optimizer_bindings(channel_agent_id, profile_id, profile_version);
CREATE INDEX IF NOT EXISTS idx_optimizer_bindings_channel ON optimizer_bindings(channel_id, channel_agent_id);

CREATE TABLE IF NOT EXISTS optimizer_runs (
  id                      TEXT PRIMARY KEY,
  binding_id              TEXT NOT NULL,
  binding_revision        INTEGER NOT NULL DEFAULT 1,
  profile_id              TEXT NOT NULL,
  profile_version         INTEGER NOT NULL,
  problem_ir_hash         TEXT NOT NULL,
  context_snapshot_json   TEXT NOT NULL DEFAULT '{}',
  problem_ir_json         TEXT NOT NULL DEFAULT '{}',
  status                  TEXT NOT NULL DEFAULT 'running',
  diagnostics_json        TEXT NOT NULL DEFAULT '{}',
  independent_cost        REAL,
  started_at              TEXT NOT NULL,
  finished_at             TEXT
);
CREATE INDEX IF NOT EXISTS idx_optimizer_runs_binding ON optimizer_runs(binding_id, started_at DESC);
CREATE INDEX IF NOT EXISTS idx_optimizer_runs_status ON optimizer_runs(status, started_at DESC);

CREATE TABLE IF NOT EXISTS optimizer_candidates (
  id                 TEXT PRIMARY KEY,
  run_id             TEXT NOT NULL REFERENCES optimizer_runs(id) ON DELETE CASCADE,
  seq                INTEGER NOT NULL,
  controls_json      TEXT NOT NULL DEFAULT '[]',
  predicted_json     TEXT NOT NULL DEFAULT '[]',
  cost               REAL,
  constraints_json   TEXT NOT NULL DEFAULT '[]',
  verified           INTEGER NOT NULL DEFAULT 0,
  verify_report_json TEXT NOT NULL DEFAULT '{}'
);
CREATE INDEX IF NOT EXISTS idx_optimizer_candidates_run ON optimizer_candidates(run_id, seq);

CREATE TABLE IF NOT EXISTS optimizer_recommendations (
  id                 TEXT PRIMARY KEY,
  run_id             TEXT NOT NULL REFERENCES optimizer_runs(id) ON DELETE CASCADE,
  candidate_id       TEXT NOT NULL REFERENCES optimizer_candidates(id) ON DELETE CASCADE,
  problem_ir_hash    TEXT NOT NULL,
  model_artifact_hash TEXT NOT NULL DEFAULT '',
  evidence_source    TEXT NOT NULL DEFAULT 'unassessed',
  uq_evidence_json   TEXT,
  status             TEXT NOT NULL DEFAULT 'unverified',  -- verified|unverified|expired
  status_label       TEXT NOT NULL DEFAULT '',
  legacy             TEXT NOT NULL DEFAULT '',
  valid_until        TEXT NOT NULL,
  created_at         TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_optimizer_recommendations_candidate ON optimizer_recommendations(candidate_id);
CREATE INDEX IF NOT EXISTS idx_optimizer_recommendations_run ON optimizer_recommendations(run_id);

CREATE TABLE IF NOT EXISTS optimizer_outcomes (
  id                TEXT PRIMARY KEY,
  recommendation_id TEXT NOT NULL REFERENCES optimizer_recommendations(id) ON DELETE CASCADE,
  applied_at        TEXT,
  observed_json     TEXT NOT NULL DEFAULT '{}',
  delta_json        TEXT NOT NULL DEFAULT '{}',
  verdict           TEXT NOT NULL DEFAULT 'pending',  -- pending|improved|regressed|inconclusive
  created_at        TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_optimizer_outcomes_recommendation ON optimizer_outcomes(recommendation_id);

-- 双驱动候选互校(SW4/D6/D25):同一工件双实现逐 CV 无量纲一致性;不可变追加行
CREATE TABLE IF NOT EXISTS optimizer_candidate_crosschecks (
  id                            TEXT PRIMARY KEY,
  recommendation_id             TEXT NOT NULL REFERENCES optimizer_recommendations(id) ON DELETE CASCADE,
  run_id                        TEXT NOT NULL,
  model_id                      TEXT NOT NULL DEFAULT '',
  model_artifact_hash           TEXT NOT NULL DEFAULT '',
  context_hash                  TEXT NOT NULL DEFAULT '',
  input_distance_snapshot_json  TEXT NOT NULL DEFAULT '{}',
  predicted_json                TEXT NOT NULL DEFAULT '[]',
  replayed_json                 TEXT NOT NULL DEFAULT '[]',
  dev_per_cv_json               TEXT NOT NULL DEFAULT '[]',
  tol                           REAL NOT NULL DEFAULT 0.000001,
  max_dev_dimensionless         REAL,
  qhat_per_cv_json              TEXT NOT NULL DEFAULT '[]',
  verdict                       TEXT NOT NULL DEFAULT 'fail',  -- pass|fail|not_applicable
  condition_changed             INTEGER NOT NULL DEFAULT 0,
  stale                         INTEGER NOT NULL DEFAULT 0,
  reason                        TEXT NOT NULL DEFAULT '',
  row_hash                      TEXT NOT NULL DEFAULT '',
  created_at                    TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_optimizer_crosschecks_rec ON optimizer_candidate_crosschecks(recommendation_id, created_at DESC, id DESC);

-- ===== ontology (ONT) =====
-- 工业本体与语义中枢(docs/plans/2026-10-24-ontology-service-plan.md)。
-- 铁律:本体不是第二控制权威(编译产物只收紧);不复制系统对象(绑定锚 daq/dcw/recipe id);
-- 知识≠执行授权(approved_for_control 必须经审批)。daq/dcw 节点不在本库(JSON 落盘),
-- 绑定目标一律无 FK,存在性/归属/单位由 semantic-binding 服务实时校验。
CREATE TABLE IF NOT EXISTS ontology_versions (
  id              TEXT NOT NULL,                   -- ontology 身份(如 'ont-pva-line01')
  version         INTEGER NOT NULL,
  name            TEXT NOT NULL DEFAULT '',
  line_id         TEXT NOT NULL DEFAULT '',        -- 授权锚;空=全局本体(仅 admin 可发布)
  parent_version  INTEGER,
  content_hash    TEXT NOT NULL DEFAULT '',
  compiled_json   TEXT NOT NULL DEFAULT '{}',
  changelog_json  TEXT NOT NULL DEFAULT '{}',
  status          TEXT NOT NULL DEFAULT 'draft',   -- draft|published|retired(published 服务层拒改)
  owner_user_id   TEXT NOT NULL DEFAULT '',
  published_by    TEXT NOT NULL DEFAULT '',
  created_at      TEXT NOT NULL,
  updated_at      TEXT NOT NULL,
  PRIMARY KEY (id, version)
);
CREATE INDEX IF NOT EXISTS idx_ontology_versions_line ON ontology_versions(line_id, created_at DESC);

CREATE TABLE IF NOT EXISTS ontology_entities (
  version_id      TEXT NOT NULL,
  version         INTEGER NOT NULL,
  entity_key      TEXT NOT NULL,                   -- 版本内稳定键(如 'pv.melt_pressure')
  kind            TEXT NOT NULL,
  name            TEXT NOT NULL,
  description     TEXT NOT NULL DEFAULT '',
  unit            TEXT NOT NULL DEFAULT '',
  dimension       TEXT NOT NULL DEFAULT '',        -- 量纲注记(shared/dimensions 判定)
  role            TEXT NOT NULL DEFAULT '',        -- control|target|disturbance|feature|state|guard|observation
  attributes_json TEXT NOT NULL DEFAULT '{}',
  created_at      TEXT NOT NULL,
  PRIMARY KEY (version_id, version, entity_key)
);
CREATE INDEX IF NOT EXISTS idx_ontology_entities_kind ON ontology_entities(version_id, version, kind);

CREATE TABLE IF NOT EXISTS ontology_relations (
  id              TEXT NOT NULL,
  version_id      TEXT NOT NULL,
  version         INTEGER NOT NULL,
  src_key         TEXT NOT NULL,
  dst_key         TEXT NOT NULL,
  predicate       TEXT NOT NULL,                   -- influences|measures|actuates|hasPart|precedes|observedBy|constrainedBy|basedOn
  properties_json TEXT NOT NULL DEFAULT '{}',      -- {sign,gainPerUnit,lagMs,evidenceTier,controlApplicability}
  status          TEXT NOT NULL DEFAULT 'proposed',
  created_at      TEXT NOT NULL,
  PRIMARY KEY (version_id, version, id),
  UNIQUE(version_id, version, src_key, dst_key, predicate)
);
CREATE INDEX IF NOT EXISTS idx_ontology_relations_dst ON ontology_relations(version_id, version, dst_key);

CREATE TABLE IF NOT EXISTS ontology_rules (
  id               TEXT NOT NULL,
  version_id       TEXT NOT NULL,
  version          INTEGER NOT NULL,
  rule_key         TEXT NOT NULL,
  kind             TEXT NOT NULL,                  -- bound|rate|linear_coupling|nonlinear|state_condition|interlock|informal
  dsl_json         TEXT NOT NULL DEFAULT '{}',
  constraint_level TEXT NOT NULL DEFAULT 'soft',   -- hard|soft(证据不足只能是 soft)
  severity         TEXT NOT NULL DEFAULT 'error',
  status           TEXT NOT NULL DEFAULT 'proposed',
  description      TEXT NOT NULL DEFAULT '',
  created_at       TEXT NOT NULL,
  PRIMARY KEY (version_id, version, id),
  UNIQUE(version_id, version, rule_key)
);

CREATE TABLE IF NOT EXISTS ontology_evidence (
  id              TEXT PRIMARY KEY,
  ontology_id     TEXT NOT NULL,
  target_kind     TEXT NOT NULL,                   -- entity|relation|rule|binding
  target_key      TEXT NOT NULL,
  level           TEXT NOT NULL,                   -- candidate_influence|observed_correlation|validated_control
  source_type     TEXT NOT NULL,
  source_ref      TEXT NOT NULL DEFAULT '',
  source_ref_hash TEXT NOT NULL DEFAULT '',
  detail_json     TEXT NOT NULL DEFAULT '{}',
  created_by      TEXT NOT NULL DEFAULT '',
  created_at      TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_ontology_evidence_target ON ontology_evidence(ontology_id, target_kind, target_key, created_at DESC);

CREATE TABLE IF NOT EXISTS ontology_drafts (
  id            TEXT PRIMARY KEY,
  ontology_id   TEXT NOT NULL,
  base_version  INTEGER,
  rev           INTEGER NOT NULL DEFAULT 1,
  draft_json    TEXT NOT NULL,
  owner_user_id TEXT NOT NULL DEFAULT '',
  created_at    TEXT NOT NULL,
  updated_at    TEXT NOT NULL,
  UNIQUE(ontology_id, owner_user_id)
);

CREATE TABLE IF NOT EXISTS ontology_semantic_bindings (
  id               TEXT NOT NULL,
  version_id       TEXT NOT NULL,
  version          INTEGER NOT NULL,
  entity_key       TEXT NOT NULL,
  platform_kind    TEXT NOT NULL,                  -- daq_node|dcw_node|recipe_param|device|spec_variable|scene_variable|condition
  platform_id      TEXT NOT NULL,
  target_sub       TEXT NOT NULL DEFAULT '',       -- recipe_param 的参数键
  scope            TEXT NOT NULL DEFAULT 'global', -- global|line:<id>|recipe:<id>@v<n>|scene:<id>@<ver>
  direction        TEXT NOT NULL DEFAULT 'read',   -- read|write|read_write
  unit_declared    TEXT NOT NULL DEFAULT '',
  unit_target      TEXT NOT NULL DEFAULT '',
  scale            REAL NOT NULL DEFAULT 1,
  offset           REAL NOT NULL DEFAULT 0,
  status           TEXT NOT NULL DEFAULT 'active', -- active|drifted|retired
  last_verified_at TEXT,
  created_at       TEXT NOT NULL,
  PRIMARY KEY (version_id, version, id),
  UNIQUE(version_id, version, entity_key, platform_kind, platform_id)
);
CREATE INDEX IF NOT EXISTS idx_ontology_bindings_target ON ontology_semantic_bindings(platform_kind, platform_id);

CREATE TABLE IF NOT EXISTS ontology_publish_log (
  id            TEXT PRIMARY KEY,
  ontology_id   TEXT NOT NULL,
  version       INTEGER NOT NULL DEFAULT 0,
  action        TEXT NOT NULL,                     -- draft.create|draft.update|compile|transition|publish|retire|drift_detected|reconcile
  actor         TEXT NOT NULL DEFAULT '',
  actor_kind    TEXT NOT NULL DEFAULT 'user',      -- user|agent|system
  solo_operator INTEGER NOT NULL DEFAULT 0,        -- 单管理员实例自审豁免标记
  approval_id   TEXT,
  detail_json   TEXT NOT NULL DEFAULT '{}',
  created_at    TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_ontology_publish_log ON ontology_publish_log(ontology_id, created_at DESC);

CREATE TABLE IF NOT EXISTS ontology_rule_traces (
  id               TEXT PRIMARY KEY,
  ontology_id      TEXT NOT NULL,
  version          INTEGER NOT NULL,
  rule_pack_hash   TEXT NOT NULL DEFAULT '',
  rule_id          TEXT NOT NULL,
  rule_revision    TEXT NOT NULL DEFAULT '',
  rule_kind        TEXT NOT NULL,
  evidence_level   TEXT NOT NULL DEFAULT '',
  constraint_level TEXT NOT NULL DEFAULT 'soft',
  decision         TEXT NOT NULL,                  -- compiled|guard|explained|rejected
  decision_code    TEXT NOT NULL DEFAULT '',
  message          TEXT NOT NULL DEFAULT '',
  bindings_json    TEXT NOT NULL DEFAULT '[]',
  artifacts_json   TEXT NOT NULL DEFAULT '[]',
  scope_json       TEXT NOT NULL DEFAULT '{}',
  row_hash         TEXT NOT NULL DEFAULT '',
  created_at       TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_ontology_traces_version ON ontology_rule_traces(ontology_id, version, created_at DESC);

-- v34(科学探索计划 P2,2026-11-02):干预台账 —— 所有治理下发(manual/agent/recipe/rollback)
-- 在 dcw write() 唯一咽喉单点入册,一行一次真实下发;verdict 由 aml/identifiability 引擎回填。
-- 拒绝路径沿 recordOps 审计(dcw.write.rejected),不入本表(只记已受理下发)。
CREATE TABLE IF NOT EXISTS intervention_events (
  id               TEXT PRIMARY KEY,
  ts               TEXT NOT NULL,                   -- 下发受理时刻(ISO)
  line_id          TEXT NOT NULL DEFAULT '',
  node_id          TEXT NOT NULL,
  node_name        TEXT NOT NULL DEFAULT '',
  from_value       REAL,
  to_value         REAL,
  actual_value     REAL,                            -- 回读证实值(readback-verified 时)
  ack              TEXT NOT NULL DEFAULT '',        -- readback-verified|transport-ack|unverified
  path             TEXT NOT NULL DEFAULT '',        -- manual|agent|recipe|rollback
  actor            TEXT NOT NULL DEFAULT '',
  actor_name       TEXT NOT NULL DEFAULT '',
  channel_id       TEXT NOT NULL DEFAULT '',
  approval_id      TEXT,
  recipe_run_id    TEXT,
  hypothesis       TEXT NOT NULL DEFAULT '',
  target_node_id   TEXT,                            -- 判读目标(带判读上下文的路径写入)
  criterion_json   TEXT,                            -- {metric, op, threshold, mde} 机器可读判据
  settle_ms        INTEGER,                         -- 判读窗长
  verdict          TEXT NOT NULL DEFAULT 'pending', -- pending|unassessed|identifiable_effect|no_resolvable_effect|underpowered|confounded
  effect           REAL,
  ci_low           REAL,
  ci_high          REAL,
  mde              REAL,
  verdict_json     TEXT,
  created_at       TEXT NOT NULL,
  updated_at       TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_intervention_events_node ON intervention_events(node_id, ts DESC);
CREATE INDEX IF NOT EXISTS idx_intervention_events_line ON intervention_events(line_id, ts DESC);

-- ===== Project 层 V1（2026-11-03）：项目办公室 + 交付物 + 工作项 + 成果 + 审计 + 审批 =====
CREATE TABLE IF NOT EXISTS projects (
  id                    TEXT PRIMARY KEY,
  name                  TEXT NOT NULL,
  description           TEXT NOT NULL DEFAULT '',
  objective             TEXT NOT NULL,
  success_criteria_json TEXT NOT NULL DEFAULT '[]',
  status                TEXT NOT NULL DEFAULT 'draft', -- draft|active|paused|completed|archived
  mode                  TEXT NOT NULL DEFAULT 'supervised', -- observe|supervised|auto
  owner_user_id         TEXT NOT NULL,
  office_channel_id     TEXT REFERENCES channels(id),
  lead_agent_id         TEXT,
  plan_version          INTEGER NOT NULL DEFAULT 0,
  plan_json             TEXT NOT NULL DEFAULT '{}',
  plan_approval_required INTEGER NOT NULL DEFAULT 1,
  -- PR20 Route 派发闭环：1 = 计划批准后由确定性派发器按 dependsOn 就绪顺序自动派发（默认关，渐进启用）
  auto_dispatch         INTEGER NOT NULL DEFAULT 0,
  -- Router v3 P0：legacy=旧口径（上游工作项终态即放行）；technical=上游成果技术验收后才放行。
  -- 存量行迁移为 legacy（零突变）；新项目由 API 显式写 technical。
  routing_policy        TEXT NOT NULL DEFAULT 'legacy',
  config_json           TEXT NOT NULL DEFAULT '{}',
  deadline_at           TEXT,
  created_at            TEXT NOT NULL,
  updated_at            TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS project_channels (
  project_id        TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  channel_id        TEXT NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
  binding_type      TEXT NOT NULL DEFAULT 'user_bound', -- V1 只 user_bound
  charter           TEXT NOT NULL DEFAULT '',
  status            TEXT NOT NULL DEFAULT 'active',     -- active|detached|archived
  added_by          TEXT NOT NULL,
  added_at          TEXT NOT NULL,
  detached_at       TEXT,
  PRIMARY KEY (project_id, channel_id)
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_project_channels_active
  ON project_channels(channel_id) WHERE status='active';

-- PR10 团队协作（V1.1 提前）：项目成员 viewer/approver（owner-only 写；approver 可代 owner 决策审批）
CREATE TABLE IF NOT EXISTS project_members (
  project_id        TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  user_id           TEXT NOT NULL,
  role              TEXT NOT NULL DEFAULT 'viewer', -- viewer|approver
  added_by          TEXT NOT NULL,
  added_at          TEXT NOT NULL,
  PRIMARY KEY (project_id, user_id)
);

CREATE TABLE IF NOT EXISTS project_deliverables (
  id                       TEXT PRIMARY KEY,
  project_id               TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  name                     TEXT NOT NULL,
  description              TEXT NOT NULL DEFAULT '',
  owner_channel_id         TEXT,
  required                 INTEGER NOT NULL DEFAULT 1,
  acceptance_criteria_json TEXT NOT NULL DEFAULT '[]',
  due_at                   TEXT,
  depends_on_json          TEXT NOT NULL DEFAULT '[]',
  status                   TEXT NOT NULL DEFAULT 'planned',
                           -- planned|active|submitted|approved|rejected|waived
  waiver_reason            TEXT,
  created_by               TEXT NOT NULL DEFAULT 'project_leader',
  created_at               TEXT NOT NULL,
  updated_at               TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS project_work_items (
  id                  TEXT PRIMARY KEY,
  project_id          TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  deliverable_id      TEXT NOT NULL REFERENCES project_deliverables(id),
  channel_id          TEXT NOT NULL,
  title               TEXT NOT NULL,
  brief               TEXT NOT NULL DEFAULT '',
  state               TEXT NOT NULL DEFAULT 'DRAFT',
                      -- DRAFT|DISPATCHING|DISPATCHED|RUNNING|BLOCKED|REWORK|
                      -- COMPLETED|FAILED|CANCELED|SUPERSEDED
  state_reason        TEXT,
  priority            INTEGER NOT NULL DEFAULT 0,
  weight              REAL NOT NULL DEFAULT 1,
  depends_on_json     TEXT NOT NULL DEFAULT '[]',
  acceptance_json     TEXT NOT NULL DEFAULT '[]',
  result_key          TEXT NOT NULL DEFAULT 'main',
  current_attempt_id  TEXT,
  plan_version        INTEGER NOT NULL DEFAULT 0,
  contract_json       TEXT NOT NULL DEFAULT '{}',
  exec_budget_minutes INTEGER NOT NULL DEFAULT 60,
  trace_id            TEXT NOT NULL DEFAULT '',
  dedupe_key          TEXT NOT NULL,
  deadline_at         TEXT,
  rework_count        INTEGER NOT NULL DEFAULT 0,
  -- Router v3 P0/P1：最近一次成果验收投影 + 派发/重试/延后状态
  accepted_result_id  TEXT,
  last_result_status  TEXT NOT NULL DEFAULT '',
  attempt_count       INTEGER NOT NULL DEFAULT 0,
  max_attempts        INTEGER NOT NULL DEFAULT 3,
  deferred_until      TEXT,
  created_by          TEXT NOT NULL DEFAULT 'project_leader',
  -- 任务专属执行实例（2026-11-07）：派发时创建的 task_instance Channel
  instance_channel_id TEXT,
  created_at          TEXT NOT NULL,
  updated_at          TEXT NOT NULL,
  closed_at           TEXT,
  close_reason        TEXT
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_project_work_dedupe
  ON project_work_items(project_id, dedupe_key);
CREATE INDEX IF NOT EXISTS idx_project_work_channel
  ON project_work_items(project_id, channel_id, state);

CREATE TABLE IF NOT EXISTS project_work_item_attempts (
  id                TEXT PRIMARY KEY,
  project_id        TEXT NOT NULL,
  work_item_id      TEXT NOT NULL REFERENCES project_work_items(id) ON DELETE CASCADE,
  attempt_no        INTEGER NOT NULL,
  session_id        TEXT,
  channel_id        TEXT NOT NULL,
  channel_task_id   TEXT,
  source_key        TEXT NOT NULL,
  state             TEXT NOT NULL DEFAULT 'DISPATCHING',
                    -- DISPATCHING|DISPATCHED|RUNNING|BLOCKED|CLOSED
  blocked_reason    TEXT,
  approval_id       TEXT,
  args_digest       TEXT NOT NULL DEFAULT '',
  -- Router v3 P0：失败分类与可重试退避（TRANSIENT/CONTRACT/CONTENT/POLICY/BUDGET）
  failure_class     TEXT NOT NULL DEFAULT '',
  retryable         INTEGER NOT NULL DEFAULT 0,
  next_retry_at     TEXT,
  trace_id          TEXT NOT NULL DEFAULT '',
  created_at        TEXT NOT NULL,
  closed_at         TEXT,
  UNIQUE(work_item_id, attempt_no),
  UNIQUE(source_key)
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_project_attempt_live
  ON project_work_item_attempts(work_item_id) WHERE closed_at IS NULL;
CREATE UNIQUE INDEX IF NOT EXISTS uq_project_attempt_task
  ON project_work_item_attempts(channel_task_id) WHERE channel_task_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS project_results (
  id                TEXT PRIMARY KEY,
  project_id        TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  deliverable_id    TEXT NOT NULL REFERENCES project_deliverables(id),
  channel_id        TEXT NOT NULL,
  line_id           TEXT NOT NULL DEFAULT '',
  work_item_id      TEXT NOT NULL,
  attempt_no        INTEGER NOT NULL,
  result_key        TEXT NOT NULL DEFAULT 'main',
  version           INTEGER NOT NULL,
  title             TEXT NOT NULL,
  summary           TEXT NOT NULL,
  method            TEXT NOT NULL DEFAULT '',
  data_window_json  TEXT NOT NULL DEFAULT '{}',
  sample_count      INTEGER,
  confidence        REAL,
  validity_scope    TEXT NOT NULL DEFAULT '',
  payload_json      TEXT NOT NULL DEFAULT '{}',
  evidence_json     TEXT NOT NULL DEFAULT '[]',
  change_summary    TEXT NOT NULL DEFAULT '',
  open_questions    TEXT NOT NULL DEFAULT '',
  status            TEXT NOT NULL DEFAULT 'draft',
                    -- draft|submitted|reviewed|approved|rejected|superseded
  submitted_at      TEXT,
  source_task_id    TEXT NOT NULL,
  supersedes_id     TEXT,
  author_agent_id   TEXT,
  author_user_id    TEXT,
  reviewed_by       TEXT,
  reviewed_at       TEXT,
  approved_by       TEXT,
  approved_at       TEXT,
  reject_reason     TEXT,
  -- Router v3 P0/P1：内容摘要与证据核验时间；criteria_check 为 L0 结构化检查结果
  content_sha256    TEXT NOT NULL DEFAULT '',
  evidence_verified_at TEXT,
  criteria_check_json  TEXT NOT NULL DEFAULT '{}',
  technical_verdict_json TEXT NOT NULL DEFAULT '{}',
  rework_required   INTEGER NOT NULL DEFAULT 0,
  trace_id          TEXT NOT NULL DEFAULT '',
  created_at        TEXT NOT NULL,
  UNIQUE(project_id, deliverable_id, channel_id, result_key, version),
  UNIQUE(work_item_id, attempt_no, result_key)
);
CREATE INDEX IF NOT EXISTS idx_project_results_lookup
  ON project_results(project_id, deliverable_id, status, version DESC);
-- 2026-11-07:approved 槽位按工作项隔离(多工作项交付物各得一个 approved 槽;
-- 交付物级共享槽与 deliverableAcceptanceReady 的"每工作项一个 approved"矛盾,
-- 曾导致多工作项项目永远无法 complete)。旧库由 migrateApprovedSlotScope 迁移。
CREATE UNIQUE INDEX IF NOT EXISTS uq_project_result_approved
  ON project_results(project_id, deliverable_id, result_key, work_item_id) WHERE status='approved';

-- Router v3 P1：成果血缘（下游成果消费了哪些上游 result/version；supersede 影响分析用）
CREATE TABLE IF NOT EXISTS project_result_inputs (
  id               TEXT PRIMARY KEY,
  project_id       TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  result_id        TEXT NOT NULL REFERENCES project_results(id) ON DELETE CASCADE,
  input_result_id  TEXT NOT NULL,
  input_version    INTEGER NOT NULL,
  relation         TEXT NOT NULL DEFAULT 'handoff',
  created_at       TEXT NOT NULL,
  UNIQUE(result_id, input_result_id)
);
CREATE INDEX IF NOT EXISTS idx_project_result_inputs_input
  ON project_result_inputs(input_result_id);
CREATE INDEX IF NOT EXISTS idx_project_result_inputs_project
  ON project_result_inputs(project_id);

CREATE TABLE IF NOT EXISTS project_decisions (
  id                TEXT PRIMARY KEY,
  project_id        TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  seq               INTEGER NOT NULL,
  source            TEXT NOT NULL,            -- leader|owner|service|reconciler
  decision_type     TEXT NOT NULL,
  actor_agent_id    TEXT,
  actor_user_id     TEXT,
  -- Router v3 P0：真实主体类型（owner|approver|admin|project_leader|channel_lead|worker|system）
  actor_kind        TEXT NOT NULL DEFAULT '',
  args_json         TEXT NOT NULL DEFAULT '{}',
  args_sha256       TEXT NOT NULL,
  snapshot_sha256   TEXT NOT NULL DEFAULT '',
  state             TEXT NOT NULL DEFAULT 'proposed',
                    -- proposed|validated|executing|applied|failed|rejected|observed
  outcome           TEXT NOT NULL DEFAULT '',
  reason            TEXT NOT NULL DEFAULT '',
  approval_id       TEXT,
  trace_id          TEXT NOT NULL DEFAULT '',
  created_at        TEXT NOT NULL,
  UNIQUE(project_id, seq)
);

-- Router v3 P2：技术验收（L1，可委派给独立 reviewer Channel/agent）
CREATE TABLE IF NOT EXISTS project_technical_reviews (
  id                   TEXT PRIMARY KEY,
  project_id           TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  result_id            TEXT NOT NULL REFERENCES project_results(id) ON DELETE CASCADE,
  result_version       INTEGER NOT NULL,
  reviewer_agent_id    TEXT NOT NULL,
  reviewer_channel_id  TEXT NOT NULL,
  reviewer_kind        TEXT NOT NULL DEFAULT 'channel_lead',
                       -- project_leader|channel_lead|owner|admin
  verdict              TEXT NOT NULL,
                       -- pass|fail
  checks_json          TEXT NOT NULL DEFAULT '[]',
  note                 TEXT NOT NULL DEFAULT '',
  trace_id             TEXT NOT NULL DEFAULT '',
  created_at           TEXT NOT NULL,
  UNIQUE(result_id, result_version, reviewer_agent_id)
);
CREATE INDEX IF NOT EXISTS idx_project_technical_reviews_result
  ON project_technical_reviews(result_id, result_version);

-- Router v3 P2：项目内消息（leader↔Channel / Channel↔Channel；服务端生成 from）
CREATE TABLE IF NOT EXISTS project_messages (
  id                TEXT PRIMARY KEY,
  project_id        TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  from_agent_id     TEXT NOT NULL,
  from_channel_id   TEXT NOT NULL,
  to_agent_id       TEXT NOT NULL,
  to_channel_id     TEXT NOT NULL,
  kind              TEXT NOT NULL DEFAULT 'note',
                    -- note|escalate|reply|request_review
  work_item_id      TEXT,
  result_id         TEXT,
  correlation_id    TEXT NOT NULL DEFAULT '',
  body              TEXT NOT NULL,
  require_reply     INTEGER NOT NULL DEFAULT 0,
  status            TEXT NOT NULL DEFAULT 'pending',
                    -- pending|delivered|failed
  error             TEXT NOT NULL DEFAULT '',
  trace_id          TEXT NOT NULL DEFAULT '',
  created_at        TEXT NOT NULL,
  delivered_at      TEXT,
  UNIQUE(project_id, correlation_id, from_agent_id)
);
CREATE INDEX IF NOT EXISTS idx_project_messages_to
  ON project_messages(project_id, to_agent_id, created_at DESC);

CREATE TABLE IF NOT EXISTS project_events (
  id            TEXT PRIMARY KEY,
  project_id    TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  seq           INTEGER NOT NULL,
  type          TEXT NOT NULL,
  event_key     TEXT NOT NULL,
  channel_id    TEXT,
  work_item_id  TEXT,
  deliverable_id TEXT,
  agent_id      TEXT,
  payload_json  TEXT NOT NULL DEFAULT '{}',
  trace_id      TEXT NOT NULL DEFAULT '',
  consumed_at   TEXT,
  created_at    TEXT NOT NULL,
  UNIQUE(project_id, seq),
  UNIQUE(project_id, event_key)
);

CREATE TABLE IF NOT EXISTS project_approvals (
  id                     TEXT PRIMARY KEY,
  project_id             TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  kind                   TEXT NOT NULL,
                         -- plan_approval|deliverable_acceptance|project_complete|
                         -- write_intent|channel_binding
  subject_type           TEXT NOT NULL,
  subject_id             TEXT NOT NULL,
  subject_version        INTEGER,
  status                 TEXT NOT NULL DEFAULT 'pending',
                         -- pending|approved|rejected|expired|canceled|consumed
  requested_by_agent_id  TEXT,
  requested_by_user_id   TEXT,
  payload_json           TEXT NOT NULL DEFAULT '{}',
  args_digest            TEXT NOT NULL DEFAULT '',
  reason                 TEXT NOT NULL DEFAULT '',
  decision_reason        TEXT NOT NULL DEFAULT '',
  decided_by_user_id     TEXT,
  consumed_at            TEXT,
  trace_id               TEXT NOT NULL DEFAULT '',
  expires_at             TEXT,
  created_at             TEXT NOT NULL,
  decided_at             TEXT
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_project_approval_pending
  ON project_approvals(project_id, kind, subject_id) WHERE status='pending';

-- ===== PR17 M4 调度内核（plan §2.3 S2/S3/S5/S6/S7/S11；§3.1 DDL 落地） =====

-- 项目进度账本（append-only；Magentic-One Progress Ledger，plan D13）
CREATE TABLE IF NOT EXISTS project_progress_ledger (
  id              TEXT PRIMARY KEY,
  project_id      TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  seq             INTEGER NOT NULL,
  plan_version    INTEGER NOT NULL,
  step_no         INTEGER NOT NULL,
  trigger_type    TEXT NOT NULL,
                    -- tick|event|owner|watchdog
  summary         TEXT NOT NULL DEFAULT '',
  facts_json      TEXT NOT NULL DEFAULT '[]',
  assessment_json TEXT NOT NULL DEFAULT '{}',
                    -- plan_valid|stuck|complete|termination_condition_met|confidence|reason
  next_action     TEXT NOT NULL DEFAULT '',
  evidence_json   TEXT NOT NULL DEFAULT '[]',
  decision_id     TEXT,
  trace_id        TEXT NOT NULL DEFAULT '',
  created_at      TEXT NOT NULL,
  UNIQUE(project_id, seq)
);
CREATE INDEX IF NOT EXISTS idx_project_ledger_project
  ON project_progress_ledger(project_id, seq DESC);

-- 计划版本（Task Ledger 不可变快照，plan D13/不变量 12）
CREATE TABLE IF NOT EXISTS project_plan_versions (
  project_id    TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  version       INTEGER NOT NULL,
  plan_json     TEXT NOT NULL,
  sha256        TEXT NOT NULL,
  status        TEXT NOT NULL DEFAULT 'draft',
                    -- draft|approved|superseded|rejected
  approved_by   TEXT,
  approved_at   TEXT,
  supersedes    INTEGER,
  created_at    TEXT NOT NULL,
  PRIMARY KEY (project_id, version)
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_project_plan_approved
  ON project_plan_versions(project_id) WHERE status='approved';

-- 副作用队列（outbox/afterCommit；DeepSeek effects 模式，plan S11/D17）
CREATE TABLE IF NOT EXISTS project_effects (
  id            TEXT PRIMARY KEY,
  project_id    TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  dedupe_key    TEXT NOT NULL,
  kind          TEXT NOT NULL,
                    -- notify|mailbox|reconcile
  payload_json  TEXT NOT NULL DEFAULT '{}',
  status        TEXT NOT NULL DEFAULT 'pending',
                    -- pending|running|done|failed|dead
  attempts      INTEGER NOT NULL DEFAULT 0,
  next_retry_at TEXT,
  last_error    TEXT NOT NULL DEFAULT '',
  trace_id      TEXT NOT NULL DEFAULT '',
  created_at    TEXT NOT NULL,
  updated_at    TEXT NOT NULL,
  UNIQUE(project_id, dedupe_key)
);
CREATE INDEX IF NOT EXISTS idx_project_effects_due
  ON project_effects(status, next_retry_at);

-- 组件健康（Watchdog HealthBoard，plan S7/§7.5）
CREATE TABLE IF NOT EXISTS project_health (
  project_id        TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  component         TEXT NOT NULL,
                    -- scheduler|watchdog|leader|executor|ingress|effects
  status            TEXT NOT NULL DEFAULT 'ok',
                    -- ok|degraded|failed|stale
  last_error        TEXT NOT NULL DEFAULT '',
  consecutive_failures INTEGER NOT NULL DEFAULT 0,
  last_heartbeat_at TEXT NOT NULL DEFAULT '',
  updated_at        TEXT NOT NULL,
  PRIMARY KEY (project_id, component)
);`

/** Additive channel-product binding schema; kept outside SCHEMA_SQL's version-1 fingerprint. */
export const CHANNEL_PRODUCT_BINDINGS_SQL = `CREATE TABLE IF NOT EXISTS channel_product_bindings (
  channel_id TEXT NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
  product_id TEXT,
  revision   INTEGER NOT NULL,
  CHECK (product_id IS NULL OR product_id <> ''),
  UNIQUE(channel_id, product_id)
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_channel_product_bindings_empty
  ON channel_product_bindings(channel_id) WHERE product_id IS NULL;
CREATE INDEX IF NOT EXISTS idx_channel_product_bindings_channel
  ON channel_product_bindings(channel_id, product_id);
-- v4(Task 2):受治理经验复用 —— 不可变版本 + 当前指针 + 审计 + 授权版本。
-- 正文/证据只插不改;部署与生命周期推进写 experience_version_audit。
CREATE TABLE IF NOT EXISTS experience_versions (
  version_id             TEXT PRIMARY KEY,
  experience_id          TEXT NOT NULL,
  claim_origin_id        TEXT NOT NULL,
  scope_kind             TEXT NOT NULL,
  scope_key              TEXT NOT NULL DEFAULT '',
  claim_json             TEXT NOT NULL DEFAULT '{}',
  content                TEXT NOT NULL,
  content_hash           TEXT NOT NULL,
  evidence_json          TEXT NOT NULL DEFAULT '[]',
  evidence_snapshot_hash TEXT NOT NULL,
  lifecycle              TEXT NOT NULL DEFAULT 'candidate',
  deployment             TEXT NOT NULL DEFAULT 'none',
  claim_origin_time      TEXT NOT NULL,
  beta_ancestors_json    TEXT NOT NULL DEFAULT '[]',
  idempotency_key        TEXT NOT NULL,
  created_at             TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_expver_exp ON experience_versions(experience_id, created_at DESC);
CREATE UNIQUE INDEX IF NOT EXISTS idx_expver_replay
  ON experience_versions(experience_id, idempotency_key, content_hash, evidence_snapshot_hash);
CREATE TABLE IF NOT EXISTS experience_heads (
  experience_id TEXT PRIMARY KEY,
  version_id    TEXT NOT NULL,
  updated_at    TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS experience_version_audit (
  id            TEXT PRIMARY KEY,
  experience_id TEXT NOT NULL,
  version_id    TEXT NOT NULL,
  action        TEXT NOT NULL,
  actor         TEXT NOT NULL,
  created_at    TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_expver_audit ON experience_version_audit(version_id, created_at DESC);
CREATE TABLE IF NOT EXISTS learning_authorization_epochs (
  id     TEXT PRIMARY KEY,
  epoch  INTEGER NOT NULL,
  reason TEXT NOT NULL,
  actor  TEXT NOT NULL,
  at     TEXT NOT NULL
);
-- v5(Task 6):发布请求 + 审计 outbox(先落 outbox,确认送达后才允许 CAS 发布)
CREATE TABLE IF NOT EXISTS experience_release_requests (
  id                     TEXT PRIMARY KEY,
  version_id             TEXT NOT NULL,
  evidence_snapshot_hash TEXT NOT NULL,
  policy_version         TEXT NOT NULL,
  evaluation_run_id      TEXT NOT NULL,
  expected_epoch         INTEGER NOT NULL,
  review_decision_id     TEXT NOT NULL,
  requested_by           TEXT NOT NULL,
  reviewed_by            TEXT NOT NULL,
  state                  TEXT NOT NULL,
  reason                 TEXT NOT NULL DEFAULT '',
  created_at             TEXT NOT NULL,
  decided_at             TEXT
);
CREATE TABLE IF NOT EXISTS experience_release_outbox (
  id           TEXT PRIMARY KEY,
  request_id   TEXT NOT NULL,
  state        TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  attempts     INTEGER NOT NULL DEFAULT 0,
  created_at   TEXT NOT NULL,
  acked_at     TEXT
);
-- v6(Task 7):反射 outbox(终态/评审/干预判读随来源事务登记,崩溃后可补扫)
CREATE TABLE IF NOT EXISTS experience_reflection_outbox (
  id              TEXT PRIMARY KEY,
  source_kind     TEXT NOT NULL,
  source_id       TEXT NOT NULL,
  idempotency_key TEXT NOT NULL UNIQUE,
  state           TEXT NOT NULL,
  payload_json    TEXT NOT NULL,
  attempts        INTEGER NOT NULL DEFAULT 0,
  lease_until     TEXT,
  last_error      TEXT NOT NULL DEFAULT '',
  created_at      TEXT NOT NULL,
  updated_at      TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_reflection_pending ON experience_reflection_outbox(state, created_at);
-- v7(Task 8):设备写尝试账本 —— 进程中断后可判「未发送 / 结果未知」,未知不得自动重发
CREATE TABLE IF NOT EXISTS dcw_write_attempts (
  id                 TEXT PRIMARY KEY,
  node_id            TEXT NOT NULL,
  line_id            TEXT NOT NULL DEFAULT '',
  approval_id        TEXT NOT NULL DEFAULT '',
  task_id            TEXT NOT NULL DEFAULT '',
  execution_lease_id TEXT NOT NULL DEFAULT '',
  payload_hash       TEXT NOT NULL,
  state              TEXT NOT NULL,
  detail             TEXT NOT NULL DEFAULT '',
  created_at         TEXT NOT NULL,
  updated_at         TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_write_attempts_node ON dcw_write_attempts(node_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_write_attempts_open ON dcw_write_attempts(state);

-- v8(2026-11-21): AgentPrefab 草稿 + 不可变发布 revision。
-- prefab 只保存配置/提示词/能力引用；不保存凭据、命令行或动态代码。
CREATE TABLE IF NOT EXISTS agent_prefabs (
  id             TEXT PRIMARY KEY,
  name           TEXT NOT NULL,
  description    TEXT NOT NULL DEFAULT '',
  visibility     TEXT NOT NULL DEFAULT 'private',  -- private|public
  owner_user_id  TEXT,
  draft_json     TEXT NOT NULL DEFAULT '{}',
  head_revision  INTEGER NOT NULL DEFAULT 0,
  archived_at    TEXT,
  created_at     TEXT NOT NULL,
  updated_at     TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_agent_prefabs_owner ON agent_prefabs(owner_user_id, updated_at DESC);

CREATE TABLE IF NOT EXISTS agent_prefab_revisions (
  prefab_id       TEXT NOT NULL,
  revision        INTEGER NOT NULL,
  snapshot_json   TEXT NOT NULL,
  content_hash    TEXT NOT NULL,
  created_at      TEXT NOT NULL,
  created_by      TEXT NOT NULL DEFAULT '',
  PRIMARY KEY (prefab_id, revision)
);
CREATE INDEX IF NOT EXISTS idx_agent_prefab_revisions_hash ON agent_prefab_revisions(prefab_id, content_hash);`

// ===== 默认种子数据(首轮初始化注入;owner NULL = 公共资源,所有登录用户只读共享) =====

/** 默认 Agent 模板(id 固定,幂等) */
