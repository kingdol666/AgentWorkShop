import type { DatabaseSync } from 'node:sqlite'
import { resolveRuntimeForAgent } from '../../agent-prefabs/runtime'
import {
  createSessionSkillResolver,
  formatSessionSkillPrompt,
  isSessionSkillReference,
  parseSessionSkillCommand,
  SESSION_SKILL_METADATA,
} from '../../skills/invocation'
import type { A2AMessage } from '../../types/a2a'

export function sessionSkillResolver(db: DatabaseSync, agentId: string) {
  const runtime = resolveRuntimeForAgent(db, agentId)
  return createSessionSkillResolver({ managedSkillIds: runtime?.resolution.skillIds ?? [] })
}

export async function resolveSessionSkillPrompt(
  db: DatabaseSync,
  target: { channelId: string, agentId: string, sessionId: string },
  msg: A2AMessage,
): Promise<string | undefined> {
  const metadata = msg.metadata
  const ref = metadata?.[SESSION_SKILL_METADATA]
  if (!isSessionSkillReference(ref) || msg.role !== 'ROLE_USER' || msg.contextId !== target.channelId
    || metadata?.['x-aw-session-id'] !== target.sessionId || metadata['x-aw-target-agent'] !== target.agentId
    || typeof metadata['x-aw-from-user-id'] !== 'string' || metadata['x-aw-from-agent']) return

  for (const part of msg.parts) {
    if (!('text' in part)) continue
    const command = parseSessionSkillCommand(part.text)
    if (command?.name !== ref.name) continue
    const skill = await sessionSkillResolver(db, target.agentId).load(ref)
    return formatSessionSkillPrompt(command, skill)
  }
}
