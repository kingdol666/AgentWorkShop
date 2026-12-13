/**
 * 每回合资料空间清单（有界注入）：只给空间名/文档数/解析状态/少量文件名，
 * 不给正文（正文必须经 kb_space_search 且带引用）。无生效空间 → 空串（零注入）。
 */
import type { ResolvedSpaceScope } from './scope'
import type { SpacesRepo } from './repo'

export const MANIFEST_MAX_SPACES = 8
export const MANIFEST_MAX_FILENAMES = 3

/** 清单是"数据"不是指令：名称/文件名压成单行并截断，避免换行/控制符做提示注入。 */
function safeLabel(text: string, max: number): string {
  const flat = [...text].filter((ch) => {
    const code = ch.codePointAt(0) ?? 0
    return code >= 0x20 && code !== 0x7f && code !== 0x2028 && code !== 0x2029
  }).join('').replace(/[`]/g, '\'').replace(/\s+/g, ' ').trim()
  return flat.length > max ? `${flat.slice(0, max)}…` : flat
}

export function spaceManifestForScope(repo: SpacesRepo, scope: ResolvedSpaceScope): string {
  const spaces = scope.effective.slice(0, MANIFEST_MAX_SPACES)
  if (spaces.length === 0) return ''
  const lines: string[] = ['已挂载资料空间（正文未预加载；需要资料内容时调用 kb_space_search）:']
  for (const space of spaces) {
    const counts = repo.counts(space.id, scope.ownerUserId)
    const state = counts.parsing > 0 ? `解析中 ${counts.parsing}` : counts.failed > 0 ? `失败 ${counts.failed}` : '就绪'
    const names = repo.listDocuments(space.id, scope.ownerUserId, { limit: MANIFEST_MAX_FILENAMES })
      .filter(doc => doc.status === 'ready')
      .map(doc => safeLabel(doc.name, 120))
    const defaultMark = space.isDefault ? ' · 默认' : ''
    lines.push(`- ${safeLabel(space.name, 80)}（id=${space.id} · 就绪 ${counts.ready}/${counts.total} · ${state}${defaultMark}）`)
    if (names.length > 0) lines.push(`  文件: ${names.join('、')}`)
  }
  if (scope.shared) lines.push('注意: 本会话已共享，私有资料空间不会参与检索。')
  lines.push('引用格式: [space:<spaceId>/doc:<docId>#c<chunkIndex>]；没有检索结果时不得编造引用。')
  return lines.join('\n')
}
