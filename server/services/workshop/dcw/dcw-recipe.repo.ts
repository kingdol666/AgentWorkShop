/**
 * Recipe 仓库 —— 配方 + 生产批次 + 写历史(server/data/dcw-*.json)。
 *
 * 产品隔离语义:每个 Recipe 应用生成一个 RecipeRun(批次),数采数据/写历史
 * 按批次时间窗归属产品;写历史追加式落盘(上限 3000 条,超出丢最旧)。
 */

import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import { currentParameterEnvironment, interventionEnvironment } from '../experience/parameter-environment'
import { parameterPolarity } from '../experience/parameter-effect'
import { collectInterventionFact } from '../runtime/memory/reflect-collector'
import type { InterventionFact } from '../runtime/memory/reflector'
import type { RecipeDaqWindow, RecipeInput, RecipeParam, RecipeRunView, RecipeView, WriteAckLevel } from '../../../../shared/dcw-protocol'
import { dcwKeyFromRef } from '../../../../shared/dcw-protocol'
import { ensureDataDir } from '@/shared/config/home.mjs'
import { AppError, ErrorCodes } from '../../../utils/errors'
import { getDcwProductRepo } from './dcw-product.repo'
import { getDcwNodeRepo } from './dcw-node.repo'
import { invalidateDcwBinding, writeTolerance } from './dcw-runtime'
import { getRecipeRollBackRepo } from './recipe-rollback.repo'
import { getAmlRuntime } from '../aml/runtime'
import { getDaqNodeRepo } from '../daq/daq-node.repo'
import { getActiveLineRun } from './line-run'
import { loadJsonFile, saveJsonFileAtomic } from '../json-store.mjs'

// 配置根 .AgentWorkShop/data（ensureDataDir 自动迁移旧 cwd/server/data 位置）
const RECIPES_PATH = join(ensureDataDir(), 'dcw-recipes.json')
const RUNS_PATH = join(ensureDataDir(), 'dcw-runs.json')
const WRITES_PATH = join(ensureDataDir(), 'dcw-writes.json')

const RUNS_CAP = 200
const WRITES_CAP = 3000

function loadJson<T>(file: string, fallback: T): T {
  return loadJsonFile(file, fallback) as T
}

/** 配方变更归因(版本历史/运维日志共用):by=来源,actorName=人话操作者 */
export interface RecipeUpdateMeta {
  by: 'user' | 'agent' | 'system'
  actorName: string
  actor: string
  description: string
}

function saveJson(file: string, data: unknown): void {
  saveJsonFileAtomic(file, data)
}

export interface DcwWriteHistoryEntry {
  lineId?: string | null
  simulated?: boolean
  id: string
  nodeId: string
  nodeName: string
  /** 参数语义(模板 ch) */
  param: string
  /** 工程值 / 原始值 */
  eng: number
  raw: number | null
  ok: boolean
  /** 写 ACK 鉴定等级(2026-10-08;历史行缺省=旧口径未分级) */
  ack?: WriteAckLevel
  message: string
  recipeRunId: string | null
  at: string
}

/**
 * 配方参数归一化(**节点级绑定**):nodeId 必填且必须指向真实控制节点
 * (节点才是真实下发 PLC 的执行体;模板仅分类)。templateRef 为展示冗余,
 * 缺失时按节点自动补全。配方级窗口须 min <= value <= max。
 */
const normParams = (params: RecipeParam[] | undefined, lineId = ''): RecipeParam[] =>
  (params ?? [])
    .filter(p => p && Number.isFinite(Number(p.value)))
    .map((p) => {
      // 节点解析:nodeId 优先;兼容 templateRef 引用(自动解析到该模板最早创建的节点)
      let nodeId = String(p.nodeId ?? '').trim()
      if (!nodeId) {
        const key = dcwKeyFromRef(String(p.templateRef ?? ''))
        const cand = getDcwNodeRepo().all()
          .filter(n => n.templateKey === key)
          .sort((a, b) => a.createdAt.localeCompare(b.createdAt))[0]
        nodeId = cand?.id ?? ''
      }
      if (!nodeId) throw new AppError(400, ErrorCodes.VALIDATION_ERROR, `配方参数无法解析到控制节点(nodeId/templateRef 均未命中): ${p.templateRef ?? p.nodeId}`)
      const node = getDcwNodeRepo().byId(nodeId)
      if (!node) throw new AppError(404, ErrorCodes.NOT_FOUND, `配方参数绑定的控制节点不存在: ${nodeId}`)
      // 产线隔离硬约束:参数节点必须属于配方产线;未分配节点自动收编,跨线节点拒绝
      if (lineId && node.lineId && node.lineId !== lineId)
        throw new AppError(400, ErrorCodes.VALIDATION_ERROR, `参数节点「${node.name}」属于其他产线,不可挂入本产线配方(产线隔离)`)
      const label = node.name
      const out: RecipeParam = { nodeId, templateRef: node.templateRef, value: Number(p.value) }
      const min = p.min == null ? undefined : Number(p.min)
      const max = p.max == null ? undefined : Number(p.max)
      if (min != null) {
        if (!Number.isFinite(min)) throw new AppError(400, ErrorCodes.VALIDATION_ERROR, `参数 ${label} 的配方下限需为数字`)
        out.min = min
      }
      if (max != null) {
        if (!Number.isFinite(max)) throw new AppError(400, ErrorCodes.VALIDATION_ERROR, `参数 ${label} 的配方上限需为数字`)
        out.max = max
      }
      if (out.min != null && out.max != null && out.min > out.max) {
        throw new AppError(400, ErrorCodes.VALIDATION_ERROR, `参数 ${label} 的配方窗口非法:min ${out.min} > max ${out.max}`)
      }
      if (out.min != null && out.value < out.min) {
        throw new AppError(400, ErrorCodes.VALIDATION_ERROR, `参数 ${label} 设定值 ${out.value} 低于配方下限 ${out.min}`)
      }
      if (out.max != null && out.value > out.max) {
        throw new AppError(400, ErrorCodes.VALIDATION_ERROR, `参数 ${label} 设定值 ${out.value} 超出配方上限 ${out.max}`)
      }
      if (p.stepLimit != null) {
        const step = Number(p.stepLimit)
        if (!Number.isFinite(step) || step <= 0) throw new AppError(400, ErrorCodes.VALIDATION_ERROR, `参数 ${label} 的 recipe stepLimit 必须为正数`)
        out.stepLimit = step
      }
      return out
    })

/** 整份配方校验完再挂线。自动挂线同样使旧设定、在途读写和保写观测失效。 */
function bindUnassignedControls(params: RecipeParam[], lineId: string) {
  if (!lineId) return
  let changed = false
  for (const param of params) {
    const node = getDcwNodeRepo().byId(param.nodeId)!
    if (node.lineId) continue
    node.lineId = lineId
    invalidateDcwBinding(node)
    changed = true
  }
  if (changed) getDcwNodeRepo().flushNow()
}

/**
 * 配方级数采监控窗口归一化:绑定数采节点(必填),产线隔离守卫
 * (未分配自动收编/跨线拒绝),窗口需至少一侧且 min <= max。
 */
const normDaqWindows = (windows: RecipeDaqWindow[] | undefined, lineId = '', bindUnassigned = true): RecipeDaqWindow[] =>
  (windows ?? []).map((w) => {
    const nodeId = String(w.nodeId ?? '').trim()
    if (!nodeId) throw new AppError(400, ErrorCodes.VALIDATION_ERROR, '数采监控窗口必须绑定数采节点(nodeId 必填)')
    const node = getDaqNodeRepo().byId(nodeId)
    if (!node) throw new AppError(404, ErrorCodes.NOT_FOUND, `监控窗口绑定的数采节点不存在: ${nodeId}`)
    if (lineId) {
      if (!node.lineId) {
        if (bindUnassigned) {
          node.lineId = lineId
          getDaqNodeRepo().flushNow()
        }
      }
      else if (node.lineId !== lineId) {
        throw new AppError(400, ErrorCodes.VALIDATION_ERROR, `数采节点「${node.name}」属于其他产线,不可挂入本产线配方(产线隔离)`)
      }
    }
    const min = w.min == null ? undefined : Number(w.min)
    const max = w.max == null ? undefined : Number(w.max)
    if (min == null && max == null) throw new AppError(400, ErrorCodes.VALIDATION_ERROR, `数采节点「${node.name}」的监控窗口需至少提供 min 或 max`)
    if (min != null && !Number.isFinite(min)) throw new AppError(400, ErrorCodes.VALIDATION_ERROR, `数采节点「${node.name}」监控下限需为数字`)
    if (max != null && !Number.isFinite(max)) throw new AppError(400, ErrorCodes.VALIDATION_ERROR, `数采节点「${node.name}」监控上限需为数字`)
    if (min != null && max != null && min > max) throw new AppError(400, ErrorCodes.VALIDATION_ERROR, `数采节点「${node.name}」监控窗口非法:min ${min} > max ${max}`)
    const out: RecipeDaqWindow = { nodeId }
    if (min != null) out.min = min
    if (max != null) out.max = max
    return out
  })

/** opIntervalMs 归一:undefined/null/'' = 缺省(60000);0~86400000 整数合法(0=显式禁用);其余 400 */
export const OP_INTERVAL_DEFAULT_MS = 60_000
function normOpIntervalMs(v: unknown): number | undefined {
  if (v === undefined || v === null || v === '') return undefined
  const n = Number(v)
  if (!Number.isFinite(n) || n < 0 || n > 86_400_000 || !Number.isInteger(n))
    throw new AppError(400, ErrorCodes.VALIDATION_ERROR, 'opIntervalMs 需为 0~86400000 的整数毫秒(0=禁用频控;缺省=默认 60s)')
  return n
}

/** 配方下发间隔读取器(老数据无字段 → 默认 60000;0 = 显式禁用) */
export function recipeOpIntervalMs(r: Pick<RecipeView, 'opIntervalMs'> | undefined): number {
  return typeof r?.opIntervalMs === 'number' && r.opIntervalMs >= 0 ? r.opIntervalMs : OP_INTERVAL_DEFAULT_MS
}

/** results 包含驱动前拒绝、未执行和失败项。只有成功干预台账不能证明整批都已执行。 */
export function verifiedRunFacts(db: DatabaseSync, run: RecipeRunView): Map<string, InterventionFact & { path: string }> | null {
  const env = currentParameterEnvironment(db, run.lineId)
  const ack = run.ackSummary
  if (env === 'unknown' || !run.results?.length || !run.paramsSnapshot?.length
    || !ack || ack.total !== run.results.length || ack.verified !== ack.total || ack.failed || ack.unverified) return null
  const snapshot = new Map(run.paramsSnapshot.map(p => [p.nodeId, p.value]))
  const rows = db.prepare('SELECT id, node_id, path FROM intervention_events WHERE recipe_run_id = ?').all(run.id)
  const events = new Map(rows.map(row => [row.node_id, row]))
  if (snapshot.size !== run.paramsSnapshot.length || events.size !== rows.length || rows.length !== run.results.length) return null
  const facts = new Map<string, InterventionFact & { path: string }>()
  for (const result of run.results) {
    const id = result.nodeId
    if (!id || facts.has(id) || !result.ok || result.ack !== 'readback-verified' || result.verify?.verdict !== 'verified'
      || result.readback == null || !Number.isFinite(result.readback) || !Number.isFinite(result.value)
      || snapshot.get(id) !== result.value) return null
    const row = events.get(id)
    const fact = row && collectInterventionFact(db, String(row.id))
    if (!row || !fact || fact.lineId !== run.lineId || fact.recipeId !== run.recipeId || fact.productId !== run.productId
      || fact.toValue !== result.value || fact.ack !== 'readback-verified' || fact.actualValue !== result.readback
      || (result.attemptId && fact.attemptId !== result.attemptId)
      || interventionEnvironment(db, fact.eventId, run.lineId) !== env) return null
    facts.set(id, { ...fact, path: String(row.path) })
  }
  return facts
}

/** lastGood 恢复要求覆盖完整快照。人工复核仅适用于人工或配方正式下发，不替代 Agent 试调的判定。 */
export function verifiedGoodRun(recipe: RecipeView, run: RecipeRunView, reviewing = false): boolean {
  if (run.recipeId !== recipe.id || run.lineId !== recipe.lineId || run.productId !== recipe.productId) return false
  const snapshot = run.paramsSnapshot
  if (!snapshot?.length || snapshot.length !== run.results?.length || snapshot.length !== recipe.params.length) return false
  let facts
  try {
    facts = verifiedRunFacts(getAmlRuntime().db, run)
  }
  catch {
    return false
  }
  if (!facts || !recipe.params.every(p => facts.has(p.nodeId))) return false
  const reviewed = reviewing || (recipe.lastGoodRunId === run.id && recipe.lastGoodReview?.runId === run.id && recipe.lastGoodReview.reviewer)
  const records = getRecipeRollBackRepo().listRecords({ limit: Infinity }).filter(r => r.recipeRunId === run.id)
  const changes = new Map(records.map(r => [r.nodeId, r]))
  if (changes.size !== records.length) return false
  for (const result of run.results) {
    const id = result.nodeId!
    const fact = facts.get(id)!
    if (fact.judgeVerdict === 'rollback' || fact.judgeVerdict === 'uncertain' || fact.invalidAssessment
      || parameterPolarity(fact) === 'refute') return false
    const node = getDcwNodeRepo().byId(id)
    if (!node || node.lineId !== recipe.lineId || Math.abs(result.readback! - result.value) > writeTolerance(node)) return false
    const record = changes.get(id)
    if (record) {
      const step = record.params.find(p => p.nodeId === id)
      if (record.interventionId !== fact.eventId || record.recipeId !== recipe.id || record.lineId !== recipe.lineId || record.status !== 'judged-keep'
        || record.judge?.verdict !== 'keep' || !step || !Number.isFinite(step.from) || step.to !== result.value) return false
      changes.delete(id)
      continue
    }
    if (fact.fromValue === result.value) continue
    if (!reviewed || (fact.path !== 'manual' && fact.path !== 'recipe') || fact.verdict !== 'unassessed') return false
  }
  return changes.size === 0
}

class DcwRecipeRepo {
  private recipes: RecipeView[] = loadJson<RecipeView[]>(RECIPES_PATH, [])
  private runs: RecipeRunView[] = loadJson<RecipeRunView[]>(RUNS_PATH, [])
  private history: DcwWriteHistoryEntry[] = loadJson<DcwWriteHistoryEntry[]>(WRITES_PATH, [])
  private historyFlushTimer: NodeJS.Timeout | null = null

  // ---------- 配方 ----------

  list(): RecipeView[] {
    return this.recipes
  }

  byId(id: string): RecipeView | undefined {
    return this.recipes.find(r => r.id === id)
  }

  create(input: RecipeInput): RecipeView {
    const name = String(input.name ?? '').trim()
    if (!name) throw new AppError(400, ErrorCodes.VALIDATION_ERROR, 'Recipe 名称必填')
    // 配方必挂产品(数据隔离顶层维度:产品 → 配方 → 批次 → 样本)
    const productId = String(input.productId ?? '').trim()
    if (!productId) throw new AppError(400, ErrorCodes.VALIDATION_ERROR, 'productId 必填:配方必须归属产品')
    const product = getDcwProductRepo().byId(productId)
    if (!product) throw new AppError(404, ErrorCodes.NOT_FOUND, `产品不存在: ${productId}`)
    const now = new Date().toISOString()
    const params = normParams(input.params, product.lineId)
    const recipe: RecipeView = {
      id: `rc-${randomUUID().slice(0, 8)}`,
      productId,
      lineId: product.lineId,
      name,
      description: String(input.description ?? '').trim(),
      params,
      daqWindows: normDaqWindows(input.daqWindows, product.lineId),
      version: 1,
      // 账本从 v1 开始:每行是「该版本创建时」的参数+归因+时间(2026-11-29 修复)
      paramsHistory: [{
        version: 1,
        params: params.map(p => ({ ...p })),
        at: now,
        by: 'system',
        actorName: 'system',
        actor: 'system',
        description: '初始版本',
        ledger: true,
      }],
      lastGoodRunId: null,
      ...(input.access !== undefined
        ? {
            access: {
              requireAuth: (input.access as { requireAuth?: unknown }).requireAuth === true,
              authorizedAgentIds: Array.isArray((input.access as { authorizedAgentIds?: unknown }).authorizedAgentIds)
                ? [...new Set(((input.access as { authorizedAgentIds?: unknown[] }).authorizedAgentIds ?? []).map(x => String(x ?? '').trim()).filter(Boolean))]
                : [],
            },
          }
        : {}),
      ...(normOpIntervalMs(input.opIntervalMs) !== undefined ? { opIntervalMs: normOpIntervalMs(input.opIntervalMs) } : {}),
      createdAt: now,
      updatedAt: now,
    }
    bindUnassignedControls(params, product.lineId)
    this.recipes.push(recipe)
    this.flushRecipes()
    return recipe
  }

  update(id: string, patch: Partial<RecipeInput>, meta?: RecipeUpdateMeta): RecipeView {
    const r = this.byId(id)
    if (!r) throw new AppError(404, ErrorCodes.NOT_FOUND, `Recipe 不存在: ${id}`)

    const productId = patch.productId === undefined ? r.productId : String(patch.productId)
    const product = productId === r.productId ? undefined : getDcwProductRepo().byId(productId)
    if (productId !== r.productId && !product) {
      throw new AppError(404, ErrorCodes.NOT_FOUND, `产品不存在: ${patch.productId}`)
    }
    const lineId = product?.lineId ?? r.lineId
    let name: string | undefined
    if (patch.name !== undefined) {
      name = String(patch.name).trim()
      if (!name) throw new AppError(400, ErrorCodes.VALIDATION_ERROR, 'Recipe 名称必填')
    }
    const switchingProduct = product !== undefined
    const params = patch.params === undefined
      ? switchingProduct ? normParams(r.params, lineId) : undefined
      : normParams(patch.params, lineId)
    const daqWindows = patch.daqWindows === undefined
      ? switchingProduct ? normDaqWindows(r.daqWindows, lineId, false) : undefined
      : normDaqWindows(patch.daqWindows, lineId, false)
    const opIntervalMs = patch.opIntervalMs === undefined ? undefined : normOpIntervalMs(patch.opIntervalMs)

    bindUnassignedControls(params ?? [], lineId)
    let daqBindingsChanged = false
    for (const window of daqWindows ?? []) {
      const node = getDaqNodeRepo().byId(window.nodeId)!
      if (lineId && !node.lineId) {
        node.lineId = lineId
        daqBindingsChanged = true
      }
    }
    if (daqBindingsChanged) getDaqNodeRepo().flushNow()

    if (product) {
      r.productId = product.id
      r.lineId = lineId
    }
    if (name !== undefined) r.name = name
    if (patch.description !== undefined) r.description = String(patch.description).trim()
    if (params !== undefined) {
      const fresh = params
      // 参数版本化(调控闭环):活动批次外的参数修改 → 版本自增 + 旧版入史(cap 20);
      // 归因元数据(by/actorName/actor/description)随版本入史,前端/Agent 可查谁改的为什么改
      const changed = JSON.stringify(fresh) !== JSON.stringify(r.params)
      if (changed) {
        r.paramsHistory ??= []
        const now = new Date().toISOString()
        const currentVersion = r.version ?? 1
        // 旧数据/历史空账本:先补录当前版本快照,避免版本号跳档;标 legacy 表示归因是重建的
        const hasCurrent = r.paramsHistory.some(h => h.ledger === true && h.version === currentVersion)
        if (!hasCurrent) {
          r.paramsHistory.push({
            version: currentVersion,
            params: r.params.map(p => ({ ...p })),
            at: r.updatedAt ?? now,
            by: 'system',
            actorName: 'system',
            actor: 'system',
            description: '历史当前版本（旧口径补录）',
            ledger: true,
            legacy: true,
          })
        }
        // 新版本行 = 本次变更后的参数 + 本次归因 + 当前时间(描述属于本版本,不再错位)
        const nextVersion = currentVersion + 1
        r.paramsHistory.push({
          version: nextVersion,
          params: fresh.map(p => ({ ...p })),
          at: now,
          by: meta?.by ?? 'user',
          actorName: meta?.actorName ?? meta?.actor ?? 'user',
          actor: meta?.actor ?? '',
          description: meta?.description ?? '',
          ledger: true,
        })
        if (r.paramsHistory.length > 20)
          r.paramsHistory.splice(0, r.paramsHistory.length - 20)
        r.version = nextVersion
      }
      r.params = fresh
    }
    if (daqWindows !== undefined) r.daqWindows = daqWindows
    if (patch.access !== undefined) {
      // 二级权限归一:requireAuth 布尔;授权清单去重去空(requireAuth=true 且清单空 = fail-closed 无人可操作)
      const raw = (patch.access ?? {}) as { requireAuth?: unknown, authorizedAgentIds?: unknown }
      const ids = Array.isArray(raw.authorizedAgentIds)
        ? [...new Set(raw.authorizedAgentIds.map(x => String(x ?? '').trim()).filter(Boolean))]
        : []
      r.access = { requireAuth: raw.requireAuth === true, authorizedAgentIds: ids }
    }
    // 治理配置(非工艺参数):与 access 同口径原地改,不进 paramsHistory/不增版本
    if (patch.opIntervalMs !== undefined) {
      if (opIntervalMs === undefined) delete r.opIntervalMs
      else r.opIntervalMs = opIntervalMs
    }
    r.updatedAt = new Date().toISOString()
    this.flushRecipes()
    return r
  }

  /**
   * 回退配方参数到指定历史版本(或已知良好批次快照),生成新版本(非破坏,历史完整保留)。
   * target: { version: N } = 回到 vN 的参数;{ toLastGood: true } = 回到 lastGood 批次的参数冻结。
   * opts.allowNoop:目标参数与当前定义完全一致时不抛 409 而是原样返回 —— 统一回退
   * (dispatch:true)路径必须放行:定义已在目标态≠PLC 已在目标态,整批恢复仍要执行;
   * 仅定义回退(无 dispatch)保持 409(无可做之事,如实告知)。
   * 失效参数剪枝:目标快照里已删除/已改挂其他产线的节点参数先剔除(否则归一化整体失败),
   * 剔除动作如实记录进版本描述。
   */
  revertToVersion(id: string, target: { version?: number, toLastGood?: boolean }, meta: RecipeUpdateMeta, opts?: { allowNoop?: boolean }): RecipeView {
    const r = this.byId(id)
    if (!r) throw new AppError(404, ErrorCodes.NOT_FOUND, `Recipe 不存在: ${id}`)
    let snapshot: RecipeParam[]
    let desc: string
    if (target.toLastGood) {
      const run = r.lastGoodRunId ? this.runById(r.lastGoodRunId) : undefined
      if (!run?.paramsSnapshot?.length) {
        throw new AppError(409, ErrorCodes.CONFLICT, `配方「${r.name}」无可回退的良好批次(先标记 lastGood 或指定 version)`)
      }
      if (!verifiedGoodRun(r, run))
        throw new AppError(409, ErrorCodes.CONFLICT, '良好批次未通过整批回读和变更判定复核，请人工复核后选择已确认的历史版本')
      snapshot = run.paramsSnapshot
      desc = `回退到已知良好批次 ${run.id.slice(0, 8)} 的参数冻结`
    }
    else {
      const v = Number(target.version)
      if (!Number.isFinite(v)) throw new AppError(400, ErrorCodes.VALIDATION_ERROR, 'version 必须为数字版本号')
      const hit = (r.paramsHistory ?? []).find(h => h.version === v)
      if (!hit) {
        const avail = (r.paramsHistory ?? []).map(h => h.version).sort((a, b) => b - a)
        throw new AppError(404, ErrorCodes.NOT_FOUND, `版本 v${v} 不存在(可用历史版本:${avail.length ? avail.map(n => `v${n}`).join(', ') : '无'};当前 v${r.version ?? 1})`)
      }
      snapshot = hit.params
      desc = `回退到 v${v}(该版变更于 ${hit.at.slice(0, 19).replace('T', ' ')}${hit.actorName ? `,原操作者 ${hit.actorName}` : ''})`
    }
    if (JSON.stringify(snapshot) === JSON.stringify(r.params)) {
      if (opts?.allowNoop) return r
      throw new AppError(409, ErrorCodes.CONFLICT, `目标版本参数与当前 v${r.version ?? 1} 完全一致,无需回退`)
    }
    // 失效参数剪枝:已删除节点、已解绑/已改挂其他产线的节点参数剔除(不自动收编,尊重显式解绑)
    const stale = snapshot.filter((p) => {
      const node = getDcwNodeRepo().byId(p.nodeId)
      return !node || node.lineId !== r.lineId
    })
    const usable = snapshot.filter(p => !stale.some(s => s.nodeId === p.nodeId))
    if (usable.length === 0) {
      throw new AppError(409, ErrorCodes.CONFLICT, '目标版本的全部参数节点均已删除或解绑,无可恢复内容')
    }
    let fullDesc = `${meta.description ? `${meta.description};` : ''}${desc}`
    if (stale.length > 0) {
      const names = stale.map(s => getDcwNodeRepo().byId(s.nodeId)?.name ?? s.nodeId).join('、')
      fullDesc += `;已剔除失效参数(${names}:节点已删除或解绑)`
    }
    return this.update(id, {
      // stepLimit 必须随快照回填:丢弃会让"回退后定义"与历史版本不再逐字段一致,
      // 既抹掉配方层单步限幅,又让下一次同值 update/revert 误判为有变化而空转增版
      params: usable.map(p => ({ nodeId: p.nodeId, templateRef: p.templateRef, value: p.value, min: p.min, max: p.max, stepLimit: p.stepLimit })),
    }, { ...meta, description: fullDesc })
  }

  /** 参数版本账本(旧→新;当前版带 current 标记) */
  versions(id: string): Array<{ version: number, at: string, by?: string, actorName?: string, description?: string, params: RecipeParam[], ledger?: boolean, legacy?: boolean, current?: boolean }> {
    const r = this.byId(id)
    if (!r) throw new AppError(404, ErrorCodes.NOT_FOUND, `Recipe 不存在: ${id}`)
    const rows: Array<{ version: number, at: string, by?: string, actorName?: string, description?: string, params: RecipeParam[], ledger?: boolean, legacy?: boolean, current?: boolean }> = (r.paramsHistory ?? []).map(h => ({
      version: h.version,
      at: h.at,
      by: h.by,
      actorName: h.actorName,
      description: h.description,
      params: h.params,
      // 非账本行=旧口径,标 legacy;补录行 ledger 与 legacy 同时为 true(归因是重建的)
      ...(h.ledger ? { ledger: true } : { legacy: true }),
      ...(h.legacy ? { legacy: true } : {}),
    }))
    const last = rows[rows.length - 1]
    if (last && last.version === (r.version ?? 1) && last.ledger) {
      last.current = true
    }
    else {
      // 旧数据没有当前版账本行:如实合成一条,不伪造 by/actorName
      rows.push({
        version: r.version ?? 1,
        at: r.updatedAt,
        by: undefined,
        actorName: undefined,
        description: '当前版本',
        params: r.params,
        current: true,
      })
    }
    return rows
  }

  /** 标记已知良好批次(基准恢复的目标;Trial keep / 手动均可调) */
  markGood(recipeId: string, runId: string, opts?: { automatic: boolean, reviewer?: string }): RecipeView {
    const r = this.byId(recipeId)
    if (!r) throw new AppError(404, ErrorCodes.NOT_FOUND, `Recipe 不存在: ${recipeId}`)
    const run = this.runById(runId)
    if (!run) throw new AppError(404, ErrorCodes.NOT_FOUND, `批次不存在: ${runId}`)
    // 2026-10-28:此前只校验 run 存在 —— 可把同线另一个配方/别的产品的批次标为"已知良好",
    // 之后 to_last_good 会把那个批次的 setpoints 整批写进当前配方。
    if (run.recipeId !== recipeId) {
      throw new AppError(400, ErrorCodes.VALIDATION_ERROR, `批次 ${runId} 属于配方 ${run.recipeId},不能标记为配方 ${recipeId} 的良好批次`)
    }
    if (run.lineId !== r.lineId) {
      throw new AppError(400, ErrorCodes.VALIDATION_ERROR, `批次 ${runId} 属于产线 ${run.lineId},与配方产线 ${r.lineId} 不一致`)
    }
    const reviewer = opts?.automatic === false ? opts.reviewer?.trim() : ''
    if (!verifiedGoodRun(r, run, !!reviewer)) {
      if (opts?.automatic) return r
      throw new AppError(409, ErrorCodes.CONFLICT, '整批快照须全部写入、独立回读证实且每个变更均判为 keep，请人工复核')
    }
    getRecipeRollBackRepo().flushNow()
    r.lastGoodRunId = runId
    if (reviewer) r.lastGoodReview = { runId, reviewer, at: new Date().toISOString() }
    else if (r.lastGoodReview?.runId !== runId) delete r.lastGoodReview
    this.flushRecipes()
    return r
  }

  remove(id: string): boolean {
    const before = this.recipes.length
    this.recipes = this.recipes.filter(r => r.id !== id)
    if (this.recipes.length !== before) {
      this.flushRecipes()
      return true
    }
    return false
  }

  // ---------- 生产批次 ----------

  listRuns(): RecipeRunView[] {
    return this.runs
  }

  runById(id: string): RecipeRunView | undefined {
    return this.runs.find(r => r.id === id)
  }

  /** 产品换线级联:直接设置配方产线归属 */
  setRecipeLine(id: string, lineId: string): void {
    const r = this.byId(id)
    if (r && r.lineId !== lineId) {
      r.lineId = lineId
      this.flushRecipes()
    }
  }

  /** 产线删除时解挂:配方 lineId 归空(数据保留) */
  detachLine(id: string): void {
    const r = this.byId(id)
    if (r && r.lineId !== '') {
      r.lineId = ''
      this.flushRecipes()
    }
  }

  createRun(recipe: RecipeView, paramsOverride?: RecipeView['params'], snapshotOverride?: RecipeView['params']): RecipeRunView {
    const run: RecipeRunView = {
      id: `rr-${randomUUID().slice(0, 8)}`,
      recipeId: recipe.id,
      recipeName: recipe.name,
      productId: recipe.productId,
      lineId: recipe.lineId,
      // 配方版本谱系(C8):开跑即冻结版本,历史样本才有版本证据;旧数据缺省 0 = unknown
      recipeVersion: recipe.version ?? 0,
      startedAt: new Date().toISOString(),
      endedAt: null,
      results: [],
      // 参数冻结(调控闭环):配方事后修改不影响本批次的审计与回放。
      // v19 trial:results 只记实际下发的覆盖参数,paramsSnapshot 必须冻结合并后的完整配方定义,
      // 否则 lastGood/rollbackGood/recipe_create(from_run_id) 会因缺参数而恢复不完整。
      paramsSnapshot: (snapshotOverride ?? paramsOverride ?? recipe.params).map(p => ({ ...p })),
    }
    this.runs.push(run)
    if (this.runs.length > RUNS_CAP) this.runs.splice(0, this.runs.length - RUNS_CAP)
    this.flushRuns()
    // E1 run 台账镜像(eda-enterprise plan):runs.json 只有 RUNS_CAP 环形容量,SQL 侧
    // 持久镜像;台账不可用只降级不阻断开跑主链(动态 import 防止模块循环)
    void (async () => {
      try {
        const { mirrorRunCreated } = await import('../eda/eda-run.repo')
        mirrorRunCreated({ id: run.id, lineId: run.lineId, productId: run.productId, recipeId: run.recipeId, recipeName: run.recipeName, recipeVersion: run.recipeVersion ?? 0, startedAt: run.startedAt, endedAt: run.endedAt })
      }
      catch { /* EDA 台账不可用 */ }
    })()
    return run
  }

  closeRun(id: string): RecipeRunView {
    const run = this.runById(id)
    if (!run) throw new AppError(404, ErrorCodes.NOT_FOUND, `批次不存在: ${id}`)
    if (run.endedAt == null) run.endedAt = new Date().toISOString()
    this.flushRuns()
    // E1 关账镜像(UPSERT 兜底开账镜像的动态 import 时序;样本计数异步回填)
    void (async () => {
      try {
        const { mirrorRunClosed } = await import('../eda/eda-run.repo')
        mirrorRunClosed({ id: run.id, lineId: run.lineId, productId: run.productId, recipeId: run.recipeId, recipeName: run.recipeName, recipeVersion: run.recipeVersion ?? 0, startedAt: run.startedAt, endedAt: run.endedAt })
      }
      catch { /* EDA 台账不可用 */ }
    })()
    return run
  }

  updateRun(run: RecipeRunView): void {
    this.flushRuns()
    void run
  }

  // ---------- 写历史 ----------

  appendHistory(entry: DcwWriteHistoryEntry): void {
    this.history.push(entry)
    if (this.history.length > WRITES_CAP) this.history.splice(0, this.history.length - WRITES_CAP)
    // 短窗防抖:保写心跳每 holdIntervalMs 追加一条,同步全量重写 writes.json
    // (≤3000 条)随节点数放大成周期性 fs 抖动;崩溃丢窗口内心跳帧无审计价值损失
    this.historyFlushTimer ??= setTimeout(() => {
      this.historyFlushTimer = null
      this.flushHistory()
    }, 1500)
    this.historyFlushTimer.unref?.()
  }

  historyList(limit = 100): DcwWriteHistoryEntry[] {
    return this.history.slice(-limit).reverse()
  }

  /** 仅展示明确关联本批次的写入。无批次的写入保留在产线写历史中。 */
  historyInWindow(startedAt: string, endedAt: string | null, runId: string): DcwWriteHistoryEntry[] {
    const end = endedAt ?? new Date().toISOString()
    return this.history.filter(h => h.at >= startedAt && h.at <= end && h.recipeRunId === runId)
  }

  private flushRecipes(): void {
    saveJson(RECIPES_PATH, this.recipes)
  }

  private flushRuns(): void {
    saveJson(RUNS_PATH, this.runs)
  }

  private flushHistory(): void {
    saveJson(WRITES_PATH, this.history)
  }
}

const g = globalThis as typeof globalThis & { __dcwRecipeRepo?: DcwRecipeRepo }

export function getDcwRecipeRepo(): DcwRecipeRepo {
  g.__dcwRecipeRepo ??= new DcwRecipeRepo()
  return g.__dcwRecipeRepo
}

/**
 * 批次样本查询口径解析。
 *
 * 数采样本入库时按**活动产线批次(LineRun)**打 runId 标;而配方试验(applyRecipe trial)/
 * 历史批次会生成独立的 rr-* 批次 id 但不会替换活动 LineRun —— 直接按 runId=rr-* 查询
 * 必然空集(数据明明在),且 trial 的 endedAt 常为 null。
 *  - 活动主线批次:保持 runId 精确过滤;
 *  - trial/历史批次:省略 runId,改用批次时间窗 [start, next same-line start/endedAt/now]
 *    叠加 line/product/recipe 标签取数,时间窗截止下一条同线批次开始。
 */
export function resolveRunSampleScope(id: string, now = Date.now()): {
  run: RecipeRunView
  queryRunId?: string
  fromMs: number
  toMs: number
  resolvedByWindow: boolean
} | null {
  const repo = getDcwRecipeRepo()
  const run = repo.runById(id)
  if (!run) return null
  const startMs = Date.parse(run.startedAt)
  if (!Number.isFinite(startMs)) return null
  const active = getActiveLineRun(run.lineId)
  if (active && active.runId === run.id) {
    const endedMs = run.endedAt ? Date.parse(run.endedAt) : now
    return { run, queryRunId: run.id, fromMs: startMs, toMs: Math.max(startMs + 1, Number.isFinite(endedMs) ? endedMs : now), resolvedByWindow: false }
  }
  const allRuns = repo.listRuns()
  // 只有嵌套在更早同线同配方批次内的批次(trial/运行中替换下发)才不是样本打标批次;
  // 独立的历史主线批次(endedAt 已闭合、没有包住它的前序同配方批次)仍按 runId 精确查询。
  const nestedInLineBatch = allRuns.some((r) => {
    if (r.id === run.id || r.lineId !== run.lineId || r.recipeId !== run.recipeId) return false
    const rs = Date.parse(r.startedAt)
    if (!Number.isFinite(rs) || rs >= startMs) return false
    if (!r.endedAt) return true
    const re = Date.parse(r.endedAt)
    return Number.isFinite(re) && re >= startMs
  })
  if (!nestedInLineBatch) {
    const endedMs = run.endedAt ? Date.parse(run.endedAt) : now
    return { run, queryRunId: run.id, fromMs: startMs, toMs: Math.max(startMs + 1, Number.isFinite(endedMs) ? endedMs : now), resolvedByWindow: false }
  }
  const nextStarts = allRuns
    .filter(r => r.lineId === run.lineId && r.id !== run.id)
    .map(r => Date.parse(r.startedAt))
    .filter(t => Number.isFinite(t) && t > startMs)
  const endedMs = run.endedAt ? Date.parse(run.endedAt) : Number.NaN
  const cappedEnd = Number.isFinite(endedMs)
    ? endedMs
    : Math.min(nextStarts.length ? Math.min(...nextStarts) : now, now)
  return {
    run,
    fromMs: startMs,
    toMs: Math.max(startMs + 1, cappedEnd),
    resolvedByWindow: true,
  }
}
