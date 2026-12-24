/**
 * RSI 干预到期自动判定调度器(AW-02)。
 *
 * 背景:干预落账后 verdict 长期停在 pending(判读窗满了也没人回填),前置门一直挂着、
 * 学习环拿不到结论。本调度器按 AML_SCHEDULER_INTERVAL_MS 周期扫描:
 *  - 判读窗已满、仍 pending 且带目标观测节点的干预 → 取 DAQ 前后窗序列,跑既有
 *    assessIdentifiability 引擎,回填台账(与 exploration 判读同一引擎/同一口径);
 *  - 同节点已有更新的干预落账 → 旧记录标记 superseded,不再独立判定(幂等);
 *  - 前后窗样本不足 → 保持 unassessed 并记录原因,**不使用假数据**凑结论。
 *
 * 纪律:
 *  - 默认关闭(AML_SCHEDULER_INTERVAL_MS=0 / 未设);>0 才开启,定时器 unref();
 *  - 单轮失败只记日志,不抛出;重复扫描幂等(已判定记录不再被选中);
 *  - 复用台账/引擎,不另造判定口径。
 */
import { getDaqController } from '../daq/daq-controller'
import { assessIdentifiability } from './identifiability'
import {
  DEFAULT_SETTLE_MS,
  attachAssessment,
  duePendingInterventions,
  markSuperseded,
  verdictCodeOf,
  verdictDetailOf,
} from './intervention-ledger'

const g = globalThis as typeof globalThis & { __awInterventionTimer?: NodeJS.Timeout }

/** 取目标节点前后窗序列(1s 桶;取数失败返回空数组,调用方按样本不足处理) */
async function readWindow(nodeId: string, fromMs: number, toMs: number): Promise<number[]> {
  if (!Number.isFinite(fromMs) || !Number.isFinite(toMs) || toMs <= fromMs) return []
  try {
    const pts = await getDaqController().samples(nodeId, {
      fromMs,
      toMs,
      bucketMs: 1000,
      limit: Math.max(60, Math.ceil((toMs - fromMs) / 1000) + 10),
    }) as Array<{ at?: number, value?: number, avg?: number }>
    return pts.map(p => Number(p.value ?? p.avg)).filter(Number.isFinite)
  }
  catch {
    return []
  }
}

export interface AssessmentRunResult {
  assessed: number
  superseded: number
  unassessed: number
}

/**
 * 扫描一轮到期干预并回填判定。导出供单测直接调用;生产由定时器周期触发。
 * @param nowMs 当前时间戳(可注入便于单测)
 */
export async function runDueInterventionAssessments(nowMs: number = Date.now()): Promise<AssessmentRunResult> {
  const due = duePendingInterventions(nowMs)
  const result: AssessmentRunResult = { assessed: 0, superseded: 0, unassessed: 0 }

  for (const row of due) {
    try {
      // superseded:同节点已有更新的干预 → 旧记录不再独立判定
      const later = due.find(x => x.id !== row.id && x.nodeId === row.nodeId && Date.parse(x.ts) > Date.parse(row.ts))
      if (later) {
        if (markSuperseded(row.id, later.id, '同节点更新的干预已落账,旧记录不再独立判定')) {
          result.superseded++
        }
        continue
      }

      const settle = row.settleMs ?? DEFAULT_SETTLE_MS
      const writeAt = Date.parse(row.ts)
      const pre = await readWindow(row.targetNodeId!, writeAt - settle, writeAt)
      const post = await readWindow(row.targetNodeId!, writeAt, writeAt + settle)

      // 样本不足:保持 unassessed 并留原因,不编造效应/CI
      if (pre.length < 8 || post.length < 8) {
        attachAssessment(row.id, {
          verdict: 'unassessed',
          targetNodeId: row.targetNodeId,
          detail: {
            reason: 'DAQ 前后窗样本不足,未做判定',
            preSamples: pre.length,
            postSamples: post.length,
            settleMs: settle,
          },
        })
        result.unassessed++
        continue
      }

      const v = assessIdentifiability({
        pre,
        post,
        beatMs: 1000,
        targetMde: row.criterion?.mde ?? undefined,
      })
      attachAssessment(row.id, {
        verdict: verdictCodeOf(v),
        effect: v.effect,
        ciLow: v.ciLow,
        ciHigh: v.ciHigh,
        mde: v.mde,
        targetNodeId: row.targetNodeId,
        detail: verdictDetailOf(v),
      })
      result.assessed++
    }
    catch (err) {
      console.error(`[intervention-scheduler] 干预 ${row.id} 判定失败(不阻断其余轮次):`,
        err instanceof Error ? err.message : err)
    }
  }
  return result
}

/** 启动定时扫描(默认关闭;AML_SCHEDULER_INTERVAL_MS>0 开启)。幂等:已挂定时器不重复。 */
export function startInterventionAssessmentScheduler(): void {
  const interval = Number(process.env.AML_SCHEDULER_INTERVAL_MS ?? 0)
  if (!Number.isFinite(interval) || interval <= 0) return
  if (g.__awInterventionTimer) return
  const timer = setInterval(() => {
    void runDueInterventionAssessments().catch((err) => {
      console.error('[intervention-scheduler] 定时判定失败:', err instanceof Error ? err.message : err)
    })
  }, interval)
  timer.unref?.()
  g.__awInterventionTimer = timer
}

/** 停止定时器(测试/热更新注销用) */
export function stopInterventionAssessmentScheduler(): void {
  if (g.__awInterventionTimer) {
    clearInterval(g.__awInterventionTimer)
    g.__awInterventionTimer = undefined
  }
}
