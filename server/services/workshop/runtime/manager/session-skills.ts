import type { DatabaseSync } from 'node:sqlite'
import type { ChannelAgentRow } from '../../db/database/rows'
import { resolveRuntimeForAgent, resolveRuntimeForMember } from '../../agent-prefabs/runtime'
import { runtimeSkillOptions } from '../../skills/native'
import {
  createSessionSkillResolver,
  formatSessionSkillPrompt,
  isSessionSkillReference,
  parseSessionSkillCommand,
  SESSION_SKILL_METADATA,
  SESSION_SKILL_PATH_REQUEST_HASH,
} from '../../skills/invocation'
import type { A2AMessage } from '../../types/a2a'

export function sessionSkillResolver(db: DatabaseSync, agent: string | ChannelAgentRow) {
  const runtime = typeof agent === 'string'
    ? resolveRuntimeForAgent(db, agent, { userInvocation: true })
    : resolveRuntimeForMember(db, agent, { ignoreStoredOverrides: true, userInvocation: true })
  return createSessionSkillResolver(runtimeSkillOptions(runtime))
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
    const exactInvocation = typeof metadata[SESSION_SKILL_PATH_REQUEST_HASH] === 'string'
    const safePrefix = `/skill ${ref.name}\n`
    const command = exactInvocation && part.text.startsWith(safePrefix)
      ? { name: ref.name, args: part.text.slice(safePrefix.length) }
      : parseSessionSkillCommand(part.text)
    if (!command || !('name' in command) || command.name !== ref.name) continue
    const skill = await sessionSkillResolver(db, target.agentId).load(ref)
    return formatSessionSkillPrompt(command, skill)
  }
}
