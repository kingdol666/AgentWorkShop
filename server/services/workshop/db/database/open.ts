/**
 * 打开/初始化数据库(PRAGMA、建表、种子、sqlite-vec)
 * (由 server/services/workshop/db/database.ts 按职责拆出;内容逐行原文搬运)
 */
import type * as sqliteVec from 'sqlite-vec'
import { DatabaseSync } from 'node:sqlite'
import { CHANNEL_PRODUCT_BINDINGS_SQL, SCHEMA_SQL } from './schema'
import { createRequire } from 'node:module'
import { migrateAddColumn, ensureChatDeliveryRetryIndex, migrateAgentTeamExecutionLeaseColumns, migrateAgentTeamTaskGuardrailColumns, migrateAgentTeamTaskGuardrails, migrateAgentTeamTaskQueueColumns, migrateAmlChannelOptimizationColumns, migrateAmlModelIdentityColumns, migrateAnalysisEditColumns, migrateApprovalPayloadColumns, migrateAuditQueryIndexes, migrateAuditScopeColumn, migrateChannelExecutionModeColumn, migrateChannelModeColumn, migrateDropOwnerFks, migrateDualDriveColumns, migrateGroupChatV17, migrateLegacySchema, migrateMissingForeignKeys, migrateAmlTwinProviderColumns, migrateOptimizerFoundationColumns, migrateAgentTokenGraceColumns } from './migrations'
import { migrateProjectColumns, ensureProjectIndexes, migrateApprovedSlotScope } from './migrations-project'
import { migrateSessionContextColumns, migrateSessionChannelModeColumn, ensureSessionIndexes } from './migrations-session'
import { migrateSessionWorkProjects } from './migrations-session-work-project'
import { migrateSessionScopeColumns } from './migrations-session-scope'
import { migrateChannelAgentPersonalization } from './migrations-agent-personalization'
import { migrateTaskRecoveryColumns } from './migrations-task-recovery'
import { migrateExperienceColumns, ensureExperienceIndexes } from './migrations-experience'
import { migratePrefabColumns } from './migrations-prefab'
import { migrateSessionRuntimeOverrides } from './migrations-session-runtime'
import { migrateSessionBindingOverrides } from './migrations-session-binding'
import { migrateExperienceVersionStore } from './migrations-experience-versions'
import { migrateMemoryAdminColumns, migrateExperienceChannelStatus } from './migrations-memory-admin'
import { migrateMemoryCuration } from './migrations-memory-curation'
import { migrateMemoryEffect } from './migrations-memory-effect'
import { migrateParameterProposals } from './migrations-parameter-proposal'
import { migrateMemoryAccessMode } from './migrations-memory-policy'
import { migrateScheduleOnceColumns, ensureUserNotificationPrefsTable } from './migrations-schedules'
import { migrateMemoryBlocks } from './migrations-memory-blocks'
import { migrateMemoryValidity } from './migrations-memory-validity'
import { migrateMemoryGraph } from './migrations-memory-graph'
import { migrateOntologyProductScope } from './migrations-ontology-product'
import { migrateOntologyEvidenceVocabulary } from './migrations-ontology-evidence'
import { migrateOperationProvenance } from './migrations-provenance'
import { migrateTuningHistory } from './migrations-tuning'
import { migrateHitlExecutionRefColumns } from './migrations-hitl-ref'
import { migrateHitlPlatformSession } from './migrations-hitl-session'
import { migrateImprovementProposals } from './migrations-improvement'
import { migrateHarnessProfiles } from './migrations-harness-profile'
import { migrateHarnessBenchRuns } from './migrations-harness-bench'
import { migrateImprovementActions } from './migrations-improvement-actions'
import { migrateBlindVerifications } from './migrations-blind-verification'
import { ensureMigrationLedger, assertMigrationFingerprint, fingerprintMigration, recordMigration } from './migration-ledger'
import { seedDefaultWorkshopData } from './seed'
import { holdLegacyActiveTasks } from '../../runtime/task-engine/legacy-recovery'
import { ensureWorkspaceDisplaySettingsTable } from '../workspace-display-settings.repo'
import { ensureWorkspaceSettingsTable } from '../workspace-settings.repo'
import { migrateSessionWorkspaceColumn } from './migrations-session-workspace'
import { migrateKnowledgeSpaces } from './migrations-knowledge-spaces'

export const require = createRequire(import.meta.url)
export function openWorkshopDb(path: string): DatabaseSync {
  // allowExtension + 尝试加载 sqlite-vec(向量检索);失败静默降级纯 FTS(受控环境可能禁扩展)
  const db = new DatabaseSync(path, { allowExtension: true })
  // busy_timeout:retention/backup 等第二连接持写锁时,主连接等待而非立即 SQLITE_BUSY
  db.exec('PRAGMA busy_timeout = 5000')
  try {
    const { getLoadablePath } = require('sqlite-vec') as typeof sqliteVec
    db.loadExtension(getLoadablePath())
  }
  catch {
    // 扩展不可用:记忆系统自动退化为 FTS-only(vecInit 将失败并禁用向量)
  }
  initWorkshopDb(db)
  return db
}

/**
 * SCHEMA_SQL 契约版本。
 *
 * **每次修改 SCHEMA_SQL（向 CREATE TABLE 追加列/表、改约束）必须 +1。**
 * 版本号是存量库不被新契约哈希拒绝启动的前提:老库只记录了旧版本号,
 * assertMigrationFingerprint 查不到新版本行即放行并补录;同版本内的 SQL
 * 漂移(手改/回滚 schema)仍会被哈希比对抓住。
 * 历史:v1 初始契约;v2 2026-11-15 channels.channel_mode;v3 messages.claim_token;v4 受治理经验版本;
 * v5 发布请求+审计 outbox;v6 反射 outbox;v7 设备写尝试账本;v8 AgentPrefab 草稿/不可变 revision;
 * v9 chat_deliveries 重试索引移出契约 SQL(0.7 时代存量库缺 next_retry_at 列,契约内建索引会中断启动)；
 * v10 channel_agents 创建来源（既有实例保守标记为 system/protected）；v11 AgentPrefab 归档；
 * v12 automation_sessions（自动化入口会话复用锚，R21 会话上限修复）。
 */
export const SCHEMA_CONTRACT_VERSION = 12

/** 对已打开的库执行初始化:WAL + 外键约束 + 建表 + 增量迁移 */
export function initWorkshopDb(db: DatabaseSync): void {
  db.exec('PRAGMA journal_mode = WAL;')
  // S6:synchronous=NORMAL(WAL 推荐档)——与 TSDB 仿真库对齐;断电最多丢最后一个事务,不损坏库
  db.exec('PRAGMA synchronous = NORMAL;')
  db.exec('PRAGMA foreign_keys = ON;')
  db.exec(SCHEMA_SQL)
  ensureMigrationLedger(db)
  // Verify the recorded contract before incremental legacy migrations run; first boot records it.
  const contractFingerprint = fingerprintMigration(SCHEMA_SQL)
  assertMigrationFingerprint(db, SCHEMA_CONTRACT_VERSION, contractFingerprint)
  recordMigration(db, { version: SCHEMA_CONTRACT_VERSION, name: 'schema-contract', fingerprint: contractFingerprint })
  db.exec(CHANNEL_PRODUCT_BINDINGS_SQL)
  // Add guardrail metadata before any legacy tasks-table rebuild so values can be copied safely.
  migrateAgentTeamTaskGuardrailColumns(db)
  migrateAgentTeamTaskQueueColumns(db)
  // Project 层新列必须先于 tasks legacy rebuild，否则 rebuild 的 INSERT SELECT 会丢列。
  migrateProjectColumns(db)
  // AgentPrefab 绑定/快照列：additive；既有行默认空（无绑定/无快照）
  migratePrefabColumns(db)
  migrateApprovedSlotScope(db)
  // Session Context：同样必须先于 tasks legacy rebuild 补列；rebuild 列清单已带 session_id。
  migrateSessionContextColumns(db)
  // 用户可选工作目录仓库（2026-12-11）：只建表/加列，既有会话 work_project_id 为 NULL。
  migrateSessionWorkProjects(db)
  // 全工作台 session 作用域（2026-12-03）：channel_agents/channel_events 的平台 session 维度
  migrateSessionScopeColumns(db)
  // R33 Agent 个性化（channel_agents.personalization_json；空串 = 默认行为，零变化）
  migrateChannelAgentPersonalization(db)
  // 会话级 runtime 覆盖（additive 新表；不改 SCHEMA_SQL 契约，无行 = 继承成员配置）
  migrateSessionRuntimeOverrides(db)
  // 会话绑定范围覆盖（product/line/recipes 运行期可改；无行 = 创建快照）
  migrateSessionBindingOverrides(db)
  // RSI 经验层(2026-11-09)：agent_memories 证据链/作用域/生命周期列 + analysis_reports.recipe_run_id。
  // 只加列不重建；必须在 ensureExperienceIndexes 之前(缺列建索引会中断)。
  migrateExperienceColumns(db)
  // 批次 4：本体产品域（product_id='' = 产线通用；非空 = 产品独立版本，不隐式继承）
  migrateOntologyProductScope(db)
  // 批次 D：历史非法证据等级映射到合法枚举（幂等；修复 rank=-1 导致的验证死路）
  migrateOntologyEvidenceVocabulary(db)
  // 记忆中心(HITL 管理面)：owner/author/revision/pinned/updated_at/soft-delete + 批注/版本表。
  // 必须在 ensureExperienceIndexes 之前（idx_memories_kind_status 依赖 updated_at）。
  migrateMemoryAdminColumns(db)
  // Task 2:旧经验行 → 不可变版本(幂等回填;失败即中止初始化,不暴露半迁移状态)。
  migrateExperienceVersionStore(db)
  // 批次 N/M(2026-11-26):操作台账上下文/写尝试载荷/DAQ 证据快照/结构化参数主张。
  // 必须在 experience_versions 建表之后（claims 侧表引用版本维度），且在写路径使用前。
  migrateOperationProvenance(db)
  // R70 调控历史事件账/投影/refs/lookup（只建表，幂等）。
  migrateTuningHistory(db)
  // 批次 E(2026-11-27):Curator 汇整运行/来源/水位表（只建表，幂等）。
  migrateMemoryCuration(db)
  // 批次 H(2026-11-27):注入留痕/效果统计/归因（只建表，幂等）。
  migrateMemoryEffect(db)
  // 批次 M2(2026-11-27):参数建议台账（只建表，幂等）。
  migrateParameterProposals(db)
  // 批次 I(2026-11-27):Memory Fabric 访问策略在 legacy channels 重建之后补列（见文件尾部）。
  // 批次 J(2026-11-27):Core Blocks / 记忆文件 / Runtime Working Memory（只建表，幂等）。
  migrateMemoryBlocks(db)
  // 批次 K(2026-11-27):时序有效性 + 记忆链接（additive）。
  migrateMemoryValidity(db)
  // 记忆知识网络(2026-11-27):实体/事实边/社区/运行台账（只建表，幂等；派生可重建）。
  migrateMemoryGraph(db)
  // 9003(一次性,ledger 守卫)：channel 档经验 active → candidate。
  // 必须与 reflector 的 producer 修复同批，否则批次边界会持续产生永不晋升/永不注入的 active 行。
  migrateExperienceChannelStatus(db)
  // Task 8:HITL 执行关联(task/代次/lease/载荷)补列;旧批准对不上当前上下文即拒绝复用。
  migrateHitlExecutionRefColumns(db)
  // 平台会话列（cs-…）：HITL 按 session 过滤的必要存储（与引擎 session_id 分开）
  migrateHitlPlatformSession(db)
  migrateLegacySchema(db)
  // 任务暂停/恢复/硬超时/客户端幂等键必须晚于 tasks legacy rebuild（否则重建列清单会丢列）。
  migrateTaskRecoveryColumns(db)
  migrateAddColumn(db, 'channels', 'scenario_prompt', 'TEXT NOT NULL DEFAULT \'\'')
  // v11:channel 级默认 LLM(四引擎统一注入面;成员 config 显式指定时优先)
  migrateAddColumn(db, 'channels', 'llm_json', 'TEXT NOT NULL DEFAULT \'\'')
  // 派发路由理由(koda RouteDecision 借鉴):lead 派发留痕"为什么派给他",供审计与前端呈现
  migrateAddColumn(db, 'tasks', 'route_reason', 'TEXT NOT NULL DEFAULT \'\'')
  // 2026-10-30 子任务显式替代关系:FAILED/CANCELED 分支被 replacement 覆盖后不再阻塞父 Goal 收口
  migrateAddColumn(db, 'tasks', 'superseded_by_task_id', 'TEXT')
  // 2026-10-30 chat 投递崩溃恢复:pending 且 mailbox 未落库的投递由补偿器退避重投(阶段2)
  migrateAddColumn(db, 'chat_deliveries', 'attempts', 'INTEGER NOT NULL DEFAULT 0')
  migrateAddColumn(db, 'chat_deliveries', 'next_retry_at', 'TEXT')
  // 重试索引在补列之后幂等创建（契约 SQL 不建它；0.7 时代存量库缺列会中断启动）
  ensureChatDeliveryRetryIndex(db)
  migrateAddColumn(db, 'chat_deliveries', 'claimed_at', 'TEXT')
  // v10:模板可见性列(既有库补列;默认 private,仅属主可见)
  migrateAddColumn(db, 'agents', 'visibility', 'TEXT NOT NULL DEFAULT \'private\'')
  migrateAddColumn(db, 'teams', 'visibility', 'TEXT NOT NULL DEFAULT \'private\'')
  // 回填:内置/遗留公共模板(owner NULL)强制 public —— 升级后保持全员可读可用
  db.exec('UPDATE agents SET visibility = \'public\' WHERE owner_user_id IS NULL')
  db.exec('UPDATE teams SET visibility = \'public\' WHERE owner_user_id IS NULL')
  // 运维日志(OpsLog)维度列:既有库补列(新库由上方 DDL 直建)
  migrateAddColumn(db, 'audit_log', 'line_id', 'TEXT NOT NULL DEFAULT \'\'')
  migrateAddColumn(db, 'audit_log', 'product_id', 'TEXT NOT NULL DEFAULT \'\'')
  migrateAddColumn(db, 'audit_log', 'recipe_id', 'TEXT NOT NULL DEFAULT \'\'')
  migrateAddColumn(db, 'audit_log', 'kind', 'TEXT NOT NULL DEFAULT \'\'')
  migrateAddColumn(db, 'audit_log', 'summary', 'TEXT NOT NULL DEFAULT \'\'')
  // 2026-10-08 写控 ACK 鉴定:严重级列(info/warn/error;既有库补列,历史行按 info 语义)
  migrateAddColumn(db, 'audit_log', 'level', 'TEXT NOT NULL DEFAULT \'info\'')
  // 2026-10-19 产线日志显式域标识(scope=line|system;老库按 line_id 回填并强制不变量)
  migrateAuditScopeColumn(db)
  // 2026-10-19 产线日志查询索引(必须在补列之后:老库缺列时建索引会中断初始化)
  migrateAuditQueryIndexes(db)
  migrateMissingForeignKeys(db)
  // Run after legacy task-table rebuilds so guardrail metadata and its index survive upgrades.
  migrateAgentTeamTaskQueueColumns(db)
  migrateAgentTeamExecutionLeaseColumns(db)
  migrateAgentTeamTaskGuardrails(db)
  migrateDropOwnerFks(db)
  // Workspace card personalization is additive; create it after any legacy Workspace rebuild.
  ensureWorkspaceDisplaySettingsTable(db)
  // R33 工作区运行时设置(记忆作用域/知识库/指令;owner-scoped,运行期服务端强制)+ 会话绑定列。
  ensureWorkspaceSettingsTable(db)
  migrateSessionWorkspaceColumn(db)
  // R34 资料空间：只建新表/索引/触发器（additive），旧库行为不变。
  migrateKnowledgeSpaces(db)
  // tasks rebuild 会丢索引；重建后再补一次项目索引（幂等）。
  ensureProjectIndexes(db)
  ensureSessionIndexes(db)
  ensureExperienceIndexes(db)
  // RSI 改进提案表(WP-D2)；只建表不重建,幂等
  migrateImprovementProposals(db)
  // RSI Harness Profile 版本表(WP-B1)；只建表不重建,幂等
  migrateHarnessProfiles(db)
  // RSI 配对评测台账(2026-11-10 bench 门 provenance)；只建表/补列,幂等
  migrateHarnessBenchRuns(db)
  // RSI 元层成效表(WP-C3)；只建表不重建,幂等
  migrateImprovementActions(db)
  // RSI 独立回读验证表(WP-C1)；只建表不重建,幂等
  migrateBlindVerifications(db)
  migrateGroupChatV17(db)
  migrateChannelModeColumn(db)
  migrateSessionChannelModeColumn(db)
  migrateAmlTwinProviderColumns(db)
  migrateAmlModelIdentityColumns(db)
  migrateAmlChannelOptimizationColumns(db)
  // 产线 Co-Pilot P2:审批历史结构化载荷列(payload_json/choice;既有库补列,新库 DDL 已含)
  migrateApprovalPayloadColumns(db)
  // v27:数据分析报告人工修订列(updated_*;既有库补列,新库 DDL 已含)
  migrateAnalysisEditColumns(db)
  // v29:Optimizer/Process Model 地基列(工件类型判别、谱系引用、legacy 标记)
  migrateOptimizerFoundationColumns(db)
  // v30:双驱动收敛列(下发状态机/谱系/多工况 hash/资格谱系;总计划 SW2–SW5)
  migrateDualDriveColumns(db)
  // 批次 I(2026-11-27):访问策略列必须在 legacy channels 重建（migrateLegacySchema）之后补，
  // 否则重建会丢列；放这里保证 fresh/旧库/二次启动列集一致。
  migrateMemoryAccessMode(db)
  // v31(WP3):agent token 轮换宽限列(prev_token/prev_token_until;既有库补列)
  migrateAgentTokenGraceColumns(db)
  // v33(2026-10-28):频道执行模式列(observe/manual/auto;NULL 按 auto 中性生效,零行为变化)
  migrateChannelExecutionModeColumn(db)
  // P3-4(2026-11-01):steer 失败重投上限 —— messages.attempts 列(重投 +1,≥3 → dead)
  migrateAddColumn(db, 'messages', 'attempts', 'INTEGER NOT NULL DEFAULT 0')
  migrateAddColumn(db, 'messages', 'claim_token', 'TEXT')
  holdLegacyActiveTasks(db)
  // v32(ONT):Profile 冻结本体引用摘要(缺省 [] = 无本体约束域;只前滚,不回填)
  migrateAddColumn(db, 'optimizer_profiles', 'ontology_refs_json', 'TEXT NOT NULL DEFAULT \'[]\'')
  // R33 Stream D:once 计划列(scheduled_tasks.run_at)+ 用户通知 webhook 偏好表(幂等)
  migrateScheduleOnceColumns(db)
  ensureUserNotificationPrefsTable(db)
  seedDefaultWorkshopData(db)
}

/**
 * v17 迁移:群聊/成员/HITL 相关列与不变量回填。
 *
 * 规则(主计划 §3.1 / §13.7):
 * - 既有 owner 非 NULL 的 Channel 一律 private + owner_approve + owner_only + chat_enabled=0,
 *   即**默认不改变任何既有可见性/权限行为**。
 * - owner 为 NULL 的遗留 Channel 同样保持 private + chat_enabled=0:不能被自动变成公开群聊;
 *   必须由 admin 显式认领(写 owner_user_id)后再由 owner 开启群聊。
 * - 每个 owner 非 NULL 的 Channel 必须恰好一条 active owner 成员记录(缺失则补写)。
 */
