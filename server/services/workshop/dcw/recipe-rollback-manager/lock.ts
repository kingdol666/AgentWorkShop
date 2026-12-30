/**
 * RecipeRollBackManagerLock —— 写路径挂锁(open 记录 / 互斥 / 冷却方向性)
 * (拆分层,承 RecipeRollBackManagerState;方法体与原文件逐行一致)
 */
import { RecipeRollBackManagerState } from './state'
import type { DcwWriteMeta } from '../../../../../shared/dcw-protocol'
import { ANCHOR_DEDUP_MS, BASELINE_MS, COOLDOWN_MS } from './helpers'
import { AppError, ErrorCodes } from '../../../../utils/errors'
import { getActiveLineRun } from '../line-run'
import { recordOps } from '../../ops/ops'

export abstract class RecipeRollBackManagerLock extends RecipeRollBackManagerState {
  /**
   * 只读跨频道优化锁预检(供 HITL 挂卡前调用，不修改任何记录)：
   * 与 beforeWrite 的跨频道互斥规则同源 —— 同频道新试验/超时孤儿/同属主不算冲突。
   */
  optimizationLockConflict(
    node: { id: string, name: string },
    meta?: Pick<DcwWriteMeta, 'source' | 'actor' | 'channelId'>,
  ): { recordId: string, agentId: string, channelId: string, setAt: string } | null {
    if (!meta || meta.source !== 'agent' || !meta.actor) return null
    const open = this.repo.openRecordOf(node.id)
    if (!open || !open.agentId || open.agentId === meta.actor) return null
    const sameChannel = Boolean(open.channelId && meta.channelId && open.channelId === meta.channelId)
    if (sameChannel || this.isStale(open)) return null
    return { recordId: open.id, agentId: open.agentId, channelId: open.channelId ?? '', setAt: open.setAt }
  }

  /** 写前护栏:Agent 互斥(open 记录他人持有)+ 回退冷却方向性检查。manual/recipe 不受限。
   *  孤儿治理:超时记录允许接管，实际关闭由 afterWrite 在写入成功后完成。 */
  beforeWrite(node: { id: string, name: string }, eng: number, meta?: DcwWriteMeta): void {
    if (!meta || meta.source !== 'agent')
      return
    // 写前只校验。被联锁拦下或驱动失败的动作不应终止上一轮的观察。
    const conflict = this.optimizationLockConflict(node, meta)
    if (conflict)
      throw new AppError(409, ErrorCodes.CONFLICT, `节点「${node.name}」正在优化试验中(${conflict.recordId},由 ${conflict.agentId} 发起):请先用 dcw_judge 判定,跨频道写入仍互斥`)
    const rb = this.repo.lastRollbackAnchor(node.id)
    if (rb && rb.prevValue != null) {
      const elapsed = Date.now() - Date.parse(rb.at)
      if (elapsed < COOLDOWN_MS()) {
        const restored = rb.newValue
        const wrong = rb.prevValue
        // 同向判定:偏离恢复值的方向与原错误方向一致(往回改不受限)
        if (eng !== restored && Math.sign(eng - restored) === Math.sign(wrong - restored)) {
          throw new AppError(409, ErrorCodes.CONFLICT, `回退冷却中:节点「${node.name}」${Math.ceil((COOLDOWN_MS() - elapsed) / 1000)}s 内禁止同向重写(刚从 ${wrong} 回退到 ${restored});如确需调整请先 dcw_judge 复盘或反向操作`)
        }
      }
    }
  }

  /**
   * 写后入册(同步部分:锚 + 开/关记录;窗口聚合异步回填 F2)。
   * 返回 anchorId/recordId 供工具回包;内部异常不外抛(记账失败不影响写结果)。
   */
  afterWrite(
    // unit 参与入册摘要(下方 `node.unit ?? ''`);调用方传的是 DcwNode 实例(unit: string),
    // 原先这里漏声明该字段,导致实现读到了参数类型之外的属性
    node: { id: string, name: string, lineId: string, templateRef: string, unit?: string | null },
    eng: number,
    prevValue: number | null,
    meta: DcwWriteMeta & { rollbackOf?: string },
    recipeRunId: string | null,
  ): { anchorId: string, recordId?: string } | null {
    try {
      // 5s 去重(保写心跳重下发防噪)
      const last = this.repo.lastAnchorOf(node.id)
      if (last && last.newValue === eng && Date.now() - Date.parse(last.at) < ANCHOR_DEDUP_MS)
        return null
      // 关闭同节点既有 open 记录(任何来源的后续写都会关闭;F4/F8)
      const open = this.repo.openRecordOf(node.id)
      if (open) {
        // rollback / uncertain 判定后仍可处于 open，接管只结束观察窗，不能改写原判定。
        const takeover = meta.source === 'agent' && open.agentId && open.agentId !== meta.actor
        const sameChannel = open.channelId && open.channelId === meta.channelId
        const judge = open.judge ?? (takeover
          ? {
              by: 'system' as const, actor: 'system', verdict: 'uncertain' as const, at: new Date().toISOString(),
              reason: `${sameChannel ? '同频道新试验' : '孤儿记录'}接管:${meta.actor} 顶替 ${open.agentId}(旧记录未判定)`,
            }
          : undefined)
        this.closeRecord(open, meta.source === 'manual' ? 'superseded-manual' : 'superseded', judge)
        if (takeover) this.emit('closed', open)
      }
      // 首写之外,值未变化不记锚
      if (prevValue != null && prevValue === eng)
        return null
      const anchor = this.repo.appendAnchor({
        lineId: node.lineId,
        nodeId: node.id,
        prevValue,
        newValue: eng,
        source: meta.source,
        actor: meta.actor,
        approvalId: meta.approvalId,
        recipeRunId,
        taskId: meta.taskId,
      })
      let recordId: string | undefined
      if (meta.source === 'agent' || meta.source === 'rollback') {
        const run = node.lineId ? getActiveLineRun(node.lineId) : null
        const record = this.repo.insertRecord({
          lineId: node.lineId,
          nodeId: node.id,
          nodeName: node.name,
          recipeId: run?.recipeId ?? null,
          agentId: meta.source === 'agent' ? meta.actor : undefined,
          taskId: meta.taskId,
          channelId: meta.channelId,
          recipeRunId,
          hypothesis: meta.hypothesis ?? '',
          params: [{ nodeId: node.id, templateRef: node.templateRef, from: prevValue, to: eng }],
          setAt: anchor.at,
          status: 'open',
          judge: null,
          anchorId: anchor.id,
          rollbackOf: meta.rollbackOf,
          policy: this.resolvePolicy(node.id, meta.actor, { lineId: node.lineId, recipeId: run?.recipeId ?? null }),
        })
        anchor.recordId = record.id
        this.repo.flushNow()
        void this.fillMetrics(record, 'baseline', Date.parse(record.setAt) - BASELINE_MS(), Date.parse(record.setAt))
        this.emit('opened', record)
        recordOps({
          actor: meta.actor,
          actorName: meta.actorName ?? meta.actor,
          actorKind: meta.source === 'agent' ? 'agent' : 'system',
          action: 'optimization.open',
          kind: 'rollback',
          targetKind: 'optimization',
          targetId: record.id,
          summary: meta.source === 'agent'
            ? `Agent 开优化记录:「${node.name}」→ ${eng}${node.unit ?? ''}${meta.hypothesis ? `(假设:${meta.hypothesis})` : ''}`
            : `回退下发恢复「${node.name}」→ ${eng}${node.unit ?? ''}`,
          lineId: node.lineId ?? '',
          productId: run?.productId ?? '',
          recipeId: run?.recipeId ?? '',
          detail: { recordId: record.id, eng, prevValue, hypothesis: meta.hypothesis ?? '' },
        })
        recordId = record.id
      }
      return { anchorId: anchor.id, recordId }
    }
    catch (err) {
      console.error('[recipe-rollback] afterWrite 记账失败:', err)
      return null
    }
  }

  /** 停线封窗:关闭该产线全部 open 记录(lineStop 调用;防跨批次污染) */
  closeForLine(lineId: string): void {
    for (const r of this.repo.listRecords({ lineId, status: 'open', limit: 500 }))
      this.closeRecord(r, 'line-stop')
  }

  // ================================================================
  // 判定(Agent / 系统 / 用户 三路;judge 只对 open 记录)
  // ================================================================
}
