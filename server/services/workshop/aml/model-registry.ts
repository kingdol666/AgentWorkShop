/* eslint-disable @stylistic/member-delimiter-style */
/**
 * AML 模型注册表:实验/模型登记 + 阶段流转(candidate → shadow → production → retired)。
 *
 * 治理:
 *  - 门禁全过的作业自动成为 candidate 实验并登记 candidate 模型(工件拷贝至 models/<id>/,不可变);
 *  - shadow/production 晋升必须经 HITL(调用方负责发审批;此处只做 SQL 层条件流转兜底并发);
 *  - 每 (product, recipe, purpose) 至多一个 production:晋升事务里同组旧 production 顺次 retired;
 *  - 候选/退役工件 GC 由 retention 扫描处理(注册表行永留,artifacts_pruned 标记缺文件)。
 */
import { cpSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { createHash } from 'node:crypto'
import { AppError } from '../../../utils/errors'
import { recordOps } from '../ops/ops'
import { broadcastSceneEvent } from '../scene-events'
import { getDcwLineRepo } from '../dcw/dcw-line.repo'
import { getDcwProductRepo } from '../dcw/dcw-product.repo'
import { getDcwRecipeRepo } from '../dcw/dcw-recipe.repo'
import { getAmlRuntime, resolveAmlDatasetDir } from './runtime'
import type { AmlModelRow, AmlModelStage } from './aml.repo'
import type { GateReport } from './gates'
import { assertArtifactKind, type ArtifactKind } from '../process-model/contracts'

export type { AmlModelRow, AmlModelStage }

/** purpose 的人读目标词(优化目标未显式给 ObjectiveProfile 时的回退表达) */
const PURPOSE_GOAL_LABEL: Record<string, string> = {
  mpc_surrogate: 'MPC调参代理',
  quality_predict: '质量预测',
}

/**
 * 模型人读身份:label 必须让 Agent 与用户一眼看出 场景/产线·配方·优化目标。
 * 提交作业时的 model_name 作前缀(自拟短名),谱系尾由平台强制派生,不因命名而丢失区分度。
 */
function deriveModelIdentity(job: { budget: Record<string, unknown>, purpose: string }, dataset: { lineId: string, productId: string, recipeId: string }, modelId: string): { label: string, description: string, lineId: string, objectiveId: string } {
  const budget = job.budget as {
    modelName?: string
    modelDescription?: string
    sceneId?: string | null
    sceneVersion?: string | null
    objectiveId?: string | null
    jobKind?: string
  }
  const lineName = getDcwLineRepo().byId(dataset.lineId)?.name ?? dataset.lineId
  const productName = getDcwProductRepo().byId(dataset.productId)?.name ?? dataset.productId
  const recipeName = getDcwRecipeRepo().byId(dataset.recipeId)?.name ?? dataset.recipeId
  const goalLabel = budget.objectiveId
    ? `目标:${budget.objectiveId}`
    : (PURPOSE_GOAL_LABEL[job.purpose] ?? job.purpose)
  const sceneTag = budget.sceneId ? `${budget.sceneId}${budget.sceneVersion ? `@${budget.sceneVersion}` : ''}·` : ''
  const lineageTail = `${productName}/${recipeName}·${goalLabel}`
  const name = (budget.modelName ?? '').trim().slice(0, 80)
  const label = name ? `${name}(${lineageTail}) #${modelId.slice(-6)}` : `${sceneTag}${lineageTail} #${modelId.slice(-6)}`
  const description = (budget.modelDescription ?? '').trim().slice(0, 500) || [
    `产线 ${lineName}(${dataset.lineId})`,
    `产品 ${productName} · 配方 ${recipeName}`,
    `优化目标 ${budget.objectiveId ?? goalLabel}(purpose=${job.purpose})`,
    budget.sceneId ? `场景 ${sceneTag.replace(/·$/, '')}` : null,
    budget.jobKind && budget.jobKind !== 'supervised' ? `训练阶段 ${budget.jobKind}` : null,
  ].filter(Boolean).join(' | ')
  return { label, description, lineId: dataset.lineId, objectiveId: budget.objectiveId ?? '' }
}

/** 作业终态时登记:门禁过 → candidate 模型;未过 → 仅实验行(gates_failed) */
export function registerModelFromJob(jobId: string, gates: GateReport, metricsJson: string): { experimentId: string, modelId?: string } {
  const rt = getAmlRuntime()
  const job = rt.repo.job.get(jobId)
  if (!job) throw new AppError(404, 'AML_JOB_MISSING', `作业 ${jobId} 不存在`)
  const dataset = rt.repo.dataset.get(job.datasetId)
  if (!dataset) throw new AppError(404, 'AML_DATASET_MISSING', `数据集 ${job.datasetId} 不存在`)

  const now = new Date().toISOString()
  const budget = job.budget as {
    seed?: number
    params?: Record<string, unknown>
    changeNote?: string
    parentExperimentId?: string | null
    sceneId?: string
    sceneVersion?: string
    providerId?: string
    providerVersion?: string
    providerHash?: string
    providerGeneration?: number
    processModelSpec?: { variables?: unknown }
  }
  let lineageMetrics = metricsJson
  try {
    const parsed = JSON.parse(metricsJson || '{}') as Record<string, unknown>
    if (budget.providerId || budget.providerVersion || budget.providerHash) {
      parsed.twinProvider = {
        providerId: budget.providerId ?? null,
        providerVersion: budget.providerVersion ?? null,
        providerHash: budget.providerHash ?? null,
        providerGeneration: budget.providerGeneration ?? null,
        sceneId: budget.sceneId ?? null,
        sceneVersion: budget.sceneVersion ?? null,
      }
      lineageMetrics = JSON.stringify(parsed)
    }
  }
  catch { /* retain platform metrics if lineage merge cannot parse */ }
  const expId = `exp-${jobId.slice(4)}`
  const existing = rt.repo.experiment.get(expId)
  if (!existing) {
    rt.repo.experiment.insert({
      id: expId,
      jobId,
      datasetId: job.datasetId,
      parentExperimentId: budget.parentExperimentId ?? null,
      changeNote: budget.changeNote ?? '',
      configJson: JSON.stringify({ purpose: job.purpose, params: budget.params ?? {}, agentId: job.agentId, providerId: budget.providerId ?? null, providerVersion: budget.providerVersion ?? null, providerHash: budget.providerHash ?? null, providerGeneration: budget.providerGeneration ?? null }),
      seed: budget.seed ?? null,
      createdAt: now,
    })
  }
  rt.repo.experiment.setResult(
    expId,
    lineageMetrics,
    JSON.stringify(gates),
    gates.passed ? 'gates_passed' : 'gates_failed',
  )
  if (!gates.passed) return { experimentId: expId }

  // ===== 工件校验与登记(C11 两阶段;A12 类型分派)=====
  const artifactsDir = join(rt.jobsDir, jobId, 'artifacts')
  const descriptor = readArtifactDescriptor(artifactsDir, metricsJson)
  assertArtifactFiles(artifactsDir, descriptor)

  const modelId = `mdl-${jobId.slice(4)}`
  // 幂等:重试命中已登记模型 → 返回同一 id,不产生第二份
  const existingModel = rt.repo.model.get(modelId)
  if (existingModel) return { experimentId: expId, modelId }

  const modelDir = join(rt.modelsDir, modelId)
  // 阶段一(文件):先写 staging,校验通过后同盘 rename 到 models/<modelId>/
  const staging = join(rt.modelsDir, `.staging-${modelId}`)
  rmSync(staging, { recursive: true, force: true })
  mkdirSync(staging, { recursive: true })
  try {
    cpSync(artifactsDir, staging, { recursive: true })
    const required = descriptor.requiredFiles
    for (const file of required) {
      const p = join(staging, file)
      if (!existsSync(p) || statSync(p).size === 0) throw new AppError(500, 'AML_ARTIFACT_INCOMPLETE', `登记前工件校验失败:${file} 缺失或为空`)
    }
    writeFileSync(join(staging, 'REGISTERED'), now)
    writeFileSync(join(staging, 'artifact_manifest.json'), JSON.stringify({
      kind: descriptor.kind, schemaVersion: descriptor.schemaVersion, entryFile: descriptor.entryFile,
      requiredFiles: required, artifactHash: descriptor.artifactHash,
    }, null, 2))
    rmSync(modelDir, { recursive: true, force: true })
    renameSync(staging, modelDir)
  }
  catch (err) {
    // 失败清理 staging;已 rename 的目录保留为孤儿,由 entity 对账回收(不静默删)
    rmSync(staging, { recursive: true, force: true })
    throw err
  }

  const ioSpec = buildIoSpecForKind(resolveAmlDatasetDir(rt, dataset.id, dataset.path), job.purpose, descriptor.kind, metricsJson, modelDir, budget.processModelSpec?.variables)
  try {
    writeFileSync(join(modelDir, 'io_spec.json'), JSON.stringify(ioSpec, null, 2))
  }
  catch { /* 契约文件落盘失败不阻断注册(元数据行仍持有同一份) */ }
  const identity = deriveModelIdentity(job, dataset, modelId)
  // 阶段二(DB):单条 INSERT;调用方在同一收口里把 done + model_id 写回作业行
  rt.repo.model.insert({
    id: modelId,
    experimentId: expId,
    datasetId: job.datasetId,
    productId: dataset.productId,
    recipeId: dataset.recipeId,
    purpose: job.purpose,
    ioSpecJson: JSON.stringify(ioSpec),
    metricsJson: lineageMetrics,
    path: modelDir,
    createdBy: job.agentId || 'aml',
    note: gatesSummary(gates),
    label: identity.label,
    description: identity.description,
    lineId: identity.lineId,
    objectiveId: identity.objectiveId,
    artifactKind: descriptor.kind,
    schemaVersion: descriptor.schemaVersion,
    modelInterface: ioSpec.modelInterface,
    artifactHash: descriptor.artifactHash,
    createdAt: now,
  })
  recordOps({
    actor: job.agentId || 'aml', actorName: job.agentId || 'AML', actorKind: job.agentId ? 'agent' : 'system',
    action: 'aml.model.register', kind: 'system', summary: `候选模型 ${modelId} 登记(门禁通过,工件 ${descriptor.kind})「${identity.label}」`,
    targetKind: 'aml_model', targetId: modelId,
    lineId: dataset.lineId, productId: dataset.productId, recipeId: dataset.recipeId,
  })
  return { experimentId: expId, modelId }
}

interface ArtifactDescriptor {
  kind: ArtifactKind
  schemaVersion: number
  entryFile: string
  requiredFiles: string[]
  artifactHash: string
}

function sha256File(path: string): string {
  return createHash('sha256').update(readFileSync(path)).digest('hex')
}

/** 工件完整性摘要:覆盖**全部** requiredFiles(含 metrics/sidecar),按清单顺序拼接。 */
function sha256Files(dir: string, files: string[]): string {
  const hash = createHash('sha256')
  for (const file of [...files].sort()) {
    hash.update(file)
    hash.update(readFileSync(join(dir, file)))
  }
  return hash.digest('hex')
}

/** 工件类型判别:未知类型一律拒绝(不静默回落到 ONNX)。 */
export function readArtifactDescriptor(artifactsDir: string, metricsJson: string): ArtifactDescriptor {
  const manifestPath = join(artifactsDir, 'artifact_manifest.json')
  if (existsSync(manifestPath)) {
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as { kind?: string, schemaVersion?: number, entryFile?: string, requiredFiles?: string[], artifactHash?: string }
    const kind = assertArtifactKind(manifest.kind)
    const entryFile = manifest.entryFile ?? 'model.json'
    const requiredFiles = manifest.requiredFiles ?? [entryFile, 'metrics.json']
    const hashable = requiredFiles.filter(f => existsSync(join(artifactsDir, f)))
    return {
      kind,
      schemaVersion: manifest.schemaVersion ?? 1,
      entryFile,
      requiredFiles,
      // 多文件摘要优先:只哈希入口文件无法发现 metrics/sidecar 被替换
      artifactHash: hashable.length ? sha256Files(artifactsDir, hashable) : (manifest.artifactHash ?? ''),
    }
  }
  // 旧链兼容:hybrid_manifest.json → hybrid_manifest@1;否则 ONNX 一步预测
  const metrics = safeParseMetrics(metricsJson)
  if (typeof metrics.artifactKind === 'string' && metrics.artifactKind) {
    const kind = assertArtifactKind(metrics.artifactKind)
    const entryFile = 'model.json'
    return {
      kind, schemaVersion: 1, entryFile, requiredFiles: [entryFile, 'metrics.json'],
      artifactHash: existsSync(join(artifactsDir, entryFile)) ? sha256File(join(artifactsDir, entryFile)) : '',
    }
  }
  if (existsSync(join(artifactsDir, 'hybrid_manifest.json'))) {
    return {
      kind: 'hybrid_manifest@1', schemaVersion: 1, entryFile: 'model.onnx', requiredFiles: ['model.onnx'],
      artifactHash: typeof metrics.artifactHash === 'string' ? metrics.artifactHash : (existsSync(join(artifactsDir, 'model.onnx')) ? sha256File(join(artifactsDir, 'model.onnx')) : ''),
    }
  }
  const stub = existsSync(join(artifactsDir, 'STUB'))
  if (stub) return { kind: 'onnx_one_step@1', schemaVersion: 1, entryFile: 'STUB', requiredFiles: ['STUB'], artifactHash: '' }
  return {
    kind: 'onnx_one_step@1', schemaVersion: 1, entryFile: 'model.onnx', requiredFiles: ['model.onnx'],
    artifactHash: existsSync(join(artifactsDir, 'model.onnx')) ? sha256File(join(artifactsDir, 'model.onnx')) : '',
  }
}

function assertArtifactFiles(artifactsDir: string, descriptor: ArtifactDescriptor): void {
  for (const file of descriptor.requiredFiles) {
    const p = join(artifactsDir, file)
    if (!existsSync(p)) throw new AppError(500, 'AML_ARTIFACT_MISSING', `工件校验失败:${descriptor.kind} 必需文件 ${file} 不存在`)
  }
}

function safeParseMetrics(metricsJson: string): Record<string, unknown> {
  try {
    return JSON.parse(metricsJson || '{}') as Record<string, unknown>
  }
  catch {
    return {}
  }
}

function gatesSummary(gates: GateReport): string {
  return gates.checks.map(c => `${c.id}:${c.pass ? '✓' : '✗'}${c.value != null ? `(${typeof c.value === 'number' ? c.value.toFixed(3) : c.value})` : ''}`).join(' ')
}

/** io_spec:从数据集 manifest 提取(预测服务的装配契约) */
function buildIoSpec(datasetPath: string, purpose: string): Record<string, unknown> {
  const manifest = JSON.parse(readFileSync(join(datasetPath, 'manifest.json'), 'utf8')) as {
    allNodes: string[]
    controlNodes: string[]
    targetNodes: string[]
    shapes: { x: [number, number, number], u: [number, number, number], y: [number, number, number] }
    norm: Record<string, { mean: number[], std: number[] }>
    beatMs: number
  }
  return {
    version: 1,
    purpose,
    modelInterface: 'one_step', // history[H,nAll](归一化) → y_next[nTgt](归一化)
    historySteps: manifest.shapes.x[1],
    horizonSteps: manifest.shapes.u[1],
    allNodes: manifest.allNodes,
    controlNodes: manifest.controlNodes,
    targetNodes: manifest.targetNodes,
    norm: manifest.norm,
    beatMs: manifest.beatMs,
    assumptions: 'rollout: control 取未来 U,feature 持最后观测(persistence),target 回填预测',
  }
}

export interface IoVariable {
  id: string
  nodeId: string
  role: string
  unit: string
  modelUnit?: string
  scale: number
  offset: number
  delayMs?: number
}

function normalizeIoVariables(value: unknown): IoVariable[] {
  if (!Array.isArray(value)) return []
  const out: IoVariable[] = []
  for (const item of value) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue
    const row = item as Record<string, unknown>
    const id = typeof row.id === 'string' ? row.id : ''
    const nodeId = typeof row.nodeId === 'string' ? row.nodeId : ''
    if (!id || !nodeId) continue
    const role = row.role === 'mv' ? 'control' : row.role === 'cv' ? 'target' : typeof row.role === 'string' ? row.role : ''
    const scale = Number(row.scale)
    const offset = Number(row.offset)
    out.push({
      id,
      nodeId,
      role,
      unit: typeof row.unit === 'string' ? row.unit : '',
      ...(typeof row.modelUnit === 'string' ? { modelUnit: row.modelUnit } : {}),
      scale: Number.isFinite(scale) && scale !== 0 ? scale : 1,
      offset: Number.isFinite(offset) ? offset : 0,
      ...(row.delayMs !== undefined && Number.isFinite(Number(row.delayMs)) ? { delayMs: Number(row.delayMs) } : {}),
    })
  }
  return out
}

/** Prefer dataset manifest variables; fall back to ProcessModelSpec variables for v1 datasets. */
export function resolveIoVariables(manifestVariables: unknown, specVariables: unknown): IoVariable[] {
  const fromManifest = normalizeIoVariables(manifestVariables)
  if (fromManifest.length > 0) return fromManifest
  return normalizeIoVariables(specVariables)
}

/** 按工件类型生成 io_spec(G2.8 全链分派;旧 one_step 语义不动)。 */
function buildIoSpecForKind(datasetPath: string, purpose: string, kind: ArtifactKind, metricsJson: string, modelDir: string, specVariables?: unknown): Record<string, unknown> & { modelInterface: string } {
  if (kind === 'onnx_one_step@1' || kind === 'hybrid_manifest@1') {
    return buildIoSpec(datasetPath, purpose) as Record<string, unknown> & { modelInterface: string }
  }
  const manifest = JSON.parse(readFileSync(join(datasetPath, 'manifest.json'), 'utf8')) as {
    allNodes: string[]; controlNodes: string[]; targetNodes: string[]
    shapes: { x: [number, number, number], u: [number, number, number], y: [number, number, number] }
    norm: Record<string, { mean: number[], std: number[] }>; beatMs: number
    variables?: Array<{ id: string, nodeId: string, role: string, unit: string, modelUnit?: string, scale: number, offset: number, delayMs?: number }>
  }
  const variables = resolveIoVariables(manifest.variables, specVariables)
  const metrics = safeParseMetrics(metricsJson)
  if (kind === 'linear_state_space@1') {
    const artifact = JSON.parse(readFileSync(join(modelDir, 'model.json'), 'utf8')) as { mvOrder: string[], cvOrder: string[], arOrder: number, inputOrder: number, delaysSteps: Record<string, number>, K: number }
    return {
      version: 2,
      purpose,
      modelInterface: 'linear_state_space',
      artifactKind: kind,
      historySteps: manifest.shapes.x[1],
      horizonSteps: manifest.shapes.u[1],
      allNodes: manifest.allNodes,
      controlNodes: manifest.controlNodes,
      targetNodes: manifest.targetNodes,
      mvOrder: artifact.mvOrder,
      cvOrder: artifact.cvOrder,
      arOrder: artifact.arOrder,
      inputOrder: artifact.inputOrder,
      delaysSteps: artifact.delaysSteps,
      K: artifact.K,
      variables,
      norm: manifest.norm,
      beatMs: manifest.beatMs,
      assumptions: '状态空间 rollout:sy=y 历史寄存器,su=输入延迟线;y(k)=Cx(k);Δu 基准 uPrev',
      metricsSummary: metrics.artifactKind ? { artifactKind: metrics.artifactKind } : undefined,
    }
  }
  const artifact = JSON.parse(readFileSync(join(modelDir, 'model.json'), 'utf8')) as { mvOrder: string[], cvOrder: string[], featureOrder: string[], order: number }
  return {
    version: 2,
    purpose,
    modelInterface: 'static_response',
    artifactKind: kind,
    historySteps: manifest.shapes.x[1],
    horizonSteps: manifest.shapes.u[1],
    allNodes: manifest.allNodes,
    controlNodes: manifest.controlNodes,
    targetNodes: manifest.targetNodes,
    mvOrder: artifact.mvOrder,
    cvOrder: artifact.cvOrder,
    featureOrder: artifact.featureOrder,
    order: artifact.order,
    variables,
    norm: manifest.norm,
    beatMs: manifest.beatMs,
    assumptions: '稳态响应面:cv = f(MV);优化器按有界参数搜索',
  }
}

export function parseIoSpec(model: AmlModelRow): ReturnType<typeof buildIoSpec> {
  return JSON.parse(model.ioSpecJson) as ReturnType<typeof buildIoSpec>
}

/**
 * 阶段流转(HITL 批准后调用):
 *  - candidate→shadow / shadow→production;production 晋升时同组旧 production 自动 retired。
 *  - 返回流转结果;SQL 条件更新兜底并发(他人已流转则失败)。
 */
export function transitionModel(modelId: string, toStage: Exclude<AmlModelStage, 'candidate'>, by: string, byKind: 'user' | 'agent' = 'user'): { ok: boolean, from?: AmlModelStage, retiredId?: string, warnings?: string[] } {
  const rt = getAmlRuntime()
  const model = rt.repo.model.get(modelId)
  if (!model) throw new AppError(404, 'AML_MODEL_MISSING', `模型 ${modelId} 不存在`)
  const now = new Date().toISOString()
  const modelMetrics = (() => {
    try {
      return JSON.parse(model.metricsJson || '{}') as Record<string, unknown>
    }
    catch {
      return {}
    }
  })()
  const twinProvider = modelMetrics.twinProvider as Record<string, unknown> | undefined
  const isHybridTwin = Boolean(twinProvider || modelMetrics.hybrid || modelMetrics.modelType === 'hybrid_physics_plus_residual' || modelMetrics.modelKind === 'hybrid_twin')
  if (isHybridTwin && toStage === 'production' && model.stage === 'candidate') {
    throw new AppError(409, 'AML_TWIN_SHADOW_REQUIRED', 'Hybrid Twin 模型禁止 candidate → production；必须先进入 shadow 并通过影子证据、UQ/OOD、SafetyCase 门禁')
  }
  if (isHybridTwin && toStage === 'production') {
    const eligibility = modelMetrics.twinEligibility as Record<string, unknown> | undefined
    if (eligibility?.recommendationEligible !== true || eligibility?.uqPassed !== true || eligibility?.oodPassed !== true || eligibility?.physicsPassed !== true) {
      throw new AppError(409, 'AML_TWIN_GATE_REQUIRED', 'Hybrid Twin production 晋升必须读取平台权威 Twin Gate 全部通过结果')
    }
    const shadow = modelMetrics.shadowEvidence as Record<string, unknown> | undefined
    if (shadow?.passed !== true) throw new AppError(409, 'AML_TWIN_SHADOW_EVIDENCE_REQUIRED', 'Hybrid Twin production 晋升缺少通过的 shadowEvidence')
  }
  const allowed: Record<string, AmlModelStage[]> = {
    shadow: ['candidate'],
    production: isHybridTwin ? ['shadow'] : ['candidate', 'shadow'],
    retired: ['candidate', 'shadow', 'production'],
  }
  const from = allowed[toStage]
  if (!from?.includes(model.stage)) {
    throw new AppError(409, 'AML_STAGE_ILLEGAL', `不允许 ${model.stage} → ${toStage}`)
  }
  if (!rt.repo.model.transition(modelId, model.stage, toStage, by, now)) {
    throw new AppError(409, 'AML_STAGE_RACE', `模型已被并发流转(${model.stage} → ${toStage} 失败),请刷新后重试`)
  }
  let retiredId: string | undefined
  if (toStage === 'production') {
    // 同组旧 production 退役(新生产已生效,顺次让位;查询已排除本模型)
    for (const old of rt.repo.model.list({ stage: 'production', productId: model.productId, recipeId: model.recipeId, limit: 50 })) {
      if (old.id !== modelId && old.purpose === model.purpose) {
        rt.repo.model.transition(old.id, 'production', 'retired', by, now)
        retiredId = old.id
      }
    }
  }
  const dataset = rt.repo.dataset.get(model.datasetId)
  // 生产晋升新鲜度提示(2026-10-29,非阻断):训练数据若早于当前配方版本的最后一次变更,
  // 说明模型是在旧配方语义下训练的 —— 提示用新版本批次重训,不拦晋升(由 lead 判断)。
  const warnings: string[] = []
  if (toStage === 'production' && dataset) {
    try {
      const versions = getDcwRecipeRepo().versions(model.recipeId)
      const lastAt = versions.length > 0 ? versions[versions.length - 1]?.at : undefined
      if (lastAt && Date.parse(lastAt) > Date.parse(dataset.createdAt)) {
        const curVer = versions[versions.length - 1]?.version
        warnings.push(`训练数据(${dataset.createdAt.slice(0, 10)})早于配方当前版本 v${curVer ?? '?'} 的变更时间(${lastAt.slice(0, 10)});建议用新版本批次重训后再评估`)
      }
    }
    catch { /* 配方已删等;提示属增强,失败不阻断晋升 */ }
  }
  recordOps({
    actor: by, actorName: by, actorKind: byKind, action: 'aml.model.promote', kind: 'write',
    summary: `模型 ${modelId}: ${model.stage} → ${toStage}${retiredId ? `(旧生产 ${retiredId} 退役)` : ''}`,
    targetKind: 'aml_model', targetId: modelId,
    lineId: dataset?.lineId, productId: model.productId, recipeId: model.recipeId,
  })
  // WS:阶段流转实时帧(带 lineId 享逐 peer 过滤)
  broadcastSceneEvent('aml.model', {
    op: 'promoted', modelId, stage: toStage, from: model.stage,
    productId: model.productId, recipeId: model.recipeId, lineId: dataset?.lineId,
  })
  return { ok: true, from: model.stage, retiredId, warnings }
}
