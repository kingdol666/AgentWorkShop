/**
 * 产线管理工具 —— Agent(频道 lead)开批、封批、设备停车申请及状态查询。
 *
 * 权限模型:
 *   - line_start / line_stop:仅频道 lead;频道必须绑线;目标产线 = 频道绑定产线
 *     (不接受跨线参数 —— 管理 action 与 Channel 产线锚点 1:1,杜绝跨线操作)。
 *   - 开批、封批、撤销运行命令分别要求人工批准，封批不写设备。
 *   - line_status:只读,lead/worker 均可(复用工业工具的 grant 复核,channel 线 ≥readonly)。
 * 理由强制:reason 必填(启停理由入审计与审批卡,人要看懂为什么启停)。
 */
import { getToolApprovals } from '../tool-approvals'
import { agentBadgeLabel } from '../agent-badge'
import { currentExecutionScope } from '../execution-scope'
import { getDcwController } from '../../dcw/dcw-controller'
import { dcwBindingVersion } from '../../dcw/dcw-runtime'
import { requestDeviceStop } from './device-stop'
import { executionModeOfChannel } from '../execution-mode'
import { batchReceipt, verifiedWrite } from './recipe-ack'
import { getDcwLineRepo } from '../../dcw/dcw-line.repo'
import { checkSettlingInterval, settlingBusy } from '../../dcw/settling-gate'
import { recordOps } from '../../ops/ops'
import { resolveRefFaces } from './tool-verify'
import { trustedTaskIdOf } from './ops-tools'

export interface LineStartInput { recipe_id?: string, reason?: string }
export interface LineStopInput { reason?: string, request_device_stop?: boolean }
export interface LineStatusInput { line_id?: string }

/** 懒加载 manager:静态 import plugins/workshop 会拖入 Nitro #imports,使本模块无法被单测/脚本直接加载 */
async function workshopManager() {
  const manager = globalThis.__workshopManager
  if (manager) return manager
  const { getWorkshopManager } = await import('@/server/plugins/workshop')
  return getWorkshopManager()
}

/** 解析「频道 lead + 绑线」上下文;line_start/line_stop 共用 */
async function requireBoundLineLead(agentId: string, channelId: string | undefined): Promise<{ lineId: string, lineName: string, manager: Awaited<ReturnType<typeof workshopManager>> } | { error: string }> {
  if (!channelId) return { error: 'line_start/line_stop 仅限频道内使用(缺频道上下文)。' }
  const manager = await workshopManager()
  const ch = manager.deps.repos.channels.findById(channelId)
  if (!ch) return { error: `频道不存在: ${channelId}` }
  if (ch.enabled === 0) return { error: '频道已停用。' }
  if (ch.leadAgentId !== agentId) return { error: '产线启停仅限频道 lead 操作(你是 worker;如需启停请向 lead 提出)。' }
  const lineId = String(ch.lineId ?? '').trim()
  if (!lineId) return { error: '本频道未绑定产线,无法执行产线启停(绑线频道才能管理产线)。' }
  const line = getDcwLineRepo().byId(lineId)
  if (!line) return { error: `频道绑定的产线不存在: ${lineId}` }
  if (line.controlMode === 'observe' || executionModeOfChannel(channelId) === 'observe')
    return { error: '观察模式禁止操作批次或下发命令。' }
  return { lineId, lineName: line.name, manager }
}

// 延迟导入避免循环依赖(line-run ← dcw-controller ← 本模块经 controller 已引入)

/** 工具:line_start —— lead 申请开线(选配方),恒 HITL,人工批准后执行。 */
export async function toolLineStart(agentId: string, args: LineStartInput, channelId?: string): Promise<{ text: string, isError?: boolean }> {
  const reason = String(args.reason ?? '').trim()
  if (!reason) return { text: 'reason 必填:开线必须说明作业依据(工单/排产/实验目的),人工审批要能看懂。', isError: true }
  const recipeId = String(args.recipe_id ?? '').trim()
  if (!recipeId) return { text: 'recipe_id 必填(line_context 可看到当前配方 id)。', isError: true }
  const ctx = await requireBoundLineLead(agentId, channelId)
  if ('error' in ctx) return { text: ctx.error, isError: true }
  const { lineId, lineName } = ctx
  const ctrl = getDcwController()
  const recipe = ctrl.listRecipes().find(r => r.id === recipeId)
  if (!recipe) return { text: `配方 ${recipeId} 不存在。`, isError: true }
  if (recipe.lineId !== lineId) return { text: `配方「${recipe.name}」不属于本频道绑定的产线「${lineName}」,不能用于开线。`, isError: true }
  if (recipe.params.length === 0) return { text: `配方「${recipe.name}」没有工艺参数,不能开线。请先在配方中保存可下发参数。`, isError: true }
  // 二级认证门(与 recipe_apply 同口径):requireAuth=true 时只有 authorizedAgentIds 内的
  // Agent 可操作。line_start 会把同批参数整批写入设备,不能绕过这道门;
  // 恒 HITL 是兜底(人工过卡),不是"仅授权 Agent 可操作"这一用户意图的替代。
  if (recipe.access?.requireAuth && !(recipe.access.authorizedAgentIds ?? []).includes(agentId)) {
    return { text: `配方「${recipe.name}」已开启二级认证,你不在其授权 Agent 清单内,开线下发被拒。请让用户在配方编辑中把你的 Agent 加入授权清单(或关闭认证)后再开线。`, isError: true }
  }
  const interval = checkSettlingInterval(lineId)
  if (!interval.ok) return { text: interval.reason, isError: true }
  if (settlingBusy(lineId)) return { text: '同产线已有下发执行中，请等待本批完成。', isError: true }
  // 审批快照:人工批准的是「这个版本 + 这组参数」;审批期间配方被改必须重新申请
  const approvedVersion = recipe.version ?? 1
  const snapshot = (r: typeof recipe) => JSON.stringify(r.params.map((p) => {
    const node = ctrl.byId(p.nodeId)
    return [p.nodeId, p.value, node && dcwBindingVersion(node), node?.lineId, node?.driver, node?.driverConfig, node?.transform]
  }))
  const approvedParams = snapshot(recipe)
  if (ctrl.lineState(lineId).active) {
    const cur = ctrl.lineState(lineId)
    return { text: `产线「${lineName}」已有活动批次(批次 ${cur.runId},配方 ${cur.recipeName});重复开线被拒。如需换配方,先 line_stop 再开。`, isError: true }
  }
  let decision
  let command: ReturnType<typeof ctrl.runCommandSnapshot>
  try {
    currentExecutionScope()?.assertActive()
    command = ctrl.runCommandSnapshot(lineId)
    if (command) {
      if (recipe.params.some(p => p.nodeId === command?.nodeId)) throw new Error('运行命令不能作为配方参数')
      await ctrl.readRunCommand(lineId, command, 1)
      currentExecutionScope()?.assertActive()
    }
    const action = command
      ? `运行命令「${command.nodeName}」(${command.nodeId}) 独立回读为 1。仅接管采集并按配方打标，不下发参数，未核实现场配方`
      : `下发配方参数 ${recipe.params.map((p) => {
        const node = ctrl.byId(p.nodeId)
        return `${node?.name ?? p.nodeId}=${p.value}${node?.unit ?? ''}`
      }).join('，')} 并开批采集`
    decision = await getToolApprovals().request(
      agentId,
      `line-start:${lineId}`,
      'dcw',
      `产线「${lineName}」以配方「${recipe.name}」v${approvedVersion} 开批。批准后${action}，不发送启机命令。理由：${reason}`,
      { title: `开批${command ? '接管采集' : '并下发配方'} · ${lineName}`, payload: { schemaVersion: 1, kind: 'line-start', lineId, recipeId, recipeVersion: approvedVersion, reason, samplingOnly: !!command, commandNodeId: command?.nodeId } },
    )
  }
  catch (err) {
    return { text: `提交开线审批失败:${err instanceof Error ? err.message : String(err)}`, isError: true }
  }
  if (!decision.approved) {
    return { text: `开线未获批准(超时未批或人工拒绝),产线未做任何变更。人工意见:${decision.comment || '(无附言)'}` }
  }
  // 审批期间频道绑线/成员角色/配方归属都可能变化:批准不等于授权仍有效
  const again = await requireBoundLineLead(agentId, channelId)
  if ('error' in again) return { text: `审批通过后复核失败,本次未开线:${again.error}`, isError: true }
  if (again.lineId !== lineId) {
    return { text: `审批通过后复核失败:频道绑定产线已从「${lineName}」变更为「${again.lineId}」,本次未开线。请重新提交开线申请。`, isError: true }
  }
  const recipeNow = ctrl.listRecipes().find(r => r.id === recipeId)
  if (!recipeNow || recipeNow.lineId !== lineId) {
    return { text: `审批通过后复核失败:配方「${recipe.name}」已删除或不再属于产线「${lineName}」,本次未开线。`, isError: true }
  }
  // 审批期间 access 可能被开启、授权清单可能被改:批后按当前配方口径复核
  if (recipeNow.access?.requireAuth && !(recipeNow.access.authorizedAgentIds ?? []).includes(agentId)) {
    return { text: `审批通过后复核失败:配方「${recipeNow.name}」在审批期间开启了二级认证且你不在授权清单内,本次未开线。`, isError: true }
  }
  const versionNow = recipeNow.version ?? 1
  const paramsNow = snapshot(recipeNow)
  if (versionNow !== approvedVersion || paramsNow !== approvedParams) {
    return {
      text: `审批通过后复核失败:配方「${recipe.name}」在审批期间已变更(批准 v${approvedVersion},当前 v${versionNow};参数${paramsNow === approvedParams ? '一致' : '已变更'}),本次未开线。请按当前配方重新提交开线申请。`,
      isError: true,
    }
  }
  if (ctrl.lineState(lineId).active) {
    return { text: `审批通过后复核失败:产线「${lineName}」已有活动批次(批次 ${ctrl.lineState(lineId).runId}),本次未重复开线。`, isError: true }
  }
  try {
    // 归因：line_start 的逐参数写入必须携带频道/任务锚点，否则干预台账 channel 为空，
    // C1 独立回读的任务终态补扫（按 channel 取 pending）永远看不到这批写入。
    currentExecutionScope()?.assertActive()
    const taskId = trustedTaskIdOf(agentId)
    const run = await ctrl.lineStart(lineId, recipeId, {
      source: 'recipe',
      actor: agentId,
      actorName: agentBadgeLabel(agentId),
      channelId: channelId ?? '',
      approvalId: decision.id,
      ...(taskId ? { taskId } : {}),
    }, currentExecutionScope(), command)
    try {
      currentExecutionScope()?.assertActive()
    }
    catch {
      return { text: `开线批次 ${run.id} 执行后租约失效,设备可能已变化;请立即核实产线与设备状态。${run.results.map(r => `${r.nodeId ?? r.templateRef}:${r.message}`).join(';')}`, isError: true }
    }
    const results = run.results ?? []
    const { acks, complete, simulationNote } = batchReceipt(run)
    const failed = results.filter(r => !r.ok && r.verify?.verdict !== 'unverified')
    const unverified = results.filter(r => r.verify?.verdict === 'unverified' || (r.ok && !verifiedWrite(r)))
    const detailOf = (r: typeof results[number]): string => {
      const node = r.nodeId ? ctrl.byId(r.nodeId) : undefined
      return `${node?.name ?? r.templateRef ?? r.nodeId ?? '?'}: ${String(r.message).slice(0, 100)}`
    }
    // 写参期间人工可能停线并重开:本批次不再活动时,不能把本次结果报成「当前已开跑」
    const activeAfter = ctrl.lineState(lineId)
    const closedOnFailure = !activeAfter.active && !!run.endedAt && results.length > 0 && failed.length === results.length
    if (!closedOnFailure && (!activeAfter.active || activeAfter.runId !== run.id)) {
      try {
        recordOps({
          actor: agentId, actorName: agentBadgeLabel(agentId), actorKind: 'agent',
          action: 'line.start', kind: 'line', targetKind: 'line', targetId: lineId, lineId,
          recipeId: recipe.id,
          productId: run.productId ?? '',
          level: 'error',
          summary: `Agent 开线结果失效:批次 ${run.id.slice(0, 8)} 在写参期间被替代/停止(当前批次 ${activeAfter.runId ?? '无'});未报成功`,
        })
      }
      catch { /* 审计失败不改变拒绝语义 */ }
      return {
        text: `开线执行期间产线批次已变更(本次批次 ${run.id.slice(0, 8)},当前批次 ${activeAfter.runId ?? '无'}),本次结果不能代表当前批次状态。请用 line_status/daq_query 复核实际工况;如需重开请重新提交申请。`,
        isError: true,
      }
    }
    // 全部参数失败时仅关闭本次窗口，不发停车指令。
    // 只停「本次刚开的批次」:写参数期间人工可能已停线并重开,不能误停新批次。
    if (results.length > 0 && failed.length === results.length) {
      const activeNow = ctrl.lineState(lineId)
      let stopped = closedOnFailure
      let stopNote = ''
      if (activeNow.active && activeNow.runId === run.id) {
        try {
          ctrl.lineStop(lineId)
          stopped = true
        }
        catch { /* 已停/停线失败在文案中如实说明 */ }
      }
      else if (!stopped) {
        stopNote = `本批次已被替代或已停止(当前批次 ${activeNow.runId ?? '无'}),未自动封批`
      }
      try {
        recordOps({
          actor: agentId, actorName: agentBadgeLabel(agentId), actorKind: 'agent',
          action: 'line.start', kind: 'line', targetKind: 'line', targetId: lineId, lineId,
          recipeId: recipe.id,
          productId: run.productId ?? '',
          level: 'error',
          summary: `Agent 开线失败:「${lineName}」配方「${recipe.name}」全部 ${results.length} 个参数未下发成功(批次 ${run.id.slice(0, 8)});${stopNote || (stopped ? '已自动封批' : '自动封批未成功')};理由:${reason}`,
        })
        if (stopped) {
          recordOps({
            actor: agentId, actorName: agentBadgeLabel(agentId), actorKind: 'agent',
            action: 'line.stop', kind: 'line', targetKind: 'line', targetId: lineId, lineId,
            recipeId: recipe.id,
            level: 'warn',
            summary: `Agent 自动封批:批次 ${run.id.slice(0, 8)} 收窗(开线后全部参数下发失败)`,
          })
        }
      }
      catch { /* 审计失败不改变拒绝语义 */ }
      return {
        text: `开线失败:配方「${recipe.name}」全部 ${results.length} 个参数均未下发成功。${stopped ? '已自动封批，未发送停车指令，设备状态未知。' : stopNote || '自动封批未成功，请核实批次和设备状态。'}\n失败明细:\n  - ${failed.map(detailOf).join('\n  - ')}`,
        isError: true,
      }
    }
    if (command && results.length === 0) {
      const text = `${command.simulated ? '【模拟】' : ''}产线「${lineName}」批次 ${run.id} 已接管采集。仅以「${recipe.name}」打标，未下发配方或启机命令。运行请求为 1，设备实际运行状态和配方仍须核实。`
      try {
        recordOps({
          actor: agentId, actorName: agentBadgeLabel(agentId), actorKind: 'agent',
          action: 'line.start', kind: 'line', targetKind: 'line', targetId: lineId, lineId,
          recipeId: recipe.id, productId: run.productId ?? '', summary: text, detail: { reason, approvalId: decision.id },
        })
      }
      catch { /* 审计失败不影响执行 */ }
      return { text }
    }
    try {
      recordOps({
        actor: agentId, actorName: agentBadgeLabel(agentId), actorKind: 'agent',
        action: 'line.start', kind: 'line', targetKind: 'line', targetId: lineId, lineId,
        recipeId: recipe.id,
        productId: run.productId ?? '',
        summary: `Agent 开线:「${lineName}」以配方「${recipe.name}」开跑(批次 ${run.id.slice(0, 8)};失败 ${failed.length},未证实 ${unverified.length});理由:${reason}`,
        level: failed.length > 0 ? 'error' : complete ? 'info' : 'warn',
      })
    }
    catch { /* 审计失败不影响执行 */ }
    if (!complete) {
      const parts = [
        `产线「${lineName}」已开始采集(批次 ${run.id.slice(0, 8)},配方「${recipe.name}」),但参数下发未全部证实${results.length ? `(证实 ${acks.verified}/${acks.total},未证实 ${acks.unverified},失败 ${acks.failed})` : '(无参数回执)'}:`,
        ...(failed.length > 0 ? [`失败参数:`, ...failed.map(r => `  - ${detailOf(r)}`)] : []),
        ...(unverified.length > 0 ? [`未证实参数(可能已下发,设备状态须核实):`, ...unverified.map(r => `  - ${detailOf(r)}`)] : []),
        '请先用 daq_query 复测实际工况;未生效参数需人工处置或 line_stop 后重试,禁止把本次开线当作全量生效。',
      ]
      return { text: parts.join('\n'), isError: true }
    }
    return { text: `${simulationNote}产线「${lineName}」已开始采集(批次 ${run.id.slice(0, 8)},配方「${recipe.name}」参数已全部设备证实)。未发送启机指令，设备运行状态须独立核实。` }
  }
  catch (err) {
    // lineStart 可能已在创建批次后抛错:不能固定宣称「产线未变更」,按当前状态如实说明
    const after = ctrl.lineState(lineId)
    const stateNote = after.active
      ? `当前有活动批次(批次 ${after.runId},配方 ${after.recipeName ?? '-'}),本次调用异常;请立即用 line_status/daq_query 复核,必要时人工停线`
      : '当前无活动批次，设备状态未知'
    return { text: `开线执行失败:${err instanceof Error ? err.message : String(err)};${stateNote}。`, isError: true }
  }
}

/** 工具:line_stop 默认封批，显式请求停车单独审批且不封批。 */
export async function toolLineStop(agentId: string, args: LineStopInput, channelId?: string): Promise<{ text: string, isError?: boolean }> {
  const reason = typeof args.reason === 'string' ? args.reason.trim() : ''
  if (!reason) return { text: 'reason 必填，请说明封批或请求设备停车的原因。', isError: true }
  const deviceStop = args.request_device_stop
  if (deviceStop !== undefined && typeof deviceStop !== 'boolean')
    return { text: 'request_device_stop 必须为布尔值，本次未执行。', isError: true }
  const ctx = await requireBoundLineLead(agentId, channelId)
  if ('error' in ctx) return { text: ctx.error, isError: true }
  const { lineId, lineName } = ctx
  const ctrl = getDcwController()
  const st = ctrl.lineState(lineId)
  if (!st.active || !st.runId) return { text: `产线「${lineName}」无活动批次，设备状态未知。`, isError: true }
  if (deviceStop === true) return requestDeviceStop(ctx.manager, agentId, channelId!, lineName, st, reason)
  try {
    currentExecutionScope()?.assertActive()
    const decision = await getToolApprovals().request(
      agentId, `line-stop:${lineId}`, 'dcw',
      `关闭产线「${lineName}」批次 ${st.runId}（配方「${st.recipeName}」，样本暂计 ${st.taggedSamples}）。批准后停止采集打标，不发送设备指令，设备状态须另行核实。理由：${reason}`,
      { title: `仅封批 · ${lineName}`, payload: { schemaVersion: 1, kind: 'line-stop', lineId, runId: st.runId, reason } },
    )
    if (!decision.approved) return { text: `封批未获批准，本次未封批，未发送设备指令。人工意见：${decision.comment || '(无附言)'}` }
    const again = await requireBoundLineLead(agentId, channelId)
    if ('error' in again) return { text: `审批通过后复核失败，本次未封批：${again.error}`, isError: true }
    if (again.lineId !== lineId || ctrl.lineState(lineId).runId !== st.runId)
      return { text: `审批期间频道绑定产线或批次已变更，未关闭当前批次，请重新提交申请。`, isError: true }
    currentExecutionScope()?.assertActive()
    const run = ctrl.lineStop(lineId)
    const text = `产线「${lineName}」批次 ${run.id} 已封批，停止打标。未发送设备指令，设备状态未知。样本暂计 ${run.taggedSamples}，尾批写入后以实际入库数为准。`
    try {
      recordOps({
        actor: agentId, actorName: agentBadgeLabel(agentId), actorKind: 'agent',
        action: 'line.stop', kind: 'line', targetKind: 'line', targetId: lineId, lineId,
        recipeId: st.recipeId ?? '', productId: st.productId ?? '', summary: text,
        detail: { reason, approvalId: decision.id, runId: run.id, persistedSamplesAtClose: run.persistedSamplesAtClose },
      })
    }
    catch { /* 审计失败不影响执行 */ }
    return { text }
  }
  catch (err) {
    return { text: `封批操作异常，未发送设备指令，请核实批次状态：${err instanceof Error ? err.message : String(err)}`, isError: true }
  }
}

/** 工具:line_status —— 本频道绑定产线的批次状态(只读)。 */
export async function toolLineStatus(agentId: string, args: LineStatusInput, channelId?: string): Promise<{ text: string, isError?: boolean }> {
  const ctrl = getDcwController()
  const manager = await workshopManager()
  const ch = channelId ? manager.deps.repos.channels.findById(channelId) : undefined
  const faces = resolveRefFaces(agentId)
  const readable = [...faces.readableLines]
  const wantLine = String(args.line_id ?? '').trim() || String(ch?.lineId ?? '').trim()
  // 2026-10-17 补强:产线参数必须落在可读面内(此前无 channelId 时任意 line_id 可查、缺省列全平台产线)
  if (wantLine && !faces.readableLines.has(wantLine)) {
    return {
      text: `无权查看产线 ${wantLine}(你的可读产线:${readable.join(', ') || '(无)'}${faces.channelLineId ? `;频道绑线「${faces.channelLineId}」为只读来源` : ''})。如需访问,请让用户授予对应产线权限(权限管理),或把当前频道绑定到该产线;也可以改用上述可读产线重试。`,
      isError: true,
    }
  }
  if (!wantLine && readable.length === 0) {
    return { text: '你当前没有可读产线(未绑定任何节点/配方,频道也未绑定产线)。请先让用户或 lead 完成绑定后重试。', isError: true }
  }
  const scopeLines = wantLine ? [wantLine] : readable
  const lines = ctrl.listLines().filter(l => scopeLines.includes(l.id))
  const states = ctrl.allLineStates().filter(s => scopeLines.includes(s.lineId))
  if (lines.length === 0) return { text: `产线不存在或不在你的可见范围: ${wantLine || '(未指定)'}`, isError: true }
  const rows = lines.map((l) => {
    const s = states.find(x => x.lineId === l.id)
    return s?.active
      ? `· ${l.name}：采集中(批次 ${s.runId?.slice(0, 8)},配方「${s.recipeName}」,产品「${s.productName}」,自 ${s.startedAt},样本暂计 ${s.taggedSamples})`
      : `· ${l.name}：无活动批次(数据保留可查)`
  })
  return { text: `批次状态（设备运行状态未知，请独立核实）\n${rows.join('\n')}` }
}
