/**
 * POST /api/workshop/daq/infra/reconnect —— 手动重连(规划→Docker 拉起→重建后端→恢复/停用采集)。
 *
 * 2026-10-28 安全修复:此前仅 resolveUser —— 任意登录用户都能触发 docker compose、
 * 重建后端并全局启停采样;总控 /daq/controller 却要求 admin/editor,口径不一致。
 * 同时加单飞:并发 reconnect 会互相打断采集。
 */
import { requireRole } from '@/server/api/workshop/caller'
import { defineApiHandler } from '@/server/utils/response'
import { AppError } from '@/server/utils/errors'
import { daqInfraStatus } from '@/server/services/workshop/daq/infra'

const g = globalThis as unknown as { __daqReconnectInFlight?: boolean }

export default defineApiHandler(async (event) => {
  requireRole(event, ['admin', 'editor'])
  const apply = (globalThis as unknown as { __daqApplyInfra?: () => Promise<void> }).__daqApplyInfra
  if (!apply) {
    return { infra: { ...daqInfraStatus(), warning: '启动插件未就绪,稍后重试' } }
  }
  if (g.__daqReconnectInFlight) {
    throw new AppError(409, 'RECONNECT_IN_FLIGHT', '已有一次基础设施重连在执行,请等待完成后再试')
  }
  g.__daqReconnectInFlight = true
  try {
    // 从启动时的原始配置出发重新规划(规划后的端口不能反过来当配置基线),此处触发一次完整装配
    await apply()
    return { infra: daqInfraStatus() }
  }
  finally {
    g.__daqReconnectInFlight = false
  }
})
