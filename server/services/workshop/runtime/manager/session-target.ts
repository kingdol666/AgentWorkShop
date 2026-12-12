/**
 * 会话人工消息的 @ 寻址（纯函数，无 IO）。
 *
 * 语义：会话消息缺省投给 lead 的 clone；但人类在正文里 @ 了某个成员实例时，
 * 意图就是"让这个成员回答"。旧实现一律投 lead —— worker 收不到直呼，只能等
 * lead 转派任务，任务结束后时间线也看不到面向人类的回复（实测 2026-11-29：
 * 「人类@worker → worker 完成 → 会话消息流无回复」）。
 *
 * 匹配规则保持确定性（不做模糊推断，避免误投）：
 *  - 只认本会话成员：clone 名，以及基础成员名（映射到其 clone）；
 *  - 多个 @ 取正文中最靠前的一个；同位置取更长名字（"A·session·1" 胜过 "A"）；
 *  - 找不到 → null，调用方回落 lead。
 */

export interface SessionMentionCandidate {
  /** 投递目标（session clone 的 channelAgent id） */
  agentId: string
  /** 可被 @ 的名字（clone 名或基础成员名） */
  name: string
}

export interface SessionMemberRowLike {
  id: string
  name: string
  enabled?: number
}

/** @名字命中必须是完整词：命中名后紧跟的字符不得再是名字字符（"@Alice2" 不命中 "Alice"） */
function mentionIndex(body: string, name: string): number {
  const pattern = `@${name}`
  let from = 0
  while (from <= body.length) {
    const index = body.indexOf(pattern, from)
    if (index < 0) return -1
    const after = index + pattern.length
    const next = body[after]
    // 名字字符（字母/数字/下标/各语言文字）继续延伸 = 更长的另一个名字,不是本次命中。
    if (next === undefined || !/[\p{L}\p{N}_]/u.test(next)) return index
    from = after
  }
  return -1
}

/** 文本里最早 @ 到的会话成员（无命中返回 null） */
export function pickSessionMentionTarget(
  text: string,
  candidates: SessionMentionCandidate[],
): SessionMentionCandidate | null {
  const body = String(text ?? '')
  if (!body.includes('@')) return null
  let best: { index: number, nameLength: number, candidate: SessionMentionCandidate } | null = null
  for (const candidate of candidates) {
    const name = String(candidate.name ?? '').trim()
    if (!name) continue
    const index = mentionIndex(body, name)
    if (index < 0) continue
    if (!best || index < best.index || (index === best.index && name.length > best.nameLength)) {
      best = { index, nameLength: name.length, candidate }
    }
  }
  return best?.candidate ?? null
}

/** 文本里全部命中的会话成员（按出现位置排序、去重；任务模式用于多目标 fail-closed）。 */
export function pickSessionMentionTargets(
  text: string,
  candidates: SessionMentionCandidate[],
): SessionMentionCandidate[] {
  const body = String(text ?? '')
  if (!body.includes('@')) return []
  const hits: Array<{ index: number, candidate: SessionMentionCandidate }> = []
  const seen = new Set<string>()
  for (const candidate of candidates) {
    const name = String(candidate.name ?? '').trim()
    if (!name) continue
    const index = mentionIndex(body, name)
    if (index < 0 || seen.has(candidate.agentId)) continue
    seen.add(candidate.agentId)
    hits.push({ index, candidate })
  }
  return hits.sort((a, b) => a.index - b.index).map(hit => hit.candidate)
}

/** 文本是否 @ 了某个会话人类成员（用于区分“人类闲聊”与“默认发给 Leader”）。 */
export function mentionsSessionHuman(text: string, humanNames: readonly string[]): boolean {
  const body = String(text ?? '')
  if (!body.includes('@')) return false
  return humanNames.some((name) => {
    const trimmed = String(name ?? '').trim()
    return trimmed.length > 0 && body.includes(`@${trimmed}`)
  })
}

/**
 * memberMap（baseAgentId → cloneId）+ 成员行 → 候选名册。
 * 只收录启用中的 clone；基础成员名也映射到其 clone（人类常按基础名直呼）。
 */
export function sessionMentionCandidates(
  rows: SessionMemberRowLike[],
  memberMap: Record<string, string>,
): SessionMentionCandidate[] {
  const byId = new Map(rows.map(row => [row.id, row]))
  const out = new Map<string, SessionMentionCandidate>()
  const push = (agentId: string, name?: string): void => {
    const clone = byId.get(agentId)
    if (!clone || clone.enabled === 0) return
    const resolved = String(name ?? clone.name ?? '').trim()
    if (!resolved) return
    out.set(`${agentId}\u0000${resolved}`, { agentId, name: resolved })
  }
  for (const [baseId, cloneId] of Object.entries(memberMap ?? {})) {
    if (!cloneId) continue
    push(cloneId)
    const base = byId.get(baseId)
    if (base && base.id !== cloneId) push(cloneId, base.name)
  }
  return [...out.values()]
}
