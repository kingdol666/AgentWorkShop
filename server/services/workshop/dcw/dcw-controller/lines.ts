/**
 * DcwControllerLines —— 产线 / 运行 / 查询
 * (拆分层,承 DcwControllerRecipes;方法体与原文件逐行一致)
 */
import { DcwControllerRecipes } from './recipes'
import type { SettlingBatch } from './write'
import { beginSettlingDispatch, checkSettlingInterval, recordSettlingAction, settlingEnabled } from '../settling-gate'
import type { DcwWriteMeta, LineInput, LineQueryOpts, LineQueryResult, LineRunState, LineView, RecipeRunView, RecipeView } from '../../../../../shared/dcw-protocol'
import type { DcwNode } from '../dcw-node'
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

  /**
   * 解析产线的「运行命令」控制节点(MW0 运行字;1=运行 / 0=停机)。
   * 不硬编码节点 id:按节点名称/语义备注关键字在本产线节点内解析
   * (运行命令 / run cmd / run_cmd / cmd_run)。找不到返回 null(调用方按无命令节点降级)。
   */
  protected resolveRunCommandNode(lineId: string): DcwNode | null {
    const re = /运行命令|run[ _-]?cmd|cmd_run|cmd-run/i
    for (const n of this.repo.all()) {
      if (n.lineId !== lineId) continue
      if (re.test(n.name) || (n.semantics && re.test(n.semantics))) return n
    }
    return null
  }

  /** 运行字当前是否为「运行」(节点设定值优先,回读值兜底) */
  protected runCommandOnline(node: DcwNode): boolean {
    const current = typeof node.value === 'number' ? node.value : (typeof node.readValue === 'number' ? node.readValue : null)
    return current === 1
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
        n.value = null
        this.runtimes.get(n.id)?.rearm()
        this.emitNodeChanged('updated', n)
      }
    }
    if (opts?.purge) {
      this.repo.flushNow()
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
  async lineStart(lineId: string, recipeId: string, writeMeta?: DcwWriteMeta, executionScope?: ExecutionScope) {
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
      const run = await this.lineStartLocked(lineId, recipeId, writeMeta, executionScope, batch)
      verified = !run.endedAt && run.results.length > 0 && run.results.every(r => r.ok && r.verify?.verdict === 'verified')
      return run
    }
    finally {
      if (batch?.started) recordSettlingAction(lineId, undefined, verified)
      release()
    }
  }

  private async lineStartLocked(lineId: string, recipeId: string, writeMeta?: DcwWriteMeta, executionScope?: ExecutionScope, batch?: SettlingBatch) {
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
    const recipe = repo.byId(recipeId)
    if (!recipe) throw new AppError(404, ErrorCodes.NOT_FOUND, `Recipe 不存在: ${recipeId}`)
    if (recipe.lineId !== lineId) {
      throw new AppError(400, ErrorCodes.VALIDATION_ERROR, `配方「${recipe.name}」不属于产线「${line.name}」,请先将其产品挂载到本产线`)
    }
    if (recipe.params.length === 0) {
      throw new AppError(400, ErrorCodes.VALIDATION_ERROR, '开跑前必须先设定配方:当前 Recipe 无工艺参数')
    }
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
      await this.dispatchLineStart(recipe, run, writeMeta, executionScope, batch)
    }
    catch (err) {
      if (getActiveLineRun(lineId)?.runId === run.id) this.lineStop(lineId)
      else if (!run.endedAt) repo.closeRun(run.id)
      throw err
    }
    this.broadcast?.('dcw.controller', this.controllerState())
    return run
  }

  private async dispatchLineStart(recipe: RecipeView, run: RecipeRunView, writeMeta?: DcwWriteMeta, executionScope?: ExecutionScope, batch?: SettlingBatch) {
    const lineId = recipe.lineId
    const repo = getDcwRecipeRepo()
    // AW-01 幂等开跑:仅凭本次独立回读运行字=1 才跳过整批写；持久化/缓存的旧 value
    // 不能证明 PLC 仍在线（控制器重启后常见假在线）。读失败按未知处理并走受治理下发。
    const runCmd = this.resolveRunCommandNode(lineId)
    let alreadyOnline = false
    if (runCmd) {
      try {
        const freshRun = await this.readNow(runCmd.id)
        alreadyOnline = freshRun.ok && Number(freshRun.value) === 1
      }
      catch { alreadyOnline = false }
    }
    // 运行命令未在线：先经写咽喉下发 MW0=1（controlCommand 允许在停线/升温态发出），
    // 再等待 PLC 进入 state=3 才写配方参数。否则冷启动 PLC 时开跑会被 live gate 的
    // state=3 要求反向卡死（recipe 参数永远到不了设备）。
    if (runCmd && !alreadyOnline) {
      if (getActiveLineRun(lineId)?.runId !== run.id) {
        throw new AppError(409, ErrorCodes.CONFLICT, '开线期间批次已结束或被替换')
      }
      try {
        await this.write(runCmd.id, 1, null, {
          source: 'manual',
          actor: 'system',
          actorName: 'line-start',
          hypothesis: '产线开跑:运行命令(MW0)写 1 启动 PLC',
          controlCommand: true,
        }, executionScope, () => { if (batch) batch.started = true })
      }
      catch (err) {
        if (getActiveLineRun(lineId)?.runId === run.id) {
          clearActiveLineRun(lineId)
          repo.closeRun(run.id)
          clearDriftState(lineId)
        }
        throw err
      }
      const { checkLiveGate } = await import('../recipe-write-guard')
      const deadline = Date.now() + Number(process.env.AW_LINE_START_READY_TIMEOUT_MS ?? 60_000)
      for (;;) {
        const gate = await checkLiveGate(lineId)
        if (gate.ok) break
        if (Date.now() >= deadline) break
        if (gate.code !== 'LINE_NOT_RUNNING' && gate.code !== 'PLC_OFFLINE' && gate.code !== 'LIVE_STATE_UNAVAILABLE') break
        await new Promise(r => setTimeout(r, 300))
      }
    }
    const tuningCapture = alreadyOnline
      ? null
      : captureDispatchStart({
          recipe,
          baselineSnapshot: recipe.params,
          baselineVersion: recipe.version ?? null,
          actor: writeMeta ?? { source: 'recipe', actor: 'system' },
          hypothesis: writeMeta?.hypothesis ?? '',
          rationale: writeMeta?.hypothesis ?? '产线开跑下发活动配方',
          origin: 'normal',
        })
    if (!alreadyOnline) {
      try {
        await this.writeRecipeParams(recipe, run, { settlingBatch: batch, requireActiveRun: true, ...(writeMeta ? { writeMeta } : {}), executionScope, tuningCapture })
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
    // 沿用开线策略：独立回读到运行字，或至少一个配方参数已受理。全部失败时主动收窗。
    if (!alreadyOnline && !run.results.some(r => r.ok)) {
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
    if (!prev) throw new AppError(400, ErrorCodes.VALIDATION_ERROR, `产线「${line.name}」未在运行`)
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
    // AW-01 停线必须落设备:向「运行命令」节点(MW0)写 0 停机命令(走 DCW 写入咽喉,
    // 限界联锁/审计留痕同其余下发;无命令节点则按旧行为仅收窗)。写为异步驱动事务,
    // 与数采离线联动同口径 detached;失败只记日志,不回滚批次收窗。
    void this.stopRunCommand(lineId)
    this.broadcast?.('dcw.controller', this.controllerState())
    // 数采门控联动:该产线无活动配方即停止其节点采集,置 offline 并广播收敛
    void import('../../daq/daq-controller').then(({ getDaqController }) => {
      getDaqController().markLineOffline(lineId)
    }).catch(() => {})
    return run
  }

  /**
   * 停线设备命令:运行字(MW0)写 0。经 write() 咽喉走限界/审计/授权同口径校验;
   * 命令节点缺失或写入被联锁拒绝时返回 false 并留错误日志(不抛,避免阻断批次收窗)。
   */
  protected async stopRunCommand(lineId: string): Promise<boolean> {
    const node = this.resolveRunCommandNode(lineId)
    if (!node) return false
    try {
      await this.write(node.id, 0, null, {
        source: 'manual',
        actor: 'system',
        actorName: 'line-stop',
        hypothesis: `产线停线:运行命令(MW0)写 0 停机`,
        controlCommand: true,
      })
      return true
    }
    catch (err) {
      console.error(`[dcw] 停线命令写入失败(节点 ${node.id}):`, err instanceof Error ? err.message : err)
      return false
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
