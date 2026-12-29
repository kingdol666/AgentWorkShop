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
import { randomUUID } from 'node:crypto'
import { existsSync, lstatSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { confirmStageIdle } from './install-wait.mjs'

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
    // apply-requested 的时间戳与 staging 心跳/重拉计数必须跨读写保留，
    // 否则恢复逻辑（重启后找回中断的切换）与心跳节流都会失真。
    requestedAt: typeof raw.requestedAt === 'string' ? raw.requestedAt : null,
    checkedAt: typeof raw.checkedAt === 'string' ? raw.checkedAt : null,
    respawnCount: Number.isSafeInteger(raw.respawnCount) ? raw.respawnCount : null,
    exitCode: Number.isFinite(raw.exitCode) ? raw.exitCode : null,
    error: typeof raw.error === 'string' ? raw.error : null,
  }
}

export function readStageState(profile, execPath = process.execPath) {
  try {
    const stage = normalizeStageState(JSON.parse(readFileSync(stageFilePath(profile), 'utf8')))
    // 恢复、清理、换名都只能作用于当前安装的固定相邻目录。
    return stage?.stagingDir === stagingDirFor(execPath) ? stage : null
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

// Electron 的 fs 会把 app.asar 当成虚拟目录；校验磁盘上的普通文件本身。
const diskStat = process.versions.electron ? createRequire(import.meta.url)('original-fs').lstatSync : lstatSync

/** 下载复核后、写入新阶段标记前调用。只改名隔离本次更新留下的失败目录，保留原始内容。 */
export async function prepareStageTarget({
  profile, version, installerPath, execPath = process.execPath, localAppData = process.env.LOCALAPPDATA, isIdle = confirmStageIdle,
}) {
  const stagingDir = stagingDirFor(execPath)
  const manual = { ok: false, reason: `无法确认暂存目录可用，已保留原内容。请人工检查并移走遗留目录后重试：${stagingDir}` }
  try {
    const root = diskStat(stagingDir, { throwIfNoEntry: false, bigint: true })
    if (!root) return { ok: true }
    const main = mainInstallDir(execPath)
    if (!localAppData || join(localAppData, 'Programs', 'agentworkshop', APP_EXECUTABLE).toLowerCase() !== execPath.toLowerCase()) return manual
    const safeDirs = () => [localAppData, dirname(main), main, stagingDir].every(dir => diskStat(dir).isDirectory())
    if (!safeDirs()) return manual
    if (!readdirSync(stagingDir).length) return { ok: true }
    const stage = readStageState(profile, execPath)
    if (stage?.stage !== 'staging-failed' || stage.version !== version || !installerPath || stage.installerPath !== installerPath
      || !Number.isFinite(Date.parse(stage.startedAt))) return manual
    if (!await isIdle()) {
      return { ok: false, reason: `无法确认安装器与更新助手均已退出或目录安全。已保留暂存目录，请稍后重试：${stagingDir}` }
    }
    // 探测期间其他实例可能完成了安装或替换了目录，禁止挪走别人的新树。
    const current = diskStat(stagingDir, { bigint: true })
    if (!safeDirs() || current.dev !== root.dev || current.ino !== root.ino
      || JSON.stringify(readStageState(profile, execPath)) !== JSON.stringify(stage)) return manual
    const isolatedDir = `${stagingDir}.failed-${randomUUID()}`
    renameSync(stagingDir, isolatedDir)
    return { ok: true, isolatedDir }
  }
  catch {
    return manual
  }
}

/** 只接受完整的本地暂存树，禁止把目录链接或残缺的解压结果晋升为可切换状态。 */
export function verifyStagedInstall(stagingDir, expectedVersion) {
  const exePath = join(stagingDir, APP_EXECUTABLE)
  if (!existsSync(exePath)) return { ok: false, reason: `缺少 ${APP_EXECUTABLE}` }
  try {
    for (const dir of ['', 'resources', 'resources/backend']) {
      if (!diskStat(join(stagingDir, dir)).isDirectory()) return { ok: false, reason: '暂存目录异常或存在链接' }
    }
    const exe = diskStat(exePath)
    if (!exe.isFile() || exe.size < 32 * 1024 * 1024) return { ok: false, reason: '主程序体积异常，解压未完成' }
  }
  catch {
    return { ok: false, reason: '主程序不可读' }
  }
  const pkgPath = join(stagingDir, 'resources', 'backend', 'package.json')
  try {
    if (!diskStat(pkgPath).isFile()) return { ok: false, reason: '暂存版本清单异常' }
    const pkg = JSON.parse(readFileSync(pkgPath, 'utf8'))
    if (pkg?.version !== expectedVersion) return { ok: false, reason: `版本不匹配：暂存 ${pkg?.version ?? '未知'} ≠ 目标 ${expectedVersion}` }
  }
  catch {
    return { ok: false, reason: '无法读取暂存版本清单' }
  }
  try {
    for (const dir of ['resources/node', 'resources/backend/.output', 'resources/backend/.output/server']) {
      if (!diskStat(join(stagingDir, dir)).isDirectory()) return { ok: false, reason: '暂存目录异常或存在链接' }
    }
    for (const file of ['Uninstall AgentWorkShop.exe', 'uninstallerIcon.ico', 'resources/app.asar', 'resources/node/node.exe', 'resources/backend/.output/server/index.mjs']) {
      const stat = diskStat(join(stagingDir, file))
      if (!stat.isFile() || !stat.size) return { ok: false, reason: `暂存文件异常：${file}` }
    }
  }
  catch {
    return { ok: false, reason: '暂存组件不完整，请重新检查更新' }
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

/** 本地版本比较（与 update.mjs compareVersions 同规则；本模块保持零依赖）。 */
function compareStageVersions(a, b) {
  const parse = (raw) => {
    const match = /^v?(\d+)\.(\d+)\.(\d+)(?:[-+].*)?$/i.exec(String(raw ?? '').trim())
    const parts = match?.slice(1).map(Number)
    return parts?.every(Number.isSafeInteger) ? parts : null
  }
  const pa = parse(a)
  const pb = parse(b)
  if (!pa || !pb) return null
  for (let i = 0; i < 3; i++) {
    if (pa[i] !== pb[i]) return pa[i] > pb[i] ? 1 : -1
  }
  return 0
}

/**
 * 陈旧暂存判定：暂存版本 ≤ 当前运行版本 → 该暂存已无意义。
 * 「重启并更新」绝不允许把用户装回旧版或同版重装（R18 高危缺陷修复）。
 * 版本不可解析 → fail-closed 视为不陈旧（交给既有校验链兜底）。
 */
export function stageIsStale(stage, currentVersion) {
  const order = compareStageVersions(stage?.version, currentVersion)
  return order !== null && order <= 0
}

/**
 * staged / apply-requested 的启动与轮询恢复决策（纯函数，可单测）。
 *
 * 铁律：恢复路径绝不允许自动应用 —— 切换必须回到「用户点击」才发生
 * （自动下载/暂存可以，自动重启不行）。apply-requested 中断后只能：
 *  - 暂存树完整 → restore-staged（按钮回归，用户再次点击）；
 *  - 树不完整 → mark-failed（可见错误，用户可重试下载/暂存）。
 * staging 在飞不判陈旧（无法安全打断，与 discardStaleStage 同语义），返回 null
 * 交由调用方既有的续跑逻辑处理；staging-failed / applied 亦由既有流程兜底。
 */
export function resolveStageRecovery({ stage, currentVersion, verifyStaged }) {
  if (!stage) return null
  if (stage.stage === 'staging') return null
  if (stageIsStale(stage, currentVersion)) {
    return { action: 'discard-stale', reason: `暂存 v${stage.version} ≤ 当前 v${currentVersion}` }
  }
  if (stage.stage === 'apply-requested') {
    const verdict = verifyStaged(stage.stagingDir, stage.version)
    return verdict.ok ? { action: 'restore-staged' } : { action: 'mark-failed', reason: verdict.reason }
  }
  if (stage.stage === 'staged') {
    const verdict = verifyStaged(stage.stagingDir, stage.version)
    return verdict.ok ? { action: 'keep-staged' } : { action: 'mark-failed', reason: verdict.reason }
  }
  return null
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
