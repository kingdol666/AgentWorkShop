/**
 * POST /api/workshop/spaces/:spaceId/documents —— 上传资料（multipart，字段 file）。
 * 25 MiB/文件、200 份/空间、2 GiB/空间；sha256 去重；小文本同步解析，其余入队。
 */
import { getHeader, getRouterParam, readMultipartFormData, setResponseStatus } from 'h3'
import { resolveUser } from '@/server/api/workshop/caller'
import { getWorkshopManager } from '@/server/plugins/workshop'
import { createSpacesRepo } from '@/server/services/workshop/spaces/repo'
import { ingestSpaceUpload, sanitizeUploadName } from '@/server/services/workshop/spaces/service'
import { SPACE_MAX_FILE_BYTES } from '@/server/services/workshop/spaces/storage'
import { AppError } from '@/server/utils/errors'
import { defineApiHandler } from '@/server/utils/response'

export default defineApiHandler(async (event) => {
  const user = resolveUser(event)
  const spaceId = getRouterParam(event, 'spaceId') ?? ''
  const declared = Number(getHeader(event, 'content-length') ?? 0)
  // 只接受带 Content-Length 的上传：chunked 传输会绕过体积预检并整包缓冲。
  if (!Number.isFinite(declared) || declared <= 0) {
    throw new AppError(411, 'LENGTH_REQUIRED', '上传必须携带 Content-Length')
  }
  if (declared > SPACE_MAX_FILE_BYTES + 1024 * 1024) {
    throw new AppError(413, 'SPACE_FILE_TOO_LARGE', '单个文件不能超过 25 MiB')
  }
  const parts = await readMultipartFormData(event)
  const file = parts?.find(part => part.name === 'file' && part.filename)
  if (!file?.data) throw new AppError(400, 'FILE_REQUIRED', '缺少 file 字段')
  if (file.data.byteLength > SPACE_MAX_FILE_BYTES) {
    throw new AppError(413, 'SPACE_FILE_TOO_LARGE', '单个文件不能超过 25 MiB')
  }
  const db = getWorkshopManager().deps.db
  const repo = createSpacesRepo(db)
  const outcome = await ingestSpaceUpload(db, repo, user.id, spaceId, {
    name: sanitizeUploadName(file.filename),
    mime: file.type || 'application/octet-stream',
    bytes: file.data,
  })
  setResponseStatus(event, 201)
  return outcome
})
