export interface CommandItem {
  id: string
  label: string
  description: string
  group: 'commands' | 'skills'
  skill?: { id?: string, name: string, path?: string, source: string, origin?: string }
}

const commandIcons = new Map([
  ['new', 'i-tabler-message-plus'], ['task', 'i-tabler-circle-check'],
  ['goal', 'i-tabler-target-arrow'], ['workflow', 'i-tabler-git-branch'], ['loop', 'i-tabler-repeat'],
  ['context', 'i-tabler-chart-donut'], ['compact', 'i-tabler-minimize'], ['harness', 'i-tabler-cpu'],
  ['model', 'i-tabler-adjustments-horizontal'], ['skill', 'i-tabler-wand'], ['skills', 'i-tabler-books'],
  ['help', 'i-tabler-question-mark'],
])

export function commandIcon(item: Pick<CommandItem, 'id' | 'group'>): string {
  return item.group === 'skills' ? 'i-tabler-wand' : commandIcons.get(item.id) ?? 'i-tabler-command'
}

export function slashSearch(body: string): { query: string, skillsOnly: boolean } | undefined {
  if (!body.startsWith('/') || body.includes('\n') || body.includes('\r')) return
  const term = body.slice(1).toLowerCase()
  if (/^skill[ \t]/.test(term)) return { query: term.slice(6).trim(), skillsOnly: true }
  if (!/\s/.test(term)) return { query: term, skillsOnly: false }
}

export function filterCommands(items: CommandItem[], search: ReturnType<typeof slashSearch>): CommandItem[] {
  if (!search) return []
  const { query, skillsOnly } = search
  return items.filter(item => (!skillsOnly || item.group === 'skills')
    && (!query || [item.label, item.description, item.skill?.source, item.skill?.origin,
      item.skill?.id && 'id:' + item.skill.id].some(value => value?.toLowerCase().includes(query))))
    .sort((a, b) => Number(b.label.slice(1).toLowerCase() === query) - Number(a.label.slice(1).toLowerCase() === query)
      || Number(a.group === 'skills') - Number(b.group === 'skills'))
}

export function skillMessage(skill: NonNullable<CommandItem['skill']>, args: string): string {
  const reference = skill.id ? 'id:' + skill.id : skill.path ? JSON.stringify(skill.path) : skill.name
  return ['/skill ' + reference, args].filter(Boolean).join('\n')
}
