/**
 * Optimizer 治理下发服务(SW5/D9–D14/D23/D24)。
 *
 * 链路:互校一致的建议 → 结构化审批卡(nodeId=`optimizer-recipe:<recipeId>`,payload.schemaVersion=1
 * 复用 recipe-propose 契约,归一/裁决链零改动)→ **单一咽喉 decideOptimizerDispatch**
 * (两个裁决入口同路由)→ D13 八项重验(fail-closed)→ approval 原子抢占(提交点)→
 * applyRecipe 整批写 → 回读 → recordOps → 解 pending。
 *
 * 铁律:
 *  - D11 防伪:REST body 只收 recommendation_id;payload 全部服务端落库回查构造;
 *  - D14 幂等锚:dispatched_at 建卡时 idle→dispatched 原子抢占(不回滚);committed 抢占 = 写提交点,
 *    提交点后撤权不回滚已提交写;取消/批准同条件原子转移;未建卡(idle)批准/取消 → 409;
 *  - D14 在飞去重:recipeWriteInFlight 检查 recipe:/recipe-propose:/optimizer-recipe: 三前缀(建卡不排除自身、批准排除);
 *  - D24 步限:首步相对**当前 MV 实测值**在模型单位比较(|firstMove−(cur*scale+offset)|≤maxStep+ε);
 *  - D23 单位:下发卡写工程值(firstMoveEngineering),批准回读 ≈ 写入值。
 */
import { AppError } from '../../../utils/errors'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { ResolvedUser } from '../../../api/workshop/caller'
import { recordOps } from '../ops/ops'
import { securityRecipeDispatchTimeoutMs } from '../settings'
import { getAmlRuntime } from '../aml/runtime'
import { getProcessModelSpecRepo } from '../process-model/spec.repo'
import { parseProcessModelSpec, assertSpecControlNodes } from '../process-model/spec'
import { buildProblemIR, type ModelArtifact } from './problem-builder'
import { computeProblemIrHash } from './contracts'
import { parseProfileRow, getProfileRepo } from './profile.repo'
import { getRunRepo } from './run.repo'
import { getBindingRepo, type BindingRow } from './binding.repo'
import { deriveDualState } from './crosscheck.service'
import { assertRecommendationUsable } from './recommendation.service'
import { toModel } from '@/shared/units'
import type { RecipeRunView } from '@/shared/dcw-protocol'
import { getDcwController } from '../dcw/dcw-controller'
import { evaluateRecipeParamLimits } from '../dcw/dcw-controller/write'
import { assertStepLimit } from '../dcw/param-limits'
import { getDcwLineRepo } from '../dcw/dcw-line.repo'
import { getActiveLineRun, type ActiveLineRun } from '../dcw/line-run'
import { assertRecipeOpInterval } from '../dcw/recipe-op-anchor'
import { summarizeAck } from '../dcw/dcw-controller/write-verify'
import { getToolApprovals, type PersistToolApprovalDecision } from '../agents/tool-approvals'
import type { ExecutionScope } from '../agents/execution-scope'
import { withTransaction } from '../db/transaction'
import { agentBadgeLabel } from '../agents/agent-badge'
import { executionModeOfChannel } from '../agents/execution-mode'
import { amlActivityForLine } from '../agents/industrial/aml-activity'
import { assertOntologyUnchanged, evaluateOntologyGuardsForNodes } from '../ontology/ontology.service'
import type { RecipeProposePayload } from '../agents/industrial/recipe-propose-tools'

export function isOptimizerDispatchCard(nodeId: string): boolean {
  return nodeId.startsWith('optimizer-recipe:')
}

/** D14 在飞去重:三前缀共享;建卡不排除自身(此时还没有卡),批准排除当前 approvalId */
export function recipeWriteInFlight(recipeId: string, options: { excludeApprovalId?: string } = {}): string[] {
  const prefixes = ['recipe:', 'recipe-propose:', 'optimizer-recipe:']
  return getToolApprovals().listPending()
    .filter(a => prefixes.some(p => a.nodeId === `${p}${recipeId}`) && a.id !== options.excludeApprovalId)
    .map(a => a.id)
}

function db() {
  return getAmlRuntime().db
}

function loadRec(recId: string) {
  const rec = getRunRepo().getRecommendation(recId)
  if (!rec) throw new AppError(404, 'RECOMMENDATION_NOT_FOUND', `建议 ${recId} 不存在`)
  const run = getRunRepo().getRun(rec.runId)
  if (!run) throw new AppError(404, 'RUN_NOT_FOUND', `建议所属运行 ${rec.runId} 不存在`)
  const binding = getBindingRepo().get(run.bindingId)
  if (!binding) throw new AppError(404, 'BINDING_NOT_FOUND', `运行绑定 ${run.bindingId} 不存在`)
  const profileRow = getProfileRepo().get(binding.profileId, binding.profileVersionNumber)
  if (!profileRow) throw new AppError(404, 'PROFILE_NOT_FOUND', `Profile ${binding.profileId}@${binding.profileVersionNumber} 不存在`)
  const profile = parseProfileRow(profileRow)
  const specRow = getProcessModelSpecRepo().get(profile.processSpecRef.split('@')[0]!, Number(profile.processSpecRef.split('@')[1] || undefined))
  if (!specRow) throw new AppError(404, 'SPEC_NOT_FOUND', `ProcessModelSpec ${profile.processSpecRef} 不存在`)
  const spec = parseProcessModelSpec(JSON.parse(specRow.specJson))
  const candidate = db().prepare('SELECT controls_json AS controlsJson, predicted_json AS predictedJson, verified AS feasible FROM optimizer_candidates WHERE id = ?')
    .get(rec.candidateId) as { controlsJson: string, predictedJson: string, feasible: number } | undefined
  if (!candidate) throw new AppError(404, 'CANDIDATE_NOT_FOUND', `候选 ${rec.candidateId} 不存在`)
  const recipe = getDcwController().listRecipes().find(r => r.id === spec.recipeId)
  if (!recipe) throw new AppError(404, 'RECIPE_NOT_FOUND', `配方 ${spec.recipeId} 不存在`)
  return { rec, run, binding, profile, spec, candidate, recipe }
}

/**
 * D12 结构/工件未漂移谓词:重编译入参一律取 run 冻结值
 * (profile_id/version → spec → artifact;context 用 run 快照),hash 必须 == rec.problem_ir_hash。
 * 只检测结构与工件漂移;操作点漂移由 D24 步限复核覆盖。
 */
function assertNoDrift(rec: { id: string, problemIrHash: string, modelArtifactHash: string }, runId: string): void {
  const runMeta = db().prepare('SELECT binding_id AS bindingId, profile_id AS profileId, profile_version AS profileVersion FROM optimizer_runs WHERE id = ?').get(runId) as { bindingId: string, profileId: string, profileVersion: number } | undefined
  if (!runMeta) throw new AppError(409, 'DISPATCH_PROFILE_GONE', '运行已不存在;按拒收敛')
  const snapshotJson = String((db().prepare('SELECT context_snapshot_json AS s FROM optimizer_runs WHERE id = ?').get(runId) as { s?: string } | undefined)?.s ?? '{}')
  const binding = getBindingRepo().get(runMeta.bindingId)
  if (!binding) throw new AppError(409, 'DISPATCH_PROFILE_GONE', '运行绑定已不存在;按拒收敛')
  const profileRow = getProfileRepo().get(binding.profileId, binding.profileVersionNumber)
  if (!profileRow) throw new AppError(409, 'DISPATCH_PROFILE_GONE', '运行冻结的 Profile 已不存在(被删除/重版本);按拒收敛')
  const profile = parseProfileRow(profileRow)
  const specRow = getProcessModelSpecRepo().get(profile.processSpecRef.split('@')[0]!, Number(profile.processSpecRef.split('@')[1] || undefined))
  if (!specRow) throw new AppError(409, 'DISPATCH_SPEC_GONE', '运行冻结的 ProcessModelSpec 已不存在;按拒收敛')
  const spec = parseProcessModelSpec(JSON.parse(specRow.specJson))
  // 工件:候选行 model_id → 当前工件;文件 hash 必须 == 建议冻结 hash(D8 同源)
  const modelRow = db().prepare(`SELECT path, artifact_hash AS hash, artifact_kind AS kind FROM aml_models
    WHERE id = (SELECT model_id FROM optimizer_candidates WHERE id = (SELECT candidate_id FROM optimizer_recommendations WHERE id = ?))`)
    .get(rec.id) as { path: string, hash: string, kind: string } | undefined
  if (!modelRow || (modelRow.hash || '') !== rec.modelArtifactHash) {
    throw new AppError(409, 'DISPATCH_MODEL_REPLACED', `模型工件已替换(建议冻结 ${rec.modelArtifactHash.slice(0, 12)});请重新 solve→互校→dispatch`)
  }
  const artifact = JSON.parse(readFileSync(join(modelRow.path, 'model.json'), 'utf8')) as ModelArtifact
  // 重编译 IR(结构 hash 排除 context 实例量,快照只用于填 x0/uPrev)
  const snapshot = JSON.parse(snapshotJson) as Parameters<typeof buildProblemIR>[0]['context']
  const ir = buildProblemIR({ profile, spec, artifact, context: snapshot, runId: `drift-check:${runId}`, enforcePhysicalStepLimits: true })
  const hash = computeProblemIrHash(ir)
  if (hash !== rec.problemIrHash) {
    throw new AppError(409, 'DISPATCH_DRIFTED',
      `问题结构已漂移(建议冻结 ${rec.problemIrHash.slice(0, 12)},现编译 ${hash.slice(0, 12)});请重新 solve→互校→dispatch`)
  }
}

type DispatchOverride = { nodeId: string, value: number }
type DispatchTarget = { recipeId: string, recipeVersion: number, lineId: string, productId: string }
type DispatchSelection = { nodeId: string, agentId: string, recipeId?: string, recipeVersion?: number, lineId?: string }
export type DispatchGateResult
  = { ok: true, binding: BindingRow, target: DispatchTarget, activeLine: ActiveLineRun | null }
    | { ok: false, code: string, comment: string }

function readFirstMove(spec: ReturnType<typeof parseProcessModelSpec>, controlsJson: string) {
  const controls: unknown = JSON.parse(controlsJson)
  const firstMove: unknown = Array.isArray(controls) ? controls[0] : undefined
  const mvs = spec.variables.filter(v => v.role === 'mv')
  if (mvs.length === 0 || !Array.isArray(firstMove) || firstMove.length !== mvs.length) {
    throw new AppError(409, 'DISPATCH_GATE_FIRSTMOVE_MISSING', '建议缺少优化器首步值')
  }
  return mvs.map((mv, index) => {
    const value: unknown = firstMove[index]
    const engineeringValue = typeof value === 'number' ? (value - mv.offset) / mv.scale : NaN
    if (typeof value !== 'number' || !Number.isFinite(engineeringValue)) {
      throw new AppError(409, 'DISPATCH_GATE_FIRSTMOVE_MISSING', `MV ${mv.id} 缺有效的优化器首步值`)
    }
    return { mv, value, engineeringValue }
  })
}

/** D13 批准时刻八项重验(fail-closed)。预检与审批均传入本次待下发的参数。 */
export async function assertDispatchApprovable(recId: string, overrides: readonly DispatchOverride[], opts: { requireRunning?: boolean, selection?: DispatchSelection } = {}): Promise<DispatchGateResult> {
  try {
    const { rec, run, binding, spec, candidate, recipe } = loadRec(recId)
    const target = { recipeId: recipe.id, recipeVersion: recipe.version ?? 1, lineId: spec.lineId, productId: recipe.productId }
    const selection = opts.selection
    if (recipe.lineId !== target.lineId || (selection && (
      selection.nodeId !== `optimizer-recipe:${target.recipeId}` || selection.agentId !== binding.channelAgentId
      || selection.recipeId !== target.recipeId || selection.recipeVersion !== target.recipeVersion || selection.lineId !== target.lineId
    ))) {
      return { ok: false, code: 'DISPATCH_SCOPE_CHANGED', comment: '下发卡的配方版本、产线或绑定已变更;请重新发起审批' }
    }
    // ① 建议:未过期(显式持久失效)+ 最新 crosscheck 行 pass 且读时 stale=false
    const fresh = assertRecommendationUsable(rec)
    if (fresh.status !== 'verified') {
      return { ok: false, code: 'DISPATCH_GATE_UNVERIFIED', comment: `建议状态 ${fresh.status}(需 verified;请走 solve→互校→dispatch 链)` }
    }
    const dual = deriveDualState(recId)
    if (!dual.dual || !dual.latest) {
      return { ok: false, code: 'DISPATCH_GATE_NOT_CROSSCHECKED', comment: `互校不一致或已失效(verdict=${dual.latest?.verdict ?? 'none'},stale=${dual.latest?.stale ?? 'n/a'});请重新互校` }
    }
    // ② 绑定 active/revision 未变
    const currentBinding = getBindingRepo().get(run.bindingId)
    if (!currentBinding || currentBinding.channelAgentId !== binding.channelAgentId || currentBinding.profileId !== binding.profileId) {
      return { ok: false, code: 'DISPATCH_GATE_BINDING_CHANGED', comment: '运行绑定已被撤销/更换;按拒收敛' }
    }
    if (currentBinding.revision !== run.bindingRevision) {
      return { ok: false, code: 'DISPATCH_GATE_BINDING_REVISION', comment: `绑定 revision 已变(${run.bindingRevision}→${currentBinding.revision});请重新 solve` }
    }
    // ③ D12 结构/工件未漂移
    assertNoDrift(rec, run.id)
    // ④ controlNodeId:存在/启用/同线/∈配方参数面
    assertSpecControlNodes(spec, { required: true, recipeParams: recipe.params })
    const controlNodes = readFirstMove(spec, candidate.controlsJson).map(move => ({ ...move, node: getDcwController().byId(move.mv.controlNodeId!) }))
    for (const { mv, node } of controlNodes) {
      if (!node) return { ok: false, code: 'DISPATCH_GATE_CONTROL_NODE_GONE', comment: `MV ${mv.id} 的执行节点 ${mv.controlNodeId} 已不存在` }
      if (node.lineId !== spec.lineId) return { ok: false, code: 'DISPATCH_GATE_CONTROL_NODE_LINE', comment: `执行节点 ${node.id} 不在规格产线 ${spec.lineId}` }
      if (!node.enabled) return { ok: false, code: 'DISPATCH_GATE_CONTROL_NODE_DISABLED', comment: `执行节点 ${node.id} 已停用` }
    }
    // ⑤ AML 活动互斥(双写者铁律)
    const activity = amlActivityForLine(spec.lineId)
    if (activity.active) {
      return { ok: false, code: 'DISPATCH_GATE_AML_ACTIVE', comment: `AML 优化循环活动中,禁止下发:${activity.reasons.join(';')}` }
    }
    // ⑥ 当前操作点:MV 步限(模型单位)+ CV 新鲜度
    const line = getDcwLineRepo().byId(spec.lineId)
    if (!line) return { ok: false, code: 'DISPATCH_GATE_LINE_GONE', comment: `产线 ${spec.lineId} 不存在` }
    // 运行门(2026-10-28):D13 八项重验此前不含"产线在跑" —— 停线检修中的设备仍会收到
    // 首步下发(applyRecipe 自身也无运行门)。批准时刻再查一次(decide 会重跑本函数)。
    // 建卡时刻不做运行门(允许先备好方案,开线后再批准),由调用方传 requireRunning:false。
    const activeLine = getActiveLineRun(spec.lineId)
    if (opts.requireRunning !== false) {
      if (!activeLine) {
        return { ok: false, code: 'DISPATCH_GATE_LINE_NOT_RUNNING', comment: '产线当前未运行(无活动批次):真实下发已拒绝。请先开线并确认参数写入完成后再批准。' }
      }
      if (activeLine.recipeId !== recipe.id) {
        return { ok: false, code: 'DISPATCH_GATE_RECIPE_NOT_ACTIVE', comment: `活动批次正在执行配方 ${activeLine.recipeId},与本建议配方 ${recipe.id} 不一致;请重新 solve 或切换产线配方。` }
      }
      if (activeLine.recipeVersion && activeLine.recipeVersion !== target.recipeVersion) {
        return { ok: false, code: 'DISPATCH_SCOPE_CHANGED', comment: '活动批次的配方版本与下发目标不一致;请重新发起审批' }
      }
      if (recipe.productId && activeLine.productId !== recipe.productId) {
        return { ok: false, code: 'DISPATCH_GATE_PRODUCT_MISMATCH', comment: `活动批次产品 ${activeLine.productId} 与配方产品 ${recipe.productId} 不一致;按拒收敛。` }
      }
    }
    for (const { mv, node, value: modelTo, engineeringValue: targetEng } of controlNodes) {
      if (!node) return { ok: false, code: 'DISPATCH_GATE_CONTROL_NODE_GONE', comment: `MV ${mv.id} 的执行节点已不存在` }
      const currentEng = typeof node.value === 'number' ? node.value : (typeof node.readValue === 'number' ? node.readValue : null)
      if (currentEng == null) return { ok: false, code: 'DISPATCH_GATE_CURRENT_MV_UNKNOWN', comment: `执行节点 ${node.id} 无当前实测值;无法做步限复核` }
      const currentModel = toModel(currentEng, { scale: mv.scale, offset: mv.offset }, `MV ${mv.id}`)
      const maxStep = mv.maxStep ?? spec.effectiveDomain.mv[mv.id]?.maxStep
      if (maxStep != null && Math.abs(modelTo - currentModel) > maxStep + 1e-9) {
        return { ok: false, code: 'DISPATCH_STEP_EXCEEDED', comment: `MV ${mv.id} 首步超模型步限(|${modelTo.toFixed(4)}−${currentModel.toFixed(4)}|>${maxStep});请重新 solve` }
      }
      // The model-space gate is necessary but not sufficient: enforce the current
      // physical node/parameter/recipe step limit before approval and again at D13.
      try {
        assertStepLimit(node, targetEng, { includeSoft: true, skipRecipe: false }, currentEng)
      }
      catch (err) {
        return { ok: false, code: 'DISPATCH_STEP_EXCEEDED', comment: err instanceof Error ? err.message : String(err) }
      }
    }
    // ⑦ preflight 复跑(工程值;配方窗口不豁免)
    const expectedMoves = new Map(controlNodes.map(move => [move.mv.controlNodeId!, move]))
    for (const override of overrides) {
      const move = expectedMoves.get(override.nodeId)
      if (!move?.node || override.value !== move.engineeringValue) {
        return { ok: false, code: 'DISPATCH_OVERRIDE_INVALID', comment: `参数 ${override.nodeId} 与优化器首步不一致` }
      }
      const pf = evaluateRecipeParamLimits(move.node, override.value, { skipRecipe: false })
      if (!pf.ok) return { ok: false, code: 'DISPATCH_GATE_PREFLIGHT', comment: `${move.node.name ?? override.nodeId}:${pf.violations[0] ?? '写入限界校验失败'}` }
    }
    // ⓪ 发起人复验在 REST 层(assertOptimizationAccess);⑧ recipe 级间隔卡控:
    try {
      assertRecipeOpInterval(recipe, { emergency: false })
    }
    catch (err) {
      return { ok: false, code: 'DISPATCH_GATE_OP_INTERVAL', comment: err instanceof Error ? err.message : String(err) }
    }
    return { ok: true, binding, target, activeLine }
  }
  catch (err) {
    if (err instanceof AppError && err.status === 409) {
      return { ok: false, code: err.code, comment: err.message }
    }
    return { ok: false, code: 'DISPATCH_GATE_ERROR', comment: err instanceof Error ? err.message : String(err) }
  }
}

function approvedDispatchScope(
  recId: string,
  approvalId: string,
  { binding, target, activeLine }: Extract<DispatchGateResult, { ok: true }>,
  overrides: readonly DispatchOverride[],
): ExecutionScope {
  const controller = getDcwController()
  const abort = new AbortController()
  const runId = activeLine?.runId
  const startedAt = activeLine?.startedAt
  const committed = db().prepare(`SELECT 1 FROM optimizer_recommendations
    WHERE id = ? AND approval_id = ? AND dispatch_state = 'committed'`)
  return {
    agentId: binding.channelAgentId,
    channelId: binding.channelId,
    signal: abort.signal,
    assertActive() {
      abort.signal.throwIfAborted()
      const active = getActiveLineRun(target.lineId)
      const recipe = controller.listRecipes().find(r => r.id === target.recipeId)
      const liveBinding = getBindingRepo().get(binding.id)
      if (!committed.get(recId, approvalId) || !active || active.runId !== runId || active.startedAt !== startedAt
        || active.recipeId !== target.recipeId || (active.recipeVersion && active.recipeVersion !== target.recipeVersion)
        || (target.productId && active.productId !== target.productId)
        || !recipe || (recipe.version ?? 1) !== target.recipeVersion || recipe.lineId !== target.lineId || recipe.productId !== target.productId
        || !liveBinding || liveBinding.revision !== binding.revision || liveBinding.channelId !== binding.channelId || liveBinding.channelAgentId !== binding.channelAgentId
        || overrides.some(({ nodeId }) => {
          const node = controller.byId(nodeId)
          return !node?.enabled || node.lineId !== target.lineId || !recipe.params.some(param => param.nodeId === nodeId)
        })) {
        const err = new AppError(409, 'DISPATCH_SCOPE_CHANGED', '批准的批次、配方或参数范围已变更;停止下发')
        abort.abort(err)
        throw err
      }
    },
  }
}

/** optimizer-recipe:* 卡统一在此裁决。提交后保留人工批准，执行结果单独记录。 */
export async function decideOptimizerDispatch(input: {
  cardId: string
  approved: boolean
  comment: string
  choice?: number
  actingUser: { id: string, name: string }
  via: string
  persistDecision?: PersistToolApprovalDecision
}): Promise<{ handled: false } | { handled: true, approved: boolean, comment: string, code?: string, execution?: Record<string, unknown> }> {
  const approvals = getToolApprovals()
  const pending = approvals.findPending(input.cardId)
  if (!pending || !isOptimizerDispatchCard(pending.nodeId)) return { handled: false }
  const payload = (pending.payload ?? {}) as Partial<RecipeProposePayload> & { recommendationId?: string }
  const recId = String(payload.recommendationId ?? '')
  const { id: by, name } = input.actingUser
  const reject = (code: string, comment: string): { handled: true, approved: false, comment: string, code: string } => {
    const reason = `[${code}] ${comment}`
    approvals.decide(input.cardId, false, reason, by, name, undefined, input.persistDecision)
    db().prepare(`UPDATE optimizer_recommendations SET dispatch_state = 'denied' WHERE id = ? AND dispatch_state = 'dispatched'`).run(recId)
    recordOps({
      actor: input.actingUser.id, actorName: input.actingUser.name, actorKind: 'user',
      action: 'optimizer.dispatch.reject', kind: 'system', level: 'warn',
      targetKind: 'optimizer_recommendation', targetId: recId,
      summary: `下发卡被拒收敛(${code}):${comment}`,
      detail: { cardId: input.cardId, code, via: input.via, comment },
    })
    return { handled: true, approved: false, comment: `[${code}] ${comment}`, code }
  }

  if (input.approved !== true) {
    return reject('DISPATCH_REJECTED', input.comment || '(人工拒绝)')
  }
  const choice = input.choice
  if (choice === undefined || !Number.isInteger(choice) || choice < 0
    || (Array.isArray(payload.packages) && choice >= payload.packages.length)) {
    return reject('DISPATCH_CHOICE_INVALID', '批准下发须明确选定有效的候选包')
  }
  const chosen = Array.isArray(payload.packages) ? payload.packages[choice] : undefined
  if (!chosen || !Array.isArray(chosen.params) || chosen.params.length === 0) {
    return reject('DISPATCH_PACKAGE_MISSING', '选定候选包没有可下发的参数')
  }
  const overrides: DispatchOverride[] = []
  const selectedIds = new Set<string>()
  for (const param of chosen.params) {
    if (!param || typeof param.nodeId !== 'string' || !param.nodeId.trim() || selectedIds.has(param.nodeId) || !Number.isFinite(param.to)) {
      return reject('DISPATCH_OVERRIDE_INVALID', '选定参数须包含有效且唯一的节点及有限数值')
    }
    selectedIds.add(param.nodeId)
    overrides.push({ nodeId: param.nodeId, value: param.to })
  }
  const hypothesis = chosen.name
  const gate = await assertDispatchApprovable(recId, overrides, {
    selection: { nodeId: pending.nodeId, agentId: pending.agentId, recipeId: payload.recipeId, recipeVersion: payload.recipeVersion, lineId: payload.lineId },
  })
  if (!gate.ok) return reject(gate.code, gate.comment)
  const { binding, target } = gate
  const executionScope = approvedDispatchScope(recId, input.cardId, gate, overrides)
  let finish: ReturnType<typeof approvals.commitForExecution>
  try {
    finish = approvals.commitForExecution(input.cardId, () => withTransaction(db(), () => {
      const claim = db().prepare(`UPDATE optimizer_recommendations SET dispatch_state = 'committed', approval_id = ?
        WHERE id = ? AND dispatch_state = 'dispatched' AND dispatched_at IS NOT NULL AND approval_id IS NULL`).run(input.cardId, recId)
      if (Number(claim.changes) === 0) {
        throw new AppError(409, 'DISPATCH_ALREADY_CLAIMED', '该建议已被并发裁决或取消;请重新 solve→互校→dispatch')
      }
      executionScope.assertActive()
      input.persistDecision?.({ approved: true, comment: input.comment, choice })
    }))
  }
  catch (err) {
    if (err instanceof AppError && (err.code === 'DISPATCH_ALREADY_CLAIMED' || err.code === 'DISPATCH_SCOPE_CHANGED')) {
      return reject(err.code, err.message)
    }
    throw err
  }

  let run: RecipeRunView | undefined
  let error: string | undefined
  try {
    run = await getDcwController().applyRecipe(target.recipeId, {
      overrides,
      trial: true,
      agentDispatch: true,
      agentApprovalId: input.cardId,
      executionScope,
      agentTrialMeta: {
        actor: binding.channelAgentId,
        actorName: agentBadgeLabel(binding.channelAgentId),
        hypothesis,
        channelId: binding.channelId,
        executionMode: executionModeOfChannel(binding.channelId),
      },
    })
  }
  catch (err) {
    error = err instanceof Error ? err.message : String(err)
  }
  finally {
    finish(true, input.comment, by, name, choice)
  }
  const acks = run ? (run.ackSummary ?? summarizeAck(run.results)) : undefined
  const complete = run?.results.length === overrides.length && new Set(run.results.map(result => result.nodeId)).size === overrides.length
    && run.results.every(result => result.nodeId !== null && selectedIds.has(result.nodeId))
  const status = !acks || acks.failed > 0
    ? 'failed'
    : complete && acks.total === overrides.length && acks.verified === acks.total && acks.unverified === 0 ? 'verified' : 'unverified'
  const code = status === 'failed' ? 'DISPATCH_WRITE_FAILED' : status === 'unverified' ? 'DISPATCH_ACK_UNVERIFIED' : undefined
  db().prepare(`UPDATE optimizer_recommendations SET dispatch_state = ? WHERE id = ? AND approval_id = ? AND dispatch_state = 'committed'`)
    .run(status === 'failed' ? 'failed' : 'executed', recId, input.cardId)
  recordOps({
    actor: by, actorName: name, actorKind: 'user',
    action: 'optimizer.dispatch.execute', kind: 'system',
    level: status === 'failed' ? 'error' : status === 'unverified' ? 'warn' : 'info',
    targetKind: 'optimizer_recommendation', targetId: recId,
    summary: acks
      ? `优化器建议下发执行(证实 ${acks.verified}/${overrides.length},未证实 ${acks.unverified},失败 ${acks.failed},批次 ${run?.id.slice(0, 8)})`
      : `优化器建议下发执行失败;请核实产线状态(${error})`,
    detail: { cardId: input.cardId, recommendationId: recId, runId: run?.id, status, code, acks, error, via: input.via, initiatorUserId: readInitiator(recId) },
  })
  return {
    handled: true,
    approved: true,
    comment: input.comment,
    execution: {
      runId: run?.id,
      status,
      code,
      acks,
      message: error,
      results: run?.results.map(result => ({ nodeId: result.nodeId, ok: result.ok, message: result.message, ack: result.ack, verify: result.verify })),
    },
  }
}

function readInitiator(recId: string): string {
  return String((db().prepare('SELECT initiator_user_id AS u FROM optimizer_recommendations WHERE id = ?').get(recId) as { u?: string } | undefined)?.u ?? '')
}

/**
 * 建卡(SW5.3):REST 建卡即返回(HITL promise fire-and-forget,无 agent 回合等待)。
 * 外层 assertOptimizationAccess('dispatch') 由 REST 路由先行;本函数做 D11 防伪回查 + 闸序预检 + 幂等建卡。
 */
export async function createDispatchCard(initiator: ResolvedUser, recommendationId: string, note: string): Promise<{
  cardId: string
  agentInstanceId: string
  recipeId: string
  payload: RecipeProposePayload & { recommendationId: string, modelFirstMove: Record<string, number> }
  detail: string
}> {
  const { rec, spec, recipe, candidate } = loadRec(recommendationId)
  ;(await import('./access')).assertOptimizationAccess(initiator, 'dispatch', { kind: 'recommendation', runId: rec.runId })
  // D11 防伪 + 状态门:只有「verified + 互校一致 + 未 stale」能建卡
  if (assertRecommendationUsable(rec).status !== 'verified') {
    throw new AppError(403, 'DISPATCH_GATE_UNVERIFIED', `建议状态非 verified;只有 verified 建议可申请下发(请走 solve→互校→dispatch 链)`)
  }
  const dual = deriveDualState(recommendationId)
  if (!dual.dual || !dual.latest) {
    throw new AppError(403, 'DISPATCH_GATE_NOT_CROSSCHECKED', `互校不一致或未互校(verdict=${dual.latest?.verdict ?? 'none'});先 POST .../crosscheck`)
  }
  if (dual.latest.stale) throw new AppError(409, 'DISPATCH_GATE_STALE', '互校行已 stale(模型/绑定已变);请重新互校')
  // 模型首步与候选包均由持久化候选构造，审批时使用同一份首步校验选定参数。
  const firstMove = readFirstMove(spec, candidate.controlsJson)
  const modelFirstMove = Object.fromEntries(firstMove.map(({ mv, value }) => [mv.id, value]))
  const paramRows = firstMove.map(({ mv, engineeringValue }) => {
    const node = getDcwController().byId(mv.controlNodeId!)
    const currentEng = node ? (typeof node.value === 'number' ? node.value : typeof node.readValue === 'number' ? node.readValue : null) : null
    return {
      nodeId: mv.controlNodeId!,
      paramName: node?.name ?? mv.controlNodeId!,
      from: currentEng,
      to: engineeringValue,
      unit: node?.unit ?? mv.unit,
      basis: `optimizer-recommendation:${recommendationId}`,
      exp_ref: rec.runId,
      preflight: { ok: true },
    }
  })
  // 本体运行时守卫(ONT):已发布本体的 block 级守卫对本次下发意图求值。
  // 只增拒不放行;无本体/无守卫时零开销。批准时刻 D13 仍全量重验。
  const ontologyGuard = evaluateOntologyGuardsForNodes(spec.lineId, paramRows.map(p => ({ nodeId: p.nodeId, from: p.from, to: p.to })), { productId: recipe.productId })
  if (ontologyGuard.blocked) {
    const violation = ontologyGuard.violations[0]!
    throw new AppError(409, 'ONTOLOGY_GUARD_BLOCKED',
      `本体运行时守卫阻断下发:${violation.message}(规则 ${violation.ruleId};本体包 ${ontologyGuard.packHash.slice(0, 12)})`)
  }
  // Profile 冻结的本体引用漂移:独立校验(不进 IR hash,不变更 D13 八项语义)
  const dispatchRun = db().prepare('SELECT profile_id AS profileId, profile_version AS profileVersion FROM optimizer_runs WHERE id = ?')
    .get(rec.runId) as { profileId?: string, profileVersion?: number } | undefined
  if (dispatchRun?.profileId) {
    const dispatchProfileRow = getProfileRepo().get(dispatchRun.profileId, Number(dispatchRun.profileVersion ?? 1))
    if (dispatchProfileRow) assertOntologyUnchanged(parseProfileRow(dispatchProfileRow).ontologyRefs)
  }
  // 闸序预检(建卡时刻;批准时刻 D13 全量重验)
  const gate = await assertDispatchApprovable(recommendationId, paramRows.map(p => ({ nodeId: p.nodeId, value: p.to })), { requireRunning: false })
  if (!gate.ok) throw new AppError(gate.code.startsWith('DISPATCH_GATE') || gate.code === 'DISPATCH_STEP_EXCEEDED' ? 403 : 409, gate.code, gate.comment)
  // 在飞去重(三前缀;建卡时无自身卡可排除)
  const inflight = recipeWriteInFlight(recipe.id)
  if (inflight.length > 0) {
    throw new AppError(409, 'DISPATCH_RECIPE_IN_FLIGHT', `同配方已有在飞下发卡(${inflight.map(i => i.slice(0, 24)).join(', ')});拒绝/超时收敛后再试`)
  }
  // 幂等锚:idle→dispatched 原子抢占(不回滚;被拒后走重 solve)
  const claim = db().prepare(`UPDATE optimizer_recommendations SET dispatch_state = 'dispatched', dispatched_at = ?, initiator_user_id = ?
    WHERE id = ? AND dispatch_state = 'idle'`)
    .run(new Date().toISOString(), initiator.id, recommendationId)
  if (Number(claim.changes) === 0) {
    throw new AppError(409, 'DISPATCH_ALREADY_DISPATCHED', '该建议已建过下发卡(幂等锚已占);拒绝/超时收敛后请重新 solve')
  }
  // 卡载荷:服务端落库回查构造(D11 —— body 只有 recommendation_id,这里全部回查)
  const packages = [{
    name: `优化器建议 ${recommendationId.slice(0, 18)}`,
    rationale: note || 'Optimizer 双重校验候选(verified + 互校一致);详见 optimizer_runs 台账',
    params: paramRows,
  }]
  const payload = {
    schemaVersion: 1 as const,
    recommendationId,
    recipeId: recipe.id,
    lineId: spec.lineId,
    recipeVersion: recipe.version ?? 1,
    recipeParams: recipe.params.map(p => ({ nodeId: p.nodeId, value: p.value })),
    modelFirstMove,
    packages,
  }
  const dualInfo = `互校 maxDev=${dual.latest.maxDev === null ? 'n/a' : dual.latest.maxDev.toExponential(3)}(tol=${dual.latest.tol})`
  const detail = [
    `优化器建议下发:建议 ${recommendationId}(verified + ${dualInfo},rowHash ${dual.latest.rowHash.slice(0, 12)});配方「${recipe.name}」v${recipe.version ?? 1}。`,
    `方案「${packages[0]!.name}」`,
    ...paramRows.map(p => `  · ${p.paramName} ${p.from ?? '?'}→${Number(p.to.toFixed(6))}${p.unit} | 依据:${p.basis} | 引用:${p.exp_ref}`),
    note ? `发起备注:${note}` : '',
    '批准即按 D13 八项重验后整批下发;未通过重验将按拒收敛(零写)。',
  ].filter(Boolean).join('\n')

  const cardId = `optimizer-recipe:${recipe.id}`
  const agentInstance = (db().prepare(`SELECT channel_agent_id AS a FROM optimizer_bindings WHERE id =
    (SELECT binding_id FROM optimizer_runs WHERE id = (SELECT run_id FROM optimizer_recommendations WHERE id = ?))`)
    .get(recommendationId) as { a?: string } | undefined)?.a ?? ''
  // fire-and-forget:卡挂到审批面(审批面板/hitl/respond/decide 三面可见);无 agent 回合等待
  void getToolApprovals().request(agentInstance, cardId, 'dcw', detail, {
    title: `优化器建议下发:${recipe.name}`,
    timeoutMs: securityRecipeDispatchTimeoutMs(),
    payload,
  }).catch(() => { /* 超时/取消由收敛链处理 */ })
  recordOps({
    actor: initiator.id, actorName: initiator.name, actorKind: 'user',
    action: 'optimizer.dispatch.request', kind: 'system',
    targetKind: 'optimizer_recommendation', targetId: recommendationId,
    summary: `申请下发优化器建议 ${recommendationId}(卡 ${cardId};${dualInfo})`,
    detail: { recommendationId, cardId, runId: rec.runId, initiatorUserId: initiator.id, rowHash: dual.latest.rowHash },
  })
  return { cardId, agentInstanceId: agentInstance, recipeId: recipe.id, payload, detail }
}

/** D17/D14:权限变更/撤权收敛某用户发起的在飞 optimizer-recipe 卡(条件转移,只收敛未提交的) */
export function cancelPendingDispatchForUser(userId: string, reason: string): number {
  const recIds = (db().prepare(`SELECT id FROM optimizer_recommendations WHERE initiator_user_id = ? AND dispatch_state = 'dispatched'`).all(userId) as Array<{ id: string }>).map(r => r.id)
  let n = 0
  for (const recId of recIds) {
    const runId = String((db().prepare('SELECT run_id AS r FROM optimizer_recommendations WHERE id = ?').get(recId) as { r?: string } | undefined)?.r ?? '')
    const pending = getToolApprovals().listPending().find(a => isOptimizerDispatchCard(a.nodeId) && (a.payload as { recommendationId?: string } | null)?.recommendationId === recId)
    if (!pending) continue
    const claim = db().prepare(`UPDATE optimizer_recommendations SET dispatch_state = 'cancelled'
      WHERE id = ? AND dispatch_state = 'dispatched' AND dispatched_at IS NOT NULL AND approval_id IS NULL`).run(recId)
    if (Number(claim.changes) === 0) continue
    getToolApprovals().cancelPendingFor(pending.agentId, pending.nodeId)
    void runId
    recordOps({
      actor: 'system', actorName: 'system', actorKind: 'system', action: 'optimizer.dispatch.cancel',
      kind: 'system', level: 'warn', targetKind: 'optimizer_recommendation', targetId: recId,
      summary: `发起人权限变更,在飞下发卡已收敛:${reason}`, detail: { initiatorUserId: userId },
    })
    n++
  }
  return n
}

/** 启动对账(D14):approval_id 非空但无 execute 审计的卡,回读 DCW 判定 executed/unknown */
export function reconcileDispatchCards(): { reconciled: number, executed: number, unknown: number } {
  const executed = 0
  let unknown = 0
  const rows = db().prepare(`SELECT id, approval_id AS approvalId FROM optimizer_recommendations
    WHERE dispatch_state = 'committed' AND approval_id IS NOT NULL`).all() as Array<{ id: string, approvalId: string }>
  for (const row of rows) {
    const auditRow = db().prepare(`SELECT COUNT(*) AS n FROM audit_log WHERE action = 'optimizer.dispatch.execute' AND target_id = ?`).get(row.id) as { n: number }
    if (auditRow.n > 0) continue
    // 无执行审计:崩溃窗口。禁自动重放 → 标 failed + 通告
    db().prepare(`UPDATE optimizer_recommendations SET dispatch_state = 'failed' WHERE id = ?`).run(row.id)
    recordOps({
      actor: 'system', actorName: 'system', actorKind: 'system', action: 'optimizer.dispatch.reconcile',
      kind: 'system', level: 'error', targetKind: 'optimizer_recommendation', targetId: row.id,
      summary: `启动对账:下发卡 ${row.approvalId} 停留在 committed 且无执行审计 → 判定 unknown/failed;禁止自动重放,请重新 solve→互校→dispatch`,
      detail: { approvalId: row.approvalId },
    })
    unknown++
  }
  return { reconciled: rows.length, executed, unknown }
}
