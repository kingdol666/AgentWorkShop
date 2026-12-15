// Sandboxed preload for the app UI (the local web frontend rendered inside the
// desktop shell). Only the fixed desktop surface is exposed; the page never
// receives ipcRenderer. Web deployments load no preload at all, so
// `window.awDesktop` is the single, reliable "am I running in the desktop app"
// signal used by the settings UI.
//
// Keep the channel names in sync with contract.mjs (a sandboxed preload cannot
// import local ESM modules).
const { contextBridge, ipcRenderer } = require('electron')

const CHANNELS = {
  get: 'aw-app:get',
  set: 'aw-app:set',
  action: 'aw-app:action',
  state: 'aw-app:state',
  backendStatus: 'aw-app:backend-status',
  backendState: 'aw-app:backend-state',
  backendReconnect: 'aw-app:backend-reconnect',
  backendRestart: 'aw-app:backend-restart',
  revealWorkspaceToken: 'aw-app:reveal-workspace-token',
  chooseDirectory: 'aw-app:choose-directory',
}

const SETTING_KEYS = new Set(['autoUpdate'])
const ACTIONS = new Set(['check', 'open-center', 'restart-apply'])
const REVEAL_TOKEN = /^[a-f0-9]{64}$/

function subscribeChannel(channel, callback) {
  if (typeof callback !== 'function') return () => {}
  const handler = (_event, payload) => {
    try {
      callback(payload)
    }
    catch {
      // A settings listener must never take down the page.
    }
  }
  ipcRenderer.on(channel, handler)
  return () => ipcRenderer.removeListener(channel, handler)
}

contextBridge.exposeInMainWorld('awDesktop', {
  available: true,
  platform: process.platform,
  get: () => ipcRenderer.invoke(CHANNELS.get),
  set: (key, value) => {
    if (!SETTING_KEYS.has(key) || typeof value !== 'boolean') return Promise.resolve(false)
    return ipcRenderer.invoke(CHANNELS.set, key, value)
  },
  action: (name) => {
    if (!ACTIONS.has(name)) return Promise.resolve(false)
    return ipcRenderer.invoke(CHANNELS.action, name)
  },
  backendStatus: () => ipcRenderer.invoke(CHANNELS.backendStatus),
  reconnectBackend: () => ipcRenderer.invoke(CHANNELS.backendReconnect),
  restartBackend: () => ipcRenderer.invoke(CHANNELS.backendRestart),
  chooseDirectory: () => ipcRenderer.invoke(CHANNELS.chooseDirectory),
  revealWorkspaceToken: (token) => {
    if (typeof token !== 'string' || !REVEAL_TOKEN.test(token)) return Promise.resolve(false)
    return ipcRenderer.invoke(CHANNELS.revealWorkspaceToken, token)
  },
  onState: callback => subscribeChannel(CHANNELS.state, callback),
  onBackendState: callback => subscribeChannel(CHANNELS.backendState, callback),
})
