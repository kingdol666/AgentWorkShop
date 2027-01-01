/**
 * DcwControllerLines —— 产线 / 运行 / 查询
 * (拆分层,承 DcwControllerRecipes;方法体与原文件逐行一致)
 */
import { DcwControllerRecipes } from './recipes'
import type { RunCommandSnapshot, SettlingBatch } from './write'
import { beginSettlingDispatch, checkSettlingInterval, recordSettlingAction, settlingEnabled } from '../settling-gate'
import type { DcwWriteMeta, LineInput, LineQueryOpts, LineQueryResult, LineRunState, LineView, RecipeRunView, RecipeView } from '../../../../../shared/dcw-protocol'
import { AppError, ErrorCodes } from '../../../../utils/errors'
import { clearActiveLineRun, countPersistedRunSamples, getActiveLineRun, getAllActiveLineRuns, setActiveLineRun } from '../line-run'
import { daqRuntimeSettings } from '../../settings'
import { getDcwLineRepo } from '../dcw-line.repo'
import { getDcwProductRepo } from '../dcw-product.repo'
import { getDcwRecipeRepo } from '../dcw-recipe.repo'
import { getRecipeRollBackManager } from '../recipe-rollback-manager'
import type { ExecutionScope } from '../../agents/execution-scope'
import { summarizeAck } from './write-verify'
import { captureDispatchFinish, captureDispatchStart } from '../tuning-history'
import { clearDriftState, getLineDriftState } from '../drift-watchdog'

export abstract class DcwControllerLines extends DcwControllerRecipes {
  listLines(): LineView[] {
    return getDcwLineRepo().all()
  }

  createLine(input: LineInput): LineView {
    return getDcwLineRepo().create(input)
  }

  updateLine(id: string, patch: Partial<LineInput>): LineView {
    return getDcwLineRepo().update(id, patch)
  }

  /** 删除产线:自动停止运行窗口。purge=true 连同旗下节点(含 Agent 绑定级联)/产品/配方一并删除;
   *  否则仅解除挂载(lineId='' 未分配),节点与历史数据保留 */
  async removeLine(id: string, opts?: { purge?: boolean }): Promise<void> {
    const line = getDcwLineRepo().byId(id)
    if (!line) throw new AppError(404, ErrorCodes.NOT_FOUND, `产线不存在: ${id}`)
    if (getActiveLineRun(id)) this.lineStop(id)
    // 快照迭代:purge 分支的 this.remove 会边遍历边删节点
    for (const n of [...this.repo.all()]) {
      if (n.lineId !== id) continue
      if (opts?.purge) this.remove(n.id)
      else {
        n.lineId = ''
        // 2026-10-28:解绑产线必须清掉当前设定 —— 否则保写心跳会以"未分配产线"身份
        // 继续把该线最后的 setpoint 写给 PLC(旧逻辑 !lineId 默认豁免产线门)。
        this.invalidateHoldValue(n)
        this.emitNodeChanged('updated', n)
      }
    }
    this.repo.flushNow()
    if (opts?.purge) {
      const productRepo = getDcwProductRepo()
      for (const p of productRepo.all()) {
        if (p.lineId === id) productRepo.remove(p.id)
      }
      const recipeRepo = getDcwRecipeRepo()
      for (const r of recipeRepo.list()) {
        if (r.lineId === id) recipeRepo.remove(r.id)
      }
    }
    else {
      const productRepo = getDcwProductRepo()
      for (const p of productRepo.all()) {
        if (p.lineId === id) productRepo.update(p.id, { lineId: '' })
      }
      const recipeRepo = getDcwRecipeRepo()
      for (const r of recipeRepo.list()) {
        if (r.lineId === id) recipeRepo.detachLine(r.id)
      }
    }
    getDcwLineRepo().remove(id)
    this.broadcast?.('dcw.controller', this.controllerState())
  }

  // ---------- 产线运营(逐产线开跑;开跑必设配方;窗口内数采逐样本打标) ----------

  /**
   * 产线开跑:选定产品+配方 → 下发配方参数 → 创建批次并激活**该产线**窗口。
   * 门控:配方必归属本产线的产品且含工艺参数 —— 未设定配方不可开跑数据采集。
   */
  async lineStart(lineId: string, recipeId: string, writeMeta?: DcwWriteMeta, executionScope?: ExecutionScope, approvedCommand?: RunCommandSnapshot | null, approvedParams?: string) {
    executionScope?.assertActive()
    const batch: SettlingBatch | undefined = settlingEnabled(lineId)
      ? { lineId, recipeId, guarded: false, started: false }
      : undefined
    let verified = false
    const release = beginSettlingDispatch(lineId)
    try {
      // 首次开线还没有当前采集窗；Agent 停线后再开不得清零上一次动作的等待时间。
      if (batch && writeMeta && writeMeta.source !== 'manual') {
        const gate = checkSettlingInterval(lineId)
        if (!gate.ok) throw new AppError(429, ErrorCodes.WRITE_FREQUENT, gate.reason)
      }
      const command = this.runCommandSnapshot(lineId)
      if (approvedCommand !== undefined && command?.identity !== approvedCommand?.identity)
        throw new AppError(409, ErrorCodes.CONFLICT, '审批期间运行命令绑定变更，请重新提交')
      const run = await this.lineStartLocked(lineId, recipeId, command, writeMeta, executionScope, batch, approvedParams)
      verified = !run.endedAt && run.results.length > 0 && run.results.every(r => r.ok && r.verify?.verdict === 'verified')
      return run
    }
    finally {
      if (batch?.started) recordSettlingAction(lineId, undefined, verified)
      release()
    }
  }

  private async lineStartLocked(lineId: string, recipeId: string, command: RunCommandSnapshot | null, writeMeta?: DcwWriteMeta, executionScope?: ExecutionScope, batch?: SettlingBatch, approvedParams?: string) {
    this.ensureLoop()
    if (!this.running) {
      throw new AppError(409, ErrorCodes.CONFLICT, '控制网关已暂停(暂停全部控制):开跑需下发配方参数,请先「恢复全部控制」')
    }
    const line = getDcwLineRepo().byId(lineId)
    if (!line) throw new AppError(404, ErrorCodes.NOT_FOUND, `产线不存在: ${lineId}`)
    const repo = getDcwRecipeRepo()
    // 2026-10-28:注册表可能指向一个已被关闭/不存在的批次(关闭接口/多入口/崩溃恢复竞态)。
    // 这种情况应清掉过期窗口后继续开跑,而不是把整条线永久卡在"已在运行"。
    const current = getActiveLineRun(lineId)
    if (current) {
      const dbRun = repo.runById(current.runId)
      if (dbRun && !dbRun.endedAt) {
        throw new AppError(409, ErrorCodes.CONFLICT, `产线「${line.name}」已在运行(批次 ${current.runId}),请先停止当前数据采集`)
      }
      clearActiveLineRun(lineId)
    }
    const currentRecipe = repo.byId(recipeId)
    if (!currentRecipe) throw new AppError(404, ErrorCodes.NOT_FOUND, `Recipe 不存在: ${recipeId}`)
    // 仓库原地更新配方。首次异步操作前固定本批参数及所有写目标，人工开批同样保护。
    const recipe = structuredClone(currentRecipe)
    const snapshot = approvedParams ?? this.lineStartSnapshot(recipe)
    if (recipe.lineId !== lineId) {
      throw new AppError(400, ErrorCodes.VALIDATION_ERROR, `配方「${recipe.name}」不属于产线「${line.name}」,请先将其产品挂载到本产线`)
    }
    if (recipe.params.length === 0) {
      throw new AppError(400, ErrorCodes.VALIDATION_ERROR, '开跑前必须先设定配方:当前 Recipe 无工艺参数')
    }
    if (command && recipe.params.some(p => p.nodeId === command.nodeId))
      throw new AppError(409, ErrorCodes.CONFLICT, '运行命令不能作为配方参数，请核实配方')
    const product = getDcwProductRepo().byId(recipe.productId)
    if (!product) {
      throw new AppError(400, ErrorCodes.VALIDATION_ERROR, '开跑前必须先设定配方:Recipe 未归属有效产品,请先补全产品信息')
    }
    // 运行门防僵尸:开跑即取代本产线全部历史未结束批次(超跑/重启泄漏的
    // endedAt=null 行会让 activeRunOfRecipe 的运行门被永久放行)
    for (const stale of repo.listRuns().filter(r => r.lineId === lineId && !r.endedAt)) {
      try {
        repo.closeRun(stale.id)
      }
      catch { /* 单行清理失败不阻断开跑 */ }
    }
    const run = repo.createRun(recipe)
    // 配方版本/工况谱系:开跑即开段(C8);落段失败不阻断开跑主链
    try {
      const { openContextSegment } = await import('../../process-model/context')
      executionScope?.assertActive()
      openContextSegment(run)
    }
    catch { /* 谱系不可用只降级 */ }
    try {
      executionScope?.assertActive()
      if (run.endedAt || getActiveLineRun(lineId)) {
        throw new AppError(409, ErrorCodes.CONFLICT, '开线期间批次已结束或被替换')
      }
    }
    catch (err) {
      repo.closeRun(run.id)
      throw err
    }
    clearDriftState(lineId)
    // 控制联锁需要先占位，但下发尚未完成时不能采集、打标或持久化为可恢复的活动窗口。
    setActiveLineRun({
      starting: true,
      lineId,
      runId: run.id,
      recipeId: recipe.id,
      recipeVersion: run.recipeVersion ?? recipe.version ?? 0,
      recipeName: recipe.name,
      productId: product.id,
      productName: product.name,
      startedAt: run.startedAt,
      taggedSamples: 0,
    })
    try {
      await this.dispatchLineStart(recipe, run, command, snapshot, writeMeta, executionScope, batch)
    }
    catch (err) {
      if (getActiveLineRun(lineId)?.runId === run.id) this.lineStop(lineId)
      else if (!run.endedAt) repo.closeRun(run.id)
      throw err
    }
    this.broadcast?.('dcw.controller', this.controllerState())
    return run
  }

  private async dispatchLineStart(recipe: RecipeView, run: RecipeRunView, command: RunCommandSnapshot | null, snapshot: string, writeMeta?: DcwWriteMeta, executionScope?: ExecutionScope, batch?: SettlingBatch) {
    const lineId = recipe.lineId
    const repo = getDcwRecipeRepo()
    // 明确绑定时只做采集接管。现场未启动或回读未知时不启机，也不补发配方。
    if (this.runCommandSnapshot(lineId)?.identity !== command?.identity)
      throw new AppError(409, ErrorCodes.CONFLICT, '开批期间运行命令绑定已变更')
    if (command) {
      await this.readRunCommand(lineId, command, 1)
      executionScope?.assertActive()
      if (!this.running || this.runCommandSnapshot(lineId)?.identity !== command.identity)
        throw new AppError(409, ErrorCodes.CONFLICT, '控制已暂停或运行命令绑定已变更')
    }
    else {
      const tuningCapture = captureDispatchStart({
        recipe,
        baselineSnapshot: recipe.params,
        baselineVersion: recipe.version ?? null,
        actor: writeMeta ?? { source: 'recipe', actor: 'system' },
        hypothesis: writeMeta?.hypothesis ?? '',
        rationale: writeMeta?.hypothesis ?? '开批下发活动配方',
        origin: 'normal',
      })
      try {
        await this.writeRecipeParams(recipe, run, { settlingBatch: batch, requireActiveRun: true, startSnapshot: snapshot, ...(writeMeta ? { writeMeta } : {}), executionScope, tuningCapture })
        captureDispatchFinish(tuningCapture, {
          run,
          hypothesis: writeMeta?.hypothesis ?? '',
          rationale: writeMeta?.hypothesis ?? '产线开跑下发活动配方',
        })
      }
      catch (err) {
        try {
          captureDispatchFinish(tuningCapture, {
            run,
            hypothesis: writeMeta?.hypothesis ?? '',
            rationale: writeMeta?.hypothesis ?? '产线开跑下发活动配方',
          })
        }
        catch { /* history must not mask control error */ }
        throw err
      }
    }
    try {
      executionScope?.assertActive()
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
      if (getActiveLineRun(lineId)?.runId === run.id) {
        // Do not stop a replacement run created while the driver was in flight.
        this.lineStop(lineId)
      }
      else if (!run.endedAt) {
        repo.closeRun(run.id)
      }
    }
    const active = getActiveLineRun(lineId)
    if (active?.runId !== run.id || run.endedAt) return
    // 未接管时至少一个配方参数已受理才开窗，全部失败则仅封批。
    if (!command && !run.results.some(r => r.ok)) {
      this.lineStop(lineId)
      return
    }
    // 在线接管只开采集窗，冷却从 startedAt 起算；无设备动作不得覆盖先前中断或试调。
    delete active.starting
    setActiveLineRun(active)
  }

  /** 产线停止:关闭该产线批次窗口(此后样本不再打标;数据保留可查)+ 该产线数采停摆 */
  lineStop(lineId: string) {
    const line = getDcwLineRepo().byId(lineId)
    if (!line) throw new AppError(404, ErrorCodes.NOT_FOUND, `产线不存在: ${lineId}`)
    const prev = clearActiveLineRun(lineId)
    if (!prev) throw new AppError(400, ErrorCodes.VALIDATION_ERROR, `产线「${line.name}」无活动批次`)
    for (const rt of this.runtimes.values()) {
      if (rt.node.lineId === lineId) rt.revokeHold()
    }
    clearDriftState(lineId)
    const run = getDcwRecipeRepo().closeRun(prev.runId)
    // 谱系关段(时间窗闭合;失败不阻断停线)
    void import('../../process-model/context').then(({ closeContextSegment }) => {
      closeContextSegment(run.id, run.endedAt ? Date.parse(run.endedAt) : Date.now())
    }).catch(() => {})
    // 运行门防僵尸:结清本产线**全部**未结束批次(多次 apply/崩溃/重启会泄漏
    // endedAt=null 的历史行;只结清注册表批次会让运行门被僵尸批次永久放行)
    for (const stale of getDcwRecipeRepo().listRuns().filter(r => r.lineId === lineId && !r.endedAt && r.id !== run.id)) {
      try {
        getDcwRecipeRepo().closeRun(stale.id)
      }
      catch { /* 单行清理失败不阻断停线 */ }
    }
    // 调控闭环封窗:该线 open 优化记录随批次窗口关闭(防跨批次污染)
    getRecipeRollBackManager().closeForLine(lineId)
    this.broadcast?.('dcw.controller', this.controllerState())
    // 数采门控联动:该产线无活动配方即停止其节点采集,置 offline 并广播收敛
    void import('../../daq/daq-controller').then(({ getDaqController }) => {
      if (!getActiveLineRun(lineId)) getDaqController().markLineOffline(lineId)
    }).catch(() => {})
    // 尾批可能仍在 DAQ 入库队列；封批回执只提供当下暂计，不回写历史批次。
    const persistedSamplesAtClose = countPersistedRunSamples(run.id)
    return {
      ...run,
      taggedSamples: Math.max(prev.taggedSamples, persistedSamplesAtClose ?? 0),
      persistedSamplesAtClose,
      sampleCountStatus: 'provisional' as const,
      deviceCommandSent: false as const,
      deviceState: 'unknown' as const,
    }
  }

  /** 单条产线运行状态(活动窗口 + 打标计数) */
  lineState(lineId: string): LineRunState {
    const base: LineRunState = { lineId, active: false, runId: null, recipeId: null, recipeName: null, productId: null, productName: null, startedAt: null, taggedSamples: 0, drift: null }
    const r = getActiveLineRun(lineId)
    if (!r) return base
    const driftState = getLineDriftState(lineId)
    const drift = driftState && driftState.runId === r.runId ? driftState : null
    return {
      ...base,
      active: true,
      runId: r.runId,
      recipeId: r.recipeId,
      recipeName: r.recipeName,
      productId: r.productId,
      productName: r.productName,
      startedAt: r.startedAt,
      // 优先以 TSDB 实际带 run_id 的持久行数为准；无 TSDB/不可读时回退已落盘的内存值。
      taggedSamples: countPersistedRunSamples(r.runId) ?? r.taggedSamples,
      drift,
    }
  }

  /** 全部产线运行状态(产线总览/状态条聚合) */
  allLineStates(): LineRunState[] {
    const lines = getDcwLineRepo().all()
    const seen = new Set(lines.map(l => l.id))
    const states = lines.map(l => this.lineState(l.id))
    // 已删除产线的残留窗口兜底展示(避免批次计数幽灵丢失)
    for (const r of getAllActiveLineRuns()) {
      if (!seen.has(r.lineId)) states.push(this.lineState(r.lineId))
    }
    return states
  }

  /** 是否存在任意活动产线窗口(数采全局快速门) */
  hasAnyActiveLineRun(): boolean {
    return getAllActiveLineRuns().length > 0
  }

  /**
   * 产线数据查询(产品/配方/工艺参数/时间/间隔 五维):
   * 打标样本跨通道聚合;paramKey 限定工艺参数(DAQ 模板),bucketMs 降采样。
   */
  async lineQuery(opts: LineQueryOpts): Promise<LineQueryResult> {
    const { getTsdb, waitForTsdb } = await import('../../daq/storage')
    await waitForTsdb()
    const { getDaqNodeRepo } = await import('../../daq/daq-node.repo')
    const { findDaqTemplate } = await import('../../daq/daq-templates')
    // 时间间隔参数(bucketMs):缺省与下限来自 daq.query.*(live 配置,热重载)
    const { defaultBucketMs, minBucketMs } = daqRuntimeSettings().query
    const bucketMs = opts.bucketMs == null ? defaultBucketMs : Math.max(minBucketMs, Math.min(3_600_000, Math.round(opts.bucketMs)))
    const nodeFilter = opts.nodeId ? opts.nodeId.split(',').map(x => x.trim()).filter(Boolean) : []
    const nodes = getDaqNodeRepo().all().filter((n) => {
      if (opts.paramKey && n.templateKey !== opts.paramKey) return false
      if (opts.lineId && (n.lineId ?? '') !== opts.lineId) return false
      // 节点维过滤(多节点绑定同模板时精确定位;支持多节点逗号分隔)
      if (nodeFilter.length > 0 && !nodeFilter.includes(n.id)) return false
      return true
    })
    // 多通道共享一个 limit 会先返回最旧桶并截断最新桶(6 通道 × 200 桶 > 800);
    // 逐节点取窗口末尾 limit 个桶,保证实时/托底聚合看到的是最新窗口。
    const { queryTaggedLatest } = await import('../../daq/storage/latest-window')
    const series = await queryTaggedLatest(getTsdb(), {
      productId: opts.productId,
      recipeId: opts.recipeId,
      lineId: opts.lineId,
      nodeIds: nodes.map(n => n.id),
      fromMs: opts.fromMs,
      toMs: opts.toMs,
      bucketMs,
      limit: opts.limit ?? 2000,
    })
    const channels: LineQueryResult['channels'] = []
    for (const n of nodes) {
      const points = series.get(n.id)
      if (!points || points.length === 0) continue
      const tpl = findDaqTemplate(n.templateKey)
      channels.push({
        nodeId: n.id,
        nodeName: n.name,
        templateRef: n.templateRef,
        ch: tpl?.ch ?? n.templateKey,
        unit: n.unit,
        points,
      })
    }
    return { productId: opts.productId ?? null, recipeId: opts.recipeId ?? null, channels }
  }

  // ---------- 产品 ----------
}
