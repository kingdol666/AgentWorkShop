/**
 * GET /api/workshop/users/directory?q=&limit=10
 * 会话邀请的用户目录：只返回 active 用户的 id/name（不暴露 email/token/角色）。
 * 需要登录；q 至少 2 字符，最多 10 条，防止枚举全量用户。
 */
import { getQuery } from 'h3'
import { z } from 'zod'
import { resolveUser } from '@/server/api/workshop/caller'
import { defineApiHandler } from '@/server/utils/response'
import { zValidator } from '@/server/utils/validate'
import { userRepository } from '@/server/repositories/user.repository'

const schema = z.object({
  q: z.string().trim().min(2).max(64),
  limit: z.coerce.number().int().min(1).max(10).default(10),
})

export default defineApiHandler(async (event) => {
  resolveUser(event)
  const q = await zValidator(schema)(getQuery(event))
  const page = userRepository.list({ page: 1, pageSize: q.limit, keyword: q.q })
  return page.items
    .filter(user => user.status === 'active')
    .map(user => ({ id: user.id, name: user.name }))
})
