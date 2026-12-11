import { computed, onScopeDispose, ref, shallowReactive, watch } from 'vue'
import type { ChannelSessionPageDto, ChannelSessionSummaryDto } from './useWorkshopApi'

const PAGE_SIZE = 12
const BATCH_SIZE = 4

interface ChannelPage {
  items: ChannelSessionSummaryDto[]
  total: number
  firstPageSize: number
  cursor: string | null
}

export function useWorkspaceSessionPages(
  workspaceId: () => string,
  eligibleChannels: () => string[],
  focusedChannel: () => string | undefined,
  fetchPage: (id: string, query: { limit: number, status: 'all', cursor?: string }) => Promise<{ data?: ChannelSessionPageDto }>,
) {
  const pages = shallowReactive(new Map<string, ChannelPage>())
  const failures = shallowReactive(new Set<string>())
  const busy = ref(false)
  const channelIds = computed(() => [...new Set(eligibleChannels())])
  const channelKey = computed(() => JSON.stringify(channelIds.value))
  const hasMore = computed(() => channelIds.value.some(id =>
    (!pages.has(id) && !failures.has(id)) || !!pages.get(id)?.cursor,
  ))
  let generation = 0
  let initialQueued = false
  let focusedRefreshQueued = false
  let refreshOffset = 0
  let nextOffset = 0

  async function load(ids: string[], append = false): Promise<void> {
    if (!ids.length || busy.value) return
    busy.value = true
    const currentGeneration = generation
    try {
      await Promise.all(ids.map(async (id) => {
        const previous = pages.get(id)
        const cursor = append ? previous?.cursor : undefined
        try {
          const { data } = await fetchPage(id, { limit: PAGE_SIZE, status: 'all', cursor: cursor ?? undefined })
          if (currentGeneration !== generation) return
          if (!data) throw new Error('Missing session page')
          // The endpoint applies visibility before paging. Keep a second check at the render boundary.
          const items = data.items.filter(session => session.canRead && (!session.channelId || session.channelId === id))
          const nextCursor = data.hasMore && data.nextCursor !== cursor ? data.nextCursor : null
          if (append && previous) {
            const seen = new Set(previous.items.map(session => session.id))
            pages.set(id, {
              ...previous,
              items: [...previous.items, ...items.filter(session => !seen.has(session.id))],
              cursor: nextCursor,
              total: data.total,
            })
          }
          else {
            const keepTail = previous && previous.total === data.total && previous.firstPageSize === items.length
              && items.every((session, index) => session.id === previous.items[index]?.id)
            pages.set(id, {
              items: keepTail ? [...items, ...previous.items.slice(items.length)] : items,
              total: data.total,
              firstPageSize: items.length,
              cursor: keepTail ? previous.cursor : nextCursor,
            })
          }
          failures.delete(id)
        }
        catch (error) {
          if (currentGeneration !== generation) return
          const status = (error as { response?: { status?: number } })?.response?.status
          if (status === 401 || status === 403 || status === 404) {
            pages.set(id, { items: [], total: 0, firstPageSize: 0, cursor: null })
            failures.delete(id)
          }
          else {
            failures.add(id)
          }
        }
      }))
    }
    finally {
      busy.value = false
      if (initialQueued) loadInitial()
      if (focusedRefreshQueued) void refresh(true)
    }
  }

  function loadInitial(): void {
    initialQueued = busy.value
    if (busy.value) return
    const focus = focusedChannel()
    const ids = channelIds.value
    const ordered = focus && ids.includes(focus) ? [focus, ...ids.filter(id => id !== focus)] : ids
    const targets = pages.size ? ordered.filter(id => id === focus) : ordered
    void load(targets.filter(id => !pages.has(id) && !failures.has(id)).slice(0, BATCH_SIZE))
  }

  function loadMore(): Promise<void> {
    const missing = channelIds.value.filter(id => !pages.has(id) && !failures.has(id))
    if (missing.length) return load(missing.slice(0, BATCH_SIZE))
    if (busy.value) return Promise.resolve()
    const candidates = channelIds.value.filter(id => pages.get(id)?.cursor)
    if (!candidates.length) return Promise.resolve()
    const offset = nextOffset % candidates.length
    const targets = [...candidates.slice(offset), ...candidates.slice(0, offset)].slice(0, BATCH_SIZE)
    nextOffset = offset + targets.length
    return load(targets, true)
  }

  function retry(): Promise<void> {
    return load([...failures].slice(0, BATCH_SIZE))
  }

  function refresh(focused = false): Promise<void> {
    if (focused) {
      focusedRefreshQueued = busy.value
      const id = focusedChannel()
      return id && channelIds.value.includes(id) ? load([id]) : Promise.resolve()
    }
    if (busy.value) return Promise.resolve()
    const ids = channelIds.value.filter(id => pages.has(id) || failures.has(id))
    if (!ids.length) return Promise.resolve()
    const offset = refreshOffset % ids.length
    const targets = [...ids.slice(offset), ...ids.slice(0, offset)].slice(0, BATCH_SIZE)
    refreshOffset = offset + targets.length
    return load(targets)
  }

  watch([workspaceId, channelKey, focusedChannel], ([ws, key], [previousWs, previousKey]) => {
    if (ws !== previousWs || key !== previousKey) {
      generation++
      for (const id of new Set([...pages.keys(), ...failures])) {
        if (ws === previousWs && channelIds.value.includes(id)) continue
        pages.delete(id)
        failures.delete(id)
      }
      refreshOffset = 0
      nextOffset = 0
    }
    loadInitial()
  }, { immediate: true, flush: 'sync' })
  onScopeDispose(() => {
    generation++
    initialQueued = false
    focusedRefreshQueued = false
  })

  return { pages, failures, busy, hasMore, loadMore, retry, refresh }
}
