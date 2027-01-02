import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, writeFileSync, mkdirSync, renameSync, rmSync, symlinkSync, utimesSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import {
  clearStageMarkers,
  INSTALL_REGISTRY_KEY,
  normalizeStageState,
  prepareStageTarget,
  PREV_DIR_NAME,
  readStageExitCode,
  readStageState,
  removeStageState,
  resolveStageRecovery,
  STAGE_EXIT_FILE,
  STAGE_HELPER_PREFIX,
  STAGE_RESULT_FILE,
  STAGED_DIR_NAME,
  stageFilePath,
  stageIsStale,
  stagingDirFor,
  verifyStagedInstall,
  writeStageState,
} from '../desktop/update-stage.mjs'
import { APPLY_HELPER_SCRIPT, launchVerifiedStageHelper, STAGE_HELPER_SCRIPT } from '../desktop/install-update.mjs'
import { installerNameFor } from '../desktop/update.mjs'

function tmpProfile() {
  return mkdtempSync(join(tmpdir(), 'aw-stage-'))
}

function addStageComponents(staged: string) {
  mkdirSync(join(staged, 'resources/node'), { recursive: true })
  mkdirSync(join(staged, 'resources/backend/.output/server'), { recursive: true })
  for (const file of ['resources/app.asar', 'resources/node/node.exe', 'resources/backend/.output/server/index.mjs', 'Uninstall AgentWorkShop.exe', 'uninstallerIcon.ico']) {
    writeFileSync(join(staged, file), 'x')
  }
}

test('stage state file round-trips and normalizes unknown content to "no state"', () => {
  const profile = tmpProfile()
  try {
    assert.equal(readStageState(profile), null)
    const written = writeStageState(profile, { stage: 'staging', version: 'v0.26.3', stagingDir: stagingDirFor(process.execPath), installerPath: 'D:/x/setup.exe' })
    assert.ok(written)
    assert.equal(written.stage, 'staging')
    assert.equal(written.version, '0.26.3', 'v-prefix stripped')
    assert.equal(readStageState(profile)?.stage, 'staging')
    writeFileSync(stageFilePath(profile), JSON.stringify({ ...written, stagingDir: join(profile, STAGED_DIR_NAME) }))
    assert.equal(readStageState(profile), null, 'a forged state cannot direct cleanup or application at another tree')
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
  const profile = tmpProfile()
  const staged = join(profile, STAGED_DIR_NAME)
  try {
    mkdirSync(join(staged, 'resources', 'backend'), { recursive: true })
    assert.equal(verifyStagedInstall(staged, '0.26.3').ok, false, 'missing exe is incomplete')
    writeFileSync(join(staged, 'AgentWorkShop.exe'), Buffer.alloc(33 * 1024 * 1024))
    assert.equal(verifyStagedInstall(staged, '0.26.3').ok, false, 'missing version manifest is incomplete')
    writeFileSync(join(staged, 'resources', 'backend', 'package.json'), JSON.stringify({ name: 'agentworkshop', version: '0.26.2' }))
    const mismatch = verifyStagedInstall(staged, '0.26.3')
    assert.equal(mismatch.ok, false)
    assert.match(mismatch.reason ?? '', /版本不匹配/)
    writeFileSync(join(staged, 'resources', 'backend', '暂存探针.txt'), 'x')
    writeFileSync(join(staged, 'resources', 'backend', 'package.json'), JSON.stringify({ name: 'agentworkshop', version: '0.26.3' }))
    assert.equal(verifyStagedInstall(staged, '0.11.0').ok, false)
    assert.equal(verifyStagedInstall(staged, '0.26.3').ok, false, 'exe plus version alone cannot prove extraction completed')
    addStageComponents(staged)
    assert.equal(verifyStagedInstall(staged, '0.26.3').ok, true)
    const alias = join(profile, 'linked')
    symlinkSync(staged, alias, process.platform === 'win32' ? 'junction' : 'dir')
    assert.equal(verifyStagedInstall(alias, '0.26.3').ok, false, 'a redirected root is never eligible for apply')
    writeFileSync(join(staged, 'Uninstall AgentWorkShop.exe'), '')
    assert.equal(verifyStagedInstall(staged, '0.26.3').ok, false, 'truncated uninstaller blocks apply')
  }
  finally {
    rmSync(profile, { recursive: true, force: true })
  }
})

test('staging and prev dirs are documented siblings of the main install (win32 flow only)', () => {
  // 分阶段更新是 win32-only（main.mjs 里平台守卫）；此处只断言目录命名词契约，
  // 不经 node:path（Linux CI 上 win32 路径语义不成立，运行时无此问题）。
  const parent = 'C:\\Users\\u\\AppData\\Local\\Programs'
  assert.equal(`${parent}\\agentworkshop-staged`.split('\\').at(-1), STAGED_DIR_NAME)
  assert.equal(`${parent}\\agentworkshop.prev`.split('\\').at(-1), PREV_DIR_NAME)
  assert.notEqual(STAGED_DIR_NAME, PREV_DIR_NAME)
})

test('a stage retry cannot execute a path recovered from disk without a verified download', async () => {
  const main = readFileSync(new URL('../desktop/main.mjs', import.meta.url), 'utf8')
  assert.doesNotMatch(main, /stage\.installerPath/)
  assert.equal(main.match(/await launchVerifiedStageHelper\(/g)?.length, 2)
  await assert.rejects(launchVerifiedStageHelper({ release: {}, installer: { path: 'unverified.exe' } }), /checksum/)
})

function failedTree() {
  const profile = tmpProfile()
  const main = join(profile, 'Programs', 'agentworkshop')
  const execPath = join(main, 'AgentWorkShop.exe')
  const stagingDir = stagingDirFor(execPath)
  const installerPath = join(profile, 'setup.exe')
  mkdirSync(main, { recursive: true })
  mkdirSync(stagingDir)
  writeFileSync(join(stagingDir, 'partial'), 'preserve')
  writeFileSync(execPath, 'running')
  const stage = { stage: 'staging-failed', version: '1.2.3', stagingDir, installerPath, startedAt: new Date().toISOString(), exitCode: 11 }
  writeStageState(profile, stage)
  const options = { profile, execPath, localAppData: profile, installerPath, version: stage.version, isIdle: async () => true }
  return { profile, stagingDir, stage, options }
}

test('a verified retry isolates only the known same-version failed sibling without deleting its contents', async () => {
  const { profile, stagingDir, options } = failedTree()
  try {
    const retry = await prepareStageTarget(options)
    assert.ok(retry.ok && 'isolatedDir' in retry && retry.isolatedDir)
    assert.ok(retry.isolatedDir.startsWith(stagingDir + '.failed-'))
    assert.equal(existsSync(stagingDir), false)
    assert.equal(readFileSync(join(retry.isolatedDir, 'partial'), 'utf8'), 'preserve')
    assert.equal(readFileSync(options.execPath, 'utf8'), 'running')
    assert.equal((await prepareStageTarget(options)).ok, true, 'missing stage permits a fresh extraction')
    mkdirSync(stagingDir)
    assert.equal((await prepareStageTarget(options)).ok, true, 'NSIS may have created an empty directory')
  }
  finally {
    rmSync(profile, { recursive: true, force: true })
  }
})

test('untrusted nonempty stages require manual attention and may never be silently claimed', async () => {
  const { profile, stagingDir, stage, options } = failedTree()
  try {
    for (const patch of [{ stage: 'staging' }, { version: '1.2.2' }, { stagingDir: profile }, { installerPath: 'unknown.exe' }, { startedAt: null }, null]) {
      writeFileSync(stageFilePath(profile), patch ? JSON.stringify({ ...stage, ...patch }) : 'broken')
      const outcome = await prepareStageTarget(options)
      assert.equal(outcome.ok, false)
      assert.ok('reason' in outcome && outcome.reason)
      assert.match(outcome.reason, /请人工检查/)
      assert.ok(outcome.reason.includes(stagingDir))
    }
    removeStageState(profile)
    assert.equal((await prepareStageTarget(options)).ok, false)
    assert.equal(readFileSync(join(stagingDir, 'partial'), 'utf8'), 'preserve')
  }
  finally {
    rmSync(profile, { recursive: true, force: true })
  }
})

test('active helpers, redirected paths and a tree replaced during the probe all prevent isolation', async () => {
  const { profile, stagingDir, options } = failedTree()
  try {
    assert.equal((await prepareStageTarget({ ...options, isIdle: async () => false })).ok, false)
    assert.equal((await prepareStageTarget({ ...options, localAppData: join(profile, 'other') })).ok, false)
    const original = join(profile, 'original')
    const changed = await prepareStageTarget({
      ...options,
      isIdle: async () => {
        renameSync(stagingDir, original)
        mkdirSync(stagingDir)
        writeFileSync(join(stagingDir, 'new'), 'preserve')
        return true
      },
    })
    assert.equal(changed.ok, false)
    assert.equal(readFileSync(join(stagingDir, 'new'), 'utf8'), 'preserve')
    renameSync(stagingDir, join(profile, 'replaced'))
    symlinkSync(original, stagingDir, process.platform === 'win32' ? 'junction' : 'dir')
    assert.equal((await prepareStageTarget(options)).ok, false)
    assert.equal(readFileSync(join(original, 'partial'), 'utf8'), 'preserve')
  }
  finally {
    rmSync(profile, { recursive: true, force: true })
  }
})

test('download verification precedes preparing the stage and replacing the failed marker', async () => {
  const { profile, stagingDir } = failedTree()
  try {
    const name = installerNameFor('1.2.3', process.platform, process.arch)!
    const path = join(profile, name)
    writeFileSync(path, 'altered payload')
    let prepared = false
    await assert.rejects(launchVerifiedStageHelper({
      profile,
      release: { version: '1.2.3', installer: { name }, sums: { name: 'SHA256SUMS.txt' } },
      installer: { path, sha256: '0'.repeat(64) },
      onPrepared: () => { prepared = true },
    }), /SHA-256 mismatch/)
    assert.equal(prepared, false)
    assert.equal(readFileSync(join(stagingDir, 'partial'), 'utf8'), 'preserve')
    assert.match(readFileSync(stageFilePath(profile), 'utf8'), /staging-failed/)
  }
  finally {
    rmSync(profile, { recursive: true, force: true })
  }
})

test('an explicit installation or validation failure cannot promote a leftover tree', () => {
  const main = readFileSync(new URL('../desktop/main.mjs', import.meta.url), 'utf8')
  assert.match(STAGE_HELPER_SCRIPT, /If Err\.Number <> 0 Then exitCode = -1/)
  assert.equal(main.match(/stage: 'staging-failed', exitCode: -1, error: err\.message/g)?.length, 2)
  assert.match(main, /if \(stage\.stage === 'staging-failed'\) \{[\s\S]*?if \(stage\.exitCode !== null && stage\.exitCode !== 0\) return\s+const verdict = verifyStagedInstall/)
  const profile = tmpProfile()
  try {
    for (const exitCode of [-1, 11]) {
      writeFileSync(join(profile, STAGE_EXIT_FILE), 'stage-exit=' + exitCode + '\n', 'ascii')
      assert.equal(readStageExitCode(profile), exitCode)
      writeStageState(profile, { stage: 'staging-failed', version: '1.2.3', stagingDir: stagingDirFor(process.execPath), exitCode })
      assert.equal(readStageState(profile)?.exitCode, exitCode)
    }
  }
  finally {
    rmSync(profile, { recursive: true, force: true })
  }
})

test('production NSIS only extracts a validated staging request before normal installation', () => {
  const build = readFileSync(new URL('../desktop/build.mjs', import.meta.url), 'utf8')
  assert.match(build, /!variant && \{ include: join\(desktop, 'stage-only\.nsh'\)/)
  const installerInclude = readFileSync(new URL('../desktop/stage-only.nsh', import.meta.url), 'utf8')
  assert.match(build, /createDesktopShortcut: 'always'/)
  assert.match(installerInclude, /!macro customInstall[\s\S]*ExecWait[^\r\n]*aw-repair-shortcuts\.vbs[\s\S]*!macroend/)
  const script = installerInclude.replace(/!macro customInstall[\s\S]*?!macroend/, '')
  assert.match(script, /!macro customInit/)
  assert.match(script, /ReadEnvStr \$R0 "AW_STAGE_DIR"[\s\S]*ReadEnvStr \$R1 "AW_MAIN_DIR"[\s\S]*ReadEnvStr \$R2 "AW_STAGE_INSTALLER"/)
  for (const guard of [
    '$R0 != ""', '$R1 != ""', '$R2 != ""', '$R3 == "agentworkshop-staged"', 'IfSilent',
    'StrCmp $R0 "$LOCALAPPDATA\\Programs\\agentworkshop-staged" 0 awStageRejected',
    'StrCmp $R1 "$LOCALAPPDATA\\Programs\\agentworkshop" 0 awStageRejected',
    'StrCmp $R2 "$EXEPATH" 0 awStageRejected', 'StrCmp $INSTDIR $R0 0 awStageRejected',
    'ReadRegStr $R4 HKCU "${INSTALL_REGISTRY_KEY}" "InstallLocation"', 'StrCmp $R4 $R1 0 awStageRejected',
    'IntOp $0 $0 & 0x410', 'awRequireDirectory "$LOCALAPPDATA\\Programs"', 'awRequireDirectory "$INSTDIR"',
    'awRequireDirectory "$R1"', 'CreateDirectoryW', 'awRequireDirectory "$R5"',
  ]) {
    assert.ok(script.includes(guard) && script.indexOf(guard) < script.indexOf('Nsis7z::Extract'), guard)
  }
  assert.doesNotMatch(script, /CHECK_APP_RUNNING|taskkill|uninstallOldVersion|WriteReg|ExecWait|RMDir \/r/i)
  assert.match(script, /\$\{APP_ARM64\}[\s\S]*\$\{APP_64\}[\s\S]*Nsis7z::Extract/)
  assert.match(script, /\$\{UNINSTALLER_OUT_FILE\}[\s\S]*\$\{UNINSTALLER_ICON\}[\s\S]*index\.mjs[\s\S]*Rename "\$R5" "\$INSTDIR"\s+IfErrors awStageRejected\s+!insertmacro quitSuccess/)
  assert.match(script, /awStageRejected:\s+SetErrorLevel 11\s+Quit\s+\$\{EndIf\}/)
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
  // 暂存期间快捷方式/卸载图标必须继续指向主目录（否则从桌面打开的是未验证的新树）
  assert.match(script, /sh\.RegWrite env\("AW_REG_UNINSTALL"\) & "\\DisplayIcon", installLocation & "\\uninstallerIcon\.ico"/)
  assert.match(script, /RepairAwShortcuts sh\.SpecialFolders\("Desktop"\)/)
  assert.match(script, /RepairAwShortcuts sh\.SpecialFolders\("StartMenu"\) & "\\Programs"/)
  assert.match(script, /If stagedTarget Then lnk\.TargetPath = mainExe/)
  assert.match(script, /lnk\.IconLocation = mainExe & Mid\(icon, separator\)/)
  assert.match(script, /output\.WriteLine "stage-exit=" & exitCode/)
})

test('apply helper verifies the staged version before any rename, and rolls back on failure', () => {
  const script = APPLY_HELPER_SCRIPT
  // 先等应用 PID 退出再动手
  assert.match(script, /Win32_Process WHERE ProcessId=/)
  assert.match(script, /attrs And 1024[\s\S]*Uninstall AgentWorkShop\.exe[\s\S]*index\.mjs[\s\S]*fs\.MoveFolder/)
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
  assert.match(script, /RepairAwShortcuts sh\.SpecialFolders\("Desktop"\)/)
  assert.match(script, /fs\.DeleteFile env\("AW_STAGE_STATE"\), True/)
  assert.match(script, /sh\.Run """" & env\("AW_MAIN_DIR"\) & "\\AgentWorkShop\.exe""", 1, False/)
})

test('a stale exit marker from a previous staging run is ignored', () => {
  const profile = tmpProfile()
  try {
    const file = join(profile, STAGE_EXIT_FILE)
    writeFileSync(file, 'stage-exit=0\n', 'ascii')
    const old = new Date(Date.now() - 60 * 60_000)
    utimesSync(file, old, old)
    const startedAt = Date.now() - 1_000
    assert.equal(readStageExitCode(profile, { since: startedAt }), null, 'old marker must not decide this run')
    assert.equal(readStageExitCode(profile), 0, 'without a window the marker is still readable')
    utimesSync(file, new Date(startedAt + 1_000), new Date(startedAt + 1_000))
    assert.equal(readStageExitCode(profile, { since: startedAt }), 0, 'fresh marker is accepted')
  }
  finally {
    rmSync(profile, { recursive: true, force: true })
  }
})

test('removeStageState deletes the state file instead of faking an applied result', () => {
  const profile = tmpProfile()
  try {
    writeStageState(profile, { stage: 'staged', version: '0.26.8', stagingDir: stagingDirFor(process.execPath) })
    assert.ok(readStageState(profile))
    removeStageState(profile)
    assert.equal(readStageState(profile), null)
    assert.throws(() => readFileSync(stageFilePath(profile)))
  }
  finally {
    rmSync(profile, { recursive: true, force: true })
  }
})

test('clearStageMarkers removes previous exits, results and helper scripts', () => {
  const profile = tmpProfile()
  try {
    writeFileSync(join(profile, STAGE_EXIT_FILE), 'stage-exit=0\n', 'ascii')
    writeFileSync(join(profile, STAGE_RESULT_FILE), 'staged-exit=0\n', 'ascii')
    writeFileSync(join(profile, `${STAGE_HELPER_PREFIX}deadbeef.vbs`), 'x', 'ascii')
    writeFileSync(join(profile, 'update-apply-result.txt'), 'applied\n', 'ascii')
    clearStageMarkers(profile)
    assert.equal(readStageExitCode(profile), null)
    assert.equal(readStageExitCode(profile, { since: 0 }), null)
    assert.throws(() => readFileSync(join(profile, STAGE_RESULT_FILE)))
    assert.throws(() => readFileSync(join(profile, `${STAGE_HELPER_PREFIX}deadbeef.vbs`)))
    // 与分阶段安装无关的结果文件不被清理
    assert.equal(readFileSync(join(profile, 'update-apply-result.txt'), 'utf8'), 'applied\n')
  }
  finally {
    rmSync(profile, { recursive: true, force: true })
  }
})

test('registry keys match the installed electron-builder identity', () => {
  assert.equal(INSTALL_REGISTRY_KEY, 'HKCU\\Software\\c9d2fe11-1b52-53cd-8d15-620195fcecd9')
  assert.match(verifyStagedInstall('D:/nonexistent-stage', '0.0.0').reason ?? '', /缺少 AgentWorkShop\.exe/)
})

test('stage state preserves recovery fields across the normalize round-trip', () => {
  const profile = tmpProfile()
  try {
    writeStageState(profile, {
      stage: 'apply-requested',
      version: '0.27.0',
      stagingDir: stagingDirFor(process.execPath),
      requestedAt: '2026-12-10T08:00:00.000Z',
      checkedAt: '2026-12-10T08:01:00.000Z',
      respawnCount: 2,
    })
    const stage = readStageState(profile)
    assert.equal(stage?.requestedAt, '2026-12-10T08:00:00.000Z', 'requestedAt survives read-back (apply recovery needs it)')
    assert.equal(stage?.checkedAt, '2026-12-10T08:01:00.000Z', 'checkedAt survives read-back (heartbeat throttle needs it)')
    assert.equal(stage?.respawnCount, 2, 'respawnCount survives read-back (bounded respawn needs it)')
    assert.equal(normalizeStageState({ stage: 'staged', version: '1.0.0', stagingDir: 'x' })?.respawnCount, null)
  }
  finally {
    rmSync(profile, { recursive: true, force: true })
  }
})

test('stageIsStale rejects staged trees at or below the running version (fail-closed on unparsable)', () => {
  const stage = (version: string) => ({ stage: 'staged', version, stagingDir: 'D:/x/agentworkshop-staged' })
  assert.equal(stageIsStale(stage('0.26.17'), '0.26.18'), true, 'older staged tree is stale')
  assert.equal(stageIsStale(stage('0.26.18'), '0.26.18'), true, 'same-version reapply is stale')
  assert.equal(stageIsStale(stage('0.26.19'), '0.26.18'), false, 'newer staged tree is applicable')
  assert.equal(stageIsStale(stage('v0.26.17'), '0.26.18'), true, 'v-prefix is normalized')
  assert.equal(stageIsStale(stage('garbage'), '0.26.18'), false, 'unparsable version is left to the verify chain')
  assert.equal(stageIsStale(null, '0.26.18'), false)
})

test('resolveStageRecovery never auto-applies: interrupted switches return to a user-clickable state', () => {
  const verifyOk = () => ({ ok: true as const })
  const verifyBad = () => ({ ok: false as const, reason: '缺少 AgentWorkShop.exe' })
  const stage = (patch: Record<string, unknown>) => ({
    stage: 'staged', version: '0.27.0', stagingDir: 'D:/x/agentworkshop-staged', ...patch,
  })
  // staging 在飞：不判陈旧、不打断（调用方续跑逻辑负责）
  assert.equal(resolveStageRecovery({ stage: stage({ stage: 'staging' }), currentVersion: '9.9.9', verifyStaged: verifyOk }), null)
  // 陈旧暂存优先于一切（除 staging）
  assert.equal(resolveStageRecovery({ stage: stage({ version: '0.26.17' }), currentVersion: '0.26.18', verifyStaged: verifyOk })?.action, 'discard-stale')
  assert.equal(resolveStageRecovery({ stage: stage({ stage: 'apply-requested', requestedAt: '' }), currentVersion: '0.27.0', verifyStaged: verifyOk })?.action, 'discard-stale')
  // staged：树完整保持可点击，树残缺转失败
  assert.equal(resolveStageRecovery({ stage: stage({}), currentVersion: '0.26.18', verifyStaged: verifyOk })?.action, 'keep-staged')
  assert.equal(resolveStageRecovery({ stage: stage({}), currentVersion: '0.26.18', verifyStaged: verifyBad })?.action, 'mark-failed')
  // apply-requested 中断：完整 → 回到 staged（用户再点一次），绝不自动应用
  const interrupted = resolveStageRecovery({ stage: stage({ stage: 'apply-requested', requestedAt: '' }), currentVersion: '0.26.18', verifyStaged: verifyOk })
  assert.equal(interrupted?.action, 'restore-staged')
  assert.equal(interrupted && 'autoApply' in interrupted, false)
  const broken = resolveStageRecovery({ stage: stage({ stage: 'apply-requested', requestedAt: '' }), currentVersion: '0.26.18', verifyStaged: verifyBad })
  assert.equal(broken?.action, 'mark-failed')
  assert.match(broken?.reason ?? '', /缺少 AgentWorkShop\.exe/)
})

test('resolveStageRecovery trusts the real staged tree produced by verifyStagedInstall', () => {
  const staged = mkdtempSync(join(tmpdir(), 'aw-staged-recovery-'))
  try {
    mkdirSync(join(staged, 'resources', 'backend'), { recursive: true })
    writeFileSync(join(staged, 'AgentWorkShop.exe'), Buffer.alloc(33 * 1024 * 1024))
    writeFileSync(join(staged, 'resources', 'backend', 'package.json'), JSON.stringify({ name: 'agentworkshop', version: '0.27.0' }))
    addStageComponents(staged)
    const stage = { stage: 'apply-requested', version: '0.27.0', stagingDir: staged, requestedAt: null }
    assert.equal(resolveStageRecovery({ stage, currentVersion: '0.26.18', verifyStaged: verifyStagedInstall })?.action, 'restore-staged')
    assert.equal(resolveStageRecovery({ stage, currentVersion: '0.27.0', verifyStaged: verifyStagedInstall })?.action, 'discard-stale')
  }
  finally {
    rmSync(staged, { recursive: true, force: true })
  }
})
