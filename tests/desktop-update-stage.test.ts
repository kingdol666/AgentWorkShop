import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync, mkdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { test } from 'node:test'
import {
  INSTALL_REGISTRY_KEY,
  PREV_DIR_NAME,
  STAGED_DIR_NAME,
  readStageState,
  stageFilePath,
  verifyStagedInstall,
  writeStageState,
} from '../desktop/update-stage.mjs'
import { APPLY_HELPER_SCRIPT, STAGE_HELPER_SCRIPT } from '../desktop/install-update.mjs'

function tmpProfile() {
  return mkdtempSync(join(tmpdir(), 'aw-stage-'))
}

test('stage state file round-trips and normalizes unknown content to "no state"', () => {
  const profile = tmpProfile()
  try {
    assert.equal(readStageState(profile), null)
    const written = writeStageState(profile, { stage: 'staging', version: 'v0.26.3', stagingDir: 'D:/x/agentworkshop-staged', installerPath: 'D:/x/setup.exe' })
    assert.equal(written.stage, 'staging')
    assert.equal(written.version, '0.26.3', 'v-prefix stripped')
    assert.equal(readStageState(profile)?.stage, 'staging')
    writeFileSync(stageFilePath(profile), 'not json at all', 'utf8')
    assert.equal(readStageState(profile), null)
    writeFileSync(stageFilePath(profile), JSON.stringify({ stage: 'bogus', version: '1.2.3', stagingDir: 'x' }), 'utf8')
    assert.equal(readStageState(profile), null, 'unknown stage values are rejected')
  }
  finally {
    rmSync(profile, { recursive: true, force: true })
  }
})

test('verifyStagedInstall demands the real exe and the exact backend version', () => {
  const staged = mkdtempSync(join(tmpdir(), 'aw-staged-'))
  try {
    mkdirSync(join(staged, 'resources', 'backend'), { recursive: true })
    assert.equal(verifyStagedInstall(staged, '0.26.3').ok, false, 'missing exe is incomplete')
    writeFileSync(join(staged, 'AgentWorkShop.exe'), Buffer.alloc(33 * 1024 * 1024))
    assert.equal(verifyStagedInstall(staged, '0.26.3').ok, false, 'missing version manifest is incomplete')
    writeFileSync(join(staged, 'resources', 'backend', 'package.json'), JSON.stringify({ name: 'agentworkshop', version: '0.26.2' }))
    const mismatch = verifyStagedInstall(staged, '0.26.3')
    assert.equal(mismatch.ok, false)
    assert.match(mismatch.reason, /版本不匹配/)
    writeFileSync(join(staged, 'resources', 'backend', '暂存探针.txt'), 'x')
    writeFileSync(join(staged, 'resources', 'backend', 'package.json'), JSON.stringify({ name: 'agentworkshop', version: '0.26.3' }))
    assert.equal(verifyStagedInstall(staged, '0.11.0').ok, false)
    assert.equal(verifyStagedInstall(staged, '0.26.3').ok, true)
  }
  finally {
    rmSync(staged, { recursive: true, force: true })
  }
})

test('staging directory sits beside the main install for a same-volume atomic rename', () => {
  const execPath = 'C:\\Users\\u\\AppData\\Local\\Programs\\agentworkshop\\AgentWorkShop.exe'
  const parent = dirname(dirname(execPath))
  assert.equal(dirname(execPath), join(parent, 'agentworkshop'))
  assert.equal(basename(join(parent, STAGED_DIR_NAME)), STAGED_DIR_NAME)
  assert.equal(basename(join(parent, PREV_DIR_NAME)), PREV_DIR_NAME)
  assert.equal(parent, 'C:\\Users\\u\\AppData\\Local\\Programs')
})

test('stage helper script installs into /D staging and never runs the old uninstaller', () => {
  const script = STAGE_HELPER_SCRIPT
  // /D= 必须是最后一个参数且不加引号（NSIS 约定，electron-builder 模板显式解析）
  assert.match(script, /sh\.Run\("""" & env\("AW_STAGE_INSTALLER"\) & """ \/S \/D=" & env\("AW_STAGE_DIR"\), 0, True\)/)
  // uninstallOldVersion 见 UninstallString 为空即返回 —— 摘除它以保护正在运行的主目录
  assert.match(script, /RegRead\(env\("AW_REG_UNINSTALL"\) & "\\UninstallString"\)/)
  assert.match(script, /If uninstallString <> "" Then sh\.RegDelete env\("AW_REG_UNINSTALL"\) & "\\UninstallString"/)
  // 暂存结束后必须恢复主安装的注册表记录
  assert.match(script, /If installLocation <> "" Then sh\.RegWrite env\("AW_REG_INSTALL"\) & "\\InstallLocation", installLocation, "REG_SZ"/)
  assert.match(script, /If uninstallString <> "" Then sh\.RegWrite env\("AW_REG_UNINSTALL"\) & "\\UninstallString", uninstallString, "REG_SZ"/)
  assert.match(script, /output\.WriteLine "stage-exit=" & exitCode/)
})

test('apply helper verifies the staged version before any rename, and rolls back on failure', () => {
  const script = APPLY_HELPER_SCRIPT
  // 先等应用 PID 退出再动手
  assert.match(script, /Win32_Process WHERE ProcessId=/)
  // 解压/合并完成度优先：版本不一致或缺 exe 时绝不换名
  assert.match(script, /If InStr\(pkg, expected\) = 0 Then Finish "staged-version-mismatch", 1/)
  assert.match(script, /If Not fs\.FileExists\(env\("AW_STAGE_DIR"\) & "\\AgentWorkShop\.exe"\) Then Finish "staged-incomplete", 1/)
  // main → prev 失败即停（主目录未动）；staged → main 失败必须回滚
  assert.match(script, /fs\.MoveFolder env\("AW_MAIN_DIR"\), env\("AW_PREV_DIR"\)/)
  assert.match(script, /If Err\.Number <> 0 Then Finish "main-rename-failed", 1/)
  assert.match(script, /fs\.MoveFolder env\("AW_PREV_DIR"\), env\("AW_MAIN_DIR"\)/)
  assert.match(script, /Finish "staged-rename-failed", 1/)
  // 切换完成后修正注册表与快捷方式，并清掉阶段状态文件
  assert.match(script, /sh\.RegWrite env\("AW_REG_INSTALL"\) & "\\InstallLocation", env\("AW_MAIN_DIR"\), "REG_SZ"/)
  assert.match(script, /FixShortcuts sh\.SpecialFolders\("Desktop"\)/)
  assert.match(script, /fs\.DeleteFile env\("AW_STAGE_STATE"\), True/)
  assert.match(script, /sh\.Run """" & env\("AW_MAIN_DIR"\) & "\\AgentWorkShop\.exe""", 1, False/)
})

test('registry keys match the installed electron-builder identity', () => {
  assert.equal(INSTALL_REGISTRY_KEY, 'HKCU\\Software\\c9d2fe11-1b52-53cd-8d15-620195fcecd9')
  assert.match(verifyStagedInstall('D:/nonexistent-stage', '0.0.0').reason, /缺少 AgentWorkShop\.exe/)
})
