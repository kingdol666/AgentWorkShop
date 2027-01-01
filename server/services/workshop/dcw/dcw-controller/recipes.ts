/**
 * DcwControllerRecipes —— 配方 CRUD / 版本回退 / 应用
 * (拆分层,承 DcwControllerParams;方法体与原文件逐行一致)
 */
import { DcwControllerParams } from './params'
import type { RecipeReadback, SettlingBatch } from './write'
import { beginSettlingDispatch, checkSettlingGate, recordSettlingAction, settlingBusy, settlingEnabled } from '../settling-gate'
import type { DcwWriteHistoryEntry } from '../dcw-recipe.repo'
import type { DcwWriteMeta, RecipeInput, RecipeRunView, RecipeView, WriteVerifyOutcome } from '../../../../../shared/dcw-protocol'
import { AppError, ErrorCodes } from '../../../../utils/errors'
import { getDcwRecipeRepo } from '../dcw-recipe.repo'
import { assertRecipeOpIntervalForExecution, beginRecipeOp, endRecipeOp, recordRecipeOpAnchor } from '../recipe-op-anchor'
import { hydrateTrialLastAt, setTrialLastAt } from './gate-persist'
import { recordOps } from '../../ops/ops'
import { summarizeAck, verifyRecipeWrite } from './write-verify'
import { dcwBindingVersion, writeTolerance } from '../dcw-runtime'
import { notifyLineOperators } from '../../runtime/line-notify'
import { assertWithinLimits } from '../param-limits'
import { getActiveLineRun } from '../line-run'
import type { ExecutionScope } from '../../agents/execution-scope'
import {
  beginRollbackAction,
  captureAttemptStarted,
  captureDefinitionChange,
  captureDispatchFinish,
  captureDispatchStart,
  captureRollbackDefinition,
  type TuningCaptureHandle,
  type TuningExpected,
  type TuningHistoryRef,
  type TuningOrigin,
} from '../tuning-history'

// 仅统一回退方法可传入；普通工具参数和调控档案里的 rollback 字段不构成稳态豁免。
const trustedRecovery = Symbol('trustedRecovery')

function cloneRecipe(review: RecipeView): RecipeView {
  return JSON.parse(JSON.stringify(review)) as RecipeView
}

/**
 * 试验节拍 env 解析(显式 0 = 关闭;空/非法 = 默认 5 分钟)。
 * 独立导出供单测锁定「0 不能被 falsy 默认值翻回 5 分钟」。
 */
export function resolveTrialIntervalMs(raw: string | undefined): number {
  if (raw == null || String(raw).trim() === '') return 5 * 60_000
  const n = Number(raw)
  if (!/^\d+$/.test(raw.trim()) || !Number.isSafeInteger(n)) return 5 * 60_000
  if (n === 0) {
    // 显式关闭防震荡节拍:允许测试/基准,但生产误设 0 必须留下启动告警
    console.warn('[dcw] AW_TRIAL_INTERVAL_MS=0:试验防震荡节拍已关闭(仅用于测试/基准;生产环境请勿设置)')
    return 0
  }
  return n
}

export abstract class DcwControllerRecipes extends DcwControllerParams {
  listRecipes() {
    return getDcwRecipeRepo().list()
  }

  createRecipe(input: RecipeInput) {
    return getDcwRecipeRepo().create(input)
  }

  updateRecipe(id: string, patch: Partial<RecipeInput>, meta?: { by: 'user' | 'agent' | 'system', actorName: string, actor: string, description: string }, opts?: { historyRefs?: TuningHistoryRef[], channelId?: string, sessionId?: string, taskId?: string }) {
    const before = getDcwRecipeRepo().byId(id)
    const beforeSnapshot = before ? cloneRecipe(before) : null
    const recipe = getDcwRecipeRepo().update(id, patch, meta)
    // 每次真实定义版本变更记一条事实档案；无版本变化不创建 update 记录。
    if (beforeSnapshot && (recipe.version ?? 1) !== (beforeSnapshot.version ?? 1)) {
      captureDefinitionChange({
        kind: 'update',
        recipeBefore: beforeSnapshot,
        recipeAfter: cloneRecipe(recipe),
        actor: meta,
        rationale: meta?.description ?? '',
        historyRefs: opts?.historyRefs,
        trigger: meta?.by ?? 'system',
        channelId: opts?.channelId,
        sessionId: opts?.sessionId,
        taskId: opts?.taskId,
      })
    }
    // 配方参数版本变更 → 运维日志(版本号 + 归因;与版本历史同点入册)
    if (patch.params !== undefined) {
      try {
        recordOps({
          actor: meta?.actor ?? 'user',
          actorName: meta?.actorName ?? meta?.actor ?? 'user',
          actorKind: meta?.by ?? 'user',
          action: meta?.by === 'agent' ? 'recipe.update.agent' : 'recipe.update',
          kind: 'recipe',
          targetKind: 'recipe',
          targetId: id,
          summary: `更新配方「${recipe.name}」→ v${recipe.version ?? 1}${meta?.description ? `:${meta.description.slice(0, 80)}` : ''}`,
          lineId: recipe.lineId ?? '',
          productId: recipe.productId ?? '',
          recipeId: id,
          detail: { version: recipe.version ?? 1, description: meta?.description ?? '' },
        })
      }
      catch { /* 日志失败不影响更新 */ }
    }
    return recipe
  }

  /** 回退配方参数到历史版本/lastGood(生成新版本;非破坏)。allowNoop:定义已在目标态时原样返回(统一回退的 PLC 恢复腿仍要执行) */
  revertRecipe(id: string, target: { version?: number, toLastGood?: boolean }, meta: { by: 'user' | 'agent' | 'system', actorName: string, actor: string, description: string }, opts?: { allowNoop?: boolean, skipTuningCapture?: boolean, historyRefs?: TuningHistoryRef[], channelId?: string, sessionId?: string, taskId?: string }) {
    const before = getDcwRecipeRepo().byId(id)
    const beforeSnapshot = before ? cloneRecipe(before) : null
    const recipe = getDcwRecipeRepo().revertToVersion(id, target, meta, opts)
    if (!opts?.skipTuningCapture && beforeSnapshot && (recipe.version ?? 1) !== (beforeSnapshot.version ?? 1)) {
      captureDefinitionChange({
        kind: 'rollback',
        recipeBefore: beforeSnapshot,
        recipeAfter: cloneRecipe(recipe),
        actor: meta,
        rationale: meta.description,
        historyRefs: opts?.historyRefs,
        trigger: meta.by,
        channelId: opts?.channelId,
        sessionId: opts?.sessionId,
        taskId: opts?.taskId,
      })
    }
    try {
      recordOps({
        actor: meta.actor,
        actorName: meta.actorName,
        actorKind: meta.by,
        action: 'recipe.revert',
        kind: 'recipe',
        targetKind: 'recipe',
        targetId: id,
        summary: `回退配方「${recipe.name}」→ v${recipe.version ?? 1}${meta.description ? `:${meta.description.slice(0, 80)}` : ''}`,
        lineId: recipe.lineId ?? '',
        productId: recipe.productId ?? '',
        recipeId: id,
        detail: { version: recipe.version ?? 1, description: meta.description },
      })
    }
    catch { /* 日志失败不影响回退 */ }
    return recipe
  }

  recipeVersions(id: string) {
    return getDcwRecipeRepo().versions(id)
  }

  removeRecipe(id: string): void {
    if (!getDcwRecipeRepo().remove(id)) throw new AppError(404, ErrorCodes.NOT_FOUND, `Recipe 不存在: ${id}`)
  }

  listRuns() {
    return getDcwRecipeRepo().listRuns()
  }

  listHistory(limit = 100): DcwWriteHistoryEntry[] {
    return getDcwRecipeRepo().historyList(limit)
  }

  /** 开批审批及逐点下发共用。包含驱动配置，仅在内存比较，禁止写入日志或卡片。 */
  lineStartSnapshot(recipe: RecipeView): string {
    return JSON.stringify([recipe.lineId, recipe.productId, recipe.version, recipe.access, recipe.params.map((p) => {
      const node = this.repo.byId(p.nodeId)
      return [p, node && dcwBindingVersion(node), node?.lineId, node?.enabled, node?.deviceBindingId, node?.deviceIds,
        node?.driver, node?.driverConfig, node?.transform, node?.unit, node?.decimals, node?.min, node?.max]
    })])
  }

  /**
   * 逐参数写核心(apply 与产线开跑共用):**节点级寻址** —— 每个参数显式指向
   * 控制节点(节点才是真实控制 PLC 工艺参数的执行体)→ 逐参数写命令
   * (runId 入写历史)→ 结果快照。节点不存在 → 该参数记失败不阻塞其余。
   * v19 trial:传入 merged params(候选覆盖集),批次与写命令按候选值落账。
   * 2026-10-08 ACK 鉴定:每参数写后经 verifyRecipeWrite 补验(链路受理→独立回读
   * 证实),结果行携带 ack/verify —— 「ok」不再被当成「设备已生效」。
   */
  protected async writeRecipeParams(recipe: RecipeView, run: RecipeRunView, opts: { settlingBatch?: SettlingBatch, enforceRecipeWindow?: boolean, writeMeta?: DcwWriteMeta, requireActiveRun?: boolean, startSnapshot?: string, requireActiveLine?: boolean, executionScope?: ExecutionScope, tuningCapture?: TuningCaptureHandle | null, approvedReadbacks?: ReadonlyMap<string, RecipeReadback>, expected?: TuningExpected | null } = {}): Promise<void> {
    const results: RecipeRunView['results'] = []
    // 本体运行时守卫在控制器层兜底(REST 人工应用/回退/开跑/Agent 共用):只增拒不放行,
    // 无已发布本体或无守卫时零开销。动态 import 避免 dcw-controller ↔ ontology.service 循环。
    let evaluateOntologyGuards: typeof import('../../ontology/ontology.service').evaluateOntologyGuardsForNodes | null = null
    try {
      evaluateOntologyGuards = (await import('../../ontology/ontology.service')).evaluateOntologyGuardsForNodes
    }
    catch { /* 本体服务不可用不改变既有下发语义;工具层预检仍会 fail-closed */ }
    for (const [index, param] of recipe.params.entries()) {
      try {
        opts.executionScope?.assertActive()
      }
      catch (err) {
        results.push({ templateRef: param.templateRef ?? param.nodeId, nodeId: param.nodeId, ok: false, message: `已中止:执行租约失效,剩余参数未下发(${err instanceof Error ? err.message : String(err)})`, value: param.value })
        for (const rest of recipe.params.slice(index + 1)) {
          results.push({ templateRef: rest.templateRef ?? rest.nodeId, nodeId: rest.nodeId, ok: false, message: '已跳过:执行租约失效,未下发', value: rest.value })
        }
        break
      }
      // 停线竞态守卫:产线 stop 后剩余参数(含多参数 trial/apply 的后续写)一律不再下发。
      if (opts.requireActiveLine === true && !getActiveLineRun(recipe.lineId)) {
        results.push({ templateRef: param.templateRef ?? param.nodeId, nodeId: param.nodeId, ok: false, message: '已中止:产线已停止运行,剩余参数未下发', value: param.value })
        for (const rest of recipe.params.slice(index + 1)) {
          results.push({ templateRef: rest.templateRef ?? rest.nodeId, nodeId: rest.nodeId, ok: false, message: '已跳过:产线已停止运行,未下发', value: rest.value })
        }
        break
      }
      const active = opts.requireActiveRun === true ? getActiveLineRun(recipe.lineId) : null
      if (opts.requireActiveRun === true && (!active || active.runId !== run.id)) {
        results.push({ templateRef: param.templateRef ?? param.nodeId, nodeId: param.nodeId, ok: false, message: '已中止:产线批次已停止或被替换,剩余参数未下发', value: param.value })
        continue
      }
      if (opts.startSnapshot !== undefined) {
        const current = getDcwRecipeRepo().byId(recipe.id)
        if (!current || this.lineStartSnapshot(current) !== opts.startSnapshot) {
          for (const rest of recipe.params.slice(index)) {
            results.push({ templateRef: rest.templateRef ?? rest.nodeId, nodeId: rest.nodeId, ok: false, message: '开批参数或节点绑定已变更，剩余参数未下发，请重新审批', value: rest.value })
          }
          break
        }
      }
      const node = param.nodeId ? this.repo.byId(param.nodeId) : undefined
      if (!node) {
        results.push({ templateRef: param.templateRef ?? param.nodeId, nodeId: null, ok: false, message: `已跳过:节点 ${param.nodeId} 已删除,参数未下发`, value: param.value })
        continue
      }
      // 停用/解绑守卫:节点已停用或已不在配方所属产线(被解绑/改挂)→ 不下发,
      // 明确记因(run.results 可见),其余参数照常
      if (!node.enabled) {
        results.push({ templateRef: node.templateRef, nodeId: node.id, ok: false, message: `已跳过:节点「${node.name}」已停用,参数未下发`, value: param.value })
        continue
      }
      if (evaluateOntologyGuards) {
        try {
          const fromVal = opts.approvedReadbacks ? opts.approvedReadbacks.get(node.id)?.value ?? null : node.value ?? node.readValue
          const ont = evaluateOntologyGuards(recipe.lineId, [{ nodeId: node.id, from: fromVal, to: param.value }], { productId: recipe.productId, recipeId: recipe.id })
          if (ont.blocked) {
            const v = ont.violations[0]!
            results.push({ templateRef: node.templateRef, nodeId: node.id, ok: false, message: `本体运行时守卫阻断:${v.message}(规则 ${v.ruleId};本体包 ${ont.packHash.slice(0, 12)})`, value: param.value })
            continue
          }
        }
        catch { /* 守卫求值异常不改变既有校验;写咽喉限界仍生效 */ }
      }
      if (node.lineId !== recipe.lineId) {
        results.push({ templateRef: node.templateRef, nodeId: node.id, ok: false, message: `已跳过:节点「${node.name}」已取消绑定(${node.lineId ? '已改挂其他产线' : '已从产线移除'}),参数未下发`, value: param.value })
        continue
      }
      // 2026-10-28:trial/候选覆盖值必须再过一次配方工艺窗口。
      // 配方路径在 write() 里 skipRecipe:true(保存值已在保存时校验),但 trial 的
      // overrides 是新值 —— 曾在 40~48 的配方窗下把 80/120 写进 PLC。
      if (opts.enforceRecipeWindow) {
        try {
          assertWithinLimits(node, param.value, { includeSoft: true, skipRecipe: false })
        }
        catch (err) {
          results.push({
            templateRef: node.templateRef,
            nodeId: node.id,
            ok: false,
            message: `候选值未下发(越界):${err instanceof Error ? err.message : String(err)}`,
            value: param.value,
          })
          continue
        }
      }
      let driverStarted = false
      const bindingCurrent = this.bindingGuard(node)
      try {
        opts.executionScope?.assertActive()
        const outcome = await this.write(node.id, param.value, run.id, opts.writeMeta ?? { source: 'recipe', actor: 'recipe' }, opts.executionScope, (attemptId?: string) => {
          driverStarted = true
          // Only mark an attempt started once the write has reached the driver boundary.
          captureAttemptStarted(opts.tuningCapture, { attemptId, nodeId: node.id, requestedValue: param.value })
        }, opts.approvedReadbacks, opts.expected, opts.settlingBatch)
        opts.executionScope?.assertActive()
        // ACK 鉴定:命令 ok 但仅链路受理(mqtt/http-no-echo/mock)→ 独立回读补验
        const v: WriteVerifyOutcome = await verifyRecipeWrite({
          readNow: id => bindingCurrent()
            ? this.readNow(id)
            : Promise.resolve({ ok: false, value: null, message: '绑定变化，不支持读取旧目标' }),
        }, node, param.value, outcome, { tolerance: writeTolerance(node) })
        opts.executionScope?.assertActive()
        if (!bindingCurrent()) {
          const message = '配方写入或复核期间节点绑定变化，旧目标状态须独立核实'
          this.resettleWriteAttempt(outcome.attemptId, 'unknown', message)
          results.push({ templateRef: node.templateRef, nodeId: node.id, value: param.value, ok: false, message, ack: 'unverified', verify: { verdict: 'unverified', attempts: v.attempts }, attemptId: outcome.attemptId })
          continue
        }
        const ackTag = v.verdict === 'verified' ? '' : v.verdict === 'failed' ? '' : ` · ${v.message}`
        results.push({
          templateRef: node.templateRef,
          nodeId: node.id,
          ok: outcome.ok,
          message: outcome.ok ? `${outcome.message}${ackTag}` : outcome.message,
          value: param.value,
          ack: v.ack,
          verify: { verdict: v.verdict, attempts: v.attempts },
          // 只有独立回读证实才写 readback；写回显/链路 ACK 不得冒充设备回读。
          readback: v.verdict === 'verified' && v.readbackValue != null && Number.isFinite(Number(v.readbackValue))
            ? Number(v.readbackValue)
            : null,
          ...(outcome.attemptId ? { attemptId: outcome.attemptId } : {}),
        })
      }
      catch (err) {
        let inactive = false
        try {
          opts.executionScope?.assertActive()
        }
        catch {
          inactive = true
        }
        if (inactive && driverStarted) {
          results.push({ templateRef: node.templateRef, nodeId: node.id, ok: false, message: '执行租约失效:写入已进入驱动,设备状态不确定,须核实;后续参数未下发', value: param.value, ack: 'unverified', verify: { verdict: 'unverified', attempts: 0 } })
        }
        else {
          results.push({ templateRef: node.templateRef, nodeId: node.id, ok: false, message: inactive ? '执行租约失效:参数未下发' : err instanceof Error ? err.message : String(err), value: param.value })
        }
        if (inactive) {
          for (const rest of recipe.params.slice(index + 1)) {
            results.push({ templateRef: rest.templateRef ?? rest.nodeId, nodeId: rest.nodeId, ok: false, message: '已跳过:执行租约失效,未下发', value: rest.value })
          }
          break
        }
      }
    }
    run.results = results
    run.ackSummary = summarizeAck(results)
    getDcwRecipeRepo().updateRun(run)
  }

  /** v19 试验节拍:同产线两次 trial 的最小间隔(防连发震荡;env 可调)。
   *  P1-5 落盘:重启读盘续算(防"重启即绕试验节拍")。 */
  private static readonly TRIAL_INTERVAL_MS = resolveTrialIntervalMs(process.env.AW_TRIAL_INTERVAL_MS)
  private trialLastAt = new Map<string, number>(
    Object.entries(hydrateTrialLastAt()).map(([k, v]) => [k, Number(v)]),
  )

  private assertTrialCadence(lineId: string): void {
    if (DcwControllerRecipes.TRIAL_INTERVAL_MS <= 0) return
    const last = this.trialLastAt.get(lineId) ?? 0
    const elapsed = Date.now() - last
    if (elapsed < DcwControllerRecipes.TRIAL_INTERVAL_MS) {
      throw new AppError(429, ErrorCodes.WRITE_FREQUENT, `本产线上一次配方试验距今仅 ${Math.floor(elapsed / 1000)}s,试验节拍为 ≥${Math.round(DcwControllerRecipes.TRIAL_INTERVAL_MS / 1000)}s(防连发震荡),请等待 ${Math.ceil((DcwControllerRecipes.TRIAL_INTERVAL_MS - elapsed) / 1000)}s 后再试`)
    }
  }

  /** 只读试验节拍检查(工具挂 HITL 卡前早拒;执行层仍会同步重验并占位)。 */
  trialCadenceError(lineId: string): string | null {
    try {
      this.assertTrialCadence(lineId)
      return null
    }
    catch (err) {
      return err instanceof Error ? err.message : String(err)
    }
  }

  /** 占位试验节拍(与 assertTrialCadence 同步调用,中间不得有 await;B-P1-2)。 */
  private claimTrialCadence(lineId: string): void {
    const at = Date.now()
    this.trialLastAt.set(lineId, at)
    setTrialLastAt(lineId, at) // P1-5 落盘
  }

  /**
   * Recipe 手动应用 / Agent 试验(一键下发工艺参数集;不激活产线窗口)。
   * v19 trial 语义:**声明式覆盖集** —— 提供 overrides 时只写 overrides 列出的节点
   * (实测教训 2026-10-04 场景C:两参试验曾把配方内未提及的 zone1 一并写向旧值,
   * 覆盖 lastGood 200.6 → 190);不提供 overrides = 整批(全部配方参数)。
   * trial 不写配方版本(复测有进步才由 Agent recipe_update 固化);受同线节拍卡控;
   * 四层限界在 write() 咽喉点照常拦截(量程∩参数∩产品)。
   */
  async applyRecipe(recipeId: string, opts: {
    [trustedRecovery]?: boolean
    approvedReadbacks?: ReadonlyMap<string, RecipeReadback>
    overrides?: Array<{ nodeId: string, value: number }>
    trial?: boolean
    /** Agent 下发族标记:置真才受 recipe 级下发间隔卡控(人工 REST/系统路径豁免) */
    agentDispatch?: boolean
    /** 本次下发的审批单 id(锚自豁免:自己刚获批的那次不卡自己;不同 id 且锚新鲜 = 竞态拦截) */
    agentApprovalId?: string
    /** Agent 下发身份（trial 与正式 apply 共用）：写账归因/互斥/回退冷却方向性依赖它。 */
    agentTrialMeta?: Omit<DcwWriteMeta, 'source' | 'approvalId'>
    /** Trusted task fence for agent-controlled writes. */
    executionScope?: ExecutionScope
    /** 应急豁免:仅跳过 recipe 级频控(审批/四层限界/试验节拍照常) */
    emergency?: boolean
    /** R42 人类已批准例外（仅由 human/manual 例外执行端点注入；agent/auto 不可设置） */
    exception?: { id: string, actor: string, params: Array<{ nodeId: string, value: number }> }
    /** 经认证的人类控制面操作者（manual REST/界面下发）；仅用于写账与历史归因 */
    humanMeta?: Omit<DcwWriteMeta, 'source' | 'approvalId'>
    /** R70 调控历史捕获元数据（不改变控制/审批语义） */
    tuningMeta?: {
      actionId?: string
      hypothesis?: string
      rationale?: string
      proposalId?: string
      rollback?: boolean
      baselineSnapshot?: RecipeView['params']
      baselineVersion?: number | null
      historyRefs?: TuningHistoryRef[]
      expected?: TuningExpected | null
      origin?: TuningOrigin
    }
  } = {}) {
    opts.executionScope?.assertActive()
    this.ensureLoop()
    const repo = getDcwRecipeRepo()
    const recipe = repo.byId(recipeId)
    if (!recipe) throw new AppError(404, ErrorCodes.NOT_FOUND, `Recipe 不存在: ${recipeId}`)
    if (recipe.params.length === 0) throw new AppError(400, ErrorCodes.VALIDATION_ERROR, 'Recipe 无工艺参数,无可下发内容')
    const overrides = opts.overrides ?? []
    const duplicateNodeIds = [...new Set(overrides.map(o => o.nodeId).filter((id, i, arr) => arr.indexOf(id) !== i))]
    if (duplicateNodeIds.length > 0) {
      throw new AppError(400, ErrorCodes.VALIDATION_ERROR, `覆盖参数节点重复: ${duplicateNodeIds.join(', ')}(同一节点只能提供一个目标值;否则批次写入值与冻结快照会不一致)`)
    }
    const unknown = overrides.filter(o => !recipe.params.some(p => p.nodeId === o.nodeId))
    if (unknown.length) {
      throw new AppError(400, ErrorCodes.VALIDATION_ERROR, `覆盖参数不在配方内: ${unknown.map(o => o.nodeId).join(', ')}(试验只能修改配方已有参数的值;新增参数请先 recipe_update)`)
    }
    let opLocked = false
    let verified = false
    const batch: SettlingBatch | undefined = settlingEnabled(recipe.lineId)
      ? { lineId: recipe.lineId, recipeId, definition: JSON.stringify(recipe), guarded: !!(opts.agentDispatch || opts.trial) && !opts[trustedRecovery], started: false }
      : undefined
    const release = beginSettlingDispatch(recipe.lineId)
    try {
      if (batch?.guarded) {
        const gate = await checkSettlingGate(recipe.lineId, recipeId)
        if (!gate.ok) throw new AppError(429, ErrorCodes.WRITE_FREQUENT, gate.reason)
        if (batch.definition !== JSON.stringify(repo.byId(recipeId)))
          throw new AppError(409, ErrorCodes.CONFLICT, '稳态检查期间配方已变更，拒绝下发')
        opts.executionScope?.assertActive()
      }
      if (opts.trial) this.assertTrialCadence(recipe.lineId)
      if (opts.agentDispatch) {
        assertRecipeOpIntervalForExecution(recipe, { approvalId: opts.agentApprovalId, emergency: opts.emergency })
        beginRecipeOp(recipeId, recipe.name)
        opLocked = true
      }
      // 在所有早拒之后同步占位，在飞期间不允许第二条试调挤入。
      if (opts.trial) this.claimTrialCadence(recipe.lineId)
      const run = await this.applyRecipeLocked(recipe, opts, overrides, batch)
      verified = run.results.length > 0 && run.results.every(r => r.ok && r.verify?.verdict === 'verified')
      return run
    }
    finally {
      if (opLocked) endRecipeOp(recipeId)
      try {
        if (batch?.started) recordSettlingAction(batch.lineId, batch.trialId, verified)
      }
      finally { release() }
    }
  }

  /** applyRecipe 的持锁段(调用方已通过节拍/频控判定并在飞占位;不得在此重复占位)。 */
  private async applyRecipeLocked(
    recipe: RecipeView,
    opts: {
      approvedReadbacks?: ReadonlyMap<string, RecipeReadback>
      overrides?: Array<{ nodeId: string, value: number }>
      trial?: boolean
      agentDispatch?: boolean
      agentApprovalId?: string
      agentTrialMeta?: Omit<DcwWriteMeta, 'source' | 'approvalId'>
      executionScope?: ExecutionScope
      emergency?: boolean
      exception?: { id: string, actor: string, params: Array<{ nodeId: string, value: number }> }
      humanMeta?: Omit<DcwWriteMeta, 'source' | 'approvalId'>
      tuningMeta?: {
        actionId?: string
        hypothesis?: string
        rationale?: string
        proposalId?: string
        rollback?: boolean
        baselineSnapshot?: RecipeView['params']
        baselineVersion?: number | null
        historyRefs?: TuningHistoryRef[]
        expected?: TuningExpected | null
        origin?: TuningOrigin
      }
    },
    overrides: Array<{ nodeId: string, value: number }>,
    settlingBatch?: SettlingBatch,
  ): Promise<RecipeRunView> {
    opts.executionScope?.assertActive()
    const repo = getDcwRecipeRepo()
    const recipeId = recipe.id
    // R42：整批写前先做 live gate（停线/链路不可用/快照过期一律不创建成功写批次）
    {
      const { checkLiveGate } = await import('../recipe-write-guard')
      const live = await checkLiveGate(recipe.lineId)
      if (!live.ok) throw new AppError(409, live.code, live.message)
    }
    // 声明式覆盖集:有 overrides 只写声明的节点(未声明参数保持现状,绝不顺带整批);
    // 无 overrides(手动应用/统一回退重下发)= 整批语义
    const effective = overrides.length > 0
      ? overrides.map((o) => {
          const p = recipe.params.find(x => x.nodeId === o.nodeId)!
          return { ...p, value: o.value }
        })
      : recipe.params
    // trial/部分覆盖也冻结完整配方快照(合并未覆盖参数);results 仍只记录本次实际下发的覆盖参数。
    const fullSnapshot = overrides.length > 0
      ? recipe.params.map((p) => {
          const o = overrides.find(x => x.nodeId === p.nodeId)
          return o ? { ...p, value: o.value } : { ...p }
        })
      : effective
    // R42 例外批次：在执行任何写之前校验绑定（human/manual/recipe/version/hash/expiry）与绝对上限。
    if (opts.exception) {
      const { validateExceptionBatch } = await import('../recipe-exceptions')
      const v = validateExceptionBatch({
        exceptionId: opts.exception.id, actor: opts.exception.actor,
        recipeId: recipe.id, recipeVersion: recipe.version ?? 0, params: opts.exception.params, nodes: effective.map(p => ({ nodeId: p.nodeId, value: p.value })),
      })
      if (!v.ok) throw new AppError(400, ErrorCodes.EXCEPTION_INVALID, v.message)
      const { checkHardLimits } = await import('../recipe-write-guard')
      for (const p of effective) {
        const node = this.repo.byId(p.nodeId)
        if (!node) throw new AppError(404, ErrorCodes.NOT_FOUND, `例外执行节点不存在: ${p.nodeId}`)
        const hard = checkHardLimits(node, p.value, { exceptionAllowed: true })
        if (!hard.ok) throw new AppError(400, hard.code, `例外不可突破设备绝对上限/寄存器范围：${hard.message}`)
      }
    }
    // 挂卡期间任何一项漂移，整批在首写前拒绝。逐项写入仍需再次核对，防止批内变更。
    let approvedReadbacks = opts.approvedReadbacks
    if (approvedReadbacks || (settlingBatch?.guarded && opts.trial)) {
      const fresh = await this.readRecipeTargets(recipe.lineId, effective, approvedReadbacks)
      opts.executionScope?.assertActive()
      if (settlingBatch?.guarded && opts.trial) {
        if (effective.some(p => fresh.get(p.nodeId)?.value === p.value))
          throw new AppError(409, ErrorCodes.CONFLICT, '试调含与设备实读相同的参数，无法逐项判定，请移除持平项后重新提交，未下发')
        approvedReadbacks = fresh
      }
    }
    const run = repo.createRun(recipe, effective, fullSnapshot)
    // Agent 下发族（trial 与非 trial 的 recipe_apply/propose）统一携带身份元数据：
    // 写账 source=agent → 审计归因 + Agent 互斥/回退冷却方向性对正式下发同样生效。
    // trial 曾是唯一入口，导致 recipe_apply 的非 trial 写入被记成 recipe（治理旁路）。
    const agentMeta: DcwWriteMeta | undefined = opts.agentDispatch && opts.agentTrialMeta
      ? { ...opts.agentTrialMeta, source: 'agent', ...(opts.agentApprovalId ? { approvalId: opts.agentApprovalId } : {}) }
      : (opts.exception ? { source: 'manual' as const, actor: opts.exception.actor } : undefined)
    const humanMeta: DcwWriteMeta | undefined = !opts.agentDispatch && !opts.exception && opts.humanMeta
      ? { ...opts.humanMeta, source: 'manual' }
      : undefined
    const writeMeta: DcwWriteMeta | undefined = opts.exception
      ? { ...(agentMeta ?? { source: 'manual', actor: opts.exception.actor }), exceptionId: opts.exception.id, exceptionActor: opts.exception.actor, exceptionRecipeId: recipe.id, exceptionRecipeVersion: recipe.version ?? 0, exceptionParams: opts.exception.params }
      : (agentMeta ?? humanMeta)
    // R70：基准冻结到活动窗口当时版本（而非可变定义）；否则活动 v3 + 定义 v4 场景会把
    // 两版混成同一 base/dispatch，破坏工况键与变更来源。
    const activeLineRun = getActiveLineRun(recipe.lineId)
    const activeRecipeVersion = activeLineRun && activeLineRun.recipeId === recipe.id ? activeLineRun.recipeVersion ?? null : null
    const activeBaselineHistory = activeRecipeVersion != null
      ? (recipe.paramsHistory ?? []).find(h => h.version === activeRecipeVersion)
      : undefined
    const baselineSnapshot = opts.tuningMeta?.baselineSnapshot ?? activeBaselineHistory?.params ?? recipe.params
    const baselineVersion = opts.tuningMeta?.baselineVersion ?? activeRecipeVersion ?? recipe.version ?? null
    // R70：在首次设备写入前持久化动作意图；历史失败不得阻断既有控制/安全链。
    const tuningCapture = captureDispatchStart({
      actionId: opts.tuningMeta?.actionId,
      recipe,
      baselineSnapshot,
      baselineVersion,
      overrides,
      trial: opts.trial,
      rollback: opts.tuningMeta?.rollback,
      actor: writeMeta,
      approvalIds: opts.agentApprovalId ? [opts.agentApprovalId] : [],
      hypothesis: opts.tuningMeta?.hypothesis ?? writeMeta?.hypothesis,
      rationale: opts.tuningMeta?.rationale,
      proposalId: opts.tuningMeta?.proposalId ?? writeMeta?.proposalId,
      historyRefs: opts.tuningMeta?.historyRefs,
      expected: opts.tuningMeta?.expected,
      origin: opts.tuningMeta?.origin,
    })
    if (settlingBatch?.guarded && opts.trial) {
      if (!tuningCapture?.actionId) {
        repo.closeRun(run.id)
        throw new AppError(503, ErrorCodes.CONFLICT, '无法登记本轮试调，已关闭批次，未下发')
      }
      settlingBatch.trialId = tuningCapture.actionId
    }
    try {
      await this.writeRecipeParams({ ...recipe, params: effective }, run, { settlingBatch, enforceRecipeWindow: overrides.length > 0 && !opts.exception, writeMeta, requireActiveLine: opts.trial === true || opts.agentDispatch === true, ...(opts.executionScope ? { executionScope: opts.executionScope } : {}), tuningCapture, approvedReadbacks, expected: opts.tuningMeta?.expected })
    }
    catch (err) {
      if (run.results?.length) {
        captureDispatchFinish(tuningCapture, {
          run,
          approvalIds: opts.agentApprovalId ? [opts.agentApprovalId] : [],
          hypothesis: opts.tuningMeta?.hypothesis ?? writeMeta?.hypothesis,
          rationale: opts.tuningMeta?.rationale,
          expected: opts.tuningMeta?.expected ?? null,
          historyRefs: opts.tuningMeta?.historyRefs,
        })
      }
      throw err
    }
    captureDispatchFinish(tuningCapture, {
      run,
      approvalIds: opts.agentApprovalId ? [opts.agentApprovalId] : [],
      hypothesis: opts.tuningMeta?.hypothesis ?? writeMeta?.hypothesis,
      rationale: opts.tuningMeta?.rationale,
      expected: opts.tuningMeta?.expected ?? null,
      historyRefs: opts.tuningMeta?.historyRefs,
    })
    let completedUnderLease = true
    try {
      opts.executionScope?.assertActive()
    }
    catch {
      completedUnderLease = false
    }
    const initialAcks = run.ackSummary ?? summarizeAck(run.results)
    if ((opts.executionScope || settlingBatch) && (!completedUnderLease || initialAcks.failed > 0 || initialAcks.unverified > 0)) {
      // An incomplete batch must not replace the active recipe context.
      completedUnderLease = false
    }
    // 运行中应用新配方版本 → 谱系拆段(A13):旧段在 now 闭合,新段记录新版本/内容 hash。
    try {
      if (!completedUnderLease) throw new Error('recipe batch incomplete')
      opts.executionScope?.assertActive()
      const { getActiveLineRun, setActiveLineRun } = await import('../line-run')
      opts.executionScope?.assertActive()
      const active = getActiveLineRun(recipe.lineId)
      if (active) {
        const switchedAt = Date.now()
        const { closeContextSegment, openContextSegment } = await import('../../process-model/context')
        opts.executionScope?.assertActive()
        // 活动窗口的配方身份同步切换:DAQ 入库打标、配方数采窗口都从活动窗口取值,
        // 只拆段不换身份会让切换后的样本仍带旧 recipeId(段与数据标签互相矛盾)。
        const { getDcwProductRepo } = await import('../dcw-product.repo')
        opts.executionScope?.assertActive()
        const product = getDcwProductRepo().byId(recipe.productId)
        closeContextSegment(active.runId, switchedAt)
        setActiveLineRun({
          ...active,
          recipeId: recipe.id,
          recipeVersion: recipe.version ?? 0,
          recipeName: recipe.name,
          productId: product?.id ?? active.productId,
          productName: product?.name ?? active.productName,
        })
        openContextSegment({
          id: active.runId, lineId: recipe.lineId, recipeId: recipe.id,
          startedAt: new Date(switchedAt).toISOString(), recipeVersion: recipe.version ?? 0, paramsSnapshot: fullSnapshot,
        })
      }
    }
    catch { /* 谱系不可用只降级,不阻断下发 */ }
    try {
      opts.executionScope?.assertActive()
    }
    catch {
      const last = run.results[run.results.length - 1]
      if (last?.ok) {
        last.ok = false
        last.ack = 'unverified'
        last.verify = { verdict: 'unverified', attempts: 0 }
        last.message = `${last.message};执行租约失效,批次完成状态不确定,须核实设备`
        run.ackSummary = summarizeAck(run.results)
        repo.updateRun(run)
      }
    }
    // ACK 鉴定判定落账(单一咽喉点:REST 手动/Agent 工具/回退/系统路径全覆盖):
    // failed≥1 → error;仅 unverified(链路受理未证实)→ warn;全部设备证实 → info。
    // error/warn 同时向该线 operate 授权用户定向告警(生产化:假成功必须有人看到)。
    const acks = run.ackSummary ?? summarizeAck(run.results)
    const level: 'info' | 'warn' | 'error' = acks.failed > 0 ? 'error' : acks.unverified > 0 ? 'warn' : 'info'
    try {
      recordOps({
        actor: agentMeta?.actor ?? (opts.agentDispatch ? 'agent-dispatch' : 'system'),
        actorName: agentMeta?.actorName ?? (opts.agentDispatch ? 'Agent 整批下发' : '产线系统'),
        actorKind: agentMeta ? 'agent' : 'system',
        action: 'recipe.dispatch.ack',
        kind: 'write',
        targetKind: 'recipe',
        targetId: recipeId,
        recipeId,
        lineId: recipe.lineId ?? '',
        productId: recipe.productId ?? '',
        level,
        summary: `批次 ${run.id.slice(0, 8)} ACK 鉴定:证实 ${acks.verified}/${acks.total},未证实 ${acks.unverified},失败 ${acks.failed}${level === 'error' ? '(存在写入失败)' : level === 'warn' ? '(部分参数仅链路受理,设备侧未证实)' : ''}`,
        detail: { runId: run.id, ackSummary: acks, trial: opts.trial === true, agentDispatch: opts.agentDispatch === true },
      })
      if (level !== 'info' && recipe.lineId) {
        notifyLineOperators(recipe.lineId, {
          eventId: `recipe_dispatch_ack:${run.id}`,
          title: level === 'error' ? `⛔ 下发存在写入失败(${recipe.name})` : `⚠️ 下发部分参数未获设备证实(${recipe.name})`,
          body: `批次 ${run.id.slice(0, 8)}:证实 ${acks.verified}/${acks.total},未证实 ${acks.unverified},失败 ${acks.failed}。请核查产线侧执行情况。`,
          payload: { runId: run.id, ackSummary: acks, lineId: recipe.lineId, level },
        })
      }
    }
    catch { /* 判定留痕失败不影响下发结果 */ }
    if (opts.trial) {
      this.trialLastAt.set(recipe.lineId, Date.now())
      setTrialLastAt(recipe.lineId, Date.now()) // P1-5 落盘
    }
    // Agent 下发成功即前移锚(封 auto 绑定无审批连发:两次已生效下发也须 ≥ opIntervalMs)
    if (opts.agentDispatch) {
      recordRecipeOpAnchor({
        recipeId,
        at: Date.now(),
        approvalId: opts.agentApprovalId ?? '',
        agentId: agentMeta?.actor ?? '',
        op: opts.trial ? 'trial' : 'apply',
        source: 'agent-executed',
      })
    }
    return run
  }

  closeRun(id: string) {
    return getDcwRecipeRepo().closeRun(id)
  }

  /**
   * v19 统一回退:定义回退到目标版本(非破坏,生成新版本)+ **该版本参数整批重下发到 PLC**
   * (与 recipe_rollback 仅改定义的区别:本方法把恢复值真正写回产线,批次级恢复)。
   * 下发走 write() 咽喉点,四层限界照常(回退值是历史已固化参数,量程/参数/产品层兜底)。
   */
  async rollbackRecipeAndDispatch(recipeId: string, opts: {
    /** Trusted in-process observer. Reconcile this definition before any device write. */
    onDefinitionCommitted?: (recipe: RecipeView) => void
    version?: number
    toLastGood?: boolean
    by?: 'user' | 'agent' | 'system'
    actorName?: string
    actor?: string
    description?: string
    agentDispatch?: boolean
    agentApprovalId?: string
    agentTrialMeta?: Omit<DcwWriteMeta, 'source' | 'approvalId'>
    executionScope?: ExecutionScope
    emergency?: boolean
    historyRefs?: TuningHistoryRef[]
  }): Promise<{ recipe: RecipeView, run: RecipeRunView, definitionNoop?: boolean }> {
    opts.executionScope?.assertActive()
    const beforeRecipe = getDcwRecipeRepo().byId(recipeId)
    // 仅人工/系统、独立审批或仓库验证通过的 lastGood 能立即恢复。
    // 自动指定历史版本仍是一次主动调节，先判稳再改定义，执行层继续复核。
    const trusted = !opts.agentDispatch || opts.toLastGood === true || !!opts.agentApprovalId
    if (!trusted && beforeRecipe && settlingEnabled(beforeRecipe.lineId)) {
      const definition = JSON.stringify(beforeRecipe)
      const gate = await checkSettlingGate(beforeRecipe.lineId, recipeId)
      if (!gate.ok) throw new AppError(429, ErrorCodes.WRITE_FREQUENT, gate.reason)
      opts.executionScope?.assertActive()
      if (definition !== JSON.stringify(getDcwRecipeRepo().byId(recipeId)))
        throw new AppError(409, ErrorCodes.CONFLICT, '稳态检查期间配方已变更，未回退定义')
    }
    // 即便豁免等待，也不能在其他批次写入时先改配方定义。
    if (beforeRecipe && settlingBusy(beforeRecipe.lineId))
      throw new AppError(429, ErrorCodes.WRITE_FREQUENT, '同产线已有下发执行中，请待本批结束后恢复。')
    const beforeSnapshot = beforeRecipe ? cloneRecipe(beforeRecipe) : null
    const versionBefore = beforeRecipe?.version ?? 1
    const rollbackReason = opts.description ?? '统一回退(定义回退+PLC 整批恢复)'
    const rollbackCapture = beforeSnapshot
      ? beginRollbackAction({
          recipeBefore: beforeSnapshot,
          actor: {
            by: opts.by ?? (opts.agentDispatch ? 'agent' : 'system'),
            actor: opts.actor ?? 'system',
            actorName: opts.actorName ?? 'Agent',
          },
          rationale: rollbackReason,
          historyRefs: opts.historyRefs,
          origin: 'recovery',
          channelId: opts.agentTrialMeta?.channelId,
          sessionId: opts.agentTrialMeta?.sessionId,
          taskId: opts.agentTrialMeta?.taskId,
        })
      : null
    const updated = this.revertRecipe(recipeId, {
      version: opts.toLastGood ? undefined : opts.version,
      toLastGood: opts.toLastGood === true,
    }, {
      by: opts.by ?? 'agent',
      actorName: opts.actorName ?? 'Agent',
      actor: opts.actor ?? 'system',
      description: rollbackReason,
    }, { allowNoop: true, skipTuningCapture: true })
    if (rollbackCapture && beforeSnapshot) {
      captureRollbackDefinition(rollbackCapture, {
        recipeBefore: beforeSnapshot,
        recipeAfter: cloneRecipe(updated),
        rationale: rollbackReason,
      })
    }
    // 定义已在目标态(allowNoop)≠PLC 已在目标态:整批恢复照常执行
    const definitionNoop = (updated.version ?? 1) === versionBefore
    if (!definitionNoop) opts.onDefinitionCommitted?.(updated)
    opts.executionScope?.assertActive()
    const run = await this.applyRecipe(recipeId, {
      [trustedRecovery]: trusted,
      agentDispatch: opts.agentDispatch,
      agentApprovalId: opts.agentApprovalId,
      agentTrialMeta: opts.agentTrialMeta,
      executionScope: opts.executionScope,
      emergency: opts.emergency,
      tuningMeta: {
        actionId: rollbackCapture?.actionId,
        rollback: true,
        rationale: rollbackReason,
        hypothesis: opts.agentTrialMeta?.hypothesis,
        proposalId: opts.agentTrialMeta?.proposalId,
        baselineSnapshot: beforeSnapshot?.params ?? updated.params,
        baselineVersion: beforeSnapshot?.version ?? versionBefore,
        historyRefs: opts.historyRefs,
      },
    })
    return { recipe: updated, run, definitionNoop }
  }

  // ---------- 产线(实体 CRUD;节点/产品/配方挂载其下实现隔离) ----------
}
