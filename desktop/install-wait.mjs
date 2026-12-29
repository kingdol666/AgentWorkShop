/**
 * 安装等待辅助（2026-12-04 安装中启动的自动恢复）。
 *
 * NSIS 静默安装需 5–15 分钟（442MB 解压），期间 boot 预检必然缺文件。
 * 旧行为直接弹「安装未完成」并退出，用户只能反复手动重启。此模块让 boot
 * 在确认"安装器仍在运行"后转入等待：安装器退出→复检文件→继续启动 main，
 * 只有真损坏（无安装器且缺文件/等待超时）才维持 fail-closed 错误弹窗。
 * 不改变更新 consent 契约：这里等待的安装一定已经过用户明确同意。
 */
import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { win32 } from 'node:path'

/** electron-builder NSIS 安装包固定前缀（desktop/build.mjs artifactName）。 */
export const INSTALLER_PROCESS_PREFIX = 'AgentWorkShop-Setup'
export const INSTALL_WAIT_POLL_MS = 3_000
export const INSTALL_WAIT_TIMEOUT_MS = 45 * 60_000

/**
 * Resolve Windows PowerShell by absolute path (R43). A bare `powershell.exe`
 * depends on PATH; when the desktop process is started from a stripped shell,
 * execFile fails ENOENT, the heartbeat believes no installer is running, and
 * spawns a second helper whose NSIS installer exits with code 2 on the
 * single-instance mutex while the first extraction is still in progress.
 */
export function powershellProbePath(env = process.env, platform = process.platform) {
  if (platform !== 'win32') return 'powershell.exe'
  const root = env.SystemRoot || env.WINDIR || 'C:\\Windows'
  const absolute = win32.join(root, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
  return existsSync(absolute) ? absolute : 'powershell.exe'
}

/** 依赖系统 PowerShell 探测；仅安装在 boot 失败路径上调用，开销可接受。 */
export function installerProbeArgs(prefix = INSTALLER_PROCESS_PREFIX) {
  const safe = String(prefix).replace(/['`]/, '')
  return [
    powershellProbePath(),
    '-NoProfile',
    '-NonInteractive',
    '-Command',
    `Get-Process -Name '${safe}*' -ErrorAction SilentlyContinue | Select-Object -First 1 -ExpandProperty Id`,
  ]
}

/** 轮询直到安装器进程消失；仅在超过整体上限后超时，避免无限等待。 */
export async function waitForInstallerExit({
  hasInstaller,
  sleep = ms => new Promise(resolve => setTimeout(resolve, ms)),
  pollMs = INSTALL_WAIT_POLL_MS,
  timeoutMs = INSTALL_WAIT_TIMEOUT_MS,
}) {
  const deadline = Date.now() + timeoutMs
  while (await hasInstaller()) {
    if (Date.now() >= deadline) return 'timeout'
    await sleep(pollMs)
  }
  return 'exited'
}

/** 探测失败按"未见安装器"处理，回到 fail-closed 的旧错误路径。 */
export function detectRunningInstaller({ execFileImpl = execFile } = {}) {
  const [file, ...args] = installerProbeArgs()
  return new Promise((resolve) => {
    execFileImpl(file, args, { windowsHide: true, timeout: 15_000 }, (err, stdout) => {
      resolve(!err && /\d+/.test(String(stdout ?? '').trim()))
    })
  })
}

/** 隔离旧树比启动探测更严格。安装器与分离助手都必须确认退出，探测失败时保留原树。 */
export function confirmStageIdle({ execFileImpl = execFile } = {}) {
  const command = `
$ErrorActionPreference = 'Stop'
$programs = Join-Path $env:LOCALAPPDATA 'Programs'
foreach ($dir in @($env:LOCALAPPDATA, $programs, (Join-Path $programs 'agentworkshop'), (Join-Path $programs 'agentworkshop-staged'))) {
  $item = Get-Item -Force -LiteralPath $dir
  if (!$item.PSIsContainer -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint)) { exit 1 }
}
$workers = Get-CimInstance Win32_Process -Filter "Name LIKE '${INSTALLER_PROCESS_PREFIX}%' OR Name='wscript.exe' OR Name='cscript.exe'"
foreach ($worker in $workers) {
  if ($worker.Name -like '${INSTALLER_PROCESS_PREFIX}*' -or !$worker.CommandLine -or $worker.CommandLine -match 'update-(stage|apply)-helper-.*[.]vbs') { exit 1 }
}
Write-Output 'idle'`
  return new Promise((resolve) => {
    execFileImpl(powershellProbePath(), ['-NoProfile', '-NonInteractive', '-Command', command], { windowsHide: true, timeout: 15_000 }, (err, stdout) => {
      resolve(!err && String(stdout).trim() === 'idle')
    })
  })
}
