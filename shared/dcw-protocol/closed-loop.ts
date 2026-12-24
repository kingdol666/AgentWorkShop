/**
 * 调控闭环:写入来源/台账/Agent 优化记录与广播载荷
 * (由 shared/dcw-protocol.ts 按职责拆出;内容逐行原文搬运)
 */

// ================================================================
// 调控闭环:参数账本 + Agent 优化记录(RecipeRollBack 体系)
// ================================================================

/** 写来源(账本/优化记录的身份分类) */
export type DcwWriteSource = 'manual' | 'recipe' | 'agent' | 'rollback'

/** L3 判据操作枚举(§5.1 契约;旧符号 >/>=/</<=/= 由写入侧归一映射) */
export type CriterionOp = 'gt' | 'lt' | 'ge' | 'le' | 'eq'
/** 判据来源上下文:探索激励 / 配方参数 / RSI 配置 / 假设;无上下文为 null */
export type CriterionBasis = 'explore' | 'recipe' | 'rsi-config' | 'hypothesis'
/** 优化方向(新键;与 op 双写) */
export type CriterionDirection = 'min' | 'max' | 'band'

/**
 * L3 判据(干预台账 criterion_json 的结构化协议)。
 * threshold/mde 缺失保持 null —— 禁止填 0 或臆造阈值;无判读上下文的路径落 null。
 */
export interface DcwWriteCriterion {
  /** 被调控或判读目标节点(必填,字符串) */
  metric: string
  op: CriterionOp
  threshold: number | null
  mde: number | null
  basis: CriterionBasis | null
  direction?: CriterionDirection
  targetValue?: number | null
}

/** write() 第 4 参:账本与优化记录的身份信息 */
export interface DcwWriteMeta {
  source: DcwWriteSource
  /** userId / agentId / 'system' */
  actor: string
  /** 呈现用名(运维日志 summary;缺省回退 actor) */
  actorName?: string
  /** Agent 优化任务关联(尽力而为) */
  taskId?: string
  /** Agent 判定假设(作业环第 3 步声明) */
  hypothesis?: string
  /** 本次写入的判读目标节点(探索激励等带判读上下文的路径;干预台账据此进入 pending 收口门) */
  targetNodeId?: string
  /** 判读窗长(ms;与 targetNodeId 配套,缺省由台账回退默认窗) */
  settleMs?: number
  /** 精确关联触发本次 Agent 写入的人工审批记录 */
  approvalId?: string
  /** 触发写入的 Channel(v34 干预台账归因;manual/recipe 等无频道路径缺省为空) */
  channelId?: string
  /** 触发写入的会话（批次 N：操作追溯的 session 维度；非授权依据） */
  sessionId?: string
  /** 参数建议归因（批次 M；只记录，不改变治理链） */
  proposalId?: string
  /** 参数建议涉及的节点集（共变/混杂判定用） */
  proposalNodeIds?: string[]
  /** 写入发生时频道的生效执行模式(observe/manual/auto;2026-10-28 三模式台账口径,事后审计用) */
  executionMode?: 'observe' | 'manual' | 'auto'
  /** D8 基准消融臂(仅 AW_BENCH_MODE=1 时被 write() 识别;生产模式恒忽略) */
  benchArm?: 'no-interlock' | 'no-readback' | 'ungated'
  /** 安全控制字写入(如产线停线 MW0=0):非探索性设定值,豁免单步/间隔/保持窗等探索护栏;量程与审计仍走咽喉点 */
  controlCommand?: boolean
  /** R42：人类已批准的超限例外（仅人类手动执行路径由服务端注入；agent/auto 不得设置） */
  exceptionId?: string
  exceptionActor?: string
  exceptionRecipeId?: string
  exceptionRecipeVersion?: number
  exceptionParams?: Array<{ nodeId: string, value: number }>
  /** L3 判据(§5.1);无判读上下文为 null,不得臆造 */
  criterion?: DcwWriteCriterion | null
}

/** 参数变更锚点(append-only 账本;参数全量在册的最小单元) */
export interface DcwJournalAnchor {
  id: string
  lineId: string
  nodeId: string
  /** 写前值(物理量纲;null = 无基线首写) */
  prevValue: number | null
  newValue: number
  source: DcwWriteSource
  actor: string
  recipeRunId?: string | null
  recordId?: string
  approvalId?: string
  taskId?: string
  at: string
}

/** 优化记录的通道聚合快照(口径与 runData 一致) */
export interface OptimizationChannelMetrics {
  daqNodeId: string
  ch: string
  unit: string
  latest: number | null
  avg: number | null
  min: number | null
  max: number | null
  cnt: number
  /** 窗口内越配方监控窗采样数;-1 = 不可判(无监控窗/无活动配方) */
  breaches: number
}

export interface OptimizationMetrics {
  at: string
  fromMs: number
  toMs: number
  channels: OptimizationChannelMetrics[]
  degraded?: boolean
}

export type OptimizationStatus
  = 'open'
    | 'judged'
    | 'judged-keep'
    | 'rolled-back'
    | 'superseded'
    | 'superseded-manual'
    | 'closed-line-stop'

export type OptimizationVerdict = 'keep' | 'rollback' | 'uncertain'

/** step 判定(Agent / 系统 / 用户三路;谁判的必须入册) */
export interface OptimizationJudge {
  by: 'agent' | 'system' | 'user'
  actor: string
  verdict: OptimizationVerdict
  reason: string
  at: string
}

/**
 * Agent 优化记录 = 一次调控 step 的完整档案:
 * 设定(参数 from→to)→ 窗口数据(setAt→closedAt 数采聚合,窗口归属制)→ 判定(judge)。
 * 开于设定、闭于下次设定/判定回退/停线 —— 「距离下次优化之间的数采数据」即 windowAgg。
 */
export interface OptimizationRecord {
  id: string
  lineId: string
  nodeId: string
  nodeName: string
  /** 关联配方(该线活动 run 的 recipeId;无活动批次为 null) */
  recipeId: string | null
  agentId?: string
  taskId?: string
  /** 触发写入的 Channel（同频道新试验可合法接管旧 open 记录；旧数据无此字段） */
  channelId?: string
  /** 触发本次写入的配方批次(rr-*;trial/apply 的 runId,判定 keep 时据此回指 lastGood) */
  recipeRunId?: string | null
  /** 关联的干预台账行 id(写咽喉全路径单点入册) */
  interventionId?: string
  hypothesis: string
  params: Array<{ nodeId: string, templateRef: string, from: number | null, to: number }>
  setAt: string
  closedAt?: string
  closedBy?: 'superseded' | 'superseded-manual' | 'line-stop' | 'judged'
  status: OptimizationStatus
  judge: OptimizationJudge | null
  anchorId: string
  /** 设定前基线聚合(近 baselineMs 窗) */
  baseline?: OptimizationMetrics
  /** [setAt → closedAt] 全窗聚合(窗口归属制;异步补齐) */
  windowAgg?: OptimizationMetrics
  aggPending?: boolean
  /** 回退来源记录(回退产生的新记录回指原记录) */
  rollbackOf?: string
  rollbackAnchorId?: string
  policy: 'auto_rollback' | 'approve_rollback' | 'observe_only'
  evaluatedAt?: string
  createdAt: string
}

/** 节点参数台账(三值对照 + 在册历史;一次读全) */
export interface DcwParamLedger {
  nodeId: string
  nodeName: string
  current: number | null
  recipeTarget: number | null
  lastGood: number | null
  journal: DcwJournalAnchor[]
  records: OptimizationRecord[]
}

/** dcw.optimization.changed 帧载荷 */
export interface AepDcwOptimizationChange {
  event: 'opened' | 'judged' | 'closed' | 'rolled-back'
  record: OptimizationRecord
}
