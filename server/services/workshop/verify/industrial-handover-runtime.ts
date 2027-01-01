import { randomUUID } from 'node:crypto'
import { userRepository } from '../../../repositories/user.repository'
import { grantAllowed } from '../agents/industrial/grant-guard'
import { lineMode } from '../permissions'
import { AppError } from '../../../utils/errors'
import type { ChannelSessionExecutionScope } from '../agents/host-tool-bridge/types'
import { daqTargetsOf } from '../agents/industrial/daq-tools'
import { recipeDefinitionHash } from '../agents/industrial/recipe-snapshot'
import { getDaqNodeRepo } from '../daq/daq-node.repo'
import { getDcwRecipeRepo } from '../dcw/dcw-recipe.repo'
import { getSamplingLineRun } from '../dcw/line-run'
import { checkSettlingGate, settlingEnabled, settlingObservationStart, validateSettlingDecision } from '../dcw/settling-gate'
import type { A2AArtifact } from '../types/a2a'
import { assessHandover, formatHandover, markHandover, type IndustrialHandover } from './industrial-handover'

type Scope = ChannelSessionExecutionScope | null
export function resolveObservation(agentId: string, sessionId: string | null, spec: IndustrialHandover, scope: Scope, ownerId: string | undefined | null) {
  const deny = () => new AppError(409, 'HANDOVER_SCOPE_CHANGED', '交班需要本会话授权的活动产线、产品、配方和数采测点，请复核绑定。')
  if (!scope || !sessionId || scope.sessionId !== sessionId || !scope.lineId || !scope.productId
    || 'error' in daqTargetsOf(agentId, spec.nodeId, scope.lineId)) throw deny()
  const owner = ownerId && userRepository.findById(ownerId)
  if (!owner || (owner.role !== 'admin' && !grantAllowed(lineMode({ id: owner.id, role: owner.role }, scope.lineId), 'readonly'))) {
    throw new AppError(403, 'HANDOVER_ACCESS_DENIED', '当前频道属主没有该产线的有效读取权限。')
  }
  const run = getSamplingLineRun(scope.lineId)
  if (!run || run.productId !== scope.productId) throw deny()
  const frozen = scope.recipes.find(r => r.id === run.recipeId)
  const recipe = getDcwRecipeRepo().byId(run.recipeId)
  if (!recipe || !frozen || recipe.productId !== scope.productId || recipe.lineId !== scope.lineId
    || (recipe.version ?? 1) !== frozen.version || recipeDefinitionHash(recipe) !== frozen.contentHash) throw deny()
  const node = getDaqNodeRepo().byId(spec.nodeId)
  if (!node || node.lineId !== scope.lineId) throw deny()
  return { run, node }
}

export async function prepareHandover(taskId: string, spec: IndustrialHandover,
  resolve: () => ReturnType<typeof resolveObservation>, artifacts: A2AArtifact[] = []) {
  const { run } = resolve()
  const decision = await checkSettlingGate(run.lineId, run.recipeId)
  // Re-resolve access and read the controller AFTER the slow historical query, immediately before commit.
  const current = resolve()
  if (current.run.runId !== run.runId) throw new AppError(409, 'HANDOVER_RUN_CHANGED', '交班期间已切批，请重新采样。')
  const node = current.node
  const enabled = settlingEnabled(run.lineId)
  const ok = enabled && validateSettlingDecision(run.lineId, run.recipeId, decision)
  const reason = !enabled ? '未启用稳态策略' : !ok && decision.ok ? '采集或策略已改变' : decision.reason
  const since = settlingObservationStart(run.lineId, run.startedAt)
  const evidence = assessHandover(spec, {
    value: node.value, at: Date.parse(node.lastAt ?? ''), unit: node.unit,
    good: node.enabled && node.quality === 'good' && (node.state === 'ok' || node.state === 'warn'),
  }, Date.now(), since, { ok, reason })
  // Keep original claims for audit; never use them as the platform's current state.
  const receipt = markHandover(taskId, {
    artifactId: randomUUID(),
    name: 'deliverable',
    parts: [{ text: formatHandover(evidence, spec) }],
    metadata: { 'x-aw-handover': { ...evidence, runId: run.runId, lineId: run.lineId, recipeId: run.recipeId } },
  })
  if (!artifacts.some(a => a.name === 'deliverable' && a.parts.some(p => 'text' in p && p.text.trim()))) {
    throw new AppError(409, 'HANDOVER_REPORT_REQUIRED', '请通过 complete_task 提交交班分析与台账依据。')
  }
  return [receipt, ...artifacts.map(a => a.name === 'deliverable'
    ? { ...a, name: 'industrial-analysis', parts: [{ text: '模型分析（未核验，当前工况和计数以平台交班记录为准）\n' }, ...a.parts] }
    : a)]
}
