// ============================================================
// 工具链/编译器自动发现(aw doctor 用;纯只读探测,不执行外部命令)
// ============================================================
import { accessSync, constants, statSync } from 'node:fs'
import { join } from 'node:path'

/** PATH 目录去空白/去引号(Windows 安装器常写入带引号的目录项) */
function cleanPathDir(dir) {
  const text = String(dir ?? '').trim()
  if ((text.startsWith('"') && text.endsWith('"')) || (text.startsWith('\'') && text.endsWith('\''))) {
    return text.slice(1, -1).trim()
  }
  return text
}

/** 仅真实可执行普通文件才算命中:目录/无执行权限文件不得报成编译器 */
function isExecutableFile(path, platform = process.platform) {
  try {
    if (!statSync(path).isFile()) return false
    if (platform !== 'win32') accessSync(path, constants.X_OK)
    return true
  }
  catch {
    return false
  }
}

/** 在 PATH(/PATHEXT) 上定位可执行文件；不执行外部命令，避免 doctor 被慢命令拖住 */
export function resolveOnPath(command, opts = {}) {
  const platform = opts.platform ?? process.platform
  const sep = opts.delimiter ?? (platform === 'win32' ? ';' : ':')
  const pathEnv = opts.path ?? process.env.PATH ?? ''
  const pathext = String(opts.pathext ?? process.env.PATHEXT ?? '.EXE;.CMD;.BAT;.COM')
  const dirs = String(pathEnv).split(sep).map(cleanPathDir).filter(Boolean)
  const exts = platform === 'win32' ? pathext.split(';').map(s => s.trim()).filter(Boolean) : ['']
  for (const dir of dirs) {
    for (const ext of exts) {
      const candidate = join(dir, platform === 'win32' ? `${command}${ext}` : command)
      if (isExecutableFile(candidate, platform)) return candidate
    }
  }
  return null
}

/** 发现可用工具链/编译器：项目本地优先，其次 PATH 与系统固定位置；只报事实，不因可选工具缺失失败 */
export function discoverToolchains(root, opts = {}) {
  const platform = opts.platform ?? process.platform
  const found = []
  const addTool = (label, path, source) => {
    if (path && !found.some(t => t.label === label && t.path === path)) found.push({ label, path, source })
  }
  addTool('Node.js', process.execPath, 'runtime')
  if (root) {
    const localCandidates = platform === 'win32'
      ? [join(root, 'node_modules', '.bin', 'tsc.cmd'), join(root, 'node_modules', 'typescript', 'bin', 'tsc')]
      : [join(root, 'node_modules', '.bin', 'tsc'), join(root, 'node_modules', 'typescript', 'bin', 'tsc')]
    addTool('TypeScript', localCandidates.find(c => isExecutableFile(c, platform)) ?? null, 'project-local')
  }
  const pathTools = [
    ['TypeScript', 'tsc'], ['C 编译器', 'gcc'], ['C++ 编译器', 'g++'], ['Clang', 'clang'],
    ['MSVC', 'cl'], ['.NET', 'dotnet'], ['Java', 'javac'], ['Go', 'go'], ['Rust', 'rustc'],
    ['Python', 'python'], ['uv', 'uv'], ['Git', 'git'],
  ]
  for (const [label, command] of pathTools) addTool(label, resolveOnPath(command, opts), 'PATH')
  if (platform === 'win32' && opts.includeSystem !== false) {
    const windir = opts.windir ?? process.env.WINDIR ?? process.env.SystemRoot ?? 'C:\\Windows'
    const csc = [
      join(windir, 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe'),
      join(windir, 'Microsoft.NET', 'Framework', 'v4.0.30319', 'csc.exe'),
    ].find(c => isExecutableFile(c, platform))
    addTool('C# 编译器(csc)', csc ?? null, 'system')
  }
  return found
}
