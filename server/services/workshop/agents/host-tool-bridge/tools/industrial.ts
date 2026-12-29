/**
 * 工业工具族(my_industrial_nodes / aml_* / dcw_* / param_* / daq_* / ops_log / recipe_* / line_context / analysis_*)。
 *
 * 原 dispatchHostTool 首个 switch 的 26 个转发分支按行搬运到本模块:每个分支都只是
 * 「按 agentId 查绑定与节点后转交 industrial 模块的同名函数」,因此把闭包捕获的
 * (identity.agentId, args) 收敛为显式参数,并整理成「工具名 → 处理器」一张表。
 * 工具名集合与处理器表同源(INDUSTRIAL_TOOL_NAMES 由表键导出),不会出现有名字无处理器的分支。
 *
 * 该族**不依赖 workspace**,由 dispatch 在 workspace 门控之前分流(保持原分发顺序)。
 */
import type { ChannelSessionExecutionScope, HostToolResult } from '../types'
import type { DaqQueryExecutionScope } from '../../industrial/daq-tools'
import { toolLineStart, toolLineStop, toolLineStatus, toolAmlDatasetBuild, toolAmlDatasetStats, toolAmlJobCancel, toolAmlJobLogs, toolAmlJobStatus, toolAmlJobSubmit, toolAmlLeaderboard, toolAmlModelFind, toolAmlModelPromote, toolAmlModelReference, toolAmlModelAnnotate, toolAmlNodeCatalog, toolAmlTrainingPlanCreate, toolAmlTrainingPlanList, toolAmlTrainingPlanTrain, toolDaqExport, toolDaqFrames, toolDaqQuery, toolDcwControl, toolDcwJudge, toolDcwJournal, toolDcwRollback, toolLineContext, toolMesBridge, toolMesCatalog, toolMesDatasetRead, toolMesDatasets, toolMesExport, toolMesFetch, toolMyIndustrialNodes, toolOpsLog, toolParamControl, toolRecipeApply, toolRecipeCatalog, toolRecipeCreate, toolRecipeLog, toolRecipeRollback, toolRecipeTrial, toolRecipeUpdate, toolRecipeVersions, toolOptimizationExplore, toolDaqIdentifiability, toolInterventionHistory, toolTwinProviderCatalog, toolTwinSceneDiscover, toolTwinSceneCompile, toolTwinSceneFreeze, toolTwinSceneRead, toolTwinPhysicsSpecDraft, toolTwinPhysicsSpecValidate, toolTwinPhysicsSpecCompile, toolTwinSnapshotCreate, toolTwinTrialRun, toolMpcOptimize, toolTwinGateEvaluate, toolTwinBayesOptimize, toolTwinCalibrationRequest, toolAnalysisSave, toolAnalysisQuery } from '../../industrial'

import { toolExpCollect } from '../../industrial/exp-tools'
import { toolRecipePropose } from '../../industrial/recipe-propose-tools'
import { toolAmlActivity } from '../../industrial/aml-activity'
import { toolOptimizerCancel, toolOptimizerCapabilities, toolOptimizerPlanGet, toolOptimizerProfilePropose, toolOptimizerSolve, toolOptimizerStatus } from '../../industrial/optimizer-tools'
import { toolIndustrialResources } from '../../industrial/resources-tools'
import { toolOntologyCompilePreview, toolOntologyDraftAutofix, toolOntologyDraftCreate, toolOntologyDraftUpdate, toolOntologyDraftValidate, toolOntologyNodeNeighbors, toolOntologyPublishPropose, toolOntologyRuleExplain, toolOntologySceneInspect, toolOntologyVersionCompare } from '../../industrial/ontology-tools'
import { toolOperationProvenance } from '../../industrial/provenance-tools'
import { toolDaqWaitStable } from '../../industrial/stability-tools'
import { toolParamExperienceQuery } from '../../industrial/param-experience-tools'
import { toolTuningHistoryQuery } from '../../industrial/tuning-history-tools'
import { toolParamProposal } from '../../industrial/parameter-tools'
import { toolCustomApiQuery } from '../../industrial/custom-api-tools'

type IndustrialToolHandler = (agentId: string, args: Record<string, unknown>, channelId?: string, sessionScope?: ChannelSessionExecutionScope, workspaceRoot?: string) => Promise<HostToolResult>

/** 无产品快照的项目会话沿用配方绑定与审批，仅保留可信会话 ID 用于历史回执及写账。 */
function recipeSessionArgs(scope?: ChannelSessionExecutionScope): [snapshot: ChannelSessionExecutionScope | undefined, historySessionId: string | undefined] {
  return [scope?.productId === '' ? undefined : scope, scope?.sessionId]
}

/** 工具名 → 转发处理器(顺序与原 dispatch 首个 switch 的分支顺序一致) */
const INDUSTRIAL_HANDLERS = new Map<string, IndustrialToolHandler>([
  ['my_industrial_nodes', agentId => toolMyIndustrialNodes(agentId)],
  // WP6:绑定面按需分页查询(工具描述折叠后的配套读面;只读、无引用参数)
  ['industrial_resources', (agentId, args) => toolIndustrialResources(agentId, args)],
  ['aml_node_catalog', agentId => toolAmlNodeCatalog(agentId)],
  ['aml_dataset_build', (agentId, args) => toolAmlDatasetBuild(agentId, args as Parameters<typeof toolAmlDatasetBuild>[1])],
  ['aml_dataset_stats', (agentId, args) => toolAmlDatasetStats(agentId, args as Parameters<typeof toolAmlDatasetStats>[1])],
  ['aml_job_submit', (agentId, args) => toolAmlJobSubmit(agentId, args as Parameters<typeof toolAmlJobSubmit>[1])],
  ['aml_job_status', (agentId, args) => toolAmlJobStatus(agentId, args as Parameters<typeof toolAmlJobStatus>[1])],
  ['aml_job_logs', (agentId, args) => toolAmlJobLogs(agentId, args as Parameters<typeof toolAmlJobLogs>[1])],
  ['aml_job_cancel', (agentId, args) => toolAmlJobCancel(agentId, args as Parameters<typeof toolAmlJobCancel>[1])],
  ['aml_leaderboard', (agentId, args) => toolAmlLeaderboard(agentId, args as Parameters<typeof toolAmlLeaderboard>[1])],
  ['aml_model_find', (agentId, args) => toolAmlModelFind(agentId, args as Parameters<typeof toolAmlModelFind>[1])],
  ['aml_model_promote', (agentId, args) => toolAmlModelPromote(agentId, args as Parameters<typeof toolAmlModelPromote>[1])],
  ['aml_model_reference', (agentId, args) => toolAmlModelReference(agentId, args as Parameters<typeof toolAmlModelReference>[1])],
  ['aml_model_annotate', (agentId, args) => toolAmlModelAnnotate(agentId, args as Parameters<typeof toolAmlModelAnnotate>[1])],
  ['aml_training_plan_list', (agentId, args) => toolAmlTrainingPlanList(agentId, args)],
  ['aml_training_plan_create', (agentId, args) => toolAmlTrainingPlanCreate(agentId, args as Parameters<typeof toolAmlTrainingPlanCreate>[1])],
  ['aml_training_plan_train', (agentId, args) => toolAmlTrainingPlanTrain(agentId, args as Parameters<typeof toolAmlTrainingPlanTrain>[1])],
  ['twin_provider_catalog', (agentId, args) => toolTwinProviderCatalog(agentId, args)],
  ['twin_scene_discover', (agentId, args) => toolTwinSceneDiscover(agentId, args)],
  ['twin_scene_compile', (agentId, args) => toolTwinSceneCompile(agentId, args)],
  ['twin_scene_freeze', (agentId, args) => toolTwinSceneFreeze(agentId, args)],
  ['twin_physics_spec_draft', (agentId, args) => toolTwinPhysicsSpecDraft(agentId, args)],
  ['twin_physics_spec_validate', (agentId, args) => toolTwinPhysicsSpecValidate(agentId, args)],
  ['twin_physics_spec_compile', (agentId, args) => toolTwinPhysicsSpecCompile(agentId, args)],
  ['twin_scene_read', (agentId, args) => toolTwinSceneRead(agentId, args)],
  ['twin_snapshot_create', (agentId, args) => toolTwinSnapshotCreate(agentId, args)],
  ['twin_trial_run', (agentId, args) => toolTwinTrialRun(agentId, args)],
  ['mpc_optimize', (agentId, args) => toolMpcOptimize(agentId, args)],
  ['twin_gate_evaluate', (agentId, args) => toolTwinGateEvaluate(agentId, args)],
  ['twin_calibration_request', (agentId, args) => toolTwinCalibrationRequest(agentId, args)],
  ['optimization_explore', (agentId, args, channelId, sessionScope) => toolOptimizationExplore(agentId, args as Parameters<typeof toolOptimizationExplore>[1], channelId, sessionScope)],
  ['twin_bayes_optimize', (agentId, args) => toolTwinBayesOptimize(agentId, args)],
  ['dcw_control', (agentId, args, channelId) => toolDcwControl(agentId, args as { node_id?: string, value?: number | string, hypothesis?: string, task_id?: string }, channelId)],
  ['param_control', (agentId, args, channelId) => toolParamControl(agentId, args as { param?: string, value?: number | string, hypothesis?: string, task_id?: string, line_id?: string }, channelId)],
  ['daq_query', (agentId, args, _channelId, sessionScope) => toolDaqQuery(agentId, args as Parameters<typeof toolDaqQuery>[1], sessionScope as DaqQueryExecutionScope | undefined)],
  ['daq_wait_stable', (agentId, args, _channelId, sessionScope) => toolDaqWaitStable(agentId, args as Parameters<typeof toolDaqWaitStable>[1], sessionScope as DaqQueryExecutionScope | undefined)],
  ['daq_export', (agentId, args, _channelId, sessionScope, workspaceRoot) => toolDaqExport(agentId, args as Parameters<typeof toolDaqExport>[1], sessionScope, workspaceRoot)],
  ['daq_frames', (agentId, args, _channelId, sessionScope) => toolDaqFrames(agentId, args as Parameters<typeof toolDaqFrames>[1], sessionScope)],
  // P1/P2(科学探索计划):可辨识性预检与干预台账查询(全只读)
  ['daq_identifiability', (agentId, args) => toolDaqIdentifiability(agentId, args as Parameters<typeof toolDaqIdentifiability>[1])],
  ['intervention_history', (agentId, args) => toolInterventionHistory(agentId, args as Parameters<typeof toolInterventionHistory>[1])],
  // 批次 N3:操作+数采全量追溯(只读;设定/上下文/DAQ 前后值/判定/拒绝尝试)
  ['operation_provenance', (agentId, args, _channelId, sessionScope) => toolOperationProvenance(agentId, args as Parameters<typeof toolOperationProvenance>[1], sessionScope as DaqQueryExecutionScope | undefined)],
  ['param_experience_query', (agentId, args, _channelId, sessionScope) => toolParamExperienceQuery(agentId, args as Parameters<typeof toolParamExperienceQuery>[1], sessionScope as DaqQueryExecutionScope | undefined)],
  ['tuning_history_query', (agentId, args, channelId, sessionScope) => toolTuningHistoryQuery(agentId, args, { channelId, sessionScope: sessionScope ?? null })],
  ['param_proposal', (agentId, args, _channelId, sessionScope) => toolParamProposal(agentId, args as Parameters<typeof toolParamProposal>[1], sessionScope as DaqQueryExecutionScope | undefined)],
  ['dcw_judge', (agentId, args) => toolDcwJudge(agentId, args as Parameters<typeof toolDcwJudge>[1])],
  ['dcw_rollback', (agentId, args) => toolDcwRollback(agentId, args as { record_id?: string, node_id?: string, to?: string })],
  ['dcw_journal', (agentId, args) => toolDcwJournal(agentId, args as { node_id?: string, recipe_id?: string, limit?: number | string })],
  ['ops_log', (agentId, args) => toolOpsLog(agentId, args as Parameters<typeof toolOpsLog>[1])],
  // 显式别名:line_log 与 ops_log 同一 handler,便于 Agent 直接把「产线日志」与产线对象关联
  ['line_log', (agentId, args) => toolOpsLog(agentId, args as Parameters<typeof toolOpsLog>[1])],
  ['recipe_log', (agentId, args) => toolRecipeLog(agentId, args as Parameters<typeof toolRecipeLog>[1])],
  ['recipe_catalog', (agentId, args) => toolRecipeCatalog(agentId, args as Parameters<typeof toolRecipeCatalog>[1])],
  ['recipe_create', (agentId, args, _channelId, sessionScope) => toolRecipeCreate(agentId, args as Parameters<typeof toolRecipeCreate>[1], recipeSessionArgs(sessionScope)[0])],
  ['line_context', (agentId, args) => toolLineContext(agentId, args as { line_id?: string })],
  ['recipe_versions', (agentId, args) => toolRecipeVersions(agentId, args as { recipe_id?: string, limit?: number | string })],
  ['recipe_update', (agentId, args, _channelId, sessionScope) => toolRecipeUpdate(agentId, args as Parameters<typeof toolRecipeUpdate>[1], ...recipeSessionArgs(sessionScope))],
  ['recipe_rollback', (agentId, args, _channelId, sessionScope) => toolRecipeRollback(agentId, args as Parameters<typeof toolRecipeRollback>[1], ...recipeSessionArgs(sessionScope))],
  ['recipe_trial', (agentId, args, _channelId, sessionScope) => toolRecipeTrial(agentId, args as Parameters<typeof toolRecipeTrial>[1], ...recipeSessionArgs(sessionScope))],
  ['recipe_apply', (agentId, args, _channelId, sessionScope) => toolRecipeApply(agentId, args as Parameters<typeof toolRecipeApply>[1], ...recipeSessionArgs(sessionScope))],
  ['mes_catalog', (agentId, args) => toolMesCatalog(agentId, args as Parameters<typeof toolMesCatalog>[1])],
  ['mes_fetch', (agentId, args) => toolMesFetch(agentId, args as Parameters<typeof toolMesFetch>[1])],
  ['mes_bridge', (agentId, args) => toolMesBridge(agentId, args as Parameters<typeof toolMesBridge>[1])],
  ['mes_export', (agentId, args, _channelId, _sessionScope, workspaceRoot) => toolMesExport(agentId, args as Parameters<typeof toolMesExport>[1], workspaceRoot)],
  ['mes_dataset_read', (agentId, args) => toolMesDatasetRead(agentId, args as Parameters<typeof toolMesDatasetRead>[1])],
  ['mes_datasets', (agentId, args) => toolMesDatasets(agentId, args as Parameters<typeof toolMesDatasets>[1])],
  ['exp_collect', (agentId, args, _channelId, sessionScope) => toolExpCollect(agentId, args as { line_id?: string, lineId?: string }, sessionScope ? { sessionId: sessionScope.sessionId } : undefined)],
  // 产线 Co-Pilot P2(诊断工程师下发面):整包方案审批 + AML 活动硬闸自查
  ['recipe_propose', (agentId, args, _channelId, sessionScope) => toolRecipePropose(agentId, args as Parameters<typeof toolRecipePropose>[1], ...recipeSessionArgs(sessionScope))],
  ['line_start', (agentId, args, channelId) => toolLineStart(agentId, args as Parameters<typeof toolLineStart>[1], channelId)],
  ['line_stop', (agentId, args, channelId) => toolLineStop(agentId, args as Parameters<typeof toolLineStop>[1], channelId)],
  ['line_status', (agentId, args, channelId) => toolLineStatus(agentId, args as Parameters<typeof toolLineStatus>[1], channelId)],
  ['aml_activity', (agentId, args) => toolAmlActivity(agentId, args as { line_id?: string })],
  // 数据分析系统:分析结果留痕台账(save 可写台账(非产线写);query 查历史留痕)
  ['analysis_save', (agentId, args, channelId) => toolAnalysisSave(agentId, args as Parameters<typeof toolAnalysisSave>[1], channelId)],
  ['analysis_query', (agentId, args) => toolAnalysisQuery(agentId, args as Parameters<typeof toolAnalysisQuery>[1])],
  // Optimizer(零写设备;绑定/资格/工况逐次重校验在 dispatch + verify + manager)
  ['optimizer_capabilities', agentId => toolOptimizerCapabilities(agentId)],
  ['optimizer_solve', (agentId, args) => toolOptimizerSolve(agentId, args)],
  ['optimizer_status', (agentId, args) => toolOptimizerStatus(agentId, args)],
  ['optimizer_cancel', (agentId, args) => toolOptimizerCancel(agentId, args)],
  // 模型采纳(OW-adopt):Agent 发起 Profile 新版本采纳提议,HITL 批准后发布+重绑
  ['optimizer_profile_propose', (agentId, args) => toolOptimizerProfilePropose(agentId, args)],
  // 本体工具族(ONT):只读子图/邻接/起草/校验/解释/编译预览/提议发布/版本比较/草稿内容写
  ['ontology_scene_inspect', (agentId, args) => toolOntologySceneInspect(agentId, args)],
  ['ontology_node_neighbors', (agentId, args) => toolOntologyNodeNeighbors(agentId, args)],
  ['ontology_draft_create', (agentId, args) => toolOntologyDraftCreate(agentId, args)],
  ['ontology_draft_update', (agentId, args) => toolOntologyDraftUpdate(agentId, args)],
  ['ontology_draft_validate', (agentId, args) => toolOntologyDraftValidate(agentId, args)],
  ['ontology_draft_autofix', (agentId, args) => toolOntologyDraftAutofix(agentId, args)],
  ['ontology_rule_explain', (agentId, args) => toolOntologyRuleExplain(agentId, args)],
  ['ontology_compile_preview', (agentId, args) => toolOntologyCompilePreview(agentId, args)],
  ['ontology_publish_propose', (agentId, args) => toolOntologyPublishPropose(agentId, args)],
  ['ontology_version_compare', (agentId, args) => toolOntologyVersionCompare(agentId, args)],
  ['optimizer_plan_get', (agentId, args) => toolOptimizerPlanGet(agentId, args)],
  ['custom_api_query', (agentId, args, _channelId, sessionScope) => toolCustomApiQuery(agentId, args as Parameters<typeof toolCustomApiQuery>[1], sessionScope ? { sessionId: sessionScope.sessionId, lineId: sessionScope.lineId, productId: sessionScope.productId } : undefined)],
])

/** 工业工具名集合(与 INDUSTRIAL_HANDLERS 同源;dispatch 据此在 workspace 门控前分流) */
export const INDUSTRIAL_TOOL_NAMES: ReadonlySet<string> = new Set(INDUSTRIAL_HANDLERS.keys())

/**
 * 工业工具族分发:按工具名转交 industrial 模块(调用参数与该族原分支逐字一致)。
 * 调用方先经 INDUSTRIAL_TOOL_NAMES 判断,故「未登记的工具名」不可达 —— 仍然显式拒绝,
 * 避免静默返回与未知工具混淆。
 */
export function dispatchIndustrialTool(agentId: string, toolName: string, args: Record<string, unknown>, channelId?: string, sessionScope?: ChannelSessionExecutionScope, workspaceRoot?: string): Promise<HostToolResult> {
  const handler = INDUSTRIAL_HANDLERS.get(toolName)
  if (!handler) return Promise.reject(new Error(`未知工业工具: ${toolName}`))
  return handler(agentId, args, channelId, sessionScope, workspaceRoot)
}
