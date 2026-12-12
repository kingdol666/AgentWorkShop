/**
 * Agent 个性化 —— API 形状隔离层(Stream E2 前端)。
 *
 * 服务端(Stream C)并发实现中;契约:
 *   GET  /api/workshop/agent-personalization
 *        → [{ channelId, channelName, agentId, name, role, personalization }]
 *   GET|PATCH /api/workshop/channels/:id/agents/:agentId/personalization
 *        → { agentId, personalization, availableTools: [{ name, label, protected }] }
 * personalization 一律再过共享全量解析器(损坏输入逐字段回退默认值);
 * availableTools 原样透传(protected 工具由服务端裁定,前端只负责锁住开关)。
 * 服务端形状如有微调,只改这一个文件。
 */
import { apiFetch } from '~/composables/workshop/apiClient'
import { parseAgentPersonalization, type AgentPersonalization } from '#shared/agent-personalization'

export interface ManageableAgentRow {
  channelId: string
  channelName: string
  agentId: string
  name: string
  role: string
  personalization: AgentPersonalization
}

export interface AgentToolInfo {
  name: string
  label: string
  protected: boolean
}

export interface AgentPersonalizationPayload {
  agentId: string
  personalization: AgentPersonalization
  availableTools: AgentToolInfo[]
}

function normalizeRow(row: ManageableAgentRow): ManageableAgentRow {
  return {
    channelId: row?.channelId ?? '',
    channelName: row?.channelName ?? '',
    agentId: row?.agentId ?? '',
    name: row?.name ?? '',
    role: row?.role ?? 'worker',
    personalization: parseAgentPersonalization(row?.personalization),
  }
}

export function fetchManageableAgents(): Promise<ManageableAgentRow[]> {
  return apiFetch<ManageableAgentRow[]>({ base: '', path: '/api/workshop/agent-personalization', retries: 1 })
    .then(rows => (Array.isArray(rows) ? rows : []).map(normalizeRow))
}

export function fetchAgentPersonalization(channelId: string, agentId: string): Promise<AgentPersonalizationPayload> {
  return apiFetch<AgentPersonalizationPayload>({
    base: '',
    path: `/api/workshop/channels/${encodeURIComponent(channelId)}/agents/${encodeURIComponent(agentId)}/personalization`,
    retries: 1,
  }).then(payload => ({
    agentId: payload?.agentId ?? agentId,
    personalization: parseAgentPersonalization(payload?.personalization),
    availableTools: Array.isArray(payload?.availableTools) ? payload.availableTools : [],
  }))
}

export function patchAgentPersonalization(channelId: string, agentId: string, personalization: AgentPersonalization): Promise<AgentPersonalizationPayload> {
  return apiFetch<AgentPersonalizationPayload>({
    base: '',
    path: `/api/workshop/channels/${encodeURIComponent(channelId)}/agents/${encodeURIComponent(agentId)}/personalization`,
    init: { method: 'PATCH', body: JSON.stringify(personalization) },
  }).then(payload => ({
    agentId: payload?.agentId ?? agentId,
    personalization: parseAgentPersonalization(payload?.personalization),
    availableTools: Array.isArray(payload?.availableTools) ? payload.availableTools : [],
  }))
}
