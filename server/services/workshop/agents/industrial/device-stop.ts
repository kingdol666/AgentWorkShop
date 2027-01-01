import type { DcwWriteMeta, LineRunState } from '../../../../../shared/dcw-protocol'
import type { RunCommandSnapshot } from '../../dcw/dcw-controller/write'
import { userRepository } from '../../../../repositories/user.repository'
import { lineMode } from '../../permissions'
import { getDcwController } from '../../dcw/dcw-controller'
import { getDcwLineRepo } from '../../dcw/dcw-line.repo'
import { getDcwRecipeRepo } from '../../dcw/dcw-recipe.repo'
import { getSamplingLineRun } from '../../dcw/line-run'
import { beginSettlingDispatch } from '../../dcw/settling-gate'
import { guardTwinWrite } from '../../aml/twin/write-guard'
import { recordOps } from '../../ops/ops'
import { getAgentNodeBindingRepo } from '../node-bindings.repo'
import { getToolApprovals } from '../tool-approvals'
import { currentExecutionScope } from '../execution-scope'
import { executionModeOfChannel } from '../execution-mode'
import { agentBadgeLabel } from '../agent-badge'

// 仅审批成功后的这一个对象可以进入驱动。不接受反序列化元数据或重放同一审批。
const approvals = new WeakMap<DcwWriteMeta, () => RunCommandSnapshot>()
const inFlight = new WeakMap<DcwWriteMeta, () => RunCommandSnapshot>()

export function consumeApprovedStop(meta: DcwWriteMeta, id: string, value: number, recipeRunId: string | null) {
  const verify = approvals.get(meta)
  approvals.delete(meta)
  if (!verify || value !== 0 || recipeRunId !== null || verify().nodeId !== id)
    throw new Error('运行命令仅允许经独立审批撤销，禁止直接写入')
  inFlight.set(meta, verify)
  return verify
}

export function verifyQueuedStop(meta: DcwWriteMeta): void {
  const verify = inFlight.get(meta)
  if (!verify) throw new Error('运行命令审批已失效')
  verify()
}

/** 仅当授权仍有效且独立实读一致，才允许发布成功写入事件。 */
export async function verifyStopReadback(meta: DcwWriteMeta, lineId: string, nodeId: string): Promise<void> {
  const verify = inFlight.get(meta)
  inFlight.delete(meta)
  const command = verify?.()
  if (!verify || command?.nodeId !== nodeId) throw new Error('运行命令审批失效')
  await getDcwController().readRunCommand(lineId, command, 0)
  verify()
}

export async function requestDeviceStop(
  manager: NonNullable<typeof globalThis.__workshopManager>, agentId: string, channelId: string,
  lineName: string, st: LineRunState, reason: string,
): Promise<{ text: string, isError?: boolean }> {
  const { lineId, runId } = st
  const ctrl = getDcwController()
  const scope = currentExecutionScope()
  let dispatched = false
  let approvalId = ''
  let nodeId = ''
  try {
    const command = ctrl.runCommandSnapshot(lineId)
    if (!command) throw new Error('本线未配置唯一可信运行命令节点')
    nodeId = command.nodeId
    const bindingId = getAgentNodeBindingRepo().find(agentId, nodeId, 'dcw')?.id
    const ownerId = manager.deps.repos.channels.findById(channelId)?.ownerUserId
    const verify = () => {
      scope?.assertActive()
      if (scope && (scope.signal.aborted || scope.agentId !== agentId || scope.channelId !== channelId))
        throw new Error('执行租约失效或身份不匹配')
      const ch = manager.deps.repos.channels.findById(channelId)
      const lead = manager.deps.repos.channelAgents.findById(agentId)
      const owner = ownerId && userRepository.findById(ownerId)
      if (!ch || ch.enabled !== 1 || ch.lineId !== lineId || ch.leadAgentId !== agentId
        || !lead || lead.enabled !== 1 || lead.channelId !== channelId || lead.role !== 'lead'
        || !owner || ch.ownerUserId !== owner.id || owner.status !== 'active' || lineMode(owner, lineId) !== 'operate')
        throw new Error('频道、lead 或属主的产线操作授权无效')
      const line = getDcwLineRepo().byId(lineId)
      if (line?.name !== lineName || line.controlMode === 'observe' || executionModeOfChannel(channelId) === 'observe'
        || !guardTwinWrite(agentId, channelId).allowed)
        throw new Error('产线已变更或当前模式禁止设备操作')
      const binding = getAgentNodeBindingRepo().find(agentId, nodeId, 'dcw')
      if (!bindingId || binding?.id !== bindingId || binding.mode !== 'manual' || binding.grantedByAgentId)
        throw new Error('必须保留 lead 对该运行命令点的直接手动 DCW 绑定')
      const active = getSamplingLineRun(lineId)
      const run = runId && getDcwRecipeRepo().runById(runId)
      if (!active || !run || run.endedAt || run.lineId !== lineId || active.runId !== runId
        || active.recipeId !== st.recipeId || active.productId !== st.productId || active.startedAt !== st.startedAt)
        throw new Error('审批批次已变更或不再采集')
      if (ctrl.runCommandSnapshot(lineId)?.identity !== command.identity)
        throw new Error('运行命令点或设备绑定已变更')
      return command
    }
    verify()
    await ctrl.readRunCommand(lineId, command, 1)
    verify()
    const simulation = command.simulated || getDcwLineRepo().byId(lineId)?.simulated ? '【模拟】' : ''
    const decision = await getToolApprovals().request(
      agentId, nodeId, 'dcw',
      `${simulation}产线「${lineName}」(${lineId})，批次 ${runId}，运行命令「${command.nodeName}」(${nodeId}) 从 1 写为 0。仅撤销运行请求，保留采集窗口。实际停稳需独立反馈。原因：${reason}`,
      {
        title: `${simulation}请求设备停车（不封批）· ${lineName}`,
        payload: { schemaVersion: 1, kind: 'line-device-stop', lineId, lineName, runId, nodeId, nodeName: command.nodeName, targetValue: 0, reason },
      },
    )
    if (!decision.approved) return { text: `设备停车未获批准，未发送指令，未封批。人工意见：${decision.comment || '(无附言)'}`, isError: true }
    approvalId = decision.id
    verify()
    const release = beginSettlingDispatch(lineId)
    try {
      await ctrl.readRunCommand(lineId, command, 1)
      verify()
      const meta: DcwWriteMeta = Object.freeze({
        source: 'agent', actor: agentId, actorName: agentBadgeLabel(agentId), channelId,
        taskId: scope?.taskId, sessionId: scope?.sessionId, approvalId, hypothesis: reason, controlCommand: true,
      })
      approvals.set(meta, verify)
      const result = await ctrl.write(nodeId, 0, null, meta, scope, () => {
        dispatched = true
      })
      if (!dispatched || !result.ok || result.ack !== 'readback-verified' || result.readback !== 0)
        throw new Error(result.message || '驱动或独立回读未确认')
      verify()
      return { text: `${simulation}产线「${lineName}」运行命令 ${nodeId} 已独立回读为 0，仅证实运行请求已撤销。批次 ${runId} 继续采集，实际停稳须另查独立速度反馈。需要封批请另行申请 line_stop。` }
    }
    finally { release() }
  }
  catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    const state = dispatched ? '指令已进入驱动，结果未证实' : '未发送设备指令'
    try {
      recordOps({
        actor: agentId, actorName: agentBadgeLabel(agentId), actorKind: 'agent', action: 'line.device-stop.failed',
        kind: 'write', level: 'error', targetKind: 'dcw-node', targetId: nodeId, lineId,
        summary: `请求设备停车失败：${state}，${message}`, detail: { approvalId, runId, reason, dispatched },
      })
    }
    catch { /* 审计异常不掩盖控制结果 */ }
    return { text: `请求设备停车失败：${message}。${state}，本次未封批。设备状态未知，请继续监测并现场核实。`, isError: true }
  }
}
