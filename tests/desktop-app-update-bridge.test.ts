// Desktop↔app bridge contract: the auto-update switch lives only in the
// Electron shell, and the app UI may only touch the whitelisted surface.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import {
  APP_ACTIONS,
  APP_CHANNELS,
  APP_SETTING_KEYS,
  DEFAULT_SETTINGS,
  isAppAction,
  isAppSetting,
  isRevealToken,
  normalizeSettings,
} from '../desktop/chrome/contract.mjs'

const root = join(fileURLToPath(new URL('.', import.meta.url)), '..')
const read = rel => readFileSync(join(root, rel), 'utf8')

test('auto update defaults to off and normalizes as a boolean', () => {
  assert.equal(DEFAULT_SETTINGS.autoUpdate, false)
  assert.equal(normalizeSettings(undefined).autoUpdate, false)
  assert.equal(normalizeSettings({ autoUpdate: true }).autoUpdate, true)
  // Non-boolean junk never enables auto-download.
  assert.equal(normalizeSettings({ autoUpdate: 'yes' }).autoUpdate, false)
  assert.equal(normalizeSettings({ autoUpdate: 1 }).autoUpdate, false)
  // Other settings keep their own defaults when only autoUpdate is set.
  assert.equal(normalizeSettings({ autoUpdate: true }).autoCheckUpdates, true)
  assert.equal(normalizeSettings({ autoUpdate: true }).closeToTray, true)
})

test('the app surface only accepts the whitelisted setting and actions', () => {
  assert.deepEqual([...APP_SETTING_KEYS], ['autoUpdate'])
  assert.deepEqual([...APP_ACTIONS], ['check', 'open-center', 'restart-apply'])
  assert.equal(isAppSetting('autoUpdate', true), true)
  assert.equal(isAppSetting('autoUpdate', false), true)
  assert.equal(isAppSetting('autoUpdate', 'true'), false)
  assert.equal(isAppSetting('updateProxy', true), false)
  assert.equal(isAppSetting('closeToTray', true), false)
  assert.equal(isAppAction('check'), true)
  assert.equal(isAppAction('restart-apply'), true)
  // Arbitrary IPC names, paths and shell actions must not pass.
  assert.equal(isAppAction('aw-chrome:action'), false)
  assert.equal(isAppAction('quit'), false)
  assert.equal(isAppAction('C:/Windows/System32/cmd.exe'), false)
  assert.equal(isAppAction(undefined), false)
  assert.equal(APP_CHANNELS.get.startsWith('aw-app:'), true)
  for (const channel of [APP_CHANNELS.backendStatus, APP_CHANNELS.backendState, APP_CHANNELS.backendReconnect, APP_CHANNELS.backendRestart]) {
    assert.equal(channel.startsWith('aw-app:'), true)
  }
})

test('workspace reveal accepts only one-time tokens', () => {
  assert.equal(isRevealToken({ channelId: 'c1', sessionId: 'cs-1' }), false)
  assert.equal(isRevealToken('a'.repeat(64)), true)
  assert.equal(isRevealToken('../' + 'a'.repeat(61)), false)
  assert.equal(isRevealToken('A'.repeat(64)), false)
})

test('the app preload exposes a fixed bridge and never leaks ipcRenderer', () => {
  const preload = read('desktop/chrome/app-preload.cjs')
  assert.match(preload, /exposeInMainWorld\('awDesktop'/)
  assert.match(preload, /contextBridge/)
  // Only invoke/on through the fixed channels; no raw renderer escape hatch.
  assert.doesNotMatch(preload, /exposeInMainWorld\('\w+',\s*ipcRenderer\)/)
  assert.doesNotMatch(preload, /require\('electron'\)\.ipcRenderer/)
  for (const channel of Object.values(APP_CHANNELS)) assert.ok(preload.includes(channel), `preload must use ${channel}`)
  // The whitelists are duplicated on purpose (sandboxed preloads cannot import ESM).
  assert.match(preload, /new Set\(\['autoUpdate'\]\)/)
  assert.match(preload, /new Set\(\['check', 'open-center', 'restart-apply'\]\)/)
})

test('the shell wires the bridge, validates the sender and auto-downloads only when opted in', () => {
  const main = read('desktop/main.mjs')
  const preload = read('desktop/chrome/app-preload.cjs')
  // Preload is attached to the app content view (the only place the bridge appears).
  assert.match(main, /preload: join\(here, 'chrome', 'app-preload\.cjs'\)/)
  assert.match(main, /function registerAppIpc\(\)/)
  assert.match(main, /ipcMain\.handle\(APP_CHANNELS\.get/)
  assert.match(main, /ipcMain\.handle\(APP_CHANNELS\.set/)
  assert.match(main, /ipcMain\.handle\(APP_CHANNELS\.action/)
  assert.match(main, /ipcMain\.handle\(APP_CHANNELS\.backendStatus/)
  assert.match(main, /ipcMain\.handle\(APP_CHANNELS\.backendReconnect/)
  assert.match(main, /ipcMain\.handle\(APP_CHANNELS\.backendRestart/)
  assert.match(preload, /restartBackend:/)
  assert.match(preload, /reconnectBackend:/)
  assert.match(preload, /onBackendState:/)
  assert.doesNotMatch(main, /ipcMain\.handle\(APP_CHANNELS\.revealWorkspace,/)
  assert.match(main, /ipcMain\.handle\(APP_CHANNELS\.revealWorkspaceToken/)
  assert.match(main, /ipcMain\.handle\(APP_CHANNELS\.chooseDirectory/)
  assert.match(main, /isRevealToken\(token\)/)
  assert.match(main, /realpathSync\.native\(payload\.path\)/)
  assert.match(main, /registerAppIpc\(\)/)
  // Sender validation: content-view main frame inside the sidecar origin.
  assert.match(main, /function isAppSender\(event\)/)
  assert.match(main, /event\.senderFrame === contents\.mainFrame|frame !== contents\.mainFrame/)
  // Auto update opt-in drives the background download; the restart stays manual.
  assert.match(main, /else if \(settings\.autoUpdate && \['available', 'paused'\]\.includes\(updateState\.status\)\)/)
  assert.match(main, /void beginDownload\(\)/)
  assert.match(main, /if \(key === 'autoUpdate' && value === true && updateRelease/)
})

test('the auto-download deferred from the check job starts only after the job slot frees', () => {
  const main = read('desktop/main.mjs')
  // Regression (0.26.15 defect): beginDownload() called inline inside checkUpdate
  // asked startUpdateJob('download') for a slot the still-running check job held,
  // so the opt-in auto-download silently never fired. The branch must defer via
  // the pending flag and the check job must flush it after finishUpdateJob.
  assert.match(main, /pendingAutoDownload = true/)
  assert.doesNotMatch(main, /notify\('发现新版本'[^)]*\)[\s\S]{0,120}void beginDownload\(\)/)
  assert.match(main, /finishUpdateJob\(job\)\s*\n\s*if \(pendingAutoDownload && !stopping\)\s*\{\s*\n\s*pendingAutoDownload = false\s*\n\s*void beginDownload\(\)/)
})

test('the settings tab is desktop-only and the web build has no desktop pane', () => {
  const page = read('app/pages/settings.vue')
  assert.match(page, /desktopAvailable/)
  assert.match(page, /awDesktop/)
  assert.match(page, /if \(!desktopAvailable\.value\) return base/)
  assert.match(page, /key: 'desktop'/)
  const pane = read('app/components/settings/DesktopPane.vue')
  // The pane bails out entirely without the injected bridge.
  assert.match(pane, /v-if="available"/)
  assert.match(pane, /window as unknown as \{ awDesktop\?: DesktopBridge \}\)\.awDesktop/)
  // No desktop-only capability is served by a web API route.
  assert.doesNotMatch(page + pane, /fetch\(['"]\/api\/.*auto-?update/i)
})
