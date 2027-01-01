/**
 * 判定与回滚(dcw_judge / dcw_rollback / dcw_journal)与绑定鉴权
 * (由 server/services/workshop/agents/industrial-tools.ts 按职责拆出;内容逐行原文搬运)
 */
import type { AgentNodeBinding } from '../node-bindings.repo'
import type { OptimizationRecord } from '../../../../../shared/dcw-protocol'
import { getAmlRuntime } from '../../aml/runtime'
import { agentBadgeLabel } from '../agent-badge'
import { getAgentNodeBindingRepo } from '../node-bindings.repo'
import { findRecordIdsByRef, getRecordById } from '../../dcw/tuning-history/store'
import { registeredBand, type TrialBand } from './trial-objective'
import { getDaqController } from '../../daq/daq-controller'
import { getDaqNodeRepo } from '../../daq/daq-node.repo'
import { getDcwController } from '../../dcw/dcw-controller'
import { getDcwRecipeRepo } from '../../dcw/dcw-recipe.repo'
import { getRecipeRollBackManager } from '../../dcw/recipe-rollback-manager'
import { attachAssessment, interventionById, verdictDetailOf, type InterventionEventRow } from '../../aml/intervention-ledger'
import { targetDirectionOf } from '../../experience/parameter-effect'
import { resolveRefFaces } from './tool-verify'
import { assessJudgeWindows, describeJudgeWindows, formatJudgeStats, judgeWindow } from './judge-statistics'
import { requestManualApproval } from './manual-approval'

/**
 * 写向工具的统一鉴权闸门(绑定必查)。
 *
 * 背景:dcw_control / dcw_read 各自抄了一份 `repo.find(agentId, nodeId, 'dcw')` 判定,
 * 而 dcw_rollback / dcw_judge 的「接管孤儿记录」分支忘了这一步 —— 任何 agent(哪怕
 * 零绑定)都能借 record_id 或超时接管,驱动真实 PLC 执行回退。这是权限模型里的
 * **默认放行**,与 node-bindings.repo 自述的「未绑定节点一律拒绝」直接冲突。
 * 收敛为单一入口后,新增写向工具不会再漏。
 *
 * @returns 命中返回绑定对象;未命中返回可直接回给模型的拒绝文本(isError)
 */
export function requireDcwBinding(agentId: string, nodeId: string, action: string): { binding: AgentNodeBinding } | { error: { text: string, isError: true } } {
  const repo = getAgentNodeBindingRepo()
  const binding = nodeId ? repo.find(agentId, nodeId, 'dcw') : undefined
  if (binding) return { binding }
  const mine = repo.byAgent(agentId).filter(b => b.kind === 'dcw')
  return {
    error: {
      text: mine.length
        ? `无权${action}节点 ${nodeId || '(空)'}。你有权控制的数控节点:${mine.map(b => b.nodeId).join(', ')}(可用 my_industrial_nodes 查看物理含义)。`
        : `你尚未绑定任何数控节点,无权${action}。请在数字孪生界面绑定数控节点。`,
      isError: true,
    },
  }
}

/** 配方/产线配方绑定 = 该配方族的判定权（频道 lead 通常持 recipe 绑定）。 */
export function canJudgeByRecipeBinding(agentId: string, record: { recipeId?: string | null, lineId?: string }): boolean {
  const bindings = getAgentNodeBindingRepo().byAgent(agentId)
  return bindings.some(b =>
    (b.kind === 'recipe' && record.recipeId != null && b.nodeId === record.recipeId)
    || (b.kind === 'line-recipe' && b.nodeId === record.lineId),
  )
}

/**
 * 探索记录号别名解析:opt-exploration-* 是 optimization_explore 的训练回流记录,可判定的是
 * 这次探索下发开的优化记录(opt-*)。探索记录在 settle 窗之后才落库,created_at 晚于所属
 * 优化记录的 setAt;节点当前 open 记录若开窗于其后,说明已被后续试验接管 —— 不解析
 * (判定必须落在证据对应的那条记录上)。只换 id,不加权:归属/绑定鉴权仍按解析后的记录判。
 */
function resolveExplorationOptRecord(explorationId: string): OptimizationRecord | undefined {
  try {
    const row = getAmlRuntime().db
      .prepare('SELECT control_node_id, created_at FROM optimization_explorations WHERE id = ?')
      .get(explorationId) as { control_node_id?: string, created_at?: string } | undefined
    if (!row?.control_node_id)
      return undefined
    const open = getRecipeRollBackManager().openRecordOfNode(row.control_node_id)
    return open && Date.parse(open.setAt) <= Date.parse(row.created_at ?? '') + 1000 ? open : undefined
  }
  catch {
    return undefined
  }
}

// 干预事件在驱动回读完成后才登记。优先取派发时刻，旧记录明确区分近似来源。
function dispatchTime(event: InterventionEventRow) {
  if (!event.attemptId) return { writeAt: Date.parse(event.ts), timeSource: 'event_ts' }
  const attempt = getAmlRuntime().db.prepare(`SELECT dispatched_at, created_at FROM dcw_write_attempts
    WHERE id = ? AND line_id = ? AND node_id = ? AND (intervention_id = '' OR intervention_id = ?)
    AND state NOT IN ('prepared', 'not_sent')`)
    .get(event.attemptId, event.lineId, event.nodeId, event.id) as { dispatched_at: string | null, created_at: string } | undefined
  if (!attempt) return null
  return {
    writeAt: Date.parse(attempt.dispatched_at ?? attempt.created_at),
    timeSource: attempt.dispatched_at ? 'dispatched_at' : 'created_at',
  }
}

function hasOtherAction(event: InterventionEventRow, lineId: string, start: string, end: string) {
  const db = getAmlRuntime().db
  // 停车不会生成调参干预。进入驱动后，即使结果未知或回读不符也不能单独归因。
  const command = db.prepare(`SELECT 1 FROM dcw_write_attempts
    WHERE line_id = ? AND COALESCE(dispatched_at, created_at) >= ? AND COALESCE(dispatched_at, created_at) < ?
    AND state NOT IN ('prepared', 'not_sent') AND json_extract(payload_json, '$.controlCommand') = 1 LIMIT 1`)
    .get(lineId, start, end)
  if (command) return true
  // 同批下发的节点共享 recipe_run_id，其他批次也按派发时刻判断是否落窗。
  return !!db.prepare(`SELECT 1 FROM intervention_events e
    LEFT JOIN dcw_write_attempts a ON a.id = e.attempt_id AND a.line_id = e.line_id AND a.node_id = e.node_id
    WHERE e.line_id = ? AND e.id <> ? AND e.ts >= ?
    AND COALESCE(a.dispatched_at, a.created_at, e.ts) >= ? AND COALESCE(a.dispatched_at, a.created_at, e.ts) < ?
    AND (e.recipe_run_id IS NULL OR e.recipe_run_id <> ? OR e.recipe_run_id = '') LIMIT 1`)
    .get(lineId, event.id, start, start, end, event.recipeRunId ?? '')
}

// TSDB 的查询上界为闭区间，判读取 [t-W,t) 和 [t,t+W)，迟到判定也不平移窗口。
async function measureWindows(
  node: string, tags: { lineId: string, productId?: string, recipeId?: string, runId?: string },
  event: InterventionEventRow, timing: NonNullable<ReturnType<typeof dispatchTime>>, seconds: number, band?: TrialBand,
) {
  const { writeAt, timeSource } = timing
  const windowMs = seconds * 1000
  const read = async (fromMs: number) => {
    const endMs = fromMs + windowMs
    // 单节点主键精度为毫秒，最多每毫秒一个原始点。聚合查询会丢失质量和报警状态。
    const points = await getDaqController().samples(node, { ...tags, fromMs, toMs: endMs - 1, limit: windowMs })
    return judgeWindow(points, fromMs, endMs, band)
  }
  const pre = await read(writeAt - windowMs)
  const post = await read(writeAt)
  const overlap = hasOtherAction(event, tags.lineId, new Date(pre.startMs).toISOString(), new Date(post.endMs).toISOString())
  const summary = describeJudgeWindows(pre, post, band, overlap)
  const assessment = summary.detail ? assessJudgeWindows(pre.values, post.values) : null
  return { pre, post, summary, assessment, overlap, timeSource }
}

/** 工具:dcw_judge —— 对自己的优化记录落判定(keep/rollback/uncertain)。
 *  判定与执行分离:rollback 判定只入册,执行必须再调 dcw_rollback。
 *  鉴权:属主、同配方/产线配方绑定的 lead、或超时接管;跨配方仍拒绝。
 *  record_id 也接受 optimization_explore 回包的探索记录号(opt-exploration-*,解析为其所属优化记录)。 */
export async function toolDcwJudge(agentId: string, args: {
  record_id?: string
  verdict?: string
  reason?: string
  /** 目标指标 DAQ 节点(R64):提供时对判读窗做统计判定并回填台账/参数经验 */
  target_node_id?: string
  target_value?: number
  target_tolerance?: number
  /** 统计判读窗口秒数(10–300,缺省 60)，前后窗均以写入时刻为界 */
  window_seconds?: number | string
}): Promise<{ text: string, isError?: boolean }> {
  const recordId = String(args.record_id ?? '').trim()
  const verdict = String(args.verdict ?? '').trim() as 'keep' | 'rollback' | 'uncertain'
  const reason = String(args.reason ?? '').trim()
  if (!recordId)
    return { text: 'record_id 必填(优化记录 id,opt-*,仅限既有 open 优化记录)。注意:配方试验(recipe_trial/recipe_apply)会产生观察型优化记录(opt-*),未判定会阻塞同节点下一次写入;可让属主或同配方/产线配方绑定的 lead 用 dcw_judge 判定,或由同频道新试验自动 supersede。', isError: true }
  if (!['keep', 'rollback', 'uncertain'].includes(verdict))
    return { text: 'verdict 必须为 keep / rollback / uncertain。', isError: true }
  if (!reason)
    return { text: 'reason 必填:判定必须引用数采证据(建议先 daq_query 取窗口数据再判定)。', isError: true }
  const rb = getRecipeRollBackManager()
  let record = rb.recordById(recordId)
  // 探索记录号别名:optimization_explore 的回包与复盘上下文给的是 opt-exploration-*,而可判定的是
  // 这次探索下发开的优化记录。此前两者互不相认 —— 属主照回包的记录号判定必得「不存在」,记录只能
  // 等 supersede 或系统兜底(2026-12-08 验收实测:仓库两套闭环夹具都踩中,且证据串仍写"已判定")。
  if (!record && recordId.startsWith('opt-exploration-')) record = resolveExplorationOptRecord(recordId)
  if (!record) {
    return {
      text: recordId.startsWith('opt-exploration-')
        ? `优化记录 ${recordId} 不存在。这是探索记录号:它所属的优化记录已被后续试验接管,或该次探索未开记录(写被拒/同值)。请用 dcw_journal(node_id) 或 my_industrial_nodes 查该节点当前 open 的优化记录号(opt-*)再判定。`
        : `优化记录 ${recordId} 不存在。若你拿到的是批次号(rr-*)或审批单号(ap-*):配方试验的判定用复测数据陈述(达标 recipe_update 固化 / 劣化 recipe_rollback),但试验产生的 opt-* 观察记录仍需 dcw_judge 关闭。`,
      isError: true,
    }
  }
  const recipeJudge = record.agentId !== agentId && canJudgeByRecipeBinding(agentId, record)
  const staleTakeover = record.agentId !== agentId && rb.isStale(record)
  const takeover = staleTakeover || recipeJudge
  if (record.agentId !== agentId && !takeover)
    return { text: `记录 ${recordId} 不是你发起的优化(发起者:${record.agentId ?? '用户'})。可执行:属主自行 dcw_judge;同配方/产线配方绑定的 lead 接管;等待超时接管;或由同频道新试验 supersede。`, isError: true }
  // 接管是「时间/配方归属」判定,不是「点位」权限 —— 他人记录仍要求 dcw 绑定或配方级绑定。
  // 属主例外:记录由该 agent 自己通过 recipe 绑定下发产生,判定只入册、不写 PLC;
  // 不能因为节点绑定随后被收回就让记录永久 open(实测配方绑定 agent 下发后无法自判,
  // 只能等人类在台账落判,优化锁与经验沉淀都被卡住)。
  const owner = record.agentId === agentId
  const auth = requireDcwBinding(agentId, record.nodeId, '判定该记录')
  if ('error' in auth && !recipeJudge && !owner) return auth.error
  const targetNodeId = String(args.target_node_id ?? '').trim()
  const explicitTarget = args.target_value !== undefined || args.target_tolerance !== undefined
  let criterion: TrialBand | undefined
  if (explicitTarget) {
    const { target_value: center, target_tolerance: tolerance } = args
    if (!targetNodeId || typeof center !== 'number' || !Number.isFinite(center)
      || typeof tolerance !== 'number' || !Number.isFinite(tolerance) || tolerance <= 0)
      return { text: '请同时提供 target_node_id、有限数值 target_value 和正数 target_tolerance（与目标节点同单位）。', isError: true }
    criterion = { metric: targetNodeId, direction: 'band', targetValue: center, tolerance, op: 'eq' }
  }
  let windowSeconds = 60
  const rawWindow = args.window_seconds
  if (rawWindow !== undefined && rawWindow !== null && String(rawWindow).trim() !== '') {
    const n = Number(rawWindow)
    if (!Number.isFinite(n) || n < 10 || n > 300) {
      return { text: `window_seconds 必须是 10–300 之间的数字(秒)(收到 ${String(rawWindow)})。`, isError: true }
    }
    windowSeconds = Math.round(n)
  }
  const db = record.recipeRunId ? getAmlRuntime().db : null
  const trials = db && record.recipeRunId
    ? findRecordIdsByRef(db, 'run', record.recipeRunId).map(id => getRecordById(db, id))
    : []
  const trial = trials[0]
  if (trials.length > 1 || (trials.length && (!trial || trial.lineId !== record.lineId || trial.recipeId !== record.recipeId)))
    return { text: '本次调参与配方批次关联异常，请核对台账。', isError: true }
  if (verdict === 'keep' || targetNodeId) {
    try {
      criterion = registeredBand(trial?.expected, criterion, targetNodeId)
    }
    catch (err) {
      return { text: String(err), isError: true }
    }
  }
  let measured: Awaited<ReturnType<typeof measureWindows>> | undefined
  let evidence = ''
  let preserveAssessment = false
  if (targetNodeId) {
    const faces = resolveRefFaces(agentId)
    const readable = new Set([...faces.daqBoundNodes, ...faces.channelLineNodes])
    if (!readable.has(targetNodeId)) {
      return {
        text: `无权读取目标指标节点 ${targetNodeId}。你可读的数采节点:${[...readable].join(', ') || '(无)'}（请绑定数采节点或让频道绑定产线）。`,
        isError: true,
      }
    }
    if (!record.lineId || getDaqNodeRepo().byId(targetNodeId)?.lineId !== record.lineId)
      return { text: '目标指标必须属于该次调参的产线，记录保持 open。', isError: true }
    if (criterion && !record.interventionId)
      return { text: '无关联干预台账，不能核对目标区间。', isError: true }
    if ((verdict === 'keep' || verdict === 'rollback') && record.interventionId) {
      const existing = interventionById(record.interventionId)
      if (!existing || existing.nodeId !== record.nodeId || (existing.targetNodeId && existing.targetNodeId !== targetNodeId)
        || (existing.lineId && existing.lineId !== record.lineId)
        || (existing.recipeRunId && existing.recipeRunId !== record.recipeRunId))
        return { text: '目标指标与原干预记录不一致，记录保持 open。', isError: true }
      if (criterion && existing.criterion && (existing.criterion.direction !== 'band'
        || existing.criterion.targetValue !== criterion.targetValue || existing.criterion.metric !== targetNodeId))
        return { text: '无法匹配原干预的目标，禁止在判定时替换。', isError: true }
      const timing = dispatchTime(existing)
      if (!timing || !Number.isFinite(timing.writeAt))
        return { text: '无法核对原干预的写尝试或派发时间，记录保持 open。', isError: true }
      const { writeAt } = timing
      if (Date.now() - writeAt < windowSeconds * 1000) {
        const elapsed = Math.max(0, Math.round((Date.now() - writeAt) / 1000))
        return { text: `判读窗未满：距写入仅 ${elapsed}s，需至少 window_seconds=${windowSeconds}s 后再带 target_node_id 调 dcw_judge（可先用 daq_wait_stable 等稳定）。本次未落判定，记录保持 open。`, isError: true }
      }
      try {
        measured = await measureWindows(targetNodeId, {
          lineId: record.lineId,
          productId: trial?.productId || existing.productId || undefined,
          recipeId: trial?.recipeId || existing.recipeId || undefined,
          runId: trial?.lineRunId || undefined,
        }, existing, timing, windowSeconds, criterion)
      }
      catch {
        return { text: '无法核对判读窗原始样本或其他干预，记录保持 open。', isError: true }
      }
      const current = interventionById(existing.id)
      if (!current || current.verdict === 'superseded' || current.ts !== existing.ts || current.attemptId !== existing.attemptId)
        return { text: '原干预已被取代或无法核实，未写入判定。', isError: true }
      preserveAssessment = current.verdict !== 'pending' && current.verdict !== 'unassessed' && current.verdictDetail?.via !== 'recipe-judge'
      const { summary, assessment } = measured
      evidence = summary.text
      const expected = trial?.expected?.direction ?? targetDirectionOf({ ...existing.criterion })
      if (assessment && (expected === 'increase' || expected === 'decrease'))
        evidence += `；登记方向${expected === 'increase' ? '上升' : '下降'}，均值方向${summary.detail?.direction === expected ? '一致' : '不一致'}`
      if (assessment?.verdict && assessment.code) evidence += `；${formatJudgeStats(assessment.verdict, assessment.code)}`
      if (measured.overlap && verdict === 'keep')
        return { text: `${evidence}，不能 keep，记录保持 open。`, isError: true }
      if (criterion && verdict === 'keep') {
        const detail = measured?.summary.detail
        if (!measured?.assessment?.ok || !detail || detail.preMae == null || detail.postMae == null)
          return { text: `${evidence}。目标区间缺少有效的前后窗统计（每秒一桶，覆盖至少 80%，连续漏采不超过 2 桶），记录保持 open。`, isError: true }
        if (!detail.postMeanInBand || detail.postMeanAbsError >= criterion.tolerance || detail.postMeanAbsError > detail.preMeanAbsError)
          return { text: `${evidence}。超出目标区间或发生劣化，不能 keep，记录保持 open。`, isError: true }
        if (detail.postMae >= criterion.tolerance || detail.postMae > detail.preMae)
          return { text: `${evidence}。后窗 MAE 必须严格小于容差且不高于前窗，不能 keep，记录保持 open。`, isError: true }
      }
    }
  }
  try {
    const finalReason = takeover
      ? `[${staleTakeover ? '接管孤儿记录,原属主超时未判定' : '同配方绑定接管'}:原属主 ${record.agentId ?? '?'}] ${reason}`
      : reason
    rb.judge(record.id, verdict, finalReason, 'agent', agentId, { takeover, actorName: agentBadgeLabel(agentId), awaitAssessment: !!targetNodeId })
    let statNote = ''
    if (targetNodeId && (verdict === 'keep' || verdict === 'rollback')) {
      if (!record.interventionId) {
        statNote = '；该优化记录无干预台账关联，未做统计判读（仅粗粒度判定，不生成结构化参数经验）'
      }
      else {
        try {
          if (!measured) {
            statNote = '；优化记录缺少有效写入时间，未做统计判读（仅粗粒度判定）'
          }
          else {
            const { pre, post, assessment, summary } = measured
            if (preserveAssessment) {
              statNote = '；保留原有台账判读，本次复核未覆盖历史统计'
            }
            else if (!assessment) {
              statNote = '；仅记录处置，不生成改善证据'
            }
            else if (!assessment.ok || !assessment.verdict || !assessment.code) {
              statNote = `；统计判读未完成:${assessment.reason}（仅粗粒度判定，不生成结构化参数经验）`
            }
            else {
              const v = assessment.verdict
              const attached = attachAssessment(record.interventionId, {
                verdict: assessment.code,
                effect: v.effect,
                ciLow: v.ciLow,
                ciHigh: v.ciHigh,
                mde: v.mde,
                targetNodeId,
                detail: {
                  ...verdictDetailOf(v),
                  ...summary.detail,
                  via: 'dcw-judge-stat',
                  judgeVerdict: verdict,
                  ...(criterion ? { criterion, criterionSource: trial?.expected?.direction === 'band' ? 'registered' : 'judgment' } : {}),
                  recordId: record.id,
                  targetMetric: targetNodeId,
                  windowSeconds,
                  timeSource: measured.timeSource,
                  windowBounds: '[start,end)',
                  preStartMs: pre.startMs,
                  preEndMs: pre.endMs,
                  windowStartMs: post.startMs,
                  windowEndMs: post.endMs,
                  baselineMean: pre.mean,
                  preMean: pre.mean,
                  postMean: post.mean,
                  sampleCount: post.values.length,
                  preSampleCount: pre.values.length,
                  postSampleCount: post.values.length,
                  dataQuality: pre.values.length > 0 && post.values.length > 0 ? 'available' : 'insufficient',
                  reason,
                },
              })
              if (attached && !takeover && verdict === 'keep') rb.confirmAssessedKeep(record.id)
              statNote = `；统计判读${attached ? '已回填台账' : '回填失败'}`
            }
          }
        }
        catch (err) {
          statNote = `；统计判读取数失败:${err instanceof Error ? err.message : String(err)}（仅粗粒度判定）`
        }
      }
    }
    else if (verdict === 'keep' || verdict === 'rollback') {
      statNote = '；未提供 target_node_id（及 window_seconds），仅粗粒度收口，不生成结构化参数经验；若需参数经验/改进提案，请在判读窗满后带 target_node_id 调用'
    }
    let lastGood = ''
    if (verdict === 'keep' && record.recipeId && record.recipeRunId) {
      const recipe = getDcwRecipeRepo().byId(record.recipeId)
      lastGood = !recipe || recipe.lineId !== record.lineId
        ? '，无法核实本批次的 lastGood 标记'
        : recipe.lastGoodRunId === record.recipeRunId ? '，本批次已标记 lastGood' : '，本批次未标记 lastGood'
    }
    const next = verdict === 'rollback'
      ? '本次判定未改 PLC。节点级 dcw_rollback 已停用，整批恢复须走 recipe_rollback，系统越窗保护仍有效'
      : verdict === 'keep'
        ? `单次 keep 不能证明改善${lastGood}`
        : '记录保持 open，继续观察或等下次设定关闭'
    return { text: `判定已入册:记录 ${record.id}${record.id !== recordId ? `(探索记录 ${recordId} 所属)` : ''} → ${verdict}(${reason})。${next}${evidence ? `。${evidence}` : ''}${statNote}。本次未固化配方，固化须另行复核方向、效应和整批证据。` }
  }
  catch (err) {
    return { text: `判定失败:${err instanceof Error ? err.message : String(err)}`, isError: true }
  }
}

/** 工具:dcw_rollback —— 执行回退(自己的记录直接执行;他人记录需用户在界面执行)。
 *  鉴权:节点必须绑定给该 agent(record_id 路径先解析出 record.nodeId);
 *  manual 模式绑定与 dcw_control 同源 —— 回退也会改 PLC,必须推请用户确认。
 *  args: record_id(回退该记录到其 from 值)或 node_id(单步撤销到最近稳定锚);to = 指定目标锚。 */
export async function toolDcwRollback(agentId: string, args: { record_id?: string, node_id?: string, to?: string }): Promise<{ text: string, isError?: boolean }> {
  // 权限模型 v2:节点级单点回退收敛到 recipe 面(统一回退 = recipe_rollback dispatch=true,含 PLC 整批恢复)
  void agentId
  void args
  return {
    text: '节点级回退已禁用(权限模型 v2):Agent 不直接操作数控节点。请改用 recipe_rollback(recipe_id, to_last_good=true 或 version=N, dispatch=true, reason=…)—— 统一回退会恢复配方定义并把该版本参数整批重下发(PLC/MES 恢复一体)。',
    isError: true,
  }
}

/** v2 前的节点级回退实现(已停用;保留供回溯,不再被任何入口调用) */
async function _toolDcwRollbackDisabled(agentId: string, args: { record_id?: string, node_id?: string, to?: string }): Promise<{ text: string, isError?: boolean }> {
  const rb = getRecipeRollBackManager()
  const recordId = String(args.record_id ?? '').trim()
  const nodeId = String(args.node_id ?? '').trim()
  const to = String(args.to ?? '').trim() || undefined
  if (!recordId && !nodeId)
    return { text: 'record_id 或 node_id 至少提供一个。', isError: true }
  try {
    // 归属解析:record_id 路径的节点来自记录本身,node_id 路径直接用入参
    const record = recordId ? rb.recordById(recordId) : undefined
    if (recordId && !record)
      return { text: `优化记录 ${recordId} 不存在。`, isError: true }
    const targetNodeId = record?.nodeId ?? nodeId
    if (record) {
      const takeover = record.agentId !== agentId && rb.isStale(record)
      if (record.agentId !== agentId && !takeover)
        return { text: `记录 ${recordId} 不是你发起的优化(发起者:${record.agentId ?? '用户'}),回退他人记录请请用户在数采中心/产线详情执行;若原属主已消失(超时未判定),可先 dcw_judge 接管后再回退。`, isError: true }
    }
    // 授权闸门(早先整段缺失 → 任意 agent 可回退任意节点)
    const auth = requireDcwBinding(agentId, targetNodeId, '回退')
    if ('error' in auth) return auth.error
    // manual 模式:回退是真实 PLC 写入,与 dcw_control/param_control 同源推请用户批准(manual-approval)
    if (auth.binding.mode === 'manual') {
      const node = getDcwController().byId(targetNodeId)
      const ap = await requestManualApproval({
        agentId,
        nodeId: targetNodeId,
        action: '回退',
        detail: `${node?.name ?? targetNodeId} 回退到${record ? `记录 ${recordId} 的 from 值` : '最近稳定锚'}${to ? `(${to})` : ''}`,
      })
      if (!ap.ok) return { text: ap.text, isError: ap.isError }
    }
    if (record) {
      const fresh = await rb.rollbackRecord(recordId, agentId, 'agent', undefined, { actorName: agentBadgeLabel(agentId) })
      return { text: `回退已执行:记录 ${recordId} 标记 rolled-back;下发恢复值 ${fresh?.params[0]?.to}${'(以回读为准)'};新回退记录 ${fresh?.id} 已入册。请 daq_query 复测确认恢复。` }
    }
    const fresh = await rb.rollbackNode(targetNodeId, agentId, 'agent', to, { actorName: agentBadgeLabel(agentId) })
    return { text: `节点单步回退已执行:恢复到最近稳定锚值;新回退记录 ${fresh?.id} 已入册。请 daq_query 复测确认恢复。` }
  }
  catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    return { text: `回退被拒绝:${msg}(回退经与下发相同的安全门控;冷却期内禁止重复回退)`, isError: true }
  }
}

/** 工具:dcw_journal —— 参数变更史/优化记录查询(在册审计;谁/何时/从多少到多少/判定) */
export async function toolDcwJournal(agentId: string, args: { node_id?: string, recipe_id?: string, limit?: number | string }): Promise<{ text: string, isError?: boolean }> {
  const rb = getRecipeRollBackManager()
  const nodeId = String(args.node_id ?? '').trim()
  const recipeId = String(args.recipe_id ?? '').trim()
  const limit = Math.min(Number(args.limit) || 20, 100)
  const repo = getAgentNodeBindingRepo()
  const bound = new Set(repo.byAgent(agentId).map(b => b.nodeId))
  if (nodeId && !bound.has(nodeId)) {
    const mine = [...bound]
    return {
      text: `无权查询节点 ${nodeId} 的账本(仅可查你绑定范围内的对象:${mine.length ? mine.join(', ') : '(当前无绑定,请先绑定节点/配方,或改传 recipe_id 查配方面记录)'})。`,
      isError: true,
    }
  }
  const records = rb.records({ nodeId: nodeId || undefined, recipeId: recipeId || undefined, limit })
  if (records.length === 0)
    return { text: '窗口内无优化记录(该节点/配方尚无 Agent 调控历史)。' }
  const lines = records.map((r) => {
    const p = r.params[0]
    const judge = r.judge ? `${r.judge.verdict}(${r.judge.by}:${r.judge.reason.slice(0, 50)})` : '未判定'
    const closed = r.closedAt ? `,关闭于 ${r.closedAt.slice(11, 19)}(${r.closedBy})` : ',进行中'
    return `- ${r.id} [${r.status}] ${r.nodeName}: ${p?.from ?? '?'} → ${p?.to},设定 ${r.setAt.slice(11, 19)},判定 ${judge}${closed}${r.hypothesis ? `\n  假设: ${r.hypothesis.slice(0, 80)}` : ''}`
  })
  const anchors = nodeId ? rb.journal({ nodeId, limit }) : []
  const anchorLines = anchors.slice(0, 10).map(a => `- ${a.at.slice(11, 19)} [${a.source}/${a.actor}] ${a.prevValue ?? '?'} → ${a.newValue}`)
  return {
    text: `优化记录(${records.length} 条,含参数/判定/窗口):\n${lines.join('\n')}${nodeId ? `\n\n参数变更锚(最近 ${anchorLines.length} 条):\n${anchorLines.join('\n')}` : ''}\n\n判定与执行分离:rollback 判定后需 dcw_rollback 执行;回退同样入册可审计。`,
  }
}
