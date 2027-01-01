/**
 * DcwControllerActuation —— 写执行 / 读执行 / 变更广播
 * (拆分层,承 DcwControllerState;方法体与原文件逐行一致)
 */
import { DcwControllerState } from './state'
import type { AepDcwNodeChange, WriteAckLevel, DcwWriteMeta } from '../../../../../shared/dcw-protocol'
import type { DcwWriteHistoryEntry } from '../dcw-recipe.repo'
import { AppError, ErrorCodes } from '../../../../utils/errors'
import type { DcwNode } from '../dcw-node'
import { applyTransform, inverseTransform } from '../../../../../shared/dcw-protocol'
import { findDcwTemplate } from '../dcw-templates'
import { getDcwLineRepo } from '../dcw-line.repo'
import { getDcwRecipeRepo } from '../dcw-recipe.repo'
import { randomUUID } from 'node:crypto'
import { resolveDcwDriver } from '../drivers'
import { beginGovernanceDriverCall, endGovernanceDriverCall } from '../../agents/governance-harness-audit'
import type { ExecutionScope } from '../../agents/execution-scope'
import type { DcwWriteOutcome } from '../dcw-runtime'
import { dcwBindingVersion, writeTolerance } from '../dcw-runtime'
import { getTsdb } from '../../daq/storage'
import { getAmlRuntime } from '../../aml/runtime'
import { markWriteDispatched, payloadHashOf, recordWriteIntent, settleWriteAttempt } from '../write-attempt-ledger'
import { getActiveLineRun } from '../line-run'
import { isRunCommandTarget } from '../line-run-command'
import { verifyWriteOutcome } from '../recipe-write-guard'
import { benchModeEnabled } from '../../bench-mode'

/** 驱动未显式上报 ack 时的旧口径归一(ok+回读→设备证实;ok 无回读→链路受理;失败→未证实) */
function normalizeAck(outcome: { ok: boolean, readback: number | null, ack?: WriteAckLevel }): WriteAckLevel {
  if (outcome.ack) return outcome.ack
  if (!outcome.ok) return 'unverified'
  return outcome.readback != null ? 'readback-verified' : 'transport-ack'
}

/** Task 8:治理库可用时登记写尝试;不可用(单测/降级)跳过,不阻断既有写路径 */
function beginWriteAttemptLedger(
  node: DcwNode,
  refs: { taskId?: string, approvalId?: string, executionLeaseId?: string, channelId?: string, agentId?: string, sessionId?: string },
  payload: unknown,
  request: { eng: number, plcTolerance: number, recipeRunId: string | null },
): { attemptId: string, db: import('node:sqlite').DatabaseSync } | null {
  try {
    const db = getAmlRuntime().db
    // 上下文优先级：活动批次 → recipe run → 空（读取面按 unknown 如实呈现，不猜）
    const run = getActiveLineRun(node.lineId)
    const recipeRun = request.recipeRunId ? getDcwRecipeRepo().runById(request.recipeRunId) : undefined
    const productId = run?.productId ?? recipeRun?.productId ?? ''
    const recipeId = run?.recipeId ?? recipeRun?.recipeId ?? ''
    const recipeRevision = run?.recipeVersion != null
      ? String(run.recipeVersion)
      : (recipeRun?.recipeVersion != null ? String(recipeRun.recipeVersion) : '')
    const attemptId = recordWriteIntent(db, {
      nodeId: node.id,
      lineId: node.lineId ?? '',
      approvalId: refs.approvalId,
      taskId: refs.taskId,
      executionLeaseId: refs.executionLeaseId,
      channelId: refs.channelId,
      agentId: refs.agentId,
      sessionId: refs.sessionId,
      productId,
      recipeId,
      recipeRevision,
      runId: run?.runId ?? request.recipeRunId ?? '',
      payloadHash: payloadHashOf(payload),
      payload: {
        ...(payload as Record<string, unknown>),
        eng: request.eng,
        lineId: node.lineId ?? '',
        productId,
        recipeId,
        recipeRevision,
      },
    })
    markWriteDispatched(db, attemptId)
    return { attemptId, db }
  }
  catch { return null }
}

function settleWriteAttemptLedger(
  handle: { attemptId: string, db: import('node:sqlite').DatabaseSync } | null,
  outcome: 'verified' | 'rejected' | 'unknown' | 'not_sent',
  detail: string,
): void {
  if (!handle) return
  try {
    settleWriteAttempt(handle.db, handle.attemptId, outcome, detail)
  }
  catch { /* 记账失败不影响已发生的物理结果 */ }
}

// 每次写都替换上次观测资格，包括后来超时或失败、未启动新观测的写。
const latestWrites = new WeakMap<DcwNode, symbol>()

export abstract class DcwControllerActuation extends DcwControllerState {
  protected bindingGuard(node: DcwNode): () => boolean {
    const generation = dcwBindingVersion(node)
    const lineId = node.lineId
    return () => dcwBindingVersion(node) === generation && node.lineId === lineId && this.repo.byId(node.id) === node
  }

  /**
   * 核心写执行:驱动写(工程量→原始值换算 + 回读校验在驱动内)
   * → ACK 记账(节点状态/写历史)→ WS 直推。真实/模拟驱动同一路径。
   */
  protected async executeWrite(node: DcwNode, eng: number, tolerance: number, recipeRunId: string | null, executionScope?: ExecutionScope, onDriverStart?: () => void, meta?: DcwWriteMeta): Promise<DcwWriteOutcome> {
    const at = new Date().toISOString()
    const bindingCurrent = this.bindingGuard(node)
    const active = getActiveLineRun(node.lineId)
    const { name: nodeName, decimals } = node
    // Capture provenance before asynchronous I/O. A later node rebind must not relabel a receipt.
    const lineId = node.lineId ?? null
    const line = lineId ? getDcwLineRepo().byId(lineId) : undefined
    const simulated = line ? line.simulated === true : undefined
    // 数据语义标定钩子(encode):物理值 → PLC 设定值。
    // 回读值再经 decoder 换算回物理量做死区校验(容差按标定比例同步缩放)。
    const t = node.transform
    const plcValue = inverseTransform(eng, t)
    const plcTolerance = Math.max(tolerance, 1e-9) / (t?.kind === 'linear' && Math.abs(t.scale ?? 1) > 0 ? Math.abs(t.scale!) : 1)
    executionScope?.assertActive()
    const driver = resolveDcwDriver(node.driver)
    const driverAudit = beginGovernanceDriverCall({
      node_id: node.id, line_id: node.lineId ?? null, driver: node.driver,
      requested_value: eng, plc_value: plcValue, tolerance: plcTolerance,
      recipe_run_id: recipeRunId, driver_config: node.driverConfig,
    })
    let outcome: { ok: boolean, message: string, raw: number | null, readback: number | null, ack?: WriteAckLevel }
    // Do not turn a revoked lease into an ordinary driver failure.
    // 预检段(租约断言/保写锁持久化/onDriverStart)任何一步抛出 = 驱动绝不下发:
    // 治理审计同步收口(driver_start↔end 配对,bugbot P2:503/断言抛错路径此前会
    // 留下无 end 的悬挂 driver_call),503 外抛不得被写 try 吞成失败 outcome。
    try {
      executionScope?.assertActive()
      latestWrites.set(node, Symbol())
      node.holdBlocked = true
      if (!this.repo.flushNow()) {
        throw new AppError(503, ErrorCodes.CONFLICT, '无法持久化保写安全锁,拒绝驱动下发')
      }
      executionScope?.assertActive()
    }
    catch (preFlightError) {
      endGovernanceDriverCall(driverAudit, {
        ok: false,
        message: `保写预检失败,驱动未调用:${preFlightError instanceof Error ? preFlightError.message : String(preFlightError)}`,
        raw: null,
        readback: null,
      })
      throw preFlightError
    }
    // Task 8:进入驱动调用前持久登记尝试(prepared→dispatched),进程中断后可判
    // 「未发送」或「结果未知」;未知一律不自动重发。无治理库(降级/单测)时跳过记账。
    const attemptLedger = beginWriteAttemptLedger(node, {
      taskId: executionScope?.taskId ?? undefined,
      approvalId: meta?.approvalId,
      executionLeaseId: executionScope?.executionLeaseId ?? undefined,
      channelId: executionScope?.channelId ?? meta?.channelId,
      agentId: executionScope?.agentId ?? (meta?.source === 'agent' ? meta.actor : undefined),
      sessionId: executionScope?.sessionId,
    }, {
      eng, tolerance: plcTolerance, min: node.min, max: node.max,
      ...(meta?.controlCommand ? { controlCommand: true } : {}),
      simulated: process.env.AW_BENCH_MODE === '1' || node.driver === 'mock' ? true : line?.simulated,
    }, { eng, plcTolerance, recipeRunId })
    try {
      if (meta?.controlCommand && !attemptLedger) throw new AppError(503, ErrorCodes.CONFLICT, '无法记录运行命令尝试，拒绝下发')
      ;(onDriverStart as ((attemptId?: string) => void) | undefined)?.(attemptLedger?.attemptId)
      if (!bindingCurrent()) throw new AppError(409, ErrorCodes.CONFLICT, '驱动启动前写入目标已变化，请重新提交')
    }
    catch (hookError) {
      settleWriteAttemptLedger(attemptLedger, meta?.controlCommand ? 'not_sent' : 'rejected', `驱动启动前回调失败,驱动未调用:${hookError instanceof Error ? hookError.message : String(hookError)}`)
      endGovernanceDriverCall(driverAudit, {
        ok: false,
        message: `驱动启动前回调失败,驱动未调用:${hookError instanceof Error ? hookError.message : String(hookError)}`,
        raw: null,
        readback: null,
      })
      throw hookError
    }
    let queueRejected = false
    try {
      const checkStop = meta?.controlCommand ? (await import('../../agents/industrial/device-stop')).verifyQueuedStop : null
      outcome = await driver.write({
        ...(node.driver === 'modbus-tcp' && { beforeSend: () => {
          queueRejected = true
          executionScope?.assertActive()
          if (!bindingCurrent() || !this.running || !node.enabled || getActiveLineRun(node.lineId) !== active)
            throw new AppError(409, ErrorCodes.CONFLICT, '连接排队期间控制暂停、绑定或批次变更，拒绝发送')
          if (checkStop && meta) checkStop(meta)
          else if (isRunCommandTarget(node)) throw new AppError(409, ErrorCodes.CONFLICT, '排队期间运行命令绑定已变更，拒绝普通写入')
          queueRejected = false
        } }),
        eng: plcValue,
        tolerance: plcTolerance,
        domain: { min: node.min, max: node.max },
        driverConfig: node.driverConfig,
      })
      // 回读换算回物理量(message 保留 PLC 域数值供排查)
      if (outcome.readback != null) outcome.readback = applyTransform(outcome.readback, t)
      if (outcome.ok) outcome.message = `${outcome.message}(标定后物理值 ${Number((outcome.readback ?? eng).toFixed(decimals))})`
    }
    catch (err) {
      outcome = { ok: false, message: err instanceof Error ? err.message : String(err), raw: null, readback: null }
    }
    // 驱动自身的 ACK 不能先写成成功再异步修正。独立读取完成前不更新节点、历史和 WS。
    const verifyStop = meta?.controlCommand && outcome.ok
    if (verifyStop) {
      try {
        if (!outcome.ack || outcome.ack === 'unverified' || outcome.raw !== 0
          || (outcome.readback != null && outcome.readback !== 0)
          || (node.driver === 'modbus-tcp' && (outcome.ack !== 'readback-verified' || outcome.readback !== 0)))
          throw new Error('运行命令驱动应答未确认或与目标不符')
        const { verifyStopReadback } = await import('../../agents/industrial/device-stop')
        await verifyStopReadback(meta, node.lineId, node.id)
        outcome = { ...outcome, ack: 'readback-verified', readback: 0, message: '运行命令已独立回读为 0，设备停稳须另行确认' }
      }
      catch (err) {
        outcome = { ...outcome, ok: false, ack: 'unverified', readback: null, message: err instanceof Error ? err.message : String(err) }
      }
    }
    // 独立回读属于同一笔在飞写。先核验再解除保写锁、发布历史和授予本批保写资格。
    else if (bindingCurrent() && !meta?.controlCommand && !benchModeEnabled() && node.driver !== 'mock' && outcome.ok) {
      const fresh = await verifyWriteOutcome({
        node, eng, outcome,
        readFresh: nodeId => this.readNow(nodeId),
        tolerance: writeTolerance(node),
      })
      if (!fresh.ok) {
        outcome = { ...outcome, ok: false, ack: 'unverified', readback: null, message: `${outcome.message}; ${fresh.message}` }
      }
      else {
        outcome = { ...outcome, ack: 'readback-verified', readback: fresh.readback ?? null }
      }
    }
    outcome.ack = normalizeAck(outcome)
    let reported: DcwWriteOutcome = outcome
    try {
      executionScope?.assertActive()
    }
    catch {
      reported = { ...outcome, ok: false, ack: 'unverified', message: `执行租约失效:写入已进入驱动,设备状态不确定,须核实。驱动返回:${outcome.message}`, driverOutcome: { ...outcome } }
    }
    const stale = !bindingCurrent()
    if (stale) {
      // 旧目标可能已动作，保留原驱动审计。禁止把成功、失败、回读或回退锚点关联到新绑定。
      reported = { ok: false, ack: 'unverified', raw: null, readback: null, message: '写入期间节点或绑定发生变化，旧目标状态须独立核实，未将回执应用到当前节点' }
    }
    if (attemptLedger) reported = { ...reported, attemptId: attemptLedger.attemptId }
    // 结果落账:readback-verified 才是「已验证」;transport-ack 只代表链路受理(未知),
    // 失败明确为 rejected；租约丢失后驱动可能已生效，必须置 unknown（不得伪装失败或成功）。
    // Modbus 写入可能已生效，随后驱动内回读超时也会返回 ok=false。
    const ledgerOutcome: 'verified' | 'unknown' | 'rejected' = !stale && !outcome.ok && !meta?.controlCommand
      ? 'rejected'
      : (reported.ok && outcome.ack === 'readback-verified' ? 'verified' : 'unknown')
    settleWriteAttemptLedger(attemptLedger, queueRejected ? 'not_sent' : ledgerOutcome, reported.message)
    this.writesTotal++
    if (!reported.ok) this.writesFailed++
    // set 后 hook:节点暴露值 = PLC 回读经 decoder 解码的**真实物理值**(而非指令值);
    // 回读缺失(驱动不支持)才回退指令值。节点对外呈现的始终是处理后的工艺参数。
    if (!stale) node.applyWriteResult(outcome.readback ?? eng, outcome.ok, outcome.message, at)
    // A transport acknowledgement is not evidence that the physical value is safe to hold.
    if (meta?.controlCommand) {
      // 撤销运行请求是一次性命令，始终禁止恢复保写。
      node.holdBlocked = true
    }
    else if (reported.ok && outcome.ok && outcome.ack === 'readback-verified' && outcome.readback != null && Number.isFinite(outcome.readback)
      && Math.abs(outcome.readback - eng) <= writeTolerance(node)) {
      node.holdBlocked = false
    }
    else if (reported.ok && outcome.ok && outcome.ack === 'transport-ack') {
      // transport-ack = 链路受理,不是设备生效证据。声明了观测通道的节点以独立
      // DAQ 跟随作为生效证据(与 V3 验收 ACK 口径同源)异步证实;证实通过才解除
      // 保写锁。未声明的节点保写保持挂起并显式提示 —— 不再静默禁用心跳。
      if (node.holdObserve?.daqId) {
        this.beginHoldObserve(node, eng, Date.parse(at))
      }
      else {
        node.lastError = `写入已受理(broker ACK);节点未配置观测证实(holdObserve.daqId),保写挂起待设备生效证据`
      }
    }
    else if (reported.ok && outcome.ok && outcome.ack === 'echo-ack') {
      // echo-ack = 写响应回显一致,仍非独立回读(2026-11-30 评审:此前三分支都不命中,
      // 保写心跳静默挂起且无任何提示)。口径同 transport-ack:有观测通道走独立 DAQ 跟随;
      // 无则保写挂起并显式提示。
      if (node.holdObserve?.daqId) {
        this.beginHoldObserve(node, eng, Date.parse(at))
      }
      else {
        node.lastError = `写入已受理且写响应回显一致(echo-ack,非独立回读);节点未配置观测证实(holdObserve.daqId),保写挂起待设备生效证据`
      }
    }
    else if (!stale && !outcome.ok) {
      node.lastError = `${outcome.message};保写已暂停,需重新下发并由设备回读证实`
    }
    // 写值走防抖落盘:保写心跳按 holdIntervalMs 周期触发本方法,同步全量重写
    // dcws.json 会随节点数放大成周期性 fs 抖动;防抖窗内崩溃丢失的设定值可从 PLC 回读恢复
    if (!stale) this.repo.flushDebounced()
    const repo = getDcwRecipeRepo()
    // P0-1 审计保真:eng 记「本次尝试值」—— 失败写不再占位 node.value(P0-1),
    // 旧写法 `node.value ?? eng` 在失败行会记成旧确认值,丢失失败尝试的证据。
    const attemptEng = !stale && outcome.ok ? (node.value ?? eng) : eng
    const entry: DcwWriteHistoryEntry = {
      lineId,
      simulated,
      id: `wh-${randomUUID().slice(0, 8)}`,
      nodeId: node.id,
      nodeName,
      param: findDcwTemplate(node.templateKey)?.ch ?? node.templateKey,
      eng: attemptEng,
      raw: outcome.raw,
      ok: reported.ok,
      ack: reported.ack,
      message: reported.message,
      recipeRunId,
      at,
    }
    repo.appendHistory(entry)
    if (stale) {
      endGovernanceDriverCall(driverAudit, outcome)
      return reported
    }
    this.broadcast?.('dcw.written', {
      nodeId: node.id,
      templateRef: node.templateRef,
      lineId,
      simulated,
      value: attemptEng,
      raw: outcome.raw,
      ok: reported.ok,
      ack: reported.ack,
      message: reported.message,
      recipeRunId,
      at,
    })
    this.emitNodeChanged('updated', node)
    endGovernanceDriverCall(driverAudit, outcome)
    return reported
  }

  /** 独立回读等写后鉴定改变结论时，修正持久尝试账（不改变已发生的设备动作）。 */
  protected resettleWriteAttempt(attemptId: string | undefined, outcome: 'verified' | 'unknown' | 'rejected', detail: string): void {
    if (!attemptId) return
    try {
      settleWriteAttempt(getAmlRuntime().db, attemptId, outcome, detail.slice(0, 400))
    }
    catch { /* 账本修正失败不得掩盖真实设备结果 */ }
  }

  protected emitNodeChanged(op: AepDcwNodeChange['op'], node: DcwNode | null): void {
    const payload: AepDcwNodeChange = { op, node: node ? node.toView() : null }
    this.broadcast?.('dcw.node.changed', payload)
  }

  /**
   * transport-ack 保写观测证实:写被 broker 受理后,轮询独立 DAQ 观测节点,
   * 物理量在超时窗内**跟随到本次写目标**(±容差,点时间不早于写发起)即解除保写
   * 锁;超时保持挂起并把原因写入 lastError。新写会用新目标取代在飞观测
   * (代际号失效旧轮询),已回读证实的写同样使观测自然退出。
   */
  private beginHoldObserve(node: DcwNode, target: number, atMs: number): void {
    const observe = node.holdObserve
    if (!observe?.daqId) return
    const write = latestWrites.get(node)
    const bindingCurrent = this.bindingGuard(node)
    const observing = () => node.holdBlocked && latestWrites.get(node) === write && bindingCurrent()
    const timeoutMs = Math.max(250, observe.timeoutMs ?? 45_000)
    const pollMs = Math.min(3_000, Math.max(250, Math.floor(timeoutMs / 10)))
    const tolerance = Math.max(0, observe.tolerance ?? Math.max(0.5, Math.abs(target) * 0.02))
    const deadline = Date.now() + timeoutMs
    // 滑动窗:从上次已见点之后续读(bugbot P1:固定 fromMs + ASC LIMIT 50 会把
    // latest 钉死在第 50 个最旧点,高采频下永远读不到跟随点 → 健康写被误判超时,
    // 保写心跳被静默挂死)。拍间隔内新增样本数远小于 50,滑动后 latest 即真实最新点。
    let fromMs = atMs - 1_000
    const poll = async (): Promise<void> => {
      // 已被更新一次写取代(seq 变化)或保写锁已被回读证实解除:本次观测退出。
      if (!observing()) return
      try {
        const points = await getTsdb().query(observe.daqId, { fromMs, toMs: Date.now(), limit: 50 })
        const latest = points[points.length - 1]
        if (latest?.at != null && latest.at > fromMs) fromMs = latest.at
        const value = latest?.avg ?? latest?.value
        if (latest && latest.at >= atMs && value != null && Number.isFinite(value) && Math.abs(value - target) <= tolerance) {
          if (!observing()) return
          node.holdBlocked = false
          if (node.lastError?.startsWith('观测证实超时') || node.lastError?.startsWith('写入已受理')) node.lastError = null
          this.repo.flushDebounced()
          this.emitNodeChanged('updated', node)
          console.log(`[dcw] 保写观测证实:${node.name}(${node.id}) DAQ ${observe.daqId} 跟随到 ${value},保写恢复`)
          return
        }
        if (Date.now() >= deadline) {
          if (!observing()) return
          node.lastError = `观测证实超时:DAQ ${observe.daqId} ${timeoutMs}ms 内未跟随到 ${target}(±${tolerance});保写保持挂起`
          this.repo.flushDebounced()
          this.emitNodeChanged('updated', node)
          return
        }
      }
      catch { /* 单拍查询失败按未证实处理,下一拍重试;进程内观测状态不外抛 */ }
      if (observing() && Date.now() < deadline) {
        const timer = setTimeout(() => void poll(), pollMs)
        // unref:观测不得阻止进程自然退出(测试/关机路径不被拖住)
        timer.unref?.()
      }
    }
    const first = setTimeout(() => void poll(), pollMs)
    first.unref?.()
  }

  /**
   * 核心读执行:驱动读(寄存器解码 + 工程量映射在驱动内)→ 标定 decode(PLC 值 → 物理值)
   * → 读状态记账(节点 readValue/lastReadAt,失败记 lastReadError 不动写状态机)→ WS dcw.read 直推。
   * 不支持读的驱动(mock 外的 mqtt/http)不产生节点状态噪音,直接返回说明。
   */
  protected async executeRead(node: DcwNode): Promise<{ ok: boolean, value: number | null, raw: number | null, message: string, at: string }> {
    const at = new Date().toISOString()
    const driver = resolveDcwDriver(node.driver)
    if (!driver.read) {
      return { ok: false, value: null, raw: null, message: `驱动 ${node.driver} 不支持读取(仅观测型通道)`, at }
    }
    // 驱动具备 read 原语 ≠ 该节点配置了读通道(MQTT 需要 readTopic,HTTP 需要 readUrl)。
    // 未配置时直接返回说明,不进入 applyReadResult —— 否则周期读会每 5s 给节点记一条
    // lastReadError 噪音,把"仅下行写控节点"误显示成读取故障。
    if (driver.canRead && !driver.canRead(node.driverConfig)) {
      const channel = node.driver === 'http' ? 'readUrl' : 'readTopic'
      return { ok: false, value: null, raw: null, message: `驱动 ${node.driver} 未配置回读通道(${channel}),不支持读取回读`, at }
    }
    let r: { ok: boolean, message: string, eng: number | null, raw: number | null }
    const bindingCurrent = this.bindingGuard(node)
    try {
      r = await driver.read({ domain: { min: node.min, max: node.max }, driverConfig: node.driverConfig })
    }
    catch (err) {
      r = { ok: false, eng: null, raw: null, message: err instanceof Error ? err.message : String(err) }
    }
    if (!bindingCurrent()) {
      return { ok: false, value: null, raw: null, message: '读取期间节点或绑定发生变化，旧响应已丢弃，请重新读取', at }
    }
    // 读回的是 PLC 设定值域 → 经标定 decode 换算物理量(与写链路 inverse 互逆)
    const value = r.ok && r.eng != null ? applyTransform(r.eng, node.transform) : null
    node.applyReadResult(value, r.raw, r.ok, r.message, at)
    this.repo.flushDebounced()
    this.broadcast?.('dcw.read', {
      nodeId: node.id,
      templateRef: node.templateRef,
      lineId: node.lineId ?? null,
      value,
      raw: r.raw,
      ok: r.ok,
      message: r.message,
      at,
    })
    return { ok: r.ok, value, raw: r.raw, message: r.message, at }
  }

  /** 手动读取(REST/前端「读取」按钮/Agent 工具;走运行时在飞互斥) */
  async readNow(id: string): Promise<{ ok: boolean, value: number | null, raw: number | null, message: string, at: string }> {
    this.ensureLoop()
    const rt = this.runtimes.get(id)
    if (!rt) throw new AppError(404, ErrorCodes.NOT_FOUND, `控制节点不存在: ${id}`)
    return rt.readNow()
  }
}
