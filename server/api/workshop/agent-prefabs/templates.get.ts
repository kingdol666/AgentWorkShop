/**
 * GET /api/workshop/agent-prefabs/templates — 只读内置 AgentPrefab 模板目录。
 * 返回草稿供 UI 预填；不会自动创建、发布或绑定到任何 Channel/会话。
 */
import { getQuery } from 'h3'
import { defineApiHandler } from '../../../utils/response'
import { resolveUser } from '../caller'
import { listPrefabTemplates } from '../../../services/workshop/agent-prefabs/templates'

export default defineApiHandler((event) => {
  resolveUser(event)
  const q = getQuery(event)
  const locale = q.locale === 'en' ? 'en' : 'zh'
  return { items: listPrefabTemplates(locale).map(item => ({
    templateId: item.templateId,
    title: item.title,
    description: item.description,
    draft: item.draft,
  })) }
})
