/**
 * 用户工作目录列表（新会话选择器 / 侧栏分组共用）。
 *
 * 仓库层是唯一事实源；前端只缓存本次会话的投影。`useState` 让工作台页面、
 * 侧栏与 Composer 共享同一份列表，创建/删除后统一 refresh。
 */
import { useWorkshopApi, type WorkProjectDto } from './useWorkshopApi'

export function useWorkProjects() {
  const api = useWorkshopApi()
  const items = useState<WorkProjectDto[]>('aw-work-projects', () => [])
  const loading = useState<boolean>('aw-work-projects-loading', () => false)
  const loaded = useState<boolean>('aw-work-projects-loaded', () => false)
  const error = useState<string>('aw-work-projects-error', () => '')

  async function refresh(): Promise<void> {
    if (typeof window === 'undefined') return
    loading.value = true
    error.value = ''
    try {
      const { data } = await api.listWorkProjects()
      items.value = data?.items ?? []
      loaded.value = true
    }
    catch {
      error.value = 'load-failed'
    }
    finally {
      loading.value = false
    }
  }

  async function create(input: { path: string, name?: string }): Promise<WorkProjectDto | null> {
    const { data } = await api.createWorkProject(input)
    if (!data) return null
    const project: WorkProjectDto = { ...data, updatedAt: new Date().toISOString(), lastUsedAt: null }
    items.value = [project, ...items.value.filter(item => item.id !== project.id)]
    return project
  }

  async function remove(id: string): Promise<void> {
    await api.deleteWorkProject(id)
    items.value = items.value.filter(item => item.id !== id)
  }

  return { items, loading, loaded, error, refresh, create, remove }
}
