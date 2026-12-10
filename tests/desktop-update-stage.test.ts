import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, writeFileSync, mkdirSync, rmSync, utimesSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import {
  clearStageMarkers,
  INSTALL_REGISTRY_KEY,
  normalizeStageState,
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

test('staging and prev dirs are documented siblings of the main install (win32 flow only)', () => {
  // 分阶段更新是 win32-only（main.mjs 里平台守卫）；此处只断言目录命名词契约，
  // 不经 node:path（Linux CI 上 win32 路径语义不成立，运行时无此问题）。
  const parent = 'C:\\Users\\u\\AppData\\Local\\Programs'
  assert.equal(`${parent}\\agentworkshop-staged`.split('\\').at(-1), STAGED_DIR_NAME)
  assert.equal(`${parent}\\agentworkshop.prev`.split('\\').at(-1), PREV_DIR_NAME)
  assert.notEqual(STAGED_DIR_NAME, PREV_DIR_NAME)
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
  assert.match(script, /RetargetShortcuts sh\.SpecialFolders\("Desktop"\)/)
  assert.match(script, /RetargetShortcuts sh\.SpecialFolders\("StartMenu"\) & "\\Programs"/)
  assert.match(script, /lnk\.TargetPath = env\("AW_MAIN_DIR"\) & Mid\(target, Len\(env\("AW_STAGE_DIR"\)\) \+ 1\)/)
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
    writeStageState(profile, { stage: 'staged', version: '0.26.8', stagingDir: 'D:/x/agentworkshop-staged' })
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
  assert.match(verifyStagedInstall('D:/nonexistent-stage', '0.0.0').reason, /缺少 AgentWorkShop\.exe/)
})

test('stage state preserves recovery fields across the normalize round-trip', () => {
  const profile = tmpProfile()
  try {
    writeStageState(profile, {
      stage: 'apply-requested',
      version: '0.27.0',
      stagingDir: 'D:/x/agentworkshop-staged',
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
    const stage = { stage: 'apply-requested', version: '0.27.0', stagingDir: staged, requestedAt: null }
    assert.equal(resolveStageRecovery({ stage, currentVersion: '0.26.18', verifyStaged: verifyStagedInstall })?.action, 'restore-staged')
    assert.equal(resolveStageRecovery({ stage, currentVersion: '0.27.0', verifyStaged: verifyStagedInstall })?.action, 'discard-stale')
  }
  finally {
    rmSync(staged, { recursive: true, force: true })
  }
})
