/**
 * R70 调控历史（TuningRecordV1）类型。
 *
 * 事件账是事实源；record_json 只是可重建投影。投影字段保留来源与未知口径，
 * 不把处置（keep/rollback）、链路 ACK 与统计效果互相替代。
 */
import type { RecipeDaqWindow, RecipeParam } from '@/shared/dcw-protocol'

export type TuningKind = 'trial' | 'apply' | 'update' | 'rollback' | 'direct'
export type TuningTrigger = 'agent' | 'user' | 'system'
export type TuningOrigin = 'proposal' | 'sweep' | 'normal' | 'recovery' | 'legacy'
export type TuningEnvironment = 'sil' | 'production' | 'unknown'
export type TuningOutcome = 'improved' | 'degraded' | 'no_resolvable_effect' | 'inconclusive' | 'unassessed'
export type TuningCompleteness = 'complete' | 'partial' | 'legacy'
export type TuningStatus = 'pending' | 'dispatched' | 'judged' | 'rolled-back' | 'closed' | 'failed' | 'unknown' | 'superseded'

export type DefinitionStatus = 'not_applicable' | 'unchanged' | 'committed' | 'failed' | 'unknown'
export type ExecutionStatus = 'not_applicable' | 'not_sent' | 'pending' | 'accepted' | 'partial' | 'failed' | 'unknown'
export type VerificationStatus = 'not_applicable' | 'verified' | 'unverified' | 'mismatch' | 'partial' | 'unknown'

export interface TuningParamSnapshot {
  nodeId: string
  nodeName?: string
  templateRef?: string
  value: number
  min?: number | null
  max?: number | null
  stepLimit?: number | null
}

export interface TuningWindowSnapshot {
  nodeId: string
  min?: number | null
  max?: number | null
}

export interface TuningConditionSnapshot {
  params: TuningParamSnapshot[]
  windows: TuningWindowSnapshot[]
}

export interface TuningChange {
  nodeId: string
  nodeName?: string
  templateRef?: string
  unit?: string
  fromValue: number | null
  /** 单点写前来源；旧档案和配方差异无此字段。 */
  fromSource?: 'readback' | 'setpoint' | null
  toValue: number
  delta: number | null
  min?: number | null
  max?: number | null
  stepLimit?: number | null
}

export interface TuningAttempt {
  attemptId: string | null
  nodeId: string | null
  nodeName?: string
  templateRef?: string
  requestedValue: number
  baselineValue?: number | null
  baselineSource?: TuningChange['fromSource']
  actualValue?: number | null
  readbackValue?: number | null
  transportAck?: string | null
  independentReadback?: boolean | null
  ok: boolean
  status: 'not_sent' | 'accepted' | 'verified' | 'unverified' | 'failed' | 'unknown'
  message?: string
  runId?: string | null
  at?: string
}

export interface TuningDispatch {
  at: string
  total: number
  verified: number
  unverified: number
  failed: number
  runIds: string[]
  approvalIds: string[]
  perNode: TuningAttempt[]
}

export interface TuningAssessment {
  interventionId?: string
  targetNodeId?: string | null
  targetMetric?: string | null
  windowSeconds?: number | null
  windowStartMs?: number | null
  windowEndMs?: number | null
  baselineMean?: number | null
  postMean?: number | null
  effect?: number | null
  ciLow?: number | null
  ciHigh?: number | null
  mde?: number | null
  sampleCount?: number | null
  preSampleCount?: number | null
  postSampleCount?: number | null
  dataQuality?: string | null
  evidenceStatus?: string | null
  statisticalVerdict: string
  method?: string | null
}

export interface TuningJudgment {
  id: string
  optRecordId?: string
  interventionId?: string
  nodeId?: string
  nodeName?: string
  verdict: 'keep' | 'rollback' | 'uncertain'
  reason: string
  by: 'agent' | 'system' | 'user'
  actor: string
  at: string
  assessment?: TuningAssessment | null
}

export interface TuningExpected {
  targetNodeId?: string | null
  targetMetric?: string | null
  direction?: 'increase' | 'decrease' | 'band' | null
  mde?: number | null
  lower?: number | null
  upper?: number | null
}

export interface TuningHistoryRef {
  lookupId?: string
  recordId?: string
}

export interface TuningLesson {
  text: string
  by: 'agent' | 'user' | 'system'
  actor: string
  at: string
  clientRequestId?: string
}

export interface TuningRefs {
  runIds: string[]
  approvalIds: string[]
  optRecordIds: string[]
  interventionIds: string[]
  claimIds: string[]
  memoryIds: string[]
  reportIds: string[]
  nodeIds: string[]
  proposalId?: string | null
  improvementProposalId?: string | null
}

export interface TuningJudgeSummary {
  keep: number
  rollback: number
  uncertain: number
  pending: number
  latest?: { verdict: string, reason: string, at: string } | null
}

export interface TuningActor {
  by: TuningTrigger
  actor: string
  actorName?: string
}

export interface TuningRecordV1 {
  id: string
  schemaVersion: 1
  kind: TuningKind
  trigger: TuningTrigger
  origin: TuningOrigin
  lineId: string
  productId: string
  recipeId: string
  recipeName: string
  environment: TuningEnvironment
  channelId?: string
  sessionId?: string
  taskId?: string
  actor?: TuningActor
  lineRunId?: string | null
  contextSegmentId?: string | null
  conditionId?: string | null
  baseRecipeVersion: number | null
  dispatchRecipeVersion: number | null
  resultRecipeVersion: number | null
  conditionKey: string | null
  conditionLabel: string
  conditionSnapshot: TuningConditionSnapshot
  changes: TuningChange[]
  hypothesis: string
  rationale: string
  expected?: TuningExpected | null
  historyRefs?: TuningHistoryRef[]
  /** 此动作是否包含独立设备执行阶段（定义-only update/rollback 为 false；rollback+dispatch 为 true） */
  executionRequired?: boolean
  definitionStatus: DefinitionStatus
  executionStatus: ExecutionStatus
  verificationStatus: VerificationStatus
  dispatch: TuningDispatch | null
  judgments: TuningJudgment[]
  assessments: TuningAssessment[]
  judgeSummary: TuningJudgeSummary
  outcome: TuningOutcome
  completeness: TuningCompleteness
  lessons: TuningLesson[]
  refs: TuningRefs
  links?: {
    derivedFromRecordId?: string | null
    rollbackOfRecordId?: string | null
    appliedByRecordId?: string | null
    updatedByRecordId?: string | null
    supersededByRecordId?: string | null
  }
  status: TuningStatus
  sourceEventKey: string
  createdAt: string
  updatedAt: string
  closedAt?: string | null
  rolledBack?: boolean
  /** 列表/详情保留可追溯的事实时间（UTC） */
  dispatchedAt?: string | null
}

export interface BeginTuningActionInput {
  actionId?: string
  kind: TuningKind
  trigger?: TuningTrigger
  origin?: TuningOrigin
  lineId: string
  productId: string
  recipeId: string
  recipeName?: string
  environment?: TuningEnvironment
  channelId?: string
  sessionId?: string
  taskId?: string
  actor?: TuningActor
  lineRunId?: string | null
  contextSegmentId?: string | null
  conditionId?: string | null
  baseRecipeVersion?: number | null
  dispatchRecipeVersion?: number | null
  resultRecipeVersion?: number | null
  baselineParams?: RecipeParam[] | TuningParamSnapshot[]
  windows?: RecipeDaqWindow[] | TuningWindowSnapshot[]
  changes?: TuningChange[]
  hypothesis?: string
  rationale?: string
  expected?: TuningExpected | null
  historyRefs?: TuningHistoryRef[]
  executionRequired?: boolean
  sourceEventKey?: string
  proposalId?: string | null
  links?: TuningRecordV1['links']
  definitionStatus?: DefinitionStatus
  createdAt?: string
}

export interface TuningEventInput {
  actionId: string
  type: string
  sourceId: string
  occurredAt?: string
  payload: Record<string, unknown>
}

export interface TuningEventRow {
  event_seq: number
  event_key: string
  action_id: string
  source_id: string
  type: string
  occurred_at: string
  written_at: string
  payload_json: string
}

export interface TuningRecordSummary {
  id: string
  kind: TuningKind
  trigger: TuningTrigger
  origin: TuningOrigin
  lineId: string
  productId: string
  recipeId: string
  recipeName: string
  environment: TuningEnvironment
  channelId: string
  sessionId: string
  taskId: string
  baseRecipeVersion: number | null
  dispatchRecipeVersion: number | null
  resultRecipeVersion: number | null
  conditionKey: string | null
  conditionLabel: string
  hypothesis: string
  rationale: string
  changes: TuningChange[]
  outcome: TuningOutcome
  completeness: TuningCompleteness
  status: TuningStatus
  judgeSummary: TuningJudgeSummary
  dispatchSummary: { verified: number, unverified: number, failed: number, total: number, at: string } | null
  createdAt: string
  updatedAt: string
  closedAt: string | null
}

export interface TuningHistoryPage {
  items: TuningRecordSummary[]
  nextCursor: string | null
  total: number
  conditions: Array<{ conditionKey: string, conditionLabel: string, count: number }>
}

export interface TuningQueryInput {
  lineId: string
  productId: string
  recipeId: string
  environment?: TuningEnvironment
  channelId?: string
  nodeId?: string
  conditionKey?: string
  includeOtherConditions?: boolean
  currentConditionKey?: string | null
  kind?: TuningKind
  outcome?: TuningOutcome
  since?: string
  from?: string
  to?: string
  limit?: number
  cursor?: string | null
  detail?: 'brief' | 'full'
}
