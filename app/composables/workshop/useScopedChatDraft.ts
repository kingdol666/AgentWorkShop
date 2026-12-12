import { computed, shallowReactive, type Ref } from 'vue'

interface ChatDraftScope {
  userId?: string
  path: string
  workspaceId: unknown
  channelId: string
  /** Omit for New Chat; a missing established session must never fall into that slot. */
  sessionId?: string
  workProjectId?: string | null
}

export function chatDraftKey({ userId, path, workspaceId, channelId, sessionId, workProjectId }: ChatDraftScope): string | undefined {
  if (!userId || !path || typeof workspaceId !== 'string' || !workspaceId || !channelId || sessionId === '') return
  const target = sessionId === undefined ? ['new', workProjectId ?? null] : ['session', sessionId]
  return JSON.stringify([userId, path, workspaceId, channelId, ...target])
}

// One memory store per Nuxt app: survives component unmount, but is not serialized
// into the Nuxt payload (or any browser storage) and is never shared across SSR requests.
const stores = new WeakMap<object, Map<string, object>>()
const pendingFocus = new WeakMap<object, string>()

/** LRU 上限:按"最近一次写入"排序淘汰,防止长会话里作用域无限增长(内存 Only,量小但要不设上限) */
export const CHAT_DRAFT_SCOPES_CAP = 30

function storeFor(app: object): Map<string, object> {
  let store = stores.get(app)
  if (!store) {
    store = shallowReactive(new Map<string, object>())
    stores.set(app, store)
  }
  return store
}

/**
 * Map 保持插入序:先删再写回队尾 = 标记为最近使用;超过上限时从队头淘汰,
 * 活动作用域(当前 key)永不淘汰 —— 挪到队尾后继续淘汰下一个。
 * 只在写入路径调用(get 在 computed 求值期执行,触发响应式会造成自递归)。
 */
function touchAndEvict(drafts: Map<string, object>, scope: string, active: string | undefined): void {
  const value = drafts.get(scope)
  if (value !== undefined) {
    drafts.delete(scope)
    drafts.set(scope, value)
  }
  let guard = drafts.size
  while (drafts.size > CHAT_DRAFT_SCOPES_CAP && guard-- > 0) {
    const oldest = drafts.keys().next().value as string
    if (oldest === active) {
      const kept = drafts.get(oldest)!
      drafts.delete(oldest)
      drafts.set(oldest, kept)
      continue
    }
    drafts.delete(oldest)
  }
}

export function requestChatDraftFocus(app: object, scope: string): void {
  pendingFocus.set(app, scope)
}

/** Only the next opened session can inherit focus from an explicit first send. */
export function consumeChatDraftFocus(app: object, scope: string | undefined): boolean {
  const requested = pendingFocus.get(app)
  pendingFocus.delete(app)
  return requested !== undefined && requested === scope
}

/**
 * 作用域整体重键(如选定工作项目后 workProjectId 参与键):把旧作用域的草稿
 * 原样搬到新作用域(可见文本与 @/skill/task 意图都不丢),旧条目即被抛弃。
 * 附件从不进入这份 store,因此无须也无法随迁。
 */
export function moveChatDraftScope(app: object, from: string | undefined, to: string | undefined, active: string | undefined): void {
  if (!from || !to || from === to) return
  const drafts = stores.get(app)
  if (!drafts) return
  const existing = drafts.get(from)
  if (existing === undefined) return
  drafts.delete(from)
  drafts.set(to, existing)
  touchAndEvict(drafts, to, active)
}

/** Only textarea content and its routing intent belong here; files remain local to their composer. */
export function useScopedChatDraft<T extends { text: string }>(app: object, key: Readonly<Ref<string | undefined>>, defaults: T) {
  const drafts = storeFor(app)
  const get = (scope: string | undefined): T => (scope ? drafts.get(scope) as T | undefined : undefined) ?? defaults
  function set(scope: string, value: T): void {
    if (Object.keys(defaults).every(field => Object.is(value[field as keyof T], defaults[field as keyof T]))) drafts.delete(scope)
    else {
      drafts.set(scope, value)
      touchAndEvict(drafts, scope, key.value)
    }
  }

  function field<K extends keyof T>(name: K) {
    return computed<T[K]>({
      get: () => get(key.value)[name],
      set: (value) => {
        const scope = key.value
        if (scope && !Object.is(get(scope)[name], value)) set(scope, { ...get(scope), [name]: value })
      },
    })
  }

  // Capture both the scope and this revision. A completion after navigation can
  // clear what was sent, but it can never overwrite text edited in the meantime.
  function captureClear(patch: Partial<T>) {
    const scope = key.value
    const submitted = get(scope)
    return () => {
      if (scope && get(scope) === submitted) set(scope, { ...submitted, ...patch })
    }
  }

  return { field, captureClear }
}
