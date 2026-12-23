/**
 * 工艺优化 Channel 专属工具(2026-09-26 解耦计划)。
 *
 * toolOptimizationExplore —— 探索模式核心:goal 驱动的真实激励步。
 * 一次调用 = ①读 goal 与当前工况 → ②生成激励值(按方向与步长,clamp 到调试范围)
 * → ③经 dcw_control 全治理链真实写入(绑定鉴权/HITL/写限界/调控闭环,与本平台任何
 * agent 下发同源,不新造权限) → ④等待工艺响应 → ⑤读回目标 DAQ 均值 →
 * ⑥探索记录落库 optimization_explorations(写入值↔响应值配对,训练数据回流事实源)
 * → 返回学习摘要(参数波动 ↔ 目标响应)。
 * 多轮迭代与方向判断由 agent 编排(工况提示词提供节点物理意义与调试跨度)。
 */
import { createId } from '../../aml/twin/contracts'
import { getAmlRuntime } from '../../aml/runtime'
import { getChannelTwinProfile } from '../../aml/twin/channel-profile'
import { getAgentNodeBindingRepo } from '../node-bindings.repo'
import { getDcwController } from '../../dcw/dcw-controller'
import type { ChannelSessionExecutionScope, HostToolResult } from '../host-tool-bridge/types'
import { getDaqNodeRepo } from '../../daq/daq-node.repo'
import { sessionRecipeError } from './ops-tools'
import { dcwControlGovernedInternal } from './dcw-tools'
import { resolveRefFaces } from './tool-verify'
// P1/P2(科学探索计划):可辨识性前置门 + 引擎判读 + 台账回填
import { assessIdentifiability } from '../../aml/identifiability'
import { attachExplorationVerdict, explorationIdentifiabilityPreflight, identGateEnabled, identifiabilityLearningText, periodHintFromSeries, readTargetWindow } from './identifiability-tools'
import { preDispatchCrossCheck } from '../../aml/twin/cross-check-service'
import { getActiveLineRun } from '../../dcw/line-run'
import { currentExecutionScope } from '../execution-scope'

const sleep = (ms: number) => new Promise(r => setTimeout(r, ms))

export async function toolOptimizationExplore(agentId: string, args: {
  control_node_id?: string
  target_node_id?: string
  direction?: 'up' | 'down'
  step?: number | string
  settle_seconds?: number | string
  hypothesis?: string
}, channelId?: string, sessionScope?: ChannelSessionExecutionScope): Promise<HostToolResult> {
  try {
    const profile = getChannelTwinProfile(channelId ?? '')
    if (profile.profile !== 'aml_optimization') return { text: 'optimization_explore 仅适用于工艺优化 Channel。', isError: true }
    const goal = (args as { objective?: Record<string, unknown> }).objective ?? profile.objective ?? {}
    const goalText = Object.keys(goal).length > 0 ? JSON.stringify(goal) : '(Channel 未设置 goal —— 建议先在 Channel 设置中定义优化目标)'

    const repo = getAgentNodeBindingRepo()
    const allBindings = repo.byAgent(agentId)
    const dcwBindings = allBindings.filter(b => b.kind === 'dcw')
    const recipeBindings = allBindings.filter(b => b.kind === 'recipe')
    // 配方绑定覆盖的控制节点集合(权限模型 v2:recipe 授权 = 配方参数节点授权)
    const recipeControlled = new Set<string>()
    for (const rb of recipeBindings) {
      const r = getDcwController().listRecipes().find(x => x.id === rb.nodeId)
      for (const p of (r?.params ?? [])) recipeControlled.add(p.nodeId)
    }
    const controlNodeId = String(args.control_node_id ?? '').trim() || dcwBindings[0]?.nodeId || [...recipeControlled][0] || ''
    if (!controlNodeId) return { text: '未指定控制节点且当前无数控授权(数控绑定或配方绑定);请传 control_node_id 或先绑定。', isError: true }
    const binding = repo.find(agentId, controlNodeId, 'dcw')
    const node = getDcwController().byId(controlNodeId)
    if ((!binding && !recipeControlled.has(controlNodeId)) || !node) {
      return { text: `控制节点 ${controlNodeId} 无效(无数控授权或节点不存在;权限模型 v2 下持有含该参数的配方绑定即可)。`, isError: true }
    }

    // 步长来源优先级:显式 args > 绑定 tuning.step > 场景 control.maxStep > 量程 1/20
    const sceneControl = (profile.sceneContract as { controls?: Array<{ nodeId?: string, maxStep?: number }> } | undefined)?.controls?.find(c => c.nodeId === controlNodeId)
    const tuningStep = binding?.tuning?.step
    const fallbackStep = Math.abs((node.max - node.min) / 20)
    const step = Number(args.step ?? tuningStep ?? sceneControl?.maxStep ?? fallbackStep)
    if (!Number.isFinite(step) || step <= 0) return { text: `激励步长无效:${step}(可传 step 或在绑定上设置 tuning.step)。`, isError: true }
    const tuneMin = binding?.tuning?.min ?? node.min
    const tuneMax = binding?.tuning?.max ?? node.max
    const direction = args.direction === 'down' ? -1 : 1
    // u0 退化角修复(2026-11-17 fresh 环境 100% 复现):供给清值后 node.value=null,
    // 旧逻辑 Number(node.value ?? 0)=0 → 提议值钳到量程下缘 → 步限 fail-closed。
    // 改为「先读后探」:优先最近回读值,再实时只读回读锚定;都不可得才拒绝并给行动指引。
    let controlBefore = node.value != null ? Number(node.value) : Number.NaN
    if (!Number.isFinite(controlBefore) && node.readValue != null) controlBefore = Number(node.readValue)
    if (!Number.isFinite(controlBefore)) {
      const probe = await getDcwController().readNow(controlNodeId).catch(() => null)
      controlBefore = probe?.ok && probe.value != null ? Number(probe.value) : Number.NaN
    }
    if (!Number.isFinite(controlBefore)) {
      return { text: `控制节点 ${controlNodeId} 无可用锚定值(value 与回读均为空,实时回读失败);请先由用户写入一次基线值(如 owner 直写)或检查驱动连通后重试探索。`, isError: true }
    }
    const proposed = controlBefore + direction * step
    const target = Math.min(tuneMax, Math.max(tuneMin, proposed))
    const clamped = Math.abs(target - proposed) > 1e-9

    const daqBindings = repo.byAgent(agentId).filter(b => b.kind === 'daq')
    const targetNodeId = String(args.target_node_id ?? '').trim() || daqBindings[0]?.nodeId || ''
    if (!targetNodeId) return { text: '未指定目标观测节点且当前无数采绑定;请传 target_node_id 或先绑定数采节点。', isError: true }
    // 2026-10-17 补强:目标观测节点必须在数采可见面内(绑定数采 ∪ 频道绑线只读,与 daq_query 同源;
    // 此前任意 daq 节点 id 都能被读取均值并写入探索记录 —— 跨线数据会进训练回流)
    const faces = resolveRefFaces(agentId)
    if (!faces.daqBoundNodes.has(targetNodeId) && !faces.channelLineNodes.has(targetNodeId)) {
      return {
        text: `目标观测节点 ${targetNodeId} 不在你的数采可见范围(绑定数采节点:${[...faces.daqBoundNodes].join(', ') || '(无)'}${faces.channelLineNodes.size > 0 ? `;频道绑线只读节点:${[...faces.channelLineNodes].join(', ')}` : ''})。请让用户或 lead 绑定该数采节点,或改用上述节点重试。`,
        isError: true,
      }
    }
    // Session 冻结边界:integrated Session 只能在本 Session 固定产线/产品/配方快照内激励。
    // 克隆实例可能保留其他产线的历史绑定,绑定面通过 ≠ Session 允许。
    if (sessionScope) {
      if (!node.lineId || node.lineId !== sessionScope.lineId) {
        return { text: `控制节点 ${controlNodeId} 不属于 Session 固定产线 ${sessionScope.lineId},拒绝探索。`, isError: true }
      }
      const targetNode = getDaqNodeRepo().byId(targetNodeId)
      if (!targetNode || targetNode.lineId !== sessionScope.lineId) {
        return { text: `目标观测节点 ${targetNodeId} 不属于 Session 固定产线 ${sessionScope.lineId},拒绝探索。`, isError: true }
      }
      for (const rb of recipeBindings) {
        const boundRecipe = getDcwController().listRecipes().find(x => x.id === rb.nodeId)
        if (!boundRecipe || !(boundRecipe.params ?? []).some(p => p.nodeId === controlNodeId)) continue
        const boundary = sessionRecipeError(sessionScope, boundRecipe)
        if (boundary) return boundary
      }
    }

    // P1 可辨识性前置门:上次干预未收口(判读窗未满)或欠功效/混杂建议窗未过期 → 拒发新激励
    // (两次激励响应叠加必致判读失真;门禁零取数只查台账;AW_IDENT_GATE=0 为逃生开关)
    const gate = await explorationIdentifiabilityPreflight(controlNodeId)
    if (gate.blocked) return { text: gate.text, isError: true }

    // P5 双通道互审(强制):模型通道(ARX 增益)vs 本体通道(耦合边)。
    // 只有确证冲突才拒;未绑模型/无已发布本体 = unknown 不拦(缺证据不是反证)。
    // manual 模式下冲突交审批卡(卡上带科学载荷),auto 模式下直接拒。
    const channelAuto = (profile.executionMode ?? 'auto') !== 'manual' && profile.controlPolicy !== 'hitl_governed'
    const crossCheck = preDispatchCrossCheck({
      lineId: node.lineId ?? '',
      controlNodeId,
      targetNodeId,
      proposedDelta: target - controlBefore,
      channelId,
      auto: channelAuto,
    })
    if (crossCheck.blocked) return { text: crossCheck.text, isError: true }
    // 停线守卫:已挂线节点在产线未运行时探索写入必须拒绝(防停线后/停线竞态仍向 PLC 下发激励)。
    // 未挂线的独立 mock/测试节点不适用产线窗口语义(写入仍受其余治理链约束)。
    if (node.lineId && !getActiveLineRun(node.lineId)) {
      return { text: `产线 ${node.lineId} 未在运行,优化探索写入被拒。请先由用户开跑产线批次后再探索。`, isError: true }
    }

    // 真实写入:复用 dcw_control 全治理链(手动绑定会挂 HITL,auto+bounded 走限界直写)
    const settleSec = Math.min(300, Math.max(10, Number(args.settle_seconds ?? 45)))
    const writeAtMs = Date.now()
    // L3 判据(§5.1):metric=观测目标节点;op/direction 由显式探索方向归一;
    // threshold 无显式阈值上下文保持 null;targetValue 取目标节点 objective 目标值;
    // mde 仅当 goal 显式给出有限数值时落库,不填 0。
    const goalTargets = (goal as { targets?: Record<string, number> }).targets ?? {}
    const goalMde = (goal as { mde?: unknown }).mde
    const goalTargetValue = goalTargets[targetNodeId]
    const criterion = {
      metric: targetNodeId,
      op: direction > 0 ? 'gt' : 'lt',
      threshold: null,
      mde: typeof goalMde === 'number' && Number.isFinite(goalMde) ? goalMde : null,
      basis: 'explore' as const,
      direction: direction > 0 ? 'max' : 'min',
      targetValue: typeof goalTargetValue === 'number' && Number.isFinite(goalTargetValue) ? goalTargetValue : null,
    }
    // 写前窗(=settle 窗):均值走旧台账链,序列留给引擎判读 —— 同一次取数,不增读
    const preWindow = await readTargetWindow(targetNodeId, writeAtMs - settleSec * 1000, writeAtMs)
    const targetBefore = preWindow.mean
    const write = await dcwControlGovernedInternal(agentId, {
      node_id: controlNodeId,
      value: target,
      target_node_id: targetNodeId,
      settle_seconds: settleSec,
      hypothesis: args.hypothesis ?? `探索激励(${direction > 0 ? 'up' : 'down'} ${Number(step).toFixed(3)};goal=${goalText.slice(0, 120)})`,
      criterion,
    }, channelId)
    const writeOk = !write.isError
    if (writeOk) {
      try {
        currentExecutionScope()?.assertActive()
      }
      catch {
        return { text: `探索写入已进入驱动,任务租约失效,设备状态须核实;未继续采样或判读。\n${write.text}`, isError: true }
      }
    }

    let targetAfter: number | null = null
    let verdictText = ''
    // 本次下发开的优化记录号(dcw_judge 的入参)。不回传的话 Agent 手里只有探索记录号
    // opt-exploration-*,拿它判定得「不存在」,记录只能等 supersede/系统兜底(2026-12-08 验收实测)。
    const optRecordId: string | null = writeOk ? (write.recordId ?? null) : null
    if (writeOk) {
      await sleep(settleSec * 1000)
      currentExecutionScope()?.assertActive()
      // 写后窗(=settle 窗):一次取数同时取均值与序列(与写前窗对称)
      const postWindow = await readTargetWindow(targetNodeId, writeAtMs, Date.now())
      currentExecutionScope()?.assertActive()
      targetAfter = postWindow.mean
      // P1 判读:前后窗完整序列交给可辨识性引擎(不再以单点差分作因果依据),
      // 判定回填干预台账(intervention_events);序列不足时 verdictText 空 → 中性文案,不外推。
      if (identGateEnabled() && preWindow.values.length >= 8 && postWindow.values.length >= 8) {
        const v = assessIdentifiability({ pre: preWindow.values, post: postWindow.values, beatMs: 1000 })
        attachExplorationVerdict(controlNodeId, targetNodeId, v)
        verdictText = identifiabilityLearningText(v)
        if (!gate.hint) gate.hint = periodHintFromSeries(preWindow.values)
      }
    }

    const record = {
      id: createId('opt-exploration'),
      channelId: channelId ?? '',
      agentId,
      goalJson: JSON.stringify(goal),
      controlNodeId,
      controlBefore,
      controlAfter: writeOk ? target : Number(node.value ?? 0),
      controlStep: step,
      targetNodeId,
      targetBefore,
      targetAfter,
      direction: direction > 0 ? 'up' : 'down',
      hypothesis: String(args.hypothesis ?? ''),
      writeStatus: writeOk ? 'ok' : write.dispatch === 'not_dispatched' ? 'rejected' : 'failed',
      writeMessage: write.text.slice(0, 400),
    }
    try {
      const rt = getAmlRuntime()
      rt.db.prepare(`INSERT INTO optimization_explorations(id,channel_id,agent_id,goal_json,control_node_id,control_before,control_after,control_step,target_node_id,target_before,target_after,direction,hypothesis,write_status,write_message,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
        .run(record.id, record.channelId, record.agentId, record.goalJson, record.controlNodeId, record.controlBefore, record.controlAfter, record.controlStep, record.targetNodeId, record.targetBefore, record.targetAfter, record.direction, record.hypothesis, record.writeStatus, record.writeMessage, new Date().toISOString())
    }
    catch (err) {
      return { text: `探索记录落库失败:${err instanceof Error ? err.message : String(err)}\n\n${write.text}`, isError: true }
    }

    if (!writeOk) {
      return write.dispatch === 'not_dispatched'
        ? { text: `探索步被拒绝(未下发,已记录 rejected):\n${write.text}`, isError: true }
        : { text: `探索步未获确认(已记录 failed,可能已下发;请核实设备状态):\n${write.text}`, isError: true }
    }
    const deltaTarget = targetAfter != null && targetBefore != null ? targetAfter - targetBefore : null
    const lines = [
      `探索步完成(已真实写入产线并记录):`,
      `  记录: ${record.id}`,
      optRecordId ? `  优化记录: ${optRecordId}(本次下发开的受治理记录;观察数采后用 dcw_judge 对它落判定)` : null,
      `  控制: ${node.name}(${controlNodeId}) ${record.controlBefore} → ${record.controlAfter}(步长 ${Number(step).toFixed(3)},方向 ${record.direction}${clamped ? ',触调试边界截断' : ''})`,
      `  响应: ${targetNodeId} ${targetBefore != null ? targetBefore.toFixed(3) : 'n/a'} → ${targetAfter != null ? targetAfter.toFixed(3) : 'n/a'}(Δ=${deltaTarget != null ? deltaTarget.toFixed(3) : 'n/a'},窗口 ${settleSec}s)`,
      `  goal: ${goalText}`,
      // P1 门禁挂钩:方向性外推措辞只在引擎判"效应可分辨"时出现(verdictText);
      // 判读欠功效/混杂/负结论时如实转述;拍数不足时中性提示,不外推。
      verdictText
        ? `  ${verdictText}`
        : deltaTarget != null
          ? (identGateEnabled()
              ? `  学习: 响应窗拍数不足以做可辨识性判读(前后各需 ≥8 拍);单点差分 Δ=${deltaTarget > 0 ? '+' : ''}${deltaTarget.toFixed(3)} 仅供参考,不要据此直接外推方向。建议增大 settle_seconds 或检查目标节点采样。`
              : `  学习: 该方向目标响应 ${deltaTarget > 0 ? '上升' : '下降'} ${Math.abs(deltaTarget).toFixed(3)};继续探索请按此符号外推,或反向验证。`)
          : '  学习: 响应窗口内未读到稳定差分;建议增大 settle_seconds 或检查目标节点采样。',
      `探索记录已归档,可在 AML 界面与训练数据回流中使用。`,
    ]
    if (gate.hint) lines.push(`  提示: ${gate.hint}`)
    for (const w of crossCheck.warnings) lines.push(`  ⚠ ${w}`)
    return { text: lines.filter(Boolean).join('\n') }
  }
  catch (err) {
    return { text: `探索步失败:${err instanceof Error ? err.message : String(err)}`, isError: true }
  }
}

/** 探索记录查询(供 agent 复盘与提示词组装;按 Channel 最近优先) */
export function optimizationExplorationsOf(channelId: string, limit = 50): Array<Record<string, unknown>> {
  try {
    return getAmlRuntime().db.prepare('SELECT * FROM optimization_explorations WHERE channel_id = ? ORDER BY created_at DESC LIMIT ?').all(channelId, limit) as Array<Record<string, unknown>>
  }
  catch {
    return []
  }
}
