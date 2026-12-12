/**
 * GET /api/workshop/hitl/pending?channelId= —— 全局待人工处理快照。
 *
 * 统一视图:omp ask 对话框 + dcw 工具审批 + 各 harness 原生审批/提问
 * (hitl-registry 内存缓存门面)。WebUI 全局徽标与 TUI /hitl 命令共用;
 * 实时增量走 AEP hitl.request/hitl.resolved 帧,本端点为快照对齐/恢复入口。
 *
 * 鉴权(v17,§13.2):
 *  ① 用户 token;
 *  ② Channel 可见性 = listChannelsVisibleTo ∪ listChannelsForUser(遗留公共行只读兼容);
 *  ③ 逐条按**创建时冻结的策略快照**判定可裁决性(requireCanApprove:成员 + owner_only/
 *     any_member + 创建时资格 ∩ 当前资格)—— owner_only 的 Channel 只对 owner/admin 返回,
 *     普通成员看不到也办不了(与 respond 端点的裁决口径完全一致)。
 * 响应形状保持 `{ items }` 不变。
 */
import { getQuery } from 'h3'
import { resolveUser } from '@/server/api/workshop/caller'
import { defineApiHandler } from '@/server/utils/response'
import { getWorkshopManager } from '@/server/plugins/workshop'
import { getHitlRegistry } from '@/server/services/workshop/agents/hitl-registry'
import { canDecideHitlChannel, ensureHitlReconciled, hitlSessionReadable, scheduleHitlPolicy, snapshotOfRow, sweepPhantomHitl } from '@/server/services/workshop/agents/hitl-decision'
import { lineOfHitlItem } from '@/server/services/workshop/agents/hitl-decision/line-of'
import { lineMode } from '@/server/services/workshop/permissions'
import type { AepHitlItem } from '../../../../shared/workshop-protocol'

export default defineApiHandler(async (event) => {
  const user = resolveUser(event)
  const q = getQuery(event)
  const channelId = typeof q.channelId === 'string' ? q.channelId : ''
  // 平台会话过滤：前端选中 session 时只拿该 session 的待批（无参数 = 保持全量）
  const sessionId = typeof q.sessionId === 'string' ? q.sessionId.trim() : ''

  // 重启后第一次触碰 HITL 面:先把上一进程遗留的非终态待办收敛为 failed(绝不自动批准),
  // 避免"死待办"在快照里复活(惰性对账,幂等;插件显式调用等价)。
  ensureHitlReconciled()
  // 幻影清账:DB 残留非终态待办(内存面无对应)置 failed,不再永世悬挂(2026-10-04 实测 9 行)
  sweepPhantomHitl()

  const manager = getWorkshopManager()
  const repo = manager.groupChat.hitl
  const acting = { id: user.id, name: user.name, role: user.role }
  const items = getHitlRegistry()
    .snapshot(channelId || undefined)
    .filter((i: AepHitlItem) => {
      if (!i.channelId) return false
      if (sessionId && i.platformSessionId !== sessionId) return false
      // 权限模型 v3:按条目产线锚点过滤 —— 对该产线无 grant 的用户不在快照中
      // (admin 恒全量;锚点缺失 = 纯协作频道的通用待办,不过滤)
      const chLine = manager.deps.repos.channels.findById(i.channelId)?.lineId
      const itemLine = lineOfHitlItem(i, chLine)
      if (itemLine && user.role !== 'admin' && lineMode(user, itemLine) === 'none') return false
      // session-scoped 待办:读不了该平台会话的用户不进快照(与定向投递/决策同口径)
      if (!hitlSessionReadable(i.channelId, i.platformSessionId, acting)) return false
      // 策略/资格以持久化行为准(创建时冻结);无行(降级登记)按当前 Channel 策略判定
      const row = repo.find(i.kind, i.id)
      return canDecideHitlChannel(i.channelId, acting, {
        policy: scheduleHitlPolicy(i.kind, row, i) ?? row?.policy ?? i.policy,
        snapshot: row ? snapshotOfRow(row) : undefined,
      })
    })
  return { items }
})
