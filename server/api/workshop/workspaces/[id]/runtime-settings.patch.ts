/**
 * PATCH /api/workshop/workspaces/:id/runtime-settings —— 工作区运行时设置(R33 B1)。
 * body 为严格 partial { memory?, knowledge?, instructions? },与存量值合并后整体持久化;
 * instructions.text ≤ 4000 且过乱码护栏;启用指令但正文空白 → 400。
 * 写 ops-audit(与 channels/:id/memory-access-mode 同风格,失败不影响设置)。
 */
import { getRouterParam, readBody, setResponseHeader } from 'h3'
import { z } from 'zod'
import {
  WORKSPACE_INSTRUCTIONS_MAX_CHARS,
  WORKSPACE_KNOWLEDGE_MODES,
  WORKSPACE_MEMORY_MODES,
  parseWorkspaceSettings,
  workspaceKnowledgeLibraryName,
} from '@/shared/workspace-settings'
import { resolveUser } from '../../caller'
import { getWorkshopManager } from '../../../../plugins/workshop'
import { createWorkspaceSettingsRepo } from '../../../../services/workshop/db/workspace-settings.repo'
import { workspaceKnowledgeLibraryStatus } from '../../../../services/workshop/plugins/workspace-knowledge-bridge'
import { recordOps } from '../../../../services/workshop/ops/ops'
import { AppError } from '../../../../utils/errors'
import { defineApiHandler } from '../../../../utils/response'
import { assertNotMojibake } from '../../../../utils/mojibake-guard'

const schema = z.object({
  memory: z.object({ mode: z.enum(WORKSPACE_MEMORY_MODES) }).strict().optional(),
  knowledge: z.object({ enabled: z.boolean(), mode: z.enum(WORKSPACE_KNOWLEDGE_MODES) }).strict().optional(),
  instructions: z.object({ enabled: z.boolean(), text: z.string().max(WORKSPACE_INSTRUCTIONS_MAX_CHARS) }).strict().optional(),
}).strict()

export default defineApiHandler(async (event) => {
  setResponseHeader(event, 'Cache-Control', 'private, no-store')
  const user = resolveUser(event)
  const workspaceId = getRouterParam(event, 'id') ?? ''
  const repo = createWorkspaceSettingsRepo(getWorkshopManager().deps.db)
  const stored = repo.getOwned(workspaceId, user.id)
  if (!stored) throw new AppError(404, 'NOT_FOUND', 'Workspace 不存在')
  const parsed = schema.safeParse(await readBody(event))
  if (!parsed.success) {
    throw new AppError(400, 'VALIDATION_ERROR', '仅可设置 memory.mode / knowledge(enabled,mode) / instructions(enabled,text≤4000)')
  }
  const patch = parsed.data
  if (patch.instructions) {
    assertNotMojibake(patch.instructions.text, { source: '工作区指令' })
    if (patch.instructions.enabled && !patch.instructions.text.trim()) {
      throw new AppError(400, 'VALIDATION_ERROR', '启用工作区指令时正文不能为空白')
    }
  }
  const settings = repo.updateOwned(workspaceId, user.id, parseWorkspaceSettings({
    memory: { ...stored.memory, ...(patch.memory ?? {}) },
    knowledge: { ...stored.knowledge, ...(patch.knowledge ?? {}) },
    instructions: { ...stored.instructions, ...(patch.instructions ?? {}) },
  }))
  if (!settings) throw new AppError(404, 'NOT_FOUND', 'Workspace 不存在')
  try {
    recordOps({
      actor: user.id,
      actorName: user.name,
      actorKind: 'user',
      action: 'workspace.runtime_settings.update',
      kind: 'system',
      targetKind: 'workspace',
      targetId: workspaceId,
      summary: `工作区运行设置更新(memory=${settings.memory.mode}, knowledge=${settings.knowledge.enabled ? settings.knowledge.mode : 'off'}, instructions=${settings.instructions.enabled ? 'on' : 'off'})`,
    })
  }
  catch { /* 审计失败不影响设置 */ }
  const name = workspaceKnowledgeLibraryName(workspaceId)
  return {
    workspaceId,
    settings,
    knowledgeLibrary: { name, ...(await workspaceKnowledgeLibraryStatus({ workspaceId, name })) },
  }
})
