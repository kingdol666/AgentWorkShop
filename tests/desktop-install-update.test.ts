import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { APPLY_HELPER_SCRIPT, STAGE_HELPER_SCRIPT, readApplyResult, readStageResult } from '../desktop/install-update.mjs'
import { isDesktopPageSender, isUpdateCenterAction, normalizeManualProxy, normalizeSettings } from '../desktop/chrome/contract.mjs'

const main = readFileSync(new URL('../desktop/main.mjs', import.meta.url), 'utf8')

test('the privileged in-place install path is fully retired', () => {
  // 旧「安装并重启」consent 流程已被分阶段更新取代：主进程不再引用其任何入口。
  for (const marker of ['installUpdate()', 'runConfirmedInstall', 'INSTALL_CONFIRMATION', 'launchInstallHelper', 'verifyDownloadedUpdate']) {
    assert.doesNotMatch(main, new RegExp(marker.replace(/[()]/g, m => `\\${m}`)))
  }
  assert.match(main, /async function startStaging\(\)/)
  assert.match(main, /function restartToApply\(\)/)
})

test('download completion auto-starts background staging; restart requires an explicit staged action', () => {
  // 下载校验完成 → 自动后台暂存（无需第二次确认）
  assert.match(main, /setUpdateState\(\{ status: 'ready'[\s\S]*?void startStaging\(\)/)
  // 重启动作仅由用户点击（ipc action restart-apply）触发，且只在 staged 后生效
  assert.match(main, /case 'restart-apply':\r?\n\s+void restartToApply\(\)/)
  assert.match(main, /if \(!stage \|\| stage\.stage !== 'staged'\) return/)
  assert.match(main, /const verdict = verifyStagedInstall\(stage\.stagingDir, stage\.version\)\r?\n\s+if \(!verdict\.ok\) \{/)
})

test('staging never trusts a stale exit marker and adopts an already-running installer', () => {
  // 442 MB NSIS 静默解压要数分钟：上一轮遗留的 stage-exit 不能被当成本轮结果
  assert.match(main, /clearStageMarkers\(profile\)/)
  assert.equal((main.match(/readStageExitCode\(profile, \{ since: Date\.parse\(stage\.startedAt/g) ?? []).length, 2, 'poll and boot both gate on startedAt')
  // 已有安装器在跑时接管而不是再拉一个（NSIS 单实例互斥会把新进程立刻打回）
  assert.match(main, /if \(await detectRunningInstaller\(\)\) \{[\s\S]*?existing\.installerPath !== installer\.path[\s\S]*?return\s+\}\s+stageState = writeStageState\(profile, \{\s+stage: 'staging'/)
  // 误判失败后的自愈：暂存树已完整→staged；安装器仍在→回到 staging
  assert.match(main, /stage\.stage === 'staging-failed'[\s\S]{0,400}?verifyStagedInstall\(stage\.stagingDir, stage\.version\)/)
  assert.match(main, /writeStageState\(profile, \{ stage: 'staging', startedAt: new Date\(\)\.toISOString\(\), exitCode: null, error: null \}\)/)
})

test('update metadata check has a hard deadline and stale staged versions are discarded', () => {
  // 半开连接不能永久占住 updateJob 锁，否则后续检查/下载被静默拒绝
  assert.match(main, /const UPDATE_CHECK_TIMEOUT_MS = 60_000/)
  assert.match(main, /job\.controller\.abort\(error\)/)
  assert.match(main, /clearTimeout\(timeout\)/)
  // 发现更新的版本后，指向旧版本的暂存必须作废，避免「重启并更新」装回旧版
  assert.match(main, /await discardStaleStage\(result\.release\.version\)/)
  assert.match(main, /removeStageState\(profile\)/)
  assert.match(main, /existing\.stage === 'staging' && existing\.version !== version/)
})

test('staging helper: NSIS /D staging, old-uninstaller suppression, registry restore, exit marker', () => {
  assert.match(STAGE_HELPER_SCRIPT, /sh\.Run\("""" & env\("AW_STAGE_INSTALLER"\) & """ \/S \/D=" & env\("AW_STAGE_DIR"\), 0, True\)/)
  assert.match(STAGE_HELPER_SCRIPT, /If uninstallString <> "" Then sh\.RegDelete env\("AW_REG_UNINSTALL"\) & "\\UninstallString"/)
  assert.match(STAGE_HELPER_SCRIPT, /If installLocation <> "" Then sh\.RegWrite/)
  assert.match(STAGE_HELPER_SCRIPT, /RepairAwShortcuts sh\.SpecialFolders\("Desktop"\)/)
  assert.match(STAGE_HELPER_SCRIPT, /output\.WriteLine "stage-exit=" & exitCode/)
})

test('apply helper: PID-wait, staged verification before rename, rollback, registry and shortcut repair', () => {
  assert.match(APPLY_HELPER_SCRIPT, /Win32_Process WHERE ProcessId=/)
  assert.match(APPLY_HELPER_SCRIPT, /If InStr\(pkg, expected\) = 0 Then Finish "staged-version-mismatch", 1/)
  assert.match(APPLY_HELPER_SCRIPT, /If Not fs\.FileExists\(env\("AW_STAGE_DIR"\) & "\\AgentWorkShop\.exe"\) Then Finish "staged-incomplete", 1/)
  assert.match(APPLY_HELPER_SCRIPT, /fs\.MoveFolder env\("AW_MAIN_DIR"\), env\("AW_PREV_DIR"\)/)
  assert.match(APPLY_HELPER_SCRIPT, /fs\.MoveFolder env\("AW_PREV_DIR"\), env\("AW_MAIN_DIR"\)/)
  assert.match(APPLY_HELPER_SCRIPT, /Finish "staged-rename-failed", 1/)
  assert.match(APPLY_HELPER_SCRIPT, /RepairAwShortcuts sh\.SpecialFolders\("Desktop"\)/)
  assert.match(APPLY_HELPER_SCRIPT, /sh\.Run """" & env\("AW_MAIN_DIR"\) & "\\AgentWorkShop\.exe""", 1, False/)
})

test('staging and apply keep the silent uninstall entry on the active installation', () => {
  assert.match(STAGE_HELPER_SCRIPT, /RegRead\(env\("AW_REG_UNINSTALL"\) & "\\QuietUninstallString"\)/)
  const suppress = STAGE_HELPER_SCRIPT.indexOf('RegDelete env("AW_REG_UNINSTALL") & "\\QuietUninstallString"')
  const stage = STAGE_HELPER_SCRIPT.indexOf('exitCode = sh.Run(')
  const restore = STAGE_HELPER_SCRIPT.indexOf('"\\QuietUninstallString", quietUninstallString, "REG_SZ"')
  assert.ok(suppress >= 0 && suppress < stage && stage < restore)
  assert.match(STAGE_HELPER_SCRIPT, /InStr\(1, quietUninstallString, env\("AW_STAGE_DIR"\) & "\\", vbTextCompare\) = 0/)
  assert.match(STAGE_HELPER_SCRIPT, /"\\QuietUninstallString", uninstallString & " \/S", "REG_SZ"/)
  assert.match(APPLY_HELPER_SCRIPT, /"\\QuietUninstallString", """" & env\("AW_MAIN_DIR"\) & "\\Uninstall AgentWorkShop\.exe"" \/currentuser \/S", "REG_SZ"/)
})

test('update IPC allows only the exact local top-level document', () => {
  const url = 'file:///app/chrome/update-center.html'
  const mainFrame = { url }
  const contents = { mainFrame }
  assert.equal(isDesktopPageSender({ sender: contents, senderFrame: mainFrame }, contents, url), true)
  assert.equal(isDesktopPageSender({ sender: contents, senderFrame: { url } }, contents, url), false)
  assert.equal(isDesktopPageSender({ sender: {}, senderFrame: mainFrame }, contents, url), false)
  mainFrame.url = 'https://example.invalid/'
  assert.equal(isDesktopPageSender({ sender: contents, senderFrame: mainFrame }, contents, url), false)
})

test('desktop settings preserve the old flags and only accept fixed system or direct mode', () => {
  assert.equal(normalizeSettings({ closeToTray: false }).closeToTray, false)
  assert.equal(normalizeSettings({}).updateProxyMode, 'system')
  assert.equal(normalizeSettings({ updateProxyMode: 'direct' }).updateProxyMode, 'direct')
  assert.equal(normalizeSettings({ updateProxyMode: 'https://example.invalid' }).updateProxyMode, 'system')
  assert.equal(isUpdateCenterAction('restart-apply', undefined), true)
  assert.equal(isUpdateCenterAction('install', undefined), false, 'in-place install action is retired')
  assert.equal(isUpdateCenterAction('download', '/fake/file'), false)
  assert.equal(isUpdateCenterAction('set-auto-check', 'true'), false)
})

test('desktop settings accept a bounded manual proxy without credentials or arbitrary paths', () => {
  assert.deepEqual(normalizeManualProxy({ protocol: 'socks5', host: '127.0.0.1', port: 1080 }), {
    protocol: 'socks5', host: '127.0.0.1', port: 1080,
  })
  assert.deepEqual(normalizeManualProxy({ protocol: 'http', host: 'user:pass@proxy', port: 8080 }), {
    protocol: 'http', host: '', port: 8080,
  })
  assert.equal(normalizeSettings({ updateProxyMode: 'manual', updateProxy: { protocol: 'http', host: 'proxy.local', port: 8080 } }).updateProxyMode, 'manual')
  assert.equal(isUpdateCenterAction('set-proxy', {
    mode: 'manual', config: { protocol: 'http', host: 'proxy.local', port: 8080 },
  }), true)
  assert.equal(isUpdateCenterAction('set-proxy', {
    mode: 'manual', config: { protocol: 'http', host: 'http://proxy.local/path', port: 8080 },
  }), false)
  for (const host of [':::1', 'a..b', '-example.local', '127.1', '0x7f000001', 'proxy.local:8080', 'proxy.local;DIRECT']) {
    assert.equal(isUpdateCenterAction('set-proxy', {
      mode: 'manual', config: { protocol: 'http', host, port: 8080 },
    }), false, host)
  }
  assert.equal(normalizeManualProxy({ protocol: 'http', host: '[2001:0DB8::1]', port: 8080 }).host, '2001:db8::1')
  assert.match(main, /settings: diagnosticSettings/)
  assert.match(main, /isolated\.closeAllConnections\(\)/)
  assert.match(main, /code: 'ERR_UPDATE_PROXY_ROUTE'/)
})

test('helper result files stay within the known vocabulary', async () => {
  assert.equal(await readStageResult(makeResultProfile('staged-exit')), 'staged-exit')
  assert.equal(await readStageResult(makeResultProfile('pending')), 'pending')
  assert.equal(await readStageResult(makeResultProfile('garbage')), null)
  assert.equal(await readApplyResult(makeResultProfile('applied')), 'applied')
  assert.equal(await readApplyResult(makeResultProfile('staged-incomplete')), 'staged-incomplete')
  assert.equal(await readApplyResult(makeResultProfile('nope')), null)
})

function makeResultProfile(content: string) {
  const profile = mkdtempSync(join(tmpdir(), 'aw-result-'))
  writeFileSync(join(profile, 'update-stage-result.txt'), `${content}\n`, 'ascii')
  writeFileSync(join(profile, 'update-apply-result.txt'), `${content}\n`, 'ascii')
  return profile
}
