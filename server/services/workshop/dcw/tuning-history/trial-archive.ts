import { z } from 'zod'

// Caller-supplied cross-batch evidence is never a ledger entry or a source of instructions.
export const trialArchiveSchema = z.array(z.object({
  id: z.string().min(1).max(80).regex(/^[A-Za-z0-9._:-]+$/),
  value: z.number().finite(),
  verdict: z.enum(['keep', 'rollback', 'uncertain']),
  at: z.string().max(40).datetime({ offset: true }).optional(),
}).strict()).max(50).refine(rows => new Set(rows.map(row => row.id)).size === rows.length, {
  message: '外部历史每次试调应有唯一来源 ID，不能重复计数。',
})

export type TrialArchiveEntry = z.infer<typeof trialArchiveSchema>[number]

/** One parameter, common units. Quote row numbers, never interpolate untrusted ID text. */
export function summarizeTrialArchive(archive: readonly TrialArchiveEntry[]): string {
  const rows = trialArchiveSchema.parse(archive)
  if (!rows.length) return '未附外部试调清单。'
  const groups = new Map<number, { keep: number, rollback: number, uncertain: number, rows: number[] }>()
  for (const [i, row] of rows.entries()) {
    const group = groups.get(row.value) ?? { keep: 0, rollback: 0, uncertain: 0, rows: [] }
    group[row.verdict]++
    group.rows.push(i + 1)
    groups.set(row.value, group)
  }
  return [
    `外部试调清单（仅本次输入 ${rows.length} 条，按来源 ID 唯一计数，正文提及不另计）。处置不等于改善、已部署或本线可用，禁止直接迁移。`,
    ...[...groups].sort(([a], [b]) => a - b).map(([value, g]) =>
      `设定 ${value}：${g.rows.length} 次，保留 ${g.keep}、回退 ${g.rollback}、未决 ${g.uncertain}（原始行 ${g.rows.join(',')}）`),
  ].join('\n')
}
