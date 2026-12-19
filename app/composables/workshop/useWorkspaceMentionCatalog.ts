import { computed, ref, watch, type Ref } from 'vue'
import { apiFetch } from '@/app/composables/workshop/apiClient'
import { apiErrorMessage } from '@/app/utils/api-error'
import { workspaceMentionEntriesPath, type WorkspaceMentionEntry, type WorkspaceMentionSource } from './workspace-mentions'

interface WorkspaceMentionListing {
  entries?: unknown
  truncated?: unknown
}

function parseEntries(value: unknown): WorkspaceMentionEntry[] {
  if (!Array.isArray(value)) return []
  const out: WorkspaceMentionEntry[] = []
  for (const item of value) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue
    const row = item as Record<string, unknown>
    if ((row.kind !== 'file' && row.kind !== 'directory') || typeof row.path !== 'string' || typeof row.name !== 'string') continue
    if (!row.path || row.path.length > 1024 || row.path.startsWith('/') || row.path.includes('..')) continue
    out.push({ name: row.name, path: row.path, kind: row.kind })
  }
  return out
}

export function useWorkspaceMentionCatalog(source: Readonly<Ref<WorkspaceMentionSource | null>>) {
  const entries = ref<WorkspaceMentionEntry[]>([])
  const truncated = ref(false)
  const loading = ref(false)
  const loaded = ref(false)
  const error = ref('')
  let request = 0
  let loadedAt = 0
  const sourceKey = computed(() => source.value ? workspaceMentionEntriesPath(source.value) : '')

  function reset(): void {
    request += 1
    entries.value = []
    truncated.value = false
    loading.value = false
    loaded.value = false
    error.value = ''
    loadedAt = 0
  }

  async function load(force = false): Promise<void> {
    const current = source.value
    if (!current) {
      reset()
      return
    }
    if (loading.value) return
    if (!force && loaded.value && Date.now() - loadedAt < 3000) return
    const version = ++request
    loading.value = true
    error.value = ''
    try {
      const data = await apiFetch<WorkspaceMentionListing>({
        base: '',
        path: workspaceMentionEntriesPath(current),
        retries: 1,
      })
      if (version !== request) return
      entries.value = parseEntries(data?.entries)
      truncated.value = data?.truncated === true
      loaded.value = true
      loadedAt = Date.now()
    }
    catch (err) {
      if (version !== request) return
      entries.value = []
      loaded.value = false
      error.value = apiErrorMessage(err)
    }
    finally {
      if (version === request) loading.value = false
    }
  }

  watch(sourceKey, reset)

  return { entries, truncated, loading, loaded, error, load }
}
