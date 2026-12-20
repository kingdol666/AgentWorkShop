/**
 * HITL 对话框等待倒计时(后台挂起等待人类;超时自动取消，观看终端不延长/暂停上限)。
 * (由 server/services/workshop/agents/harness-terminal.ts 按职责拆出;内容逐行原文搬运)
 */
import type { TerminalSession } from './shared'
import { getHitlRegistry } from '../hitl-registry'
import { pushFrame } from './session'
import { respondUi } from './io'
import { securityHitlTimeoutMs } from '../../settings'

// ===== 等待倒计时(始终有界:无人处理到点自动取消) =====

/** 待答窗口(security.hitl_timeout_ms，已保证有限正数) */
export const HITL_PARK_MS = (): number => securityHitlTimeoutMs()

export function clearParkTimer(session: TerminalSession): void {
  if (session.parkTimer) {
    clearTimeout(session.parkTimer)
    session.parkTimer = null
  }
}

/** 有待答对话框时启动一次性等待计时；已启动则不重置；到点自动取消 */
export function armParkTimer(session: TerminalSession): void {
  if (!session.pendingHitl || session.parkTimer) return
  const ttl = HITL_PARK_MS()
  if (ttl <= 0) {
    expirePendingHitl(session, true)
    return
  }
  getHitlRegistry().setParkDeadline('omp-dialog', session.pendingHitl.id, new Date(Date.now() + ttl).toISOString())
  session.parkTimer = setTimeout(() => {
    session.parkTimer = null
    if (session.pendingHitl) expirePendingHitl(session)
  }, ttl)
  session.parkTimer.unref?.()
}

/** 到期(或 TTL=0 立即):超时收敛 —— 先落定 expired,再走 cancelled 应答写 omp stdin */
export function expirePendingHitl(session: TerminalSession, immediate = false): void {
  const hitl = session.pendingHitl
  if (!hitl) return
  session.pendingHitl = null
  clearParkTimer(session)
  getHitlRegistry().resolve('omp-dialog', hitl.id, 'expired')
  respondUi(session, { id: hitl.id, cancelled: true })
  pushFrame(session, {
    type: '__terminal_notice',
    level: 'warning',
    message: immediate
      ? `HITL 对话框(${hitl.method} "${hitl.title.slice(0, 40)}")等待时限为 0，已自动取消`
      : `HITL 对话框(${hitl.method} "${hitl.title.slice(0, 40)}")等待超时无人处理,已自动取消`,
  })
}
