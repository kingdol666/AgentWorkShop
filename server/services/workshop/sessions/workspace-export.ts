/**
 * 工作目录导出落点解析(DAQ/MES 导出共用)。
 *
 * 只接受工作目录内的相对子目录:拒绝绝对路径、`..` 穿越、空路径与工作目录根,
 * 并在创建目录前对最近存在祖先做 realpath 包含校验(阻断符号链接/junction 越界)。
 * 工作目录根来自运行时可信 cwd(会话工作目录/工作项目根),绝不取自工具参数。
 */
import { lstatSync, mkdirSync, realpathSync } from 'node:fs'
import { isAbsolute, relative, resolve, sep } from 'node:path'

export type WorkspaceExportResolution
  = | { ok: true, dir: string, root: string }
    | { ok: false, error: string }

function isWithin(parent: string, child: string): boolean {
  const rel = relative(parent, child)
  return rel === '' || (!isAbsolute(rel) && rel !== '..' && !rel.startsWith(`..${sep}`))
}

function unavailable(message: string): WorkspaceExportResolution {
  return { ok: false, error: message }
}

export function resolveWorkspaceExportDir(
  workspaceRoot: string | null | undefined,
  folderRaw: unknown,
  opts: { fallback?: string, label?: string } = {},
): WorkspaceExportResolution {
  const label = opts.label ?? '导出'
  const rootRaw = typeof workspaceRoot === 'string' ? workspaceRoot.trim() : ''
  if (!rootRaw || !isAbsolute(rootRaw)) {
    return unavailable(`${label}到工作目录被拒:当前会话没有可用工作目录(需在会话/工作项目中绑定工作目录)。`)
  }
  let root: string
  try {
    const st = lstatSync(rootRaw)
    if (!st.isDirectory() || st.isSymbolicLink()) {
      return unavailable(`${label}到工作目录被拒:当前会话工作目录不是可用目录(${rootRaw})。`)
    }
    root = realpathSync.native(rootRaw)
  }
  catch {
    return unavailable(`${label}到工作目录被拒:当前会话工作目录不可用(${rootRaw})。`)
  }

  const rawFolder = typeof folderRaw === 'string' ? folderRaw.trim() : ''
  const raw = rawFolder || (opts.fallback ?? '').trim()
  if (!raw) {
    return unavailable(`${label}到工作目录被拒:folder 必须是非空的工作目录内相对子目录。`)
  }
  if (raw.includes('\0') || isAbsolute(raw) || /^[A-Za-z]:[\\/]/.test(raw) || raw.startsWith('\\\\')) {
    return unavailable(`${label}到工作目录被拒:folder 必须是工作目录内的相对子目录(收到 ${rawFolder || raw})。`)
  }
  // 统一分隔符:Windows 的反斜杠在 POSIX 上不能被当作普通文件名字符绕过 `..` 校验。
  const normalized = raw.replace(/\\/g, '/')
  const target = resolve(root, normalized)
  if (!isWithin(root, target)) {
    return unavailable(`${label}到工作目录被拒:folder=${rawFolder || raw} 越出工作目录根 ${root}。`)
  }
  if (target === root) {
    return unavailable(`${label}到工作目录被拒:folder 必须指向工作目录下的子目录,不能直接是工作目录根。`)
  }

  // 创建前校验最近存在祖先的真实路径:任何符号链接/junction 跳到工作目录外都拒绝。
  let probe = target
  for (;;) {
    try {
      const st = lstatSync(probe)
      if (probe === target && st.isSymbolicLink()) {
        return unavailable(`${label}到工作目录被拒:目标目录不能是符号链接(${target})。`)
      }
      const realProbe = realpathSync.native(probe)
      if (!isWithin(root, realProbe)) {
        return unavailable(`${label}到工作目录被拒:folder=${rawFolder || raw} 经符号链接越出工作目录根 ${root}。`)
      }
      if (probe === target && !st.isDirectory()) {
        return unavailable(`${label}到工作目录被拒:目标路径已存在但不是目录(${target})。`)
      }
      if (!isWithin(realProbe, target) && !isWithin(target, realProbe)) {
        return unavailable(`${label}到工作目录被拒:folder=${rawFolder || raw} 的路径解析不一致。`)
      }
      break
    }
    catch (err) {
      const code = (err as NodeJS.ErrnoException | undefined)?.code
      if (code !== 'ENOENT') {
        return unavailable(`${label}到工作目录被拒:无法校验目标目录(${err instanceof Error ? err.message : String(err)})。`)
      }
      const parent = resolve(probe, '..')
      if (parent === probe) {
        return unavailable(`${label}到工作目录被拒:无法解析目标目录。`)
      }
      probe = parent
    }
  }

  try {
    mkdirp(target)
  }
  catch (err) {
    return unavailable(`${label}到工作目录失败:${err instanceof Error ? err.message : String(err)}`)
  }
  try {
    const realTarget = realpathSync.native(target)
    if (realTarget === root || !isWithin(root, realTarget)) {
      return unavailable(`${label}到工作目录被拒:目标目录越出工作目录根 ${root}。`)
    }
    return { ok: true, dir: target, root }
  }
  catch {
    return unavailable(`${label}到工作目录被拒:目标目录创建后不可用(${target})。`)
  }
}

/** mkdirSync recursive 的薄封装(保留显式调用便于测试替换) */
function mkdirp(target: string): void {
  mkdirSync(target, { recursive: true })
}
