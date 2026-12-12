/**
 * Workspace 运行时设置 —— API 形状隔离层(Stream E2 前端)。
 *
 * 服务端(Stream B)并发实现中;这里只按契约收口三个调用:
 *   GET|PATCH /api/workshop/workspaces/:id/runtime-settings
 *   POST      /api/workshop/workspaces/:id/runtime-settings/knowledge-library
 * 响应统一 `{ workspaceId, settings, knowledgeLibrary: { name, ready, documentCount, error } }`。
 * settings 一律再过一遍共享的全量解析器(损坏输入逐字段回退默认值),
 * 知识库状态**原样透传** —— 未就绪必须带着真实 error 呈现,绝不伪装成功。
 * 服务端形状如有微调,只改这一个文件。
 */
import { apiFetch } from '~/composables/workshop/apiClient'
import { parseWorkspaceSettings, type WorkspaceSettings } from '#shared/workspace-settings'

export interface WorkspaceKnowledgeLibraryStatus {
  name: string
  ready: boolean
  documentCount: number | null
  error: string | null
}

export interface WorkspaceRuntimeSettingsPayload {
  workspaceId: string
  settings: WorkspaceSettings
  knowledgeLibrary: WorkspaceKnowledgeLibraryStatus
}

function normalize(payload: WorkspaceRuntimeSettingsPayload): WorkspaceRuntimeSettingsPayload {
  return {
    workspaceId: payload?.workspaceId ?? '',
    settings: parseWorkspaceSettings(payload?.settings),
    knowledgeLibrary: {
      name: payload?.knowledgeLibrary?.name ?? '',
      ready: payload?.knowledgeLibrary?.ready === true,
      documentCount: typeof payload?.knowledgeLibrary?.documentCount === 'number' ? payload.knowledgeLibrary.documentCount : null,
      error: typeof payload?.knowledgeLibrary?.error === 'string' ? payload.knowledgeLibrary.error : null,
    },
  }
}

export function fetchWorkspaceRuntimeSettings(workspaceId: string): Promise<WorkspaceRuntimeSettingsPayload> {
  return apiFetch<WorkspaceRuntimeSettingsPayload>({
    base: '',
    path: `/api/workshop/workspaces/${encodeURIComponent(workspaceId)}/runtime-settings`,
    retries: 1,
  }).then(normalize)
}

export function patchWorkspaceRuntimeSettings(workspaceId: string, settings: WorkspaceSettings): Promise<WorkspaceRuntimeSettingsPayload> {
  return apiFetch<WorkspaceRuntimeSettingsPayload>({
    base: '',
    path: `/api/workshop/workspaces/${encodeURIComponent(workspaceId)}/runtime-settings`,
    init: { method: 'PATCH', body: JSON.stringify(settings) },
  }).then(normalize)
}

/** 立即创建/认领 Workspace 知识库;失败时抛出真实错误(由调用方如实呈现)。 */
export function ensureWorkspaceKnowledgeLibrary(workspaceId: string): Promise<{ knowledgeLibrary: WorkspaceKnowledgeLibraryStatus }> {
  return apiFetch<{ knowledgeLibrary: WorkspaceKnowledgeLibraryStatus }>({
    base: '',
    path: `/api/workshop/workspaces/${encodeURIComponent(workspaceId)}/runtime-settings/knowledge-library`,
    init: { method: 'POST' },
  }).then(res => ({
    knowledgeLibrary: {
      name: res?.knowledgeLibrary?.name ?? '',
      ready: res?.knowledgeLibrary?.ready === true,
      documentCount: typeof res?.knowledgeLibrary?.documentCount === 'number' ? res.knowledgeLibrary.documentCount : null,
      error: typeof res?.knowledgeLibrary?.error === 'string' ? res.knowledgeLibrary.error : null,
    },
  }))
}
