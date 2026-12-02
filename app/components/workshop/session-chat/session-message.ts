/**
 * 会话消息分类/渲染辅助（纯函数，供 SessionThread 使用）。
 */
import type { ChannelMessageDto } from '@/app/composables/workshop/useWorkshopApi'

export type SessionMessageKind
  = | 'human'
    | 'task-assign'
    | 'task-result'
    | 'task-system'
    | 'agent-reply'
    | 'agent'
    | 'system'

export function metaOf(m: ChannelMessageDto): Record<string, unknown> {
  return (m.metadata && typeof m.metadata === 'object') ? m.metadata as Record<string, unknown> : {}
}

export function metaString(m: ChannelMessageDto, key: string): string {
  const value = metaOf(m)[key]
  return typeof value === 'string' ? value : ''
}

export function kindOf(m: ChannelMessageDto): SessionMessageKind {
  const meta = metaOf(m)
  if (meta['x-aw-task-result'] === 'true') return 'task-result'
  const taskKind = meta['x-aw-task-kind']
  if (taskKind === 'assign') return 'task-assign'
  if (typeof taskKind === 'string' && taskKind) return 'task-system'
  if (meta['x-aw-system']) return 'system'
  if (m.fromAgentId) return (meta['x-aw-relayed'] === 'true' || meta['x-aw-in-reply-to']) ? 'agent-reply' : 'agent'
  return 'human'
}

export function textOf(m: ChannelMessageDto): string {
  return (Array.isArray(m.parts) ? m.parts : [])
    .map(part => part?.text ?? '')
    .filter(Boolean)
    .join('\n')
    .trim()
}

export function taskIdOf(m: ChannelMessageDto): string {
  return m.taskId ?? metaString(m, 'x-aw-task-id')
}

export function humanSenderOf(m: ChannelMessageDto): string {
  const label = metaString(m, 'x-aw-from-label') || metaString(m, 'x-aw-to-label')
  if (!label || label.startsWith('owner:') || label.startsWith('user:')) return '成员'
  return label
}

export function isSystemKind(kind: SessionMessageKind): boolean {
  return kind === 'system' || kind === 'task-system'
}
