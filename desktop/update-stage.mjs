/**
 * 分阶段桌面更新（2026-12-04 重设计，对齐常规在线更新软件的体验）：
 *
 *   下载校验完成 → 自动后台暂存安装（应用继续可用，可随时退出，助手进程续跑）
 *   → 暂存树校验通过（stage='staged'）→ 更新中心才出现「重启并更新」按钮
 *   → 点击后由分离助手完成 原子目录换名 + 注册表/快捷方式 修正 → 重启进新版。
 *
 * 铁律：
 *  - 「重启」动作只允许在 staged（暂存树已存在且版本匹配）后出现，杜绝解压未完就重启；
 *  - 暂存安装绝不触碰正在运行的旧版本目录（先摘除注册表旧记录，装完恢复）；
 *  - 应用退出不中断暂存（wscript 分离进程），重开后旧版照常服务。
 */
import { existsSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

export const STAGE_STATE_FILE = 'update-stage.json'
export const STAGE_EXIT_FILE = 'update-stage-helper-exit.txt'
export const STAGE_RESULT_FILE = 'update-stage-result.txt'
export const STAGE_REGISTRY_BACKUP_FILE = 'update-stage-registry-backup.txt'
export const STAGE_HELPER_PREFIX = 'update-stage-helper-'
export const APP_EXECUTABLE = 'AgentWorkShop.exe'
export const STAGED_DIR_NAME = 'agentworkshop-staged'
export const PREV_DIR_NAME = 'agentworkshop.prev'

// electron-builder 由 appId 派生的确定性键名（NSIS per-user 安装写 HKCU）。
export const INSTALL_REGISTRY_KEY = 'HKCU\\Software\\c9d2fe11-1b52-53cd-8d15-620195fcecd9'
export const UNINSTALL_REGISTRY_KEY = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\c9d2fe11-1b52-53cd-8d15-620195fcecd9'

export const STAGE_STAGES = ['staging', 'staging-exit', 'staged', 'staging-failed', 'apply-requested', 'applied']

export function stageFilePath(profile) {
  return join(profile, STAGE_STATE_FILE)
}

export function stageExitFilePath(profile) {
  return join(profile, STAGE_EXIT_FILE)
}

/** 打包态主安装目录与其旁边的暂存/回退目录。 */
export function mainInstallDir(execPath) {
  return dirname(execPath)
}

export function stagingDirFor(execPath) {
  return join(dirname(dirname(execPath)), STAGED_DIR_NAME)
}

export function prevDirFor(execPath) {
  return join(dirname(dirname(execPath)), PREV_DIR_NAME)
}

/** 未知/损坏的阶段文件一律按无状态处理（fail-closed 到不显示重启按钮）。 */
export function normalizeStageState(raw) {
  if (!raw || typeof raw !== 'object') return null
  if (!STAGE_STAGES.includes(raw.stage)) return null
  if (typeof raw.version !== 'string' || !/^v?\d+\.\d+\.\d+/.test(raw.version)) return null
  if (typeof raw.stagingDir !== 'string' || raw.stagingDir.length === 0) return null
  return {
    stage: raw.stage,
    version: String(raw.version).replace(/^v/, ''),
    stagingDir: raw.stagingDir,
    installerPath: typeof raw.installerPath === 'string' ? raw.installerPath : null,
    startedAt: typeof raw.startedAt === 'string' ? raw.startedAt : null,
    updatedAt: typeof raw.updatedAt === 'string' ? raw.updatedAt : null,
    verifiedAt: typeof raw.verifiedAt === 'string' ? raw.verifiedAt : null,
    exitCode: Number.isFinite(raw.exitCode) ? raw.exitCode : null,
    error: typeof raw.error === 'string' ? raw.error : null,
  }
}

export function readStageState(profile) {
  try {
    return normalizeStageState(JSON.parse(readFileSync(stageFilePath(profile), 'utf8')))
  }
  catch {
    return null
  }
}

export function writeStageState(profile, patch) {
  const next = { ...readStageState(profile), ...patch, updatedAt: new Date().toISOString() }
  writeFileSync(stageFilePath(profile), `${JSON.stringify(next, null, 2)}\n`, 'utf8')
  return normalizeStageState(next)
}

/** 清掉阶段文件（丢弃过期暂存时使用；与 apply 完成后的 clearStageState 语义不同）。 */
export function removeStageState(profile) {
  try {
    rmSync(stageFilePath(profile), { force: true })
  }
  catch {
    // 删不掉只影响下一次状态显示，不阻塞更新。
  }
}

export function clearStageState(profile) {
  try {
    writeFileSync(stageFilePath(profile), `${JSON.stringify({ stage: 'applied', cleared: true }, null, 2)}\n`, 'utf8')
  }
  catch {
    // 状态文件写不进去只影响下一次 UI 提示，不阻塞更新本身。
  }
}

/** 暂存树完整性：exe 在且足够大 + backend 版本与目标一致，两者都过才算 staged。 */
export function verifyStagedInstall(stagingDir, expectedVersion) {
  const exePath = join(stagingDir, APP_EXECUTABLE)
  if (!existsSync(exePath)) return { ok: false, reason: `缺少 ${APP_EXECUTABLE}` }
  try {
    if (statSync(exePath).size < 32 * 1024 * 1024) return { ok: false, reason: '主程序体积异常，解压未完成' }
  }
  catch {
    return { ok: false, reason: '主程序不可读' }
  }
  const pkgPath = join(stagingDir, 'resources', 'backend', 'package.json')
  try {
    const pkg = JSON.parse(readFileSync(pkgPath, 'utf8'))
    if (pkg?.version !== expectedVersion) return { ok: false, reason: `版本不匹配：暂存 ${pkg?.version ?? '未知'} ≠ 目标 ${expectedVersion}` }
  }
  catch {
    return { ok: false, reason: '无法读取暂存版本清单' }
  }
  return { ok: true }
}

/**
 * 安装器退出标记。`since`（本次 staging 的 startedAt）用来拒绝上一轮遗留的
 * 标记文件：NSIS 静默解压 442 MB 需要数分钟，若把旧标记当成本轮结果，
 * 会在解压刚开始时误判「缺少 AgentWorkShop.exe」。
 */
export function readStageExitCode(profile, { since } = {}) {
  const file = stageExitFilePath(profile)
  try {
    if (Number.isFinite(since) && statSync(file).mtimeMs < since) return null
    const raw = readFileSync(file, 'utf8').trim()
    const match = /^stage-exit=(-?\d+)$/.exec(raw)
    return match ? Number(match[1]) : null
  }
  catch {
    return null
  }
}

/** 新一轮 staging 前清掉上一轮的退出/结果/备份标记与旧助手脚本（避免误读陈旧结果）。 */
export function clearStageMarkers(profile) {
  for (const name of [STAGE_EXIT_FILE, STAGE_RESULT_FILE, STAGE_REGISTRY_BACKUP_FILE]) {
    try {
      rmSync(join(profile, name), { force: true })
    }
    catch {
      // 清理失败不阻塞本轮安装；since 时间戳仍会挡住陈旧标记。
    }
  }
  try {
    for (const name of readdirSync(profile)) {
      if (name.startsWith(STAGE_HELPER_PREFIX) && name.endsWith('.vbs')) {
        try {
          rmSync(join(profile, name), { force: true })
        }
        catch {
          // 助手脚本可能正被 wscript 占用，忽略即可。
        }
      }
    }
  }
  catch {
    // profile 目录不可读时不影响安装流程。
  }
}
