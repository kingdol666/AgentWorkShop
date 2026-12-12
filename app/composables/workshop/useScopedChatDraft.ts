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

export function requestChatDraftFocus(app: object, scope: string): void {
  pendingFocus.set(app, scope)
}

/** Only the next opened session can inherit focus from an explicit first send. */
export function consumeChatDraftFocus(app: object, scope: string | undefined): boolean {
  const requested = pendingFocus.get(app)
  pendingFocus.delete(app)
  return requested !== undefined && requested === scope
}

/** Only textarea content and its routing intent belong here; files remain local to their composer. */
export function useScopedChatDraft<T extends { text: string }>(app: object, key: Readonly<Ref<string | undefined>>, defaults: T) {
  let store = stores.get(app)
  if (!store) {
    store = shallowReactive(new Map<string, object>())
    stores.set(app, store)
  }
  const drafts = store
  const get = (scope: string | undefined): T => (scope ? drafts.get(scope) as T | undefined : undefined) ?? defaults
  function set(scope: string, value: T): void {
    if (Object.keys(defaults).every(field => Object.is(value[field as keyof T], defaults[field as keyof T]))) drafts.delete(scope)
    else drafts.set(scope, value)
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
