import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import {
  buildWorkbenchReturn,
  getSettingsTabFocus,
  hasDesktopSettingsBridge,
  matchesSettingsSearch,
  resolveSettingsTab,
  settingsGroups,
  workbenchReturnFromRoute,
} from '../app/components/settings/settings-navigation'
import { normalizeReadingDensity, readingDensities } from '../app/composables/useUiPreferences'
import en from '../i18n/locales/en'
import zh from '../i18n/locales/zh-CN'

const page = readFileSync(new URL('../app/pages/settings.vue', import.meta.url), 'utf8')
const appearance = readFileSync(new URL('../app/components/settings/AppearancePane.vue', import.meta.url), 'utf8')
const app = readFileSync(new URL('../app/app.vue', import.meta.url), 'utf8')
const css = readFileSync(new URL('../app/assets/css/main.css', import.meta.url), 'utf8')
const desktopTabs = Object.values(settingsGroups).flat()
const webTabs = desktopTabs.filter(tab => tab !== 'desktop')

test('all three translated groups point only to implemented panes', () => {
  // R33 Stream E2 adds `notifications` (personal) and `agents` (capabilities); the pin tracks the registry.
  assert.deepEqual(settingsGroups, {
    personal: ['appearance', 'notifications', 'archives'],
    capabilities: ['prefabs', 'agents', 'memory', 'skills', 'mcp'],
    admin: ['runtime', 'system', 'desktop'],
  })
  for (const { settings } of [en, zh]) {
    assert.deepEqual(Object.keys(settings.navigationGroups), Object.keys(settingsGroups))
    assert.ok(settings.navigationNoResults)
    assert.ok(settings.navigationSearch)
    assert.ok(settings.navigationReturn)
  }
  const paneKeys = [...page.matchAll(/\{ key: '([^']+)', icon: '[^']+', label: '[^']+', pane: \w+Pane \}/g)].map(match => match[1])
  assert.deepEqual(paneKeys.sort(), [...desktopTabs].sort())
})

test('navigation search matches Chinese, English, and mixed terms', () => {
  assert.ok(matchesSettingsSearch('  ＳＫＩＬＬＳ  ', 'capabilities', 'skills', [zh.settings.skillsTab]))
  assert.ok(matchesSettingsSearch('技能', 'capabilities', 'skills', [en.settings.skillsTab]))
  assert.ok(matchesSettingsSearch('服务器 MCP', 'capabilities', 'mcp', [en.settings.mcpTab]))
  assert.ok(matchesSettingsSearch('会话 history', 'personal', 'archives', [en.settings.archivesTab]))
  assert.ok(matchesSettingsSearch('阅读密度 compact', 'personal', 'appearance', []))
  assert.ok(matchesSettingsSearch('此浏览器', 'personal', 'appearance', [en.settings.theme]))
  assert.ok(matchesSettingsSearch('on this browser', 'personal', 'appearance', [zh.settings.theme]))
  assert.ok(matchesSettingsSearch('', 'personal', 'appearance', []))
  assert.equal(matchesSettingsSearch('外部 MCP', 'capabilities', 'skills', []), false)
  assert.equal(matchesSettingsSearch('sync', 'admin', 'system', []), false)
  assert.match(page, /settings\.navigationNoResults/)
})

test('desktop focus wraps through filtered results; narrow navigation uses a native picker', () => {
  const tabs = ['appearance', 'skills', 'archives'] as const
  assert.equal(getSettingsTabFocus(tabs, 'appearance', 'ArrowUp'), 'archives')
  assert.equal(getSettingsTabFocus(tabs, 'archives', 'ArrowDown'), 'appearance')
  assert.equal(getSettingsTabFocus(tabs, 'skills', 'Home'), 'appearance')
  assert.equal(getSettingsTabFocus(tabs, 'skills', 'End'), 'archives')
  assert.equal(getSettingsTabFocus(tabs, 'appearance', 'ArrowRight'), undefined)
  assert.equal(getSettingsTabFocus(tabs, 'appearance', 'Enter'), undefined)
  assert.equal(getSettingsTabFocus([], 'appearance', 'ArrowUp'), undefined)
  assert.match(page, /<select\s+id="settings-section"/)
  assert.match(page, /<optgroup\s+v-for="group in visibleGroups"/)
})

test('reading density is normalized, translated, and wired to the inherited CSS token', () => {
  assert.deepEqual(readingDensities, ['comfortable', 'compact'])
  for (const option of readingDensities) {
    assert.equal(normalizeReadingDensity(option), option)
    for (const { settings } of [en, zh]) assert.ok(settings.readingDensity[option])
  }
  for (const invalid of [undefined, null, '', 'COMPACT', true, ['compact']]) {
    assert.equal(normalizeReadingDensity(invalid), 'comfortable')
  }
  assert.match(app, /'data-reading-density': readingDensity/)
  assert.match(css, /:root\s*\{[^}]*--aw-reading-gap:\s*16px/)
  assert.match(css, /html\[data-reading-density='compact'\]\s*\{\s*--aw-reading-gap:\s*8px/)
  assert.match(appearance, /id="settings-density"\s+v-model="selectedDensity"/)
  assert.match(appearance, /selectedDensity = computed\(\{ get: \(\) => readingDensity\.value, set: setReadingDensity \}\)/)
})

test('the active route tab, not focus or search, mounts panes', () => {
  const url = new URL('http://localhost/settings?tab=skills')
  assert.equal(resolveSettingsTab(url.searchParams.get('tab'), webTabs), 'skills')
  for (const key of desktopTabs) assert.equal(resolveSettingsTab(key, desktopTabs), key)
  for (const invalid of [undefined, null, '', ['skills'], 'constructor', 'sync']) {
    assert.equal(resolveSettingsTab(invalid, webTabs), 'appearance')
  }
  assert.match(page, /resolveSettingsTab\(route\.query\.tab, tabs\.value\.map/)
  assert.match(page, /watch\(activeTab, \(key\) => \{\s*if \(key\) mountedPanes\.add\(key\)/)
  assert.match(page, /v-if="mountedPanes\.has\(tab\.key\)"/)
  assert.match(page, /return \{ path: route\.path, query: \{ \.\.\.returnContext\.value, tab: key \} \}/)
  assert.match(page, /:to="tabRoute\(tab\.key\)"/)
  assert.match(page, /router\.push\(tabRoute\(key\)\)/)
})

test('the desktop deep link requires a complete Electron bridge', () => {
  assert.equal(resolveSettingsTab('desktop', webTabs), 'appearance')
  assert.equal(resolveSettingsTab('desktop', desktopTabs), 'desktop')
  const bridge = { available: true, get() {}, set() {}, action() {}, onState() {} }
  assert.equal(hasDesktopSettingsBridge(bridge), true)
  for (const missing of [undefined, {}, { available: true }, { ...bridge, available: 'true' }, { ...bridge, onState: undefined }]) {
    assert.equal(hasDesktopSettingsBridge(missing), false)
  }
  assert.match(page, /desktopAvailable\.value = hasDesktopSettingsBridge/)
})

test('workbench return links rebuild a known internal route from checked IDs', () => {
  const fields = { returnWorkspace: 'work-01', returnChannel: 'line_2', returnSession: 'sess-3' }
  assert.deepEqual(buildWorkbenchReturn(fields), {
    path: '/workshop/w/work-01',
    query: { channel: 'line_2', session: 'sess-3' },
  })
  assert.equal(buildWorkbenchReturn({ returnWorkspace: 'work-01' }).path, '/workshop/w/work-01')
  for (const returnWorkspace of ['https://example.com', '//example.com', '..', 'x/y', 'x\\y', '%2f', 'x?y', 'x#y', 'x\n', ['work-01'], null, 'x'.repeat(129)]) {
    assert.deepEqual(buildWorkbenchReturn({ ...fields, returnWorkspace }), { path: '/workshop' })
  }
  assert.deepEqual(buildWorkbenchReturn({ returnTo: '//example.com' }), { path: '/workshop' })
  assert.deepEqual(buildWorkbenchReturn({ ...fields, returnChannel: ['line_2'] }), { path: '/workshop' })
  assert.deepEqual(buildWorkbenchReturn({ ...fields, returnSession: 'x/y' }), { path: '/workshop' })
  assert.deepEqual(buildWorkbenchReturn({ returnWorkspace: 'work-01', returnSession: 'sess-3' }), { path: '/workshop' })
})

test('old workbench-to-settings links inherit only the structured route context', () => {
  const from = { path: '/workshop/w/work-01', params: { wsId: 'work-01' }, query: { channel: 'line_2', session: 'sess-3', returnTo: '//example.com' } }
  assert.deepEqual(workbenchReturnFromRoute({ tab: 'skills' }, from), {
    returnWorkspace: 'work-01', returnChannel: 'line_2', returnSession: 'sess-3',
  })
  assert.equal(workbenchReturnFromRoute({ returnWorkspace: 'other-workbench' }, from), undefined)
  assert.equal(workbenchReturnFromRoute({ tab: 'skills' }, { ...from, path: '/projects/work-01' }), undefined)
  assert.equal(workbenchReturnFromRoute({ tab: 'skills' }, { ...from, query: { channel: 'line/2' } }), undefined)
})
