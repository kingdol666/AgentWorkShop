/**
 * 分阶段更新的两个分离助手（wscript，应用退出后继续运行；2026-12-04 重设计）。
 *
 * STAGE：应用不必退出——直接静默安装到暂存目录。关键动作：
 *   ① 备份并摘除 UninstallString（uninstallOldVersion 见空即返回，绝不运行旧卸载器
 *      去删正在使用的主目录）→ ② `installer /S /D=<staging>`（electron-builder 模板
 *      显式支持 /D 覆盖；静默且未传 /force-run 时不自启动）→ ③ 恢复主安装的注册表
 *   → 写 stage-exit 标记，由主进程复检暂存树后晋升 staged。
 *
 * APPLY：用户在更新中心点「重启并更新」后由应用拉起：
 *   等应用 PID 退出 → 复检暂存树版本 → 原子换名（main→prev，staged→main，失败回滚）
 *   → 修正注册表与快捷方式 → 重启新版 → 写 applied。
 */
import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { readFile, unlink, writeFile } from 'node:fs/promises'
import { join, win32 } from 'node:path'
import { verifyDownloadedUpdate } from './update.mjs'
import { prepareStageTarget } from './update-stage.mjs'

const WAIT_PARENT_EXIT = [
  'On Error Resume Next',
  String.raw`Set wmi = GetObject("winmgmts:\\.\root\cimv2")`,
  'If Err.Number <> 0 Then Finish "wait-failed", 1',
  'For attempt = 1 To 120',
  '  Err.Clear',
  '  Set owners = wmi.ExecQuery("SELECT ProcessId FROM Win32_Process WHERE ProcessId=" & CLng(env("AW_UPDATE_PARENT")))',
  '  If Err.Number <> 0 Then Finish "wait-failed", 1',
  '  ownerCount = owners.Count',
  '  If ownerCount = 0 Then Exit For',
  '  WScript.Sleep 500',
  'Next',
  'If ownerCount <> 0 Then Finish "wait-failed", 1',
]

/** 暂存助手：摘除旧注册记录 → 静默装到暂存目录 → 恢复 → 落 exit 标记。 */
export const STAGE_HELPER_SCRIPT = [
  'Set sh = CreateObject("WScript.Shell")',
  'Set env = sh.Environment("PROCESS")',
  'Set fs = CreateObject("Scripting.FileSystemObject")',
  'Sub Finish(result, code)',
  '  On Error Resume Next',
  '  Set output = fs.CreateTextFile(env("AW_STAGE_RESULT"), True)',
  '  output.WriteLine result',
  '  output.Close',
  '  WScript.Quit code',
  'End Sub',
  'On Error Resume Next',
  'Dim uninstallString, quietUninstallString, installLocation',
  'uninstallString = ""',
  'quietUninstallString = ""',
  'installLocation = ""',
  'On Error Resume Next',
  'uninstallString = sh.RegRead(env("AW_REG_UNINSTALL") & "\\UninstallString")',
  'quietUninstallString = sh.RegRead(env("AW_REG_UNINSTALL") & "\\QuietUninstallString")',
  'On Error Resume Next',
  'installLocation = sh.RegRead(env("AW_REG_INSTALL") & "\\InstallLocation")',
  'On Error Resume Next',
  'Set backup = fs.CreateTextFile(env("AW_STAGE_BACKUP"), True)',
  'backup.WriteLine "UninstallString=" & uninstallString',
  'backup.WriteLine "QuietUninstallString=" & quietUninstallString',
  'backup.WriteLine "InstallLocation=" & installLocation',
  'backup.Close',
  'If uninstallString <> "" Then sh.RegDelete env("AW_REG_UNINSTALL") & "\\UninstallString"',
  'If quietUninstallString <> "" Then sh.RegDelete env("AW_REG_UNINSTALL") & "\\QuietUninstallString"',
  'Err.Clear',
  'exitCode = sh.Run("""" & env("AW_STAGE_INSTALLER") & """ /S /D=" & env("AW_STAGE_DIR"), 0, True)',
  'If Err.Number <> 0 Then exitCode = -1',
  'If installLocation <> "" Then sh.RegWrite env("AW_REG_INSTALL") & "\\InstallLocation", installLocation, "REG_SZ"',
  'If uninstallString <> "" Then sh.RegWrite env("AW_REG_UNINSTALL") & "\\UninstallString", uninstallString, "REG_SZ"',
  'If quietUninstallString <> "" And InStr(1, quietUninstallString, env("AW_STAGE_DIR") & "\\", vbTextCompare) = 0 Then',
  '  sh.RegWrite env("AW_REG_UNINSTALL") & "\\QuietUninstallString", quietUninstallString, "REG_SZ"',
  'ElseIf uninstallString <> "" Then',
  '  sh.RegWrite env("AW_REG_UNINSTALL") & "\\QuietUninstallString", uninstallString & " /S", "REG_SZ"',
  'End If',
  // 安装器会把快捷方式与卸载图标指到暂存目录；暂存期间必须继续指向正在服务的主目录，
  // 否则用户从桌面打开的是「尚未验证的新树」而不是旧版本。
  'If installLocation <> "" Then sh.RegWrite env("AW_REG_UNINSTALL") & "\\DisplayIcon", installLocation & "\\uninstallerIcon.ico", "REG_SZ"',
  'RetargetShortcuts sh.SpecialFolders("Desktop")',
  'RetargetShortcuts sh.SpecialFolders("StartMenu") & "\\Programs"',
  'Sub RetargetShortcuts(folderPath)',
  '  On Error Resume Next',
  '  Set folder = fs.GetFolder(folderPath)',
  '  If Err.Number <> 0 Then Exit Sub',
  '  For Each f In folder.Files',
  '    If LCase(fs.GetExtensionName(f.Name)) = "lnk" Then',
  '      Set lnk = sh.CreateShortcut(folderPath & "\\" & f.Name)',
  '      target = lnk.TargetPath',
  '      If InStr(1, target, env("AW_STAGE_DIR"), vbTextCompare) = 1 Then',
  '        lnk.TargetPath = env("AW_MAIN_DIR") & Mid(target, Len(env("AW_STAGE_DIR")) + 1)',
  '        lnk.Save',
  '      End If',
  '    End If',
  '  Next',
  'End Sub',
  'Set output = fs.CreateTextFile(env("AW_STAGE_EXIT"), True)',
  'output.WriteLine "stage-exit=" & exitCode',
  'output.Close',
  'Set output = fs.CreateTextFile(env("AW_STAGE_RESULT"), True)',
  'output.WriteLine "staged-exit=" & exitCode',
  'output.Close',
  '',
].join('\r\n')

/** 切换助手：等退出 → 校验 → 换名(带回滚) → 修注册表/快捷方式 → 重启新版。 */
export const APPLY_HELPER_SCRIPT = [
  'Set sh = CreateObject("WScript.Shell")',
  'Set env = sh.Environment("PROCESS")',
  'Set fs = CreateObject("Scripting.FileSystemObject")',
  'Sub Finish(result, code)',
  '  On Error Resume Next',
  '  Set output = fs.CreateTextFile(env("AW_APPLY_RESULT"), True)',
  '  output.WriteLine result',
  '  output.Close',
  '  WScript.Quit code',
  'End Sub',
  'On Error Resume Next',
  ...WAIT_PARENT_EXIT,
  'For Each folderPath In Array(env("AW_MAIN_DIR"), env("AW_STAGE_DIR"), env("AW_PREV_DIR"))',
  '  If folderPath <> env("AW_PREV_DIR") Or fs.FolderExists(folderPath) Then',
  '    Err.Clear',
  '    attrs = fs.GetFolder(folderPath).Attributes',
  '    If Err.Number <> 0 Then Finish "staged-incomplete", 1',
  '    If (attrs And 1024) <> 0 Then Finish "staged-incomplete", 1',
  '  End If',
  'Next',
  'expected = env("AW_APPLY_PKG_PROBE")',
  'pkg = ""',
  'On Error Resume Next',
  'pkg = fs.OpenTextFile(env("AW_STAGE_DIR") & "\\resources\\backend\\package.json").ReadAll',
  'On Error Resume Next',
  'If InStr(pkg, expected) = 0 Then Finish "staged-version-mismatch", 1',
  'If Not fs.FileExists(env("AW_STAGE_DIR") & "\\AgentWorkShop.exe") Then Finish "staged-incomplete", 1',
  'For Each required In Array("\\Uninstall AgentWorkShop.exe", "\\uninstallerIcon.ico", "\\resources\\app.asar", "\\resources\\node\\node.exe", "\\resources\\backend\\.output\\server\\index.mjs")',
  '  If Not fs.FileExists(env("AW_STAGE_DIR") & required) Then Finish "staged-incomplete", 1',
  'Next',
  'On Error Resume Next',
  'If fs.FolderExists(env("AW_PREV_DIR")) Then fs.DeleteFolder env("AW_PREV_DIR"), True',
  'On Error Resume Next',
  'fs.MoveFolder env("AW_MAIN_DIR"), env("AW_PREV_DIR")',
  'If Err.Number <> 0 Then Finish "main-rename-failed", 1',
  'On Error Resume Next',
  'fs.MoveFolder env("AW_STAGE_DIR"), env("AW_MAIN_DIR")',
  'If Err.Number <> 0 Then',
  '  On Error Resume Next',
  '  fs.MoveFolder env("AW_PREV_DIR"), env("AW_MAIN_DIR")',
  '  Finish "staged-rename-failed", 1',
  'End If',
  'sh.RegWrite env("AW_REG_INSTALL") & "\\InstallLocation", env("AW_MAIN_DIR"), "REG_SZ"',
  'sh.RegWrite env("AW_REG_UNINSTALL") & "\\DisplayVersion", env("AW_APPLY_VERSION"), "REG_SZ"',
  'sh.RegWrite env("AW_REG_UNINSTALL") & "\\UninstallString", """" & env("AW_MAIN_DIR") & "\\Uninstall AgentWorkShop.exe"" /currentuser", "REG_SZ"',
  'sh.RegWrite env("AW_REG_UNINSTALL") & "\\QuietUninstallString", """" & env("AW_MAIN_DIR") & "\\Uninstall AgentWorkShop.exe"" /currentuser /S", "REG_SZ"',
  'sh.RegWrite env("AW_REG_UNINSTALL") & "\\DisplayIcon", env("AW_MAIN_DIR") & "\\uninstallerIcon.ico", "REG_SZ"',
  'FixShortcuts sh.SpecialFolders("Desktop")',
  'FixShortcuts sh.SpecialFolders("StartMenu") & "\\Programs"',
  'Sub FixShortcuts(folderPath)',
  '  On Error Resume Next',
  '  Set folder = fs.GetFolder(folderPath)',
  '  If Err.Number <> 0 Then Exit Sub',
  '  For Each f In folder.Files',
  '    If LCase(fs.GetExtensionName(f.Name)) = "lnk" Then',
  '      Set lnk = sh.CreateShortcut(folderPath & "\\" & f.Name)',
  '      target = lnk.TargetPath',
  '      If InStr(1, target, env("AW_STAGE_DIR"), vbTextCompare) = 1 Then',
  '        lnk.TargetPath = env("AW_MAIN_DIR") & Mid(target, Len(env("AW_STAGE_DIR")) + 1)',
  '        lnk.Save',
  '      End If',
  '    End If',
  '  Next',
  '  For Each subFolder In folder.SubFolders',
  '    FixShortcuts subFolder.Path',
  '  Next',
  'End Sub',
  'On Error Resume Next',
  'fs.DeleteFile env("AW_STAGE_STATE"), True',
  'On Error Resume Next',
  'sh.Run """" & env("AW_MAIN_DIR") & "\\AgentWorkShop.exe""", 1, False',
  'Set output = fs.CreateTextFile(env("AW_APPLY_RESULT"), True)',
  'output.WriteLine "applied"',
  'output.Close',
  '',
].join('\r\n')

export async function readStageResult(profile) {
  const result = await readFile(join(profile, 'update-stage-result.txt'), 'ascii').catch(() => '')
  const code = result.trim()
  return ['pending', 'launch-failed', 'wait-failed', 'staged-exit'].includes(code)
    ? code
    : null
}

export async function readApplyResult(profile) {
  const result = await readFile(join(profile, 'update-apply-result.txt'), 'ascii').catch(() => '')
  const code = result.trim()
  return ['pending', 'applied', 'launch-failed', 'wait-failed', 'staged-version-mismatch', 'staged-incomplete', 'main-rename-failed', 'staged-rename-failed'].includes(code)
    ? code
    : null
}

async function spawnHiddenHelper(scriptPath, envPairs) {
  const root = process.env.SystemRoot || 'C:\\Windows'
  const child = spawn(win32.join(root, 'System32', 'wscript.exe'), ['//B', '//NoLogo', scriptPath], {
    env: { ...process.env, ...envPairs },
    detached: true,
    stdio: 'ignore',
    windowsHide: true,
  })
  await new Promise((resolve, reject) => {
    child.once('spawn', resolve)
    child.once('error', reject)
  })
  child.unref()
}

/**
 * 每次启动（含心跳重试）复核本次已验证的摘要，绝不执行状态文件指定的路径。
 * @param {{ release: object, installer: object, onPrepared?: (target: { isolatedDir?: string }) => void, [key: string]: unknown }} options
 */
export async function launchVerifiedStageHelper({ release, installer, onPrepared = undefined, ...options }) {
  const verified = await verifyDownloadedUpdate(release, installer)
  const target = await prepareStageTarget({ profile: options.profile, version: release.version, installerPath: verified.path })
  if (!target.ok) throw Object.assign(new Error(target.reason), { code: 'STAGE_TARGET_UNSAFE' })
  onPrepared?.(target)
  return launchStageHelper({ ...options, installerPath: verified.path })
}

/** 拉起暂存助手：写入脚本与标记文件后分离运行（应用退出不影响）。 */
export async function launchStageHelper({ profile, installerPath, stagingDir, mainDir, registryInstallKey, registryUninstallKey }) {
  const scriptPath = join(profile, `update-stage-helper-${randomUUID()}.vbs`)
  const resultPath = join(profile, 'update-stage-result.txt')
  const exitPath = join(profile, 'update-stage-helper-exit.txt')
  const backupPath = join(profile, 'update-stage-registry-backup.txt')
  try {
    await writeFile(scriptPath, STAGE_HELPER_SCRIPT, { encoding: 'ascii', flag: 'wx' })
    await writeFile(resultPath, 'pending\n', 'ascii')
    await spawnHiddenHelper(scriptPath, {
      AW_STAGE_INSTALLER: installerPath,
      AW_STAGE_DIR: stagingDir,
      AW_MAIN_DIR: mainDir,
      AW_REG_INSTALL: registryInstallKey,
      AW_REG_UNINSTALL: registryUninstallKey,
      AW_STAGE_EXIT: exitPath,
      AW_STAGE_BACKUP: backupPath,
      AW_STAGE_RESULT: resultPath,
    })
  }
  catch (err) {
    await unlink(scriptPath).catch(() => {})
    await writeFile(resultPath, 'launch-failed\n', 'ascii').catch(() => {})
    throw err
  }
}

/** 拉起切换助手：分离运行；应用写完 apply-requested 后自行退出。 */
export async function launchApplyHelper({ profile, stagingDir, mainDir, prevDir, version, parentPid, registryInstallKey, registryUninstallKey }) {
  if (!Number.isSafeInteger(parentPid) || parentPid <= 0) throw new Error('Invalid desktop process ID')
  const scriptPath = join(profile, `update-apply-helper-${randomUUID()}.vbs`)
  const resultPath = join(profile, 'update-apply-result.txt')
  try {
    await writeFile(scriptPath, APPLY_HELPER_SCRIPT, { encoding: 'ascii', flag: 'wx' })
    await writeFile(resultPath, 'pending\n', 'ascii')
    await spawnHiddenHelper(scriptPath, {
      AW_UPDATE_PARENT: String(parentPid),
      AW_STAGE_DIR: stagingDir,
      AW_MAIN_DIR: mainDir,
      AW_PREV_DIR: prevDir,
      AW_APPLY_VERSION: version,
      AW_APPLY_PKG_PROBE: `"version": ${JSON.stringify(version)}`,
      AW_REG_INSTALL: registryInstallKey,
      AW_REG_UNINSTALL: registryUninstallKey,
      AW_STAGE_STATE: join(profile, 'update-stage.json'),
      AW_APPLY_RESULT: resultPath,
    })
  }
  catch (err) {
    await unlink(scriptPath).catch(() => {})
    await writeFile(resultPath, 'launch-failed\n', 'ascii').catch(() => {})
    throw err
  }
}
