/**
 * R33 Stream E2 contract tests — new standalone settings/workbench components.
 *
 * Source-level assertions in the `settings-navigation.test.ts` style:
 *  - the two new settings panes are registered and searchable;
 *  - every literal t() key used by the new/edited files resolves in BOTH locales;
 *  - the six new namespaces exist with en/zh key parity and no vue-i18n special
 *    characters (@, |, unbalanced braces) outside {p0}/{p1} placeholders;
 *  - honest-UI pins: knowledge library shows the real error / "not created yet",
 *    webhook test shows the real result, no email option anywhere;
 *  - destructive/sensitive transitions confirm in place (agent switch, editor close,
 *    workspace settings close) and cancel sends no request;
 *  - the exact API paths per feature stay inside their one composable.
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { matchesSettingsSearch, settingsGroups } from '../app/components/settings/settings-navigation'
import en from '../i18n/locales/en'
import zh from '../i18n/locales/zh-CN'

const src = (rel: string): string => readFileSync(new URL(`../${rel}`, import.meta.url), 'utf8')

const files = {
  pane: 'app/components/settings/AgentPersonalizationPane.vue',
  editor: 'app/components/settings/AgentPersonalizationEditor.vue',
  prefs: 'app/components/settings/NotificationPrefsPane.vue',
  wsModal: 'app/components/workshop/workbench/WorkspaceSettingsModal.vue',
  bell: 'app/components/workshop/console/WorkbenchNotificationBell.vue',
  search: 'app/components/workshop/MessageSearchResults.vue',
  memberModal: 'app/components/workshop/lanes/EditMemberModal.vue',
  schedules: 'app/pages/workshop/schedules.vue',
  settingsPage: 'app/pages/settings.vue',
  navigation: 'app/components/settings/settings-navigation.ts',
  notifications: 'app/components/workshop/NotificationCenter.vue',
  apiWs: 'app/composables/workshop/workspace-runtime-settings.ts',
  apiPersonalization: 'app/composables/workshop/agent-personalization-api.ts',
  apiPrefs: 'app/composables/workshop/notification-prefs-api.ts',
  apiSearch: 'app/composables/workshop/message-search-api.ts',
}

const NEW_NAMESPACES = [
  'agentPersonalization',
  'notificationPrefs',
  'workspaceRuntimeSettings',
  'messageSearch',
  'scheduleOnce',
  'workbenchNotifications',
] as const

type LocaleNode = Record<string, unknown>

function flatKeys(node: LocaleNode, prefix = ''): string[] {
  return Object.entries(node).flatMap(([k, v]) =>
    typeof v === 'object' && v !== null ? flatKeys(v as LocaleNode, `${prefix}${k}.`) : [`${prefix}${k}`])
}

function flatGet(node: LocaleNode, key: string): unknown {
  let cur: unknown = node
  for (const part of key.split('.')) {
    if (typeof cur !== 'object' || cur === null) return undefined
    cur = (cur as LocaleNode)[part]
  }
  return cur
}

function messagesOf(node: LocaleNode, prefix = ''): string[] {
  return Object.entries(node).flatMap(([k, v]) =>
    typeof v === 'object' && v !== null ? messagesOf(v as LocaleNode, `${prefix}${k}.`) : [String(v)])
}

// Reuse the repo's own t()-key extraction pattern (scripts/_i18n-verify-keys.mjs).
const T_KEY_RE = /(?:[.$]t|\bt)\(\s*['"]([a-zA-Z0-9_.]+)['"]/g

test('the two new panes are registered in the right groups and searchable in both languages', () => {
  assert.ok(settingsGroups.capabilities.includes('agents'))
  assert.ok(settingsGroups.personal.includes('notifications'))
  for (const labels of [[en.agentPersonalization.tab], [zh.agentPersonalization.tab]]) {
    assert.ok(matchesSettingsSearch('个性化', 'capabilities', 'agents', labels as readonly string[]))
    assert.ok(matchesSettingsSearch('personalization', 'capabilities', 'agents', labels as readonly string[]))
  }
  for (const labels of [[en.notificationPrefs.tab], [zh.notificationPrefs.tab]]) {
    assert.ok(matchesSettingsSearch('webhook', 'personal', 'notifications', labels as readonly string[]))
    assert.ok(matchesSettingsSearch('通知', 'personal', 'notifications', labels as readonly string[]))
  }
  const page = src(files.settingsPage)
  assert.match(page, /key: 'notifications', icon: '[^']+', label: 'notificationPrefs\.tab', pane: NotificationPrefsPane/)
  assert.match(page, /key: 'agents', icon: '[^']+', label: 'agentPersonalization\.tab', pane: AgentPersonalizationPane/)
})

test('the six new namespaces exist in both locales with full key parity', () => {
  for (const ns of NEW_NAMESPACES) {
    for (const locale of [en, zh] as LocaleNode[]) {
      assert.ok(flatGet(locale, ns), `namespace ${ns} missing`)
    }
    assert.deepEqual(
      flatKeys(en[ns] as LocaleNode).sort(),
      flatKeys(zh[ns] as LocaleNode).sort(),
      `key parity mismatch in ${ns}`,
    )
  }
  // 'schedule' notification type metadata (NotificationCenter + workbench bell)
  for (const locale of [en, zh] as LocaleNode[]) {
    assert.ok(flatGet(locale, 'notifications.typeSchedule'))
    assert.ok(flatGet(locale, 'workbenchNotifications.typeSchedule'))
  }
})

test('new namespace messages carry no vue-i18n special characters outside p0/p1 placeholders', () => {
  for (const ns of NEW_NAMESPACES) {
    for (const locale of [en, zh] as LocaleNode[]) {
      for (const message of messagesOf(locale[ns] as LocaleNode)) {
        assert.ok(!message.includes('@'), `raw @ in ${ns}: ${message}`)
        assert.ok(!message.includes('|'), `raw | in ${ns}: ${message}`)
        const withoutPlaceholders = message.replace(/\{p[01]\}/g, '')
        assert.ok(!/[{}]/.test(withoutPlaceholders), `unbalanced brace in ${ns}: ${message}`)
      }
    }
  }
  // No email option anywhere in the new UI surfaces. The one allowed mention is the
  // honest "there is no email channel" statement in notificationPrefs.notConfigured.
  for (const [localeName, locale] of [['en', en], ['zh', zh]] as const) {
    for (const ns of NEW_NAMESPACES) {
      const mentioning = messagesOf(locale[ns] as LocaleNode).filter(message => /email|邮件/i.test(message))
      const expected = ns === 'notificationPrefs' ? 1 : 0
      assert.equal(mentioning.length, expected, `email mentions in ${localeName}.${ns}: ${mentioning.join(' | ')}`)
    }
    const notConfigured = String(flatGet(locale, 'notificationPrefs.notConfigured'))
    assert.match(notConfigured, /email|邮件/i)
  }
})

test('every literal t() key in the new/edited files resolves in both locales', () => {
  const used = new Set<string>()
  for (const file of Object.values(files)) {
    for (const m of src(file).matchAll(T_KEY_RE)) used.add(m[1])
  }
  assert.ok(used.size > 50)
  const missing: string[] = []
  for (const key of used) {
    if (flatGet(en, key) === undefined) missing.push(`en: ${key}`)
    if (flatGet(zh, key) === undefined) missing.push(`zh: ${key}`)
  }
  assert.deepEqual(missing, [])
})

test('dynamic per-mode keys exist for the workspace settings radios', () => {
  for (const locale of [en, zh] as LocaleNode[]) {
    for (const mode of ['inherit', 'workspace', 'disabled']) {
      assert.ok(flatGet(locale, `workspaceRuntimeSettings.memoryModes.${mode}`))
      assert.ok(flatGet(locale, `workspaceRuntimeSettings.memoryModes.${mode}Desc`))
    }
    for (const mode of ['inherit', 'workspace']) {
      assert.ok(flatGet(locale, `workspaceRuntimeSettings.knowledgeModes.${mode}`))
      assert.ok(flatGet(locale, `workspaceRuntimeSettings.knowledgeModes.${mode}Desc`))
    }
  }
})

test('AgentPersonalizationEditor is a reusable save/dirty editor with accessible controls', () => {
  const source = src(files.editor)
  // Exposed contract for both hosts (settings pane + member modal).
  assert.match(source, /defineExpose\(\{ dirty, save, reload: load \}\)/)
  assert.match(source, /emit\('saved'\)/)
  // Data through the isolated composable, full-object PATCH.
  assert.match(source, /fetchAgentPersonalization\(/)
  assert.match(source, /patchAgentPersonalization\(/)
  // Custom instructions: labelled textarea bound to the shared 4000-char limit with a counter.
  assert.match(source, /AGENT_CUSTOM_INSTRUCTIONS_MAX_CHARS/)
  assert.match(source, /id="ap-instructions-text"/)
  assert.match(source, /for="ap-instructions-text"/)
  // Switches are real role="switch" inputs with labels/accessible names.
  assert.match(source, /role="switch"/)
  assert.match(source, /id="ap-instructions-on"/)
  assert.match(source, /id="ap-memory"/)
  assert.match(source, /id="ap-knowledge"/)
  // Protected tools are locked (checked + disabled + reason), never sent as disabled.
  assert.match(source, /:disabled="tool\.protected"/)
  assert.match(source, /agentPersonalization\.toolLocked/)
  // Load failures render the real error with a retry, never a fake success.
  assert.match(source, /loadError\.value = apiErrorMessage\(/)
  assert.match(source, /role="alert"/)
})

test('the personalization pane confirms agent switches in place when dirty', () => {
  const source = src(files.pane)
  assert.match(source, /editorRef\.value\?\.dirty/)
  assert.match(source, /Modal\.confirm\(/)
  assert.match(source, /agentPersonalization\.switchDirtyTitle/)
  assert.match(source, /okType: 'danger'/)
  assert.match(source, /cancelText: t\('common\.cancel'\)/)
  assert.match(source, /aria-current/)
})

test('EditMemberModal embeds the editor as a personalization section with a close guard', () => {
  const source = src(files.memberModal)
  assert.match(source, /import AgentPersonalizationEditor from '@\/app\/components\/settings\/AgentPersonalizationEditor\.vue'/)
  assert.match(source, /agentPersonalization\.sectionTitle/)
  // Guarded close: X / ESC / mask / cancel all go through requestClose; cancel sends nothing.
  assert.match(source, /@cancel="requestClose"/)
  assert.match(source, /personalizationEditor\.value\?\.dirty/)
  assert.match(source, /agentPersonalization\.closeDirtyTitle/)
  // Explicit save inside the section (not folded into the member OK button).
  assert.match(source, /:channel-id="channelId"/)
  assert.match(source, /:agent-id="editForm\.agentId"/)
})

test('WorkspaceSettingsModal renders the three sections with honest library status and guarded close', () => {
  const source = src(files.wsModal)
  assert.match(source, /defineProps<\{\s*workspaceId: string\s*workspaceName: string\s*\}>\(\)/)
  assert.match(source, /\(e: 'close'\): void/)
  // Sections: instructions (switch + textarea + counter), memory radios, knowledge (switch + mode + library status).
  assert.match(source, /id="wrs-instructions-text"/)
  assert.match(source, /name="wrs-memory-mode"/)
  assert.match(source, /id="wrs-knowledge-on"/)
  assert.match(source, /name="wrs-knowledge-mode"/)
  // Turning memory off does not delete saved memories (product copy pinned).
  assert.match(source, /workspaceRuntimeSettings\.memoryKeepNote/)
  // Honest library status: document count, real error, or "not created yet" — never a fake ready.
  assert.match(source, /libraryDocCount/)
  assert.match(source, /libraryNotCreated/)
  assert.match(source, /if \(lib\.error\) return lib\.error/)
  // "Create now" surfaces the real result; failures stay visible.
  assert.match(source, /ensureWorkspaceKnowledgeLibrary\(/)
  assert.match(source, /ensureError\.value = apiErrorMessage\(/)
  // Dirty close confirms in place; cancel does not close and sends nothing. Save is explicit and,
  // like any Save/Cancel dialog, closes the dialog once the server confirmed the write.
  assert.match(source, /@cancel="requestClose"/)
  assert.match(source, /workspaceRuntimeSettings\.closeDirtyTitle/)
  assert.match(source, /:ok-button-props="\{ disabled: !canSave \}"/)
  assert.match(source, /message\.success\(t\('workspaceRuntimeSettings\.saved'\)\)\s*\n\s*\/\/[^\n]*\n\s*closeModal\(\)/)
})

test('WorkbenchNotificationBell reuses the notification store and emits open for jumps', () => {
  const source = src(files.bell)
  assert.match(source, /useNotificationsStore\(\)/)
  assert.match(source, /hostNotifications\(\)/)
  assert.match(source, /notifications\.markRead\(\{ id: n\.id \}\)/)
  assert.match(source, /notifications\.markRead\(\{ all: true \}\)/)
  // Schedule type metadata + jump affordance; payload carries workspace/channel/session.
  assert.match(source, /schedule: \{ icon: 'i-tabler-clock-check', tone: 'sched' \}/)
  assert.match(source, /workbenchNotifications\.typeSchedule/)
  assert.match(source, /emit\('open', payload\)/)
  assert.match(source, /workspaceId: workspace\?\.id \?\? null/)
  // Icon-only bell has an accessible name.
  assert.match(source, /:aria-label="\$t\('workbenchNotifications\.bellTitle'/)
})

test('notification menus collapse when the command palette opens or the window is resized', () => {
  const palette = src('app/components/workshop/CommandPalette.vue')
  const overlay = src('app/composables/workshop/useCollapsibleOverlay.ts')
  // The palette is a modal overlay: it announces opening instead of leaving stale menus under its mask
  // (a menu left open at desktop coordinates also ends up off-screen once the viewport narrows).
  assert.match(palette, /watch\(open, \(isOpen\) => \{\s*if \(isOpen\) window\.dispatchEvent\(new Event\(PALETTE_OPEN_EVENT\)\)/)
  assert.match(overlay, /window\.addEventListener\('resize', collapse\)/)
  assert.match(overlay, /window\.addEventListener\(PALETTE_OPEN_EVENT, collapse\)/)
  assert.match(overlay, /window\.removeEventListener\('resize', collapse\)/)
  assert.match(overlay, /window\.removeEventListener\(PALETTE_OPEN_EVENT, collapse\)/)
  for (const file of [files.bell, files.notifications]) {
    assert.match(src(file), /useCollapseOnOverlayAndResize\(\(\) => \{\s*open\.value = false\s*\}\)/, `${file} must collapse its menu`)
  }
})

test('NotificationCenter type metadata knows the schedule type', () => {
  const source = src(files.notifications)
  // 'schedule' 已是 shared 协议类型的成员:通知面直接以协议类型为键,不在组件里各自并集
  assert.match(src('shared/workshop-protocol.ts'), /export type AepNotificationType = [^\n]*\| 'schedule'/)
  assert.match(source, /type NotificationCenterType = AepNotificationType\r?\n/)
  assert.match(src(files.bell), /type BellNotificationType = AepNotificationType\r?\n/)
  assert.match(source, /schedule: \{ icon: 'i-tabler-clock-check', tone: 'sched' \}/)
  assert.match(source, /schedule: t\('notifications\.typeSchedule'\)/)
})

test('MessageSearchResults debounces, guards the 2-char minimum, and never uses v-html', () => {
  const source = src(files.search)
  assert.match(source, /MIN_QUERY_CHARS = 2/)
  assert.match(source, /DEBOUNCE_MS = 300/)
  assert.match(source, /searchMessages\(/)
  assert.match(source, /emit\('open', \{ channelId: hit\.channel\?\.id \?\? '', sessionId: hit\.sessionId \}\)/)
  assert.match(source, /messageSearch\.loadMore/)
  assert.doesNotMatch(source, /v-html/)
  // Empty and error states are explicit.
  assert.match(source, /messageSearch\.empty/)
  assert.match(source, /role="alert"/)
})

test('NotificationPrefsPane keeps in-app always on, tests webhooks honestly, and offers no email', () => {
  const source = src(files.prefs)
  // No email control of any kind (no email transport exists); the only email mention
  // is the honest "no email channel" statement surfaced via notificationPrefs.notConfigured.
  assert.doesNotMatch(source, /type="email"|np-email|emailNotify|邮件通知/i)
  // In-app is a disabled, checked switch (not a preference).
  assert.match(source, /id="np-in-app-on"/)
  assert.match(source, /checked\s*\n\s*disabled/)
  assert.match(source, /notificationPrefs\.notConfigured/)
  // Test shows the real outcome, including request-level failures.
  assert.match(source, /testNotificationWebhook\(\)/)
  assert.match(source, /testResult\.value = \{ ok: false, error: apiErrorMessage\(err\) \}/)
  assert.match(source, /notificationPrefs\.testFailedReason/)
  assert.match(source, /patchNotificationPrefs\(/)
})

test('schedules page supports once/done, maps D3 error codes through i18n, and deep-links the session', () => {
  const source = src(files.schedules)
  // The once/done shape lives in the shared DTO (one declaration for page and API wrappers);
  // the page must not keep a private widening or a cast over the typed API.
  const dto = src('app/composables/workshop/useWorkshopApi.ts')
  assert.match(dto, /export type ScheduleMode = 'interval' \| 'daily' \| 'once'/)
  assert.match(dto, /runAt\?: string \| null/)
  assert.match(dto, /sessionId\?: string \| null/)
  assert.match(source, /type ScheduleCreateBody, type ScheduleDto, type ScheduleMode, type ScheduleRunDto/)
  assert.doesNotMatch(source, /as unknown as \{\s*createSchedule/)
  assert.match(source, /body\.runAt = runAt/)
  assert.match(source, /toISOString\(\)/)
  assert.match(source, /Date\.now\(\) \+ 60_000/)
  assert.match(source, /365 \* 86_400_000/)
  assert.match(source, /scheduleOnce\.stateDone/)
  assert.match(source, /if \(s\.state === 'done'\) return/)
  // Error codes via i18n, everything else stays the real server text.
  assert.match(source, /if \(code === 'SCHEDULE_RUNNING'\) return t\('scheduleOnce\.errScheduleRunning'\)/)
  assert.match(source, /if \(code === 'CHANNEL_BUSY'\) return t\('scheduleOnce\.errChannelBusy'\)/)
  assert.match(source, /return apiErrorMessage\(e\)/)
  // Session link navigates by URL (guarded page path), only when the API provides sessionId.
  assert.match(source, /openScheduleSession/)
  assert.match(source, /if \(!s\.sessionId\) return/)
  assert.match(source, /query: \{ channel: s\.channelId, session: s\.sessionId \}/)
  // Run-now stays available for done schedules (only running blocks it).
  assert.match(source, /:disabled="\(record as ScheduleDto\)\.state === 'running'"\s*:title="t\('sched\.runNowTitle'\)"/)
})

test('API shapes stay isolated in one composable per feature with the contract paths', () => {
  const apiWs = src(files.apiWs)
  assert.match(apiWs, /#shared\/workspace-settings/)
  assert.match(apiWs, /\/api\/workshop\/workspaces\/\$\{encodeURIComponent\(workspaceId\)\}\/runtime-settings/)
  assert.match(apiWs, /\/runtime-settings\/knowledge-library/)
  assert.match(apiWs, /documentCount/)
  assert.match(apiWs, /error: typeof payload\?\.knowledgeLibrary\?\.error === 'string' \? payload\.knowledgeLibrary\.error : null/)

  const apiPersonalization = src(files.apiPersonalization)
  assert.match(apiPersonalization, /#shared\/agent-personalization/)
  assert.match(apiPersonalization, /\/api\/workshop\/agent-personalization/)
  assert.match(apiPersonalization, /\/agents\/\$\{encodeURIComponent\(agentId\)\}\/personalization/)
  assert.match(apiPersonalization, /availableTools/)

  const apiPrefs = src(files.apiPrefs)
  assert.match(apiPrefs, /\/api\/workshop\/notification-prefs/)
  assert.match(apiPrefs, /\/notification-prefs\/test/)
  assert.match(apiPrefs, /\{ ok, status\?, error\? \}|ok: res\?\.ok === true/)

  const apiSearch = src(files.apiSearch)
  assert.match(apiSearch, /\/api\/workshop\/search\/messages/)
  assert.match(apiSearch, /new URLSearchParams\(\{ q: opts\.q \}\)/)
  assert.match(apiSearch, /nextCursor/)
})
