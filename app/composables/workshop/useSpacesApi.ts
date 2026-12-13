/**
 * 资料空间 API（R34）：空间 CRUD、资料上传/重解析/删除、会话选择器。
 * 统一走 $http（Bearer + envelope 解包）；错误提示由拦截器统一处理。
 */
export interface SpaceCountsDto { total: number, ready: number, parsing: number, failed: number }

export interface SpaceDto {
  id: string
  ownerUserId: string
  workspaceId: string
  workspaceName: string
  name: string
  description: string
  visibility: 'private' | 'workspace'
  isDefault: boolean
  createdAt: string
  updatedAt: string
  counts: SpaceCountsDto
}

export interface SpaceDocumentDto {
  id: string
  spaceId: string
  name: string
  mime: string
  ext: string
  sizeBytes: number
  status: 'pending' | 'parsing' | 'ready' | 'failed'
  errorCode: string | null
  errorDetail: string | null
  chunkCount: number
  charCount: number
  pageCount: number
  createdAt: string
  refBase?: string
}

export interface SessionSpacesDto {
  bound: boolean
  sessionId: string
  workspaceId: string | null
  shared: boolean
  droppedPrivate: number
  defaultSpaceId: string | null
  effectiveSpaceIds: string[]
  spaces: Array<SpaceDto & { effective: boolean, selectable: boolean }>
}

export interface UploadOutcomeDto {
  document: SpaceDocumentDto
  jobId: string | null
  deduped: boolean
  parsed: boolean
}

export function useSpacesApi() {
  const http = useHttp()
  return {
    listSpaces: (workspaceId?: string) =>
      http.get<{ data: { spaces: SpaceDto[], defaultSpaceId: string | null } }>('/workshop/spaces', workspaceId ? { workspaceId } : undefined),
    createSpace: (body: { workspaceId: string, name: string, description?: string, visibility?: 'private' | 'workspace' }) =>
      http.post<{ data: SpaceDto }>('/workshop/spaces', body),
    getSpace: (spaceId: string) => http.get<{ data: SpaceDto }>(`/workshop/spaces/${spaceId}`),
    patchSpace: (spaceId: string, body: { name?: string, description?: string, visibility?: 'private' | 'workspace' }) =>
      http.patch<{ data: SpaceDto }>(`/workshop/spaces/${spaceId}`, body),
    deleteSpace: (spaceId: string) => http.delete<{ data: { ok: boolean } }>(`/workshop/spaces/${spaceId}`),
    setDefaultSpace: (spaceId: string) => http.post<{ data: SpaceDto }>(`/workshop/spaces/${spaceId}/default`, {}),
    listDocuments: (spaceId: string) =>
      http.get<{ data: { documents: SpaceDocumentDto[] } }>(`/workshop/spaces/${spaceId}/documents`),
    uploadDocument: (spaceId: string, file: File) => {
      const form = new FormData()
      form.append('file', file, file.name)
      return http.post<{ data: UploadOutcomeDto }>(`/workshop/spaces/${spaceId}/documents`, form, {
        headers: { 'Content-Type': 'multipart/form-data' },
        timeout: 120_000,
      })
    },
    deleteDocument: (spaceId: string, docId: string) =>
      http.delete<{ data: { ok: boolean } }>(`/workshop/spaces/${spaceId}/documents/${docId}`),
    reparseDocument: (spaceId: string, docId: string) =>
      http.post<{ data: { document: SpaceDocumentDto, jobId: string } }>(`/workshop/spaces/${spaceId}/documents/${docId}/reparse`, {}),
    listChunks: (spaceId: string, docId: string) =>
      http.get<{ data: { document: { id: string, name: string, status: string, chunkCount: number }, chunks: Array<{ chunkIndex: number, headingPath: string, pageFrom: number | null, pageTo: number | null, content: string, ref: string, tokenCount: number }> } }>(`/workshop/spaces/${spaceId}/documents/${docId}/chunks`),
    sessionSpaces: (channelId: string, sessionId: string) =>
      http.get<{ data: SessionSpacesDto }>(`/workshop/channels/${channelId}/sessions/${sessionId}/spaces`),
    saveSessionSpaces: (channelId: string, sessionId: string, spaceIds: string[]) =>
      http.put<{ data: SessionSpacesDto }>(`/workshop/channels/${channelId}/sessions/${sessionId}/spaces`, { spaceIds }),
  }
}
