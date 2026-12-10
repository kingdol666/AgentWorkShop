/**
 * Manager 的模块级纯工具(行转换 / 运行时键 / 用户名缓存 等),无 this 依赖。
 * 原为 manager.ts 内的模块私有声明,拆分后导出供各分层复用。
 */
import type { A2AArtifact, A2AMessage, ChannelMail, Part } from '../../types/a2a'
import type { AgentInfo } from '../../agents/agent-interface'
import type { ChannelAgentRow, MessageRow, TaskRow } from '../../db/database'
import type { TaskState, WorkspaceTask } from '../../types/task'
import { createLogger } from '../../logger'
import { knownHarnesses } from '../../agents/registry'
import { parseJson } from '../../db/database'
import { randomUUID } from 'node:crypto'
import { userRepository } from '../../../../repositories/user.repository'
import { parseAgentPrefabBinding } from '../../agent-prefabs/service'
import { prefabBindingVersionOf } from '../../db/channel-agent.repo'

export const log = createLogger('workshop.manager')

/** 全部仓储(依赖注入) */
export function instanceToAgentInfo(m: ChannelAgentRow): AgentInfo {
  return {
    id: m.id,
    channelId: m.channelId,
    name: m.name,
    harness: m.harness,
    role: m.role as 'lead' | 'worker',
    agentKind: m.agentKind ?? 'channel_agent',
    config: parseJson<Record<string, unknown>>(m.configJson, {}),
    token: m.token,
    enabled: m.enabled,
    /** 来源 Agent 模板 id(手工成员为 null)。
     *  外部调用方需要它把「模板 → 已部署实例」对上 —— Agent↔节点绑定必须落到实例 id,
     *  而绑定接口只回一个实例 id;不暴露这个字段时调用方只能靠名字猜(实测踩过)。 */
    templateId: m.templateId ?? null,
    prefabBinding: (() => {
      try {
        return parseAgentPrefabBinding(m.prefabBindingJson)
      }
      catch {
        // 损坏绑定不在读面崩溃；runtime 解析会对同一原值 fail closed。
        return null
      }
    })(),
    prefabBindingVersion: prefabBindingVersionOf(m.prefabBindingJson),
    sessionId: m.sessionId ?? null,
    cloneOfAgentId: m.cloneOfAgentId ?? null,
    sessionRole: m.sessionRole ?? null,
  }
}

/** TaskRow → WorkspaceTask(artifacts/history 反序列化) */
export function rowToTask(row: TaskRow): WorkspaceTask {
  return {
    id: row.id,
    channelId: row.channelId,
    parentId: row.parentId ?? undefined,
    assigneeId: row.assigneeId,
    creatorId: row.creatorId ?? '',
    title: row.title,
    description: row.description ?? undefined,
    state: row.state as TaskState,
    progress: row.progress,
    retryCount: row.retryCount,
    artifacts: parseJson<A2AArtifact[]>(row.artifactsJson, []),
    history: parseJson<A2AMessage[]>(row.historyJson, []),
    routeReason: row.routeReason || undefined,
    sourceChatMessageId: row.sourceChatMessageId ?? undefined,
    sourceChatDeliveryId: row.sourceChatDeliveryId ?? undefined,
    closeReason: row.closeReason ?? undefined,
    deadlineAt: row.deadlineAt ?? undefined,
    pausedAt: row.pausedAt ?? undefined,
    pauseReason: row.pauseReason ?? undefined,
    resumeCount: row.resumeCount ?? 0,
    hardDeadlineAt: row.hardDeadlineAt ?? undefined,
    clientTaskId: row.clientTaskId ?? undefined,
    source: row.source,
    projectId: row.projectId ?? undefined,
    projectWorkItemId: row.projectWorkItemId ?? undefined,
    projectAttemptNo: row.projectAttemptNo ?? undefined,
    /** 会话归属（会话驱动任务线/时间线；频道级历史任务为 undefined） */
    sessionId: row.sessionId ?? undefined,
    traceId: row.traceId || undefined,
    // 显式替代关系(整改计划阶段1):host 工具面 precheck 依赖此字段豁免已处置分支
    supersededByTaskId: row.supersededByTaskId || undefined,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  }
}

/** MessageRow → ChannelMail(parts/metadata 反序列化;渠道邮件公开投影) */
export function rowToChannelMail(row: MessageRow): ChannelMail {
  return {
    messageId: row.id,
    taskId: row.taskId,
    fromAgentId: row.fromAgentId,
    toAgentId: row.toAgentId,
    role: row.role as 'ROLE_USER' | 'ROLE_AGENT',
    parts: parseJson<Part[]>(row.partsJson, []),
    metadata: parseJson<Record<string, unknown>>(row.metadataJson, {}),
    state: row.state,
    createdAt: row.createdAt,
    consumedAt: row.consumedAt,
  }
}

/** 基础成员 → 会话 clone id；传入的已是 clone id 则原样返回；不在会话内则 undefined。 */
export function resolveSessionClone(memberMap: Record<string, string>, id: string): string | undefined {
  return memberMap[id] ?? Object.values(memberMap).find(cloneId => cloneId === id)
}

/** 构造 A2AMessage(统一入口);id 显式传入时用之(崩溃重投按确定性 id 去重,阶段2) */
export function buildMessage(
  channelId: string,
  role: 'ROLE_USER' | 'ROLE_AGENT',
  parts: Part[],
  metadata: Record<string, unknown>,
  id?: string,
): A2AMessage {
  return { messageId: id ?? randomUUID(), contextId: channelId, role, parts, metadata }
}

/** 运行时实例复合键(channel, 实例) */
/** channel llm_json 解析(容错;空/坏 JSON 返回 null) */
export function parseChannelLlm(json: string | undefined): { provider?: string, model?: string, effort?: string } | null {
  if (!json) return null
  try {
    const v = JSON.parse(json) as { provider?: string, model?: string, effort?: string }
    if (!v || typeof v !== 'object') return null
    return v
  }
  catch {
    return null
  }
}

export function runtimeKey(channelId: string, agentId: string): string {
  return `${channelId}\u0000${agentId}`
}

/** factory 支持的 harness 集(registry 单一事实源;lead 建成员时校验) */
export const KNOWN_HARNESSES = new Set(knownHarnesses())

/** 全局用户名解析(带 60s 缓存;owner 归属呈现用,解析失败返回 null) */
export const ownerNameCache = new Map<string, { name: string | null, at: number }>()
export function resolveOwnerName(userId: string): string | null {
  const hit = ownerNameCache.get(userId)
  if (hit && Date.now() - hit.at < 60_000) return hit.name
  let name: string | null
  try {
    name = userRepository.findById(userId)?.name ?? null
  }
  catch {
    name = null
  }
  ownerNameCache.set(userId, { name, at: Date.now() })
  return name
}

/** 运行时资源监控:单个 ChannelRuntime 视图 */
