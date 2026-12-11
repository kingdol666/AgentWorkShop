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
import en from '../i18n/locales/en'
import zh from '../i18n/locales/zh-CN'

const page = readFileSync(new URL('../app/pages/settings.vue', import.meta.url), 'utf8')
const desktopTabs = Object.values(settingsGroups).flat()
const webTabs = desktopTabs.filter(tab => tab !== 'desktop')

test('all three translated groups point only to implemented panes', () => {
  assert.deepEqual(settingsGroups, {
    basic: ['appearance', 'runtime', 'desktop'],
    agent: ['prefabs', 'skills', 'mcp'],
    data: ['archives', 'system'],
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
  assert.ok(matchesSettingsSearch('  ＳＫＩＬＬＳ  ', 'agent', 'skills', [zh.settings.skillsTab]))
  assert.ok(matchesSettingsSearch('技能', 'agent', 'skills', [en.settings.skillsTab]))
  assert.ok(matchesSettingsSearch('服务器 MCP', 'agent', 'mcp', [en.settings.mcpTab]))
  assert.ok(matchesSettingsSearch('数据与统计', 'data', 'archives', [en.settings.archivesTab]))
  assert.ok(matchesSettingsSearch('', 'basic', 'appearance', []))
  assert.equal(matchesSettingsSearch('外部 MCP', 'agent', 'skills', []), false)
  assert.equal(matchesSettingsSearch('sync', 'data', 'system', []), false)
  assert.match(page, /settings\.navigationNoResults/)
})

test('focus wraps across the filtered tab order in either orientation', () => {
  const tabs = ['appearance', 'skills', 'archives'] as const
  assert.equal(getSettingsTabFocus(tabs, 'appearance', 'ArrowUp', false), 'archives')
  assert.equal(getSettingsTabFocus(tabs, 'appearance', 'ArrowDown', false), 'skills')
  assert.equal(getSettingsTabFocus(tabs, 'archives', 'ArrowRight', true), 'appearance')
  assert.equal(getSettingsTabFocus(tabs, 'archives', 'ArrowLeft', true), 'skills')
  assert.equal(getSettingsTabFocus(tabs, 'skills', 'Home', true), 'appearance')
  assert.equal(getSettingsTabFocus(tabs, 'skills', 'End', false), 'archives')
  assert.equal(getSettingsTabFocus(tabs, 'appearance', 'ArrowDown', true), undefined)
  assert.equal(getSettingsTabFocus(tabs, 'appearance', 'Enter', false), undefined)
  assert.equal(getSettingsTabFocus([], 'appearance', 'ArrowUp', false), undefined)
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
  assert.match(page, /:to="\{ path: route\.path, query: \{ \.\.\.returnContext, tab: tab\.key \} \}"/)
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
