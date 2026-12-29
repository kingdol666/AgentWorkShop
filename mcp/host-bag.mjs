/**
 * mcp/host-bag.mjs —— 构造工具共享的 rt.host 能力包(插件与 stdio 同一实现,零能力漂移)。
 * 纯 Node ESM,禁止 import '@/' 别名。
 */
import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { SimManager } from './sim-manager.mjs'

/** 从 mcp/host-bag.mjs 定位包根(包含 server/plugins-builtin 的目录) */
export function packageRootFromMcp() {
  const dir = fileURLToPath(new URL('..', import.meta.url))
  return dir.replace(/[\\/]$/, '')
}

/**
 * 与 server/services/workshop/plugins/host/config.mjs 的 resolveProjectPluginDir / modePaths 完全一致。
 */
export function resolveHostPluginPaths({ cwd = process.cwd(), pkgRoot = packageRootFromMcp() } = {}) {
  const isRepo = existsSync(join(cwd, 'config.yml')) && existsSync(join(cwd, 'nuxt.config.ts'))
  const projectPluginsDir = isRepo
    ? join(cwd, '.AgentWorkShop', 'plugins')
    : join(pkgRoot, '.AgentWorkShop', 'plugins')
  const homeDir = process.env.AW_HOME && String(process.env.AW_HOME).trim()
    ? resolve(String(process.env.AW_HOME).trim())
    : join(homedir(), '.AgentWorkShop')
  return {
    projectPluginsDir,
    pluginsStatePath: join(homeDir, 'plugins-state.json'),
  }
}

/**
 * 构造 rt.host。
 * flags 可传函数或布尔,均统一包成 () => boolean,同时提供布尔 getter 兼容两种读取习惯。
 */
export function createHostBag(opts = {}) {
  const pkgRoot = opts.pkgRoot ?? packageRootFromMcp()
  const cwd = opts.cwd ?? process.cwd()
  const stdPaths = resolveHostPluginPaths({ cwd, pkgRoot })
  const shadowRoot = opts.shadowRoot ?? join(opts.dataDir ?? join(stdPaths.pluginsStatePath, '..', 'mcp'), 'sim-shadows')
  let simMgr = opts.simManager ?? null
  let simMgrSrc = simMgr ? simMgr.resolveSimSourceDir?.() : undefined
  const simSourceDirFn = typeof opts.simSourceDir === 'function' ? opts.simSourceDir : () => opts.simSourceDir
  const getSimManager = () => {
    const dir = simSourceDirFn() || undefined
    if (!simMgr || dir !== simMgrSrc) {
      simMgr = new SimManager({ shadowRoot, simSourceDir: dir })
      simMgrSrc = dir
    }
    return simMgr
  }
  const canWriteFn = typeof opts.canWritePluginFiles === 'function' ? opts.canWritePluginFiles : () => opts.canWritePluginFiles === true
  const allowSimFn = typeof opts.allowSharedSimWrite === 'function' ? opts.allowSharedSimWrite : () => opts.allowSharedSimWrite === true
  const simBaseFn = typeof opts.simDefaultBase === 'function' ? opts.simDefaultBase : () => opts.simDefaultBase || 'http://127.0.0.1:4010'

  const bag = {
    get simManager() {
      return getSimManager()
    },
    simShadowRoot: shadowRoot,
    pkgRoot,
    projectPluginsDir: typeof opts.projectPluginsDir === 'function'
      ? opts.projectPluginsDir
      : () => (opts.projectPluginsDir ? resolve(opts.projectPluginsDir) : stdPaths.projectPluginsDir),
    pluginsStatePath: () => opts.pluginsStatePath ?? stdPaths.pluginsStatePath,
    canWritePluginFiles: () => Boolean(canWriteFn()),
    allowSharedSimWrite: () => Boolean(allowSimFn()),
    simDefaultBase: () => simBaseFn(),
  }
  return bag
}
