import { getRouterParam, readBody } from 'h3'
import { requireAdmin } from '@/server/api/workshop/caller'
import { defineApiHandler } from '@/server/utils/response'
import { AppError, ErrorCodes } from '@/server/utils/errors'
import { listPromptNames, promptsDir } from '@/server/services/workshop/prompts/loader'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'

const NAME_RE = /^(mode-(auto|manual|observe)|rsi-loop(?:\.en)?|[a-z0-9][a-z0-9-]{0,63})$/

export default defineApiHandler(async (event) => {
  const admin = requireAdmin(event)
  const name = getRouterParam(event, 'name') ?? ''
  if (!NAME_RE.test(name)) throw new AppError(400, ErrorCodes.VALIDATION_ERROR, `非法提示词名称: ${name}`)
  const existing = new Set(listPromptNames())
  if (!existing.has(name) && !name.startsWith('mode-')) {
    throw new AppError(404, ErrorCodes.NOT_FOUND, `提示词文件不存在: ${name}.md(只能修改已有文件或 mode-* 模式提示词)`)
  }
  const body = (await readBody(event) ?? {}) as { content?: unknown }
  const content = typeof body.content === 'string' ? body.content : ''
  if (content.length > 200_000) throw new AppError(400, ErrorCodes.VALIDATION_ERROR, '提示词内容过长')
  writeFileSync(join(promptsDir(), `${name}.md`), content, 'utf8')
  return { name, saved: true, by: admin.id }
})
