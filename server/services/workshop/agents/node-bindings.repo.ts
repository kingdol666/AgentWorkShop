/**
 * AgentNodeBindingRepo —— Agent ↔ 工业对象绑定持久化(agent-node-bindings.json)。
 *
 * 一个绑定 = 某 Channel 内的 Agent 对某个工业对象的授权:
 *   - kind: 'daq' = 可查询数采; 'recipe' = 单配方操作权(参数写入+下发+版本;nodeId 字段存 recipeId);
 *     'dcw' = 点位写授权(2026-10-28 恢复,非直写入口):下发覆盖集 ⊆ 节点绑定面即放行,
 *     且**绑了 dcw 就把下发范围收窄到这些点位**;直写工具(param_control/dcw_control)仍恒拒,
 *     写路径 100% 收敛在配方管道(权限模型 v2);
 *     'line-recipe' = 产线配方管理权(2026-10-28,nodeId 字段存 lineId):对该产线全部配方
 *     (含未来新建)可 查看/新建/修改/回退;下发仍按 dcw 收窄规则(未绑任何 dcw = 全参数可发)。
 *   - mode: 'auto' = 工具调用自动执行; 'manual' = 每次执行需用户批准(可附备注)
 */

import { createLogger } from '../logger'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { ensureDataDir } from '@/shared/config/home.mjs'
import { AppError, ErrorCodes } from '../../../utils/errors'
import { loadJsonFile, saveJsonFileAtomic } from '../json-store.mjs'

const log = createLogger('workshop.node-bindings')

export type AgentNodeBindingKind = 'dcw' | 'daq' | 'recipe' | 'line-recipe' | 'api'
export type AgentNodeBindingMode = 'auto' | 'manual'

/** 绑定级调试元数据(工况提示词组装与探索步长来源;优先于节点自带元数据) */
export interface AgentNodeBindingTuning {
  /** 调试范围下界(缺省=节点 min) */
  min?: number
  /** 调试范围上界(缺省=节点 max) */
  max?: number
  /** 每步调试跨度(探索模式的激励步长;缺省=节点 maxStep) */
  step?: number
  /** 调试备注(物理意义补充/操作禁忌等,注入工况提示词) */
  note?: string
}

export interface AgentNodeBinding {
  id: string
  agentId: string
  nodeId: string
  kind: AgentNodeBindingKind
  mode: AgentNodeBindingMode
  tuning?: AgentNodeBindingTuning
  /** 委派来源:lead 经 team_grant_nodes / dispatch_task(grant_node_ids) 授予时 = lead 成员实例 id */
  grantedByAgentId?: string
  /** 委派时间(ISO;仅委派产生的绑定携带) */
  grantedAt?: string
  createdAt: string
}

// 配置根 .AgentWorkShop/data（repo: <repo>/.AgentWorkShop/data;home: ~/.AgentWorkShop/data;
// ensureDataDir 自动迁移旧 cwd/server/data 位置）
const DB_PATH = join(ensureDataDir(), 'agent-node-bindings.json')

function load(): AgentNodeBinding[] {
  try {
    const parsed = loadJsonFile(DB_PATH, null)
    return Array.isArray(parsed) ? parsed as AgentNodeBinding[] : []
  }
  catch {
    return []
  }
}

export class AgentNodeBindingRepo {
  private list: AgentNodeBinding[] = load()

  all(): AgentNodeBinding[] {
    return this.list
  }

  byAgent(agentId: string): AgentNodeBinding[] {
    return this.list.filter(b => b.agentId === agentId)
  }

  /** 反查:某节点的全部绑定(节点删除时级联清理用) */
  byNode(nodeId: string): AgentNodeBinding[] {
    return this.list.filter(b => b.nodeId === nodeId)
  }

  /** 节点删除级联:移除该节点的全部绑定(返回删除数) */
  removeNode(nodeId: string): number {
    const before = this.list.length
    this.list = this.list.filter(b => b.nodeId !== nodeId)
    if (this.list.length !== before) this.flush()
    return before - this.list.length
  }

  find(agentId: string, nodeId: string, kind: AgentNodeBindingKind): AgentNodeBinding | undefined {
    return this.list.find(b => b.agentId === agentId && b.nodeId === nodeId && b.kind === kind)
  }

  bind(agentId: string, nodeId: string, kind: AgentNodeBindingKind, mode: AgentNodeBindingMode, tuning?: AgentNodeBindingTuning, provenance?: { grantedByAgentId?: string }): AgentNodeBinding {
    if (!agentId) throw new AppError(400, ErrorCodes.VALIDATION_ERROR, 'agentId 必填')
    if (!nodeId) throw new AppError(400, ErrorCodes.VALIDATION_ERROR, 'nodeId 必填')
    if (kind !== 'dcw' && kind !== 'daq' && kind !== 'recipe' && kind !== 'line-recipe' && kind !== 'api') throw new AppError(400, ErrorCodes.VALIDATION_ERROR ?? ErrorCodes.VALIDATION_ERROR, `未知节点类型: ${kind}`)
    if (mode !== 'auto' && mode !== 'manual') throw new AppError(400, ErrorCodes.VALIDATION_ERROR, `未知控制模式: ${mode}`)
    const prev = this.find(agentId, nodeId, kind)
    if (prev) {
      prev.mode = mode
      if (tuning !== undefined) prev.tuning = normalizeTuning(tuning)
      if (provenance?.grantedByAgentId) {
        prev.grantedByAgentId = provenance.grantedByAgentId
        prev.grantedAt = new Date().toISOString()
      }
      this.flush()
      return prev
    }
    const binding: AgentNodeBinding = {
      id: `nb-${randomUUID().slice(0, 8)}`,
      agentId,
      nodeId,
      kind,
      mode,
      ...(tuning ? { tuning: normalizeTuning(tuning) } : {}),
      ...(provenance?.grantedByAgentId ? { grantedByAgentId: provenance.grantedByAgentId, grantedAt: new Date().toISOString() } : {}),
      createdAt: new Date().toISOString(),
    }
    this.list.push(binding)
    this.flush()
    return binding
  }

  /** 更新绑定级调试元数据(工况提示词/探索步长;未设置的字段不覆盖) */
  setTuning(id: string, tuning: AgentNodeBindingTuning): AgentNodeBinding {
    const b = this.list.find(x => x.id === id)
    if (!b) throw new AppError(404, ErrorCodes.NOT_FOUND, `绑定不存在: ${id}`)
    b.tuning = { ...b.tuning, ...normalizeTuning(tuning) }
    this.flush()
    return b
  }

  setMode(id: string, mode: AgentNodeBindingMode): AgentNodeBinding {
    const b = this.list.find(x => x.id === id)
    if (!b) throw new AppError(404, ErrorCodes.NOT_FOUND, `绑定不存在: ${id}`)
    if (mode !== 'auto' && mode !== 'manual') throw new AppError(400, ErrorCodes.VALIDATION_ERROR, `未知控制模式: ${mode}`)
    b.mode = mode
    this.flush()
    return b
  }

  /** 按 id 列表批量删除(失效绑定自清理) */
  removeAgentNodeStale(agentId: string, ids: string[]): number {
    if (ids.length === 0) return 0
    const set = new Set(ids)
    const before = this.list.length
    this.list = this.list.filter(b => !(b.agentId === agentId && set.has(b.id)))
    const removed = before - this.list.length
    if (removed > 0) this.flush()
    return removed
  }

  /** 三元组精确删除(工具侧失效绑定自清理) */
  removeAgentNode(agentId: string, nodeId: string, kind: AgentNodeBindingKind): boolean {
    const before = this.list.length
    this.list = this.list.filter(b => !(b.agentId === agentId && b.nodeId === nodeId && b.kind === kind))
    if (this.list.length !== before) this.flush()
    return this.list.length !== before
  }

  /** 按节点+类型解绑(工具侧便捷入口) */
  unbindNode(agentId: string, nodeId: string, kind: AgentNodeBindingKind): boolean {
    const before = this.list.length
    this.list = this.list.filter(b => !(b.agentId === agentId && b.nodeId === nodeId && b.kind === kind))
    if (this.list.length !== before) this.flush()
    return this.list.length !== before
  }

  unbind(id: string): boolean {
    const before = this.list.length
    this.list = this.list.filter(b => b.id !== id)
    if (this.list.length !== before) {
      this.flush()
      return true
    }
    return false
  }

  /** Agent 删除级联清理 */
  removeAgent(agentId: string): void {
    const before = this.list.length
    this.list = this.list.filter(b => b.agentId !== agentId)
    if (this.list.length !== before) this.flush()
  }

  private flush(): void {
    try {
      saveJsonFileAtomic(DB_PATH, this.list)
    }
    catch (err) {
      log.error('[agent-node-bindings] 落盘失败:', err)
    }
  }
}

const g = globalThis as typeof globalThis & { __agentNodeBindingRepo?: AgentNodeBindingRepo }

function normalizeTuning(t: AgentNodeBindingTuning): AgentNodeBindingTuning {
  const out: AgentNodeBindingTuning = {}
  if (t.min != null && Number.isFinite(Number(t.min))) out.min = Number(t.min)
  if (t.max != null && Number.isFinite(Number(t.max))) out.max = Number(t.max)
  if (t.step != null && Number.isFinite(Number(t.step)) && Number(t.step) > 0) out.step = Number(t.step)
  if (t.note != null && String(t.note).trim()) out.note = String(t.note).trim().slice(0, 500)
  return out
}

export function getAgentNodeBindingRepo(): AgentNodeBindingRepo {
  g.__agentNodeBindingRepo ??= new AgentNodeBindingRepo()
  return g.__agentNodeBindingRepo
}
