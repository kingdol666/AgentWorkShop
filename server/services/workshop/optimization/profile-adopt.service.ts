/**
 * Profile 模型采纳服务 —— Agent 迭代闭环的"采纳"环节(OW-adopt)。
 *
 * 闭环语义:Agent 训练出新模型(aml_job_submit→done)后,可以用
 * `optimizer_profile_propose` 工具发起「采纳提议」:复制当前已发布 Profile
 * 的全部求解配置、换上新模型工件、生成新草稿版本,并挂一张 HITL 卡。
 * 人类批准 → **发布新版本 + 自动重绑**所有绑定在旧版本的 Agent(绑定 revision+1,
 * 在飞求解按 BINDING_STALE 收敛,下一次 solve 即用新模型);拒绝 → 零写,意见回流。
 *
 * 治理不变量:
 *  - 提议 = 草稿 + 卡,本身不改运行行为(旧版本继续求解);
 *  - 发布只发生在人类批准之后(单一咽喉,dispatcher/decide 双入口同路由);
 *  - 模型工件/求解器/模板兼容性在提议时校验(D21 矩阵,不兼容 422);
 *  - 全链审计(actor 三态,publish/adopt/rebind 各一条)。
 */
import { AppError } from '../../../utils/errors'
import { getAmlRuntime } from '../aml/runtime'
import { recordOps } from '../ops/ops'
import { getProfileRepo, parseProfileRow } from './profile.repo'
import { getBindingRepo } from './binding.repo'
import { assertProfileSolverCompatible, type OptimizationProfile } from './contracts'
import type { ProblemTemplateRef, SolverRef, ProcessModelSpec } from '../process-model/contracts'
import { getProcessModelSpecRepo } from '../process-model/spec.repo'
import { parseProcessModelSpec } from '../process-model/spec'
import { securityRecipeDispatchTimeoutMs } from '../settings'
import { getToolApprovals, type PersistToolApprovalDecision } from '../agents/tool-approvals'
import { withTransaction } from '../db/transaction'

export const PROFILE_ADOPT_PREFIX = 'optimizer-profile:'

export function isProfileAdoptCard(nodeId: string): boolean {
  return nodeId.startsWith(PROFILE_ADOPT_PREFIX)
}

/** 解析 Profile 引用的 ProcessModelSpec(id[@version];与 manager.loadSpec 同语义)。 */
function loadAdoptSpec(ref: string): ProcessModelSpec {
  const [id, versionText] = ref.split('@')
  if (!id) throw new AppError(422, 'PROFILE_SPEC_MISSING', 'Profile 未引用 ProcessModelSpec(processSpecRef 为空),无法校验模型血缘')
  const row = getProcessModelSpecRepo().get(id, versionText ? Number(versionText) : undefined)
  if (!row) throw new AppError(404, 'SPEC_NOT_FOUND', `ProcessModelSpec ${ref} 不存在`)
  return parseProcessModelSpec(JSON.parse(row.specJson))
}

export interface ProposeAdoptionInput {
  /** 发起 Agent 的 channel 实例 id(HITL 卡挂在其频道) */
  agentInstanceId: string
  /** 人类发起时为用户 id;Agent 发起传 agentId(actorKind='agent') */
  initiatorId: string
  initiatorKind?: 'user' | 'agent'
  profileId: string
  modelId: string
  /** 可选切换问题模板/求解器(不兼容 → 422,D21 矩阵) */
  templateRef?: ProblemTemplateRef
  solverRef?: SolverRef
  /** 提议理由(必填;审批卡展示) */
  reason: string
  /** 可选:新版本的人读名称/描述(缺省沿用基线描述) */
  profileName?: string
  profileDescription?: string
  /** 依赖注入(单测 stub 用) */
  deps?: {
    requestApproval?: (agentId: string, nodeId: string, kind: 'dcw', detail: string, opts?: { title?: string, timeoutMs?: number, payload?: unknown }) => Promise<{ approved: boolean, comment: string, choice: number | null }>
  }
}

export interface ProposeAdoptionResult {
  cardId: string
  profileId: string
  version: number
  priorVersion: number
  modelId: string
  decision: { approved: boolean, comment: string, choice: number | null }
  published: boolean
  rebindCount: number
}

/** 提议采纳:建草稿新版本 + 挂 HITL 卡 + 等待裁决(approved 时已完成发布与重绑)。 */
export async function proposeProfileAdoption(input: ProposeAdoptionInput): Promise<ProposeAdoptionResult> {
  const repo = getProfileRepo()
  const published = repo.latestPublished(input.profileId)
  if (!published) {
    throw new AppError(404, 'PROFILE_NOT_PUBLISHED', `Profile ${input.profileId} 没有已发布版本;采纳以已发布版本为基线`)
  }
  const model = getAmlRuntime().repo.model.get(input.modelId)
  if (!model) throw new AppError(404, 'MODEL_NOT_FOUND', `模型 ${input.modelId} 不存在(先经 AML 训练登记)`)
  const prior = parseProfileRow(published)

  // 血缘一致性(2026-10-29):采纳的模型必须与 Profile 场景规格同产线/同产品/同配方 ——
  // 防止把别的产品/配方训练的模型工件挂进本场景求解(数据串味的最后一道结构闸)。
  // 训练数据按隔离三元组构建(dataset-builder 硬校验),这里按同一三元组对齐。
  const adoptSpec = loadAdoptSpec(prior.processSpecRef)
  const adoptDataset = getAmlRuntime().repo.dataset.get(model.datasetId)
  if (!adoptDataset) {
    throw new AppError(422, 'MODEL_LINEAGE_MISSING', `模型 ${input.modelId} 缺少数据集谱系(dataset ${model.datasetId} 不存在),无法核验训练数据归属;拒绝采纳`)
  }
  if (adoptDataset.lineId !== adoptSpec.lineId) {
    throw new AppError(422, 'MODEL_LINE_MISMATCH', `模型 ${input.modelId} 训练数据归属产线 ${adoptDataset.lineId},与 Profile 场景产线 ${adoptSpec.lineId} 不一致;跨产线模型禁止采纳`)
  }
  if (model.productId !== adoptSpec.productId || model.recipeId !== adoptSpec.recipeId) {
    throw new AppError(422, 'MODEL_PRODUCT_MISMATCH', `模型 ${input.modelId} 训练于 (产品 ${model.productId}, 配方 ${model.recipeId}),与 Profile 场景 (产品 ${adoptSpec.productId}, 配方 ${adoptSpec.recipeId}) 不一致;跨产品/配方模型禁止采纳(防串味)`)
  }

  const version = published.version + 1
  const nextProfile: OptimizationProfile = {
    ...prior,
    version,
    status: 'draft',
    modelRef: {
      modelId: input.modelId,
      artifactKind: (model.artifactKind || 'onnx_one_step@1') as OptimizationProfile['modelRef']['artifactKind'],
      modelInterface: (model.modelInterface || 'one_step') as OptimizationProfile['modelRef']['modelInterface'],
      artifactHash: model.artifactHash || '',
      stage: 'candidate',
    },
    ...(input.templateRef ? { problemTemplateRef: input.templateRef } : {}),
    ...(input.solverRef ? { solverRef: input.solverRef } : {}),
    ...(input.profileName != null ? { name: input.profileName } : {}),
    ...(input.profileDescription != null ? { description: input.profileDescription } : {}),
  }
  // D21 分派矩阵:工件×模板×求解器不兼容在此显式拒绝(不产生草稿)
  assertProfileSolverCompatible(nextProfile)
  repo.insert(nextProfile, input.initiatorId)

  const cardId = `${PROFILE_ADOPT_PREFIX}${input.profileId}@${version}`
  const detail = [
    `模型采纳提议:${input.profileId} v${published.version} → v${version}`,
    `新模型:${input.modelId}(${nextProfile.modelRef.artifactKind},hash ${String(nextProfile.modelRef.artifactHash).slice(0, 12)}…)`,
    nextProfile.problemTemplateRef !== prior.problemTemplateRef || nextProfile.solverRef !== prior.solverRef
      ? `求解配置变更:模板 ${prior.problemTemplateRef}→${nextProfile.problemTemplateRef},求解器 ${prior.solverRef}→${nextProfile.solverRef}`
      : `求解配置不变(模板 ${nextProfile.problemTemplateRef} / ${nextProfile.solverRef})`,
    `理由:${input.reason}`,
    `批准 = 冻结发布 v${version} 并把绑定在 v${published.version} 的 Agent 自动重绑(在飞求解 BINDING_STALE 收敛);拒绝 = 零写。`,
  ].join('\n')

  recordOps({
    actor: input.initiatorId,
    actorName: input.initiatorId,
    actorKind: input.initiatorKind ?? 'agent',
    action: 'optimizer.profile.adopt_propose',
    kind: 'system',
    targetKind: 'optimizer_profile',
    targetId: `${input.profileId}@${version}`,
    summary: `提议采纳模型 ${input.modelId} → ${input.profileId}@${version}(卡 ${cardId})`,
    detail: { profileId: input.profileId, version, priorVersion: published.version, modelId: input.modelId, reason: input.reason },
  })

  const requestApproval = input.deps?.requestApproval
    ?? ((agentId: string, nodeId: string, kind: 'dcw', detail_: string, opts?: { title?: string, timeoutMs?: number, payload?: unknown }) =>
      getToolApprovals().request(agentId, nodeId, kind, detail_, opts))

  const decision = await requestApproval(input.agentInstanceId, cardId, 'dcw', detail, {
    title: `模型采纳:${input.profileId} → v${version}`,
    timeoutMs: securityRecipeDispatchTimeoutMs(),
    payload: { schemaVersion: 1, profileId: input.profileId, version, priorVersion: published.version, modelId: input.modelId },
  })

  if (!decision.approved) {
    return { cardId, profileId: input.profileId, version, priorVersion: published.version, modelId: input.modelId, decision: { approved: false, comment: decision.comment, choice: decision.choice ?? null }, published: false, rebindCount: 0 }
  }
  // 批准路径的发布/重绑在单一咽喉(decideProfileAdoption)已完成;此处防御式复核
  const publishedRow = repo.get(input.profileId, version)
  const rebindCount = countBindingsOn(input.profileId, version)
  return {
    cardId,
    profileId: input.profileId,
    version,
    priorVersion: published.version,
    modelId: input.modelId,
    decision: { approved: true, comment: decision.comment, choice: decision.choice ?? null },
    published: publishedRow?.status === 'published',
    rebindCount,
  }
}

function countBindingsOn(profileId: string, version: number): number {
  return getBindingRepo().listAll(500).filter(b => b.profileId === profileId && b.profileVersionNumber === version).length
}

export interface DecideAdoptionInput {
  /** 审批单 id(ap-…;listPending 的主键) */
  cardId: string
  /** 卡的 nodeId(optimizer-profile:<id>@<v>);缺省时经审批单反查 */
  nodeId?: string
  approved: boolean
  comment: string
  actingUser: { id: string, name?: string }
  via: 'hitl/respond' | 'decide-endpoint'
  persistDecision?: PersistToolApprovalDecision
  /** 依赖注入(单测 stub);缺省走真实 ToolApprovalService(卡必须在册) */
  deps?: {
    decideApproval?: (id: string, approved: boolean, comment: string, by: string, name: string) => void
  }
}

export interface DecideAdoptionResult {
  handled: boolean
  approved: boolean
  comment: string
  code?: string
  published?: { profileId: string, version: number, rebindCount: number }
}

class ProfilePublicationError extends Error {}

/** 单一咽喉:optimizer-profile:* 卡的裁决 → 发布 + 重绑 + 审计(业务拒绝在咽喉内落定)。 */
export async function decideProfileAdoption(input: DecideAdoptionInput): Promise<DecideAdoptionResult> {
  const approvals = getToolApprovals()
  const decideApproval = input.deps?.decideApproval
  const pending = approvals.findPending(input.cardId)
  const nodeId = pending?.nodeId ?? input.nodeId ?? input.cardId
  if (!isProfileAdoptCard(nodeId)) return { handled: false, approved: input.approved, comment: input.comment }
  if (!pending && !decideApproval) {
    throw new AppError(409, 'ALREADY_RESOLVED', `审批不存在或已处理: ${input.cardId}`)
  }
  const { id: by, name = '' } = input.actingUser
  const settle = (approved: boolean, comment: string): void => {
    if (decideApproval) decideApproval(input.cardId, approved, comment, by, name)
    else approvals.decide(input.cardId, approved, comment, by, name, undefined, input.persistDecision)
  }
  const parsed = nodeId.slice(PROFILE_ADOPT_PREFIX.length).split('@')
  const profileId = parsed[0] ?? ''
  const version = Number(parsed[1])
  if (!profileId || !Number.isInteger(version)) {
    throw new AppError(422, 'PROFILE_ADOPT_CARD_INVALID', `采纳卡 nodeId 形状非法:${nodeId}`)
  }
  const repo = getProfileRepo()
  const row = repo.get(profileId, version)
  if (!row) {
    settle(false, `Profile ${profileId}@${version} 已不存在;按拒收敛`)
    return { handled: true, approved: false, comment: '目标 Profile 版本不存在', code: 'PROFILE_NOT_FOUND' }
  }

  if (!input.approved) {
    // 拒绝:草稿保留(可修订后重新 propose,新卡重走),零写
    settle(false, input.comment || '采纳提议被拒绝')
    recordOps({
      actor: input.actingUser.id, actorName: input.actingUser.name ?? input.actingUser.id, actorKind: 'user',
      action: 'optimizer.profile.adopt_reject', kind: 'system',
      targetKind: 'optimizer_profile', targetId: `${profileId}@${version}`,
      summary: `拒绝模型采纳 ${profileId}@${version}(草稿保留,零写)`,
      detail: { profileId, version, comment: input.comment, via: input.via },
    })
    return { handled: true, approved: false, comment: input.comment || '采纳提议被拒绝', code: 'PROFILE_ADOPT_REJECTED' }
  }

  const priorVersion = version - 1
  let rebindCount = 0
  const authorize = () => {
    // The HITL decision, publication, and binding updates share the workshop database.
    rebindCount = withTransaction(getAmlRuntime().db, () => {
      input.persistDecision?.({ approved: true, comment: input.comment })
      try {
        repo.publish(profileId, version)
        return rebindBindings(profileId, priorVersion, version)
      }
      catch (err) {
        throw new ProfilePublicationError(err instanceof Error ? err.message : String(err), { cause: err })
      }
    })
  }
  let finish: ReturnType<typeof approvals.commitForExecution> | typeof settle
  try {
    if (decideApproval) {
      authorize()
      finish = settle
    }
    else {
      finish = approvals.commitForExecution(input.cardId, authorize)
    }
  }
  catch (err) {
    if (!(err instanceof ProfilePublicationError)) throw err
    const message = err.message
    settle(false, `发布失败,按拒收敛:${message}`)
    recordOps({
      actor: input.actingUser.id, actorName: input.actingUser.name ?? input.actingUser.id, actorKind: 'user',
      action: 'optimizer.profile.adopt_reject', kind: 'system', level: 'error',
      targetKind: 'optimizer_profile', targetId: `${profileId}@${version}`,
      summary: `采纳发布失败按拒收敛 ${profileId}@${version}:${message}`,
      detail: { profileId, version, error: message, via: input.via },
    })
    return { handled: true, approved: false, comment: `发布失败:${message}`, code: 'PROFILE_ADOPT_PUBLISH_FAILED' }
  }
  recordOps({
    actor: input.actingUser.id, actorName: input.actingUser.name ?? input.actingUser.id, actorKind: 'user',
    action: 'optimizer.profile.adopt', kind: 'system',
    targetKind: 'optimizer_profile', targetId: `${profileId}@${version}`,
    summary: `批准并发布 ${profileId}@${version}(重绑 ${rebindCount} 个绑定;来自采纳卡)`,
    detail: { profileId, version, priorVersion, rebindCount, via: input.via, comment: input.comment },
  })
  finish(true, input.comment || `已发布 v${version},重绑 ${rebindCount} 个绑定`, by, name)
  return { handled: true, approved: true, comment: input.comment, published: { profileId, version, rebindCount } }
}

function rebindBindings(profileId: string, fromVersion: number, toVersion: number): number {
  const repo = getBindingRepo()
  let count = 0
  for (const b of repo.listAll(500)) {
    if (b.profileId !== profileId || b.profileVersionNumber !== fromVersion) continue
    const moved = repo.rebindVersion(b.id, toVersion)
    if (moved > 0) count += 1
  }
  return count
}
