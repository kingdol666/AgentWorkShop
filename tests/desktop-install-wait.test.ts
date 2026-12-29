import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import {
  INSTALL_WAIT_POLL_MS,
  INSTALL_WAIT_TIMEOUT_MS,
  confirmStageIdle,
  detectRunningInstaller,
  installerProbeArgs,
  powershellProbePath,
  waitForInstallerExit,
} from '../desktop/install-wait.mjs'

const boot = readFileSync(new URL('../desktop/boot.mjs', import.meta.url), 'utf8')

test('installer probe targets the fixed NSIS artifact prefix with a bounded call', () => {
  assert.equal(INSTALL_WAIT_POLL_MS, 3_000)
  assert.ok(INSTALL_WAIT_TIMEOUT_MS >= 15 * 60_000, 'wait budget must cover a slow NSIS extraction')
  const [file, ...args] = installerProbeArgs()
  assert.equal(file, powershellProbePath())
  if (process.platform === 'win32') {
    // R43: bare `powershell.exe` depends on PATH; stripped launch envs made the
    // heartbeat think no installer was running and spawn a conflicting second one.
    assert.match(file, /^[A-Za-z]:\\Windows\\System32\\WindowsPowerShell\\v1\.0\\powershell\.exe$/i)
    assert.equal(powershellProbePath({ SystemRoot: 'Z:\\definitely-missing-root' }, 'win32'), 'powershell.exe')
    assert.equal(powershellProbePath({}, 'linux'), 'powershell.exe')
  }
  assert.match(args.join(' '), /-NoProfile/)
  assert.match(args.join(' '), /-NonInteractive/)
  assert.match(args.join(' '), /Get-Process -Name 'AgentWorkShop-Setup\*'/)
  const injected = installerProbeArgs('Bad`Name')
  assert.doesNotMatch(injected.at(-1), /`/)
})

test('waitForInstallerExit resumes only after the installer process disappears', async () => {
  const sleeps: number[] = []
  const states = [true, true, false]
  const outcome = await waitForInstallerExit({
    hasInstaller: async () => states.length > 0 ? states.shift()! : false,
    sleep: async (ms) => {
      sleeps.push(ms)
    },
  })
  assert.equal(outcome, 'exited')
  assert.equal(sleeps.length, 2)
})

test('waitForInstallerExit times out instead of waiting forever on a stuck installer', async () => {
  let polls = 0
  const outcome = await waitForInstallerExit({
    hasInstaller: async () => {
      polls += 1
      return true
    },
    sleep: async () => {},
    timeoutMs: 0,
  })
  assert.equal(outcome, 'timeout')
  assert.equal(polls, 1)
})

test('a failed probe resolves to "no installer" so boot stays fail-closed', async () => {
  assert.equal(await detectRunningInstaller({ execFileImpl: (file, args, opts, cb) => cb(new Error('no powershell'), '', '') }), false)
  assert.equal(await detectRunningInstaller({ execFileImpl: (file, args, opts, cb) => cb(null, '', '') }), false)
  assert.equal(await detectRunningInstaller({ execFileImpl: (file, args, opts, cb) => cb(null, '  79144\n', '') }), true)
})

test('failed stage isolation requires an affirmative idle probe covering NSIS, helpers and reparse points', async () => {
  assert.equal(await confirmStageIdle({ execFileImpl: (file, args, opts, cb) => cb(new Error('timeout'), 'idle', '') }), false)
  assert.equal(await confirmStageIdle({ execFileImpl: (file, args, opts, cb) => cb(null, '', '') }), false)
  assert.equal(await confirmStageIdle({ execFileImpl: (file, args, opts, cb) => cb(null, 'busy', '') }), false)
  assert.equal(await confirmStageIdle({
    execFileImpl: (file, args, opts, cb) => {
      assert.equal(file, powershellProbePath())
      assert.equal(opts.timeout, 15_000)
      assert.equal(opts.windowsHide, true)
      const command = args.at(-1)
      assert.match(command, /Get-CimInstance Win32_Process .*AgentWorkShop-Setup%.*wscript\.exe.*cscript\.exe/)
      assert.match(command, /update-\(stage\|apply\)-helper-/)
      assert.match(command, /FileAttributes\]::ReparsePoint/)
      cb(null, 'idle\r\n', '')
    },
  }), true)
})

test('boot waits for a running installer and resumes main only when files are complete', () => {
  assert.match(boot, /await detectRunningInstaller\(\)/)
  assert.match(boot, /await showInstallingNotice\(\)/)
  assert.match(boot, /waitForInstallerExit\(\{ hasInstaller: detectRunningInstaller \}\)/)
  assert.match(boot, /outcome === 'exited' && missing.length === 0/)
  assert.match(boot, /await importMain\(\)/)
  // 真损坏路径保持 fail-closed:无安装器或等待超时/仍缺文件时弹错误并退出。
  assert.match(boot, /showIncompleteError\(missing, outcome === 'timeout'/)
  assert.match(boot, /showIncompleteError\(missing\)\r?\n\s+app\.exit\(1\)/)
  assert.match(boot, /app\.exit\(1\)/g)
  // consent 契约不变:boot 只等待已同意的安装,从不触发新的安装。
  assert.doesNotMatch(boot, /spawn|execFile|AW_UPDATE_INSTALLER/)
})
