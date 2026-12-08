/**
 * 单插件启停 / 状态文件监听 / 宿主查询
 * (由 server/services/workshop/plugins/host.mjs 按职责拆出;内容逐行原文搬运)
 */
import { dirname } from 'node:path'
import { existsSync, mkdirSync, statSync, watch } from 'node:fs'
import { canonicalPath } from '@/shared/config/home.mjs'
import { getPluginHost } from './api.mjs'
import { modePaths } from './config.mjs'
import { readDisabledSet, statePathFor, writeDisabledSet } from './state.mjs'
import { reloadPluginHost } from './reload.mjs'

export function setPluginEnabled(name, enabled) {
  const host = getPluginHost()
  const homeDir = modePaths(host?.cwd ?? process.cwd()).homeDir
  const set = readDisabledSet(homeDir)
  if (enabled) set.delete(name)
  else set.add(name)
  writeDisabledSet(homeDir, set)
  return [...set]
}

/**
 * 状态文件是否真的变了(mtime 变了,或停用集合与上次装载的不一致)。
 *
 * 用在 fs.watch 回调与 10s 轮询两处,回调里的事件不能直接当"状态文件变了":
 * Windows 上被监听目录里变更太密(data/ 下仓库快照成批落盘,30ms 内几百个事件)会溢出变更通知
 * 缓冲 —— 先送来一个 filename=null 的事件,紧接着把目录里每个条目都补报成"变了"(2026-12-08 实测,
 * 含 plugins-state.json 本身,而文件一个字节都没动)。不核对就会把写入洪峰当成插件启停,
 * 整宿主热重载,在线 Agent 的宿主工具名随之轮换、正在调度的回合工具调用全部失效。
 */
export function createStateChangeDetector(host, homeDir, statePath) {
  let lastMtime = 0
  return {
    reset() {
      lastMtime = existsSync(statePath) ? statSync(statePath).mtimeMs : 0
    },
    changed() {
      try {
        if (existsSync(statePath)) {
          const m = statSync(statePath).mtimeMs
          if (m !== lastMtime) {
            lastMtime = m
            return true
          }
        }
        // mtime 没变再看内容:手工编辑保留时间戳、或 tmp+rename 落在同一时间刻度上
        const current = readDisabledSet(homeDir)
        const prev = host.lastDisabledSnapshot
        return Boolean(prev) && (current.size !== prev.size || [...current].some(x => !prev.has(x)))
      }
      catch {
        return false // 文件正被替换:轮询兜底
      }
    },
  }
}

/**
 * fs.watch 回调:只认状态文件自己的事件与无名事件,且都要核对状态文件确实变了
 * @param {() => boolean} changed
 * @param {() => void} onChange
 */
export function createStateWatchCallback(changed, onChange) {
  return (_event, filename) => {
    const name = filename == null ? null : String(filename)
    if (name !== null && name !== 'plugins-state.json') return
    if (changed()) onChange()
  }
}

/** 状态文件监视 → 热重载(CLI/Web 只写文件,服务自感知)。
 *  双保险:fs.watch 的 rename 事件在 Windows 上可能丢名字/丢事件(tmp+rename 原子写
 *  尤其如此)→ 另设 10s 轮询比对,确保启停/热重载事件绝不丢失。 */
export function ensureStateWatcher(host) {
  const homeDir = modePaths(host.cwd).homeDir
  const statePath = statePathFor(homeDir)
  const state = createStateChangeDetector(host, homeDir, statePath)
  let debounce = null
  const onChange = () => {
    clearTimeout(debounce)
    debounce = setTimeout(() => {
      void reloadPluginHost()
    }, 400)
  }
  try {
    mkdirSync(dirname(statePath), { recursive: true })
    if (!existsSync(statePath)) writeDisabledSet(homeDir, new Set())
    state.reset()
    // watch 目录而非文件:writeDisabledSet 用 rename 原子替换,POSIX 的文件级
    // watch 挂在旧 inode 上,首次启停后静默失效;目录监听对 rename 稳定
    // 目标先展开为长路径:含 8.3 短名分量的目录被监听时 libuv 会在首个事件上 abort 进程(Node 24)
    watch(canonicalPath(dirname(statePath)), createStateWatchCallback(state.changed, onChange))
  }
  catch (err) {
    host.logger.warn('状态文件监视不可用(启停需手动重启):', err?.message)
  }
  // 轮询兜底(与 watch 互冗余;reloadPluginHost 幂等且并发合并)
  const poll = setInterval(() => {
    try {
      if (state.changed()) onChange()
    }
    catch { /* 文件正被替换:下一轮再看 */ }
  }, 10_000)
  poll.unref?.()
}

/** 单例访问(未初始化返回 null —— 桥接点据此快速 no-op) */
