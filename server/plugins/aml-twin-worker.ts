/**
 * AML Twin 持续校准 worker 定时插件。
 *
 * 每 60s 消费 twin_update_runs 的 queued 信号 → 自动提交 hybrid_residual 重训候选
 * (冻结场景 + 最新编译 PhysicsSpec + 该配方最新数据集);只产 candidate,晋升仍走
 * HITL + Twin Gate。调度模式同 retention/backup:setInterval + globalThis key 防
 * HMR 重复 + unref();AML_TWIN_WORKER_DISABLED=1 可整体关闭。
 */
import { processQueuedTwinUpdates } from '@/server/services/workshop/aml/twin/calibration-worker'
import { processTrainingPlans } from '@/server/services/workshop/aml/twin/training-plans'
import { amlTwinFeatureFlags } from '@/server/services/workshop/aml/twin/feature-flags'
import { captureBackgroundError } from '@/server/services/workshop/ops/error-ledger'

const g = globalThis as typeof globalThis & { __awAmlTwinWorkerTimer?: NodeJS.Timeout }

async function tick(): Promise<void> {
  try {
    const flags = amlTwinFeatureFlags()
    if (!flags.channelEnabled || !flags.trainingEnabled) return
    processQueuedTwinUpdates()
    // 建模任务编排(解耦计划):auto 策略的 plan 检测新批次 → 修正训练(异步,必须 await 才接得住拒绝)
    await processTrainingPlans()
  }
  catch (err) {
    // 不再静默吞错:console + 错误台账均留痕,下一拍重试
    console.warn('[aml-twin-worker] tick 失败(下轮重试):', err instanceof Error ? err.message : String(err))
    captureBackgroundError('aml-twin-worker', err)
  }
}

export default defineNitroPlugin(() => {
  if (process.env.AML_TWIN_WORKER_DISABLED === '1') return
  if (g.__awAmlTwinWorkerTimer) return
  g.__awAmlTwinWorkerTimer = setInterval(() => {
    void tick()
  }, 60_000)
  g.__awAmlTwinWorkerTimer.unref()
})
