/**
 * 受控子进程拉起工具(harness 适配器共用)。
 *
 * 安全约束:
 *  - 永不走 shell —— 除一种 Windows 特例:.cmd/.bat shim(如 npm 全局安装的
 *    codex.cmd)不能被 CreateProcess 直接执行,须经固定的 'cmd.exe' /d /s /c
 *    包装;此时逐参数做严格校验(拒绝引号与控制字符)并全量引号包裹,参数面
 *    仍是结构化且无元字符的,不存在可注入的自由文本。
 *  - 包装器是字面量 'cmd.exe',不由环境变量或请求决定;
 *  - 命令先经 assertPlainExecutable(拒绝 shell 元字符)与 PATH 解析
 *    (必须解析为磁盘上真实存在的文件)才可拉起。
 */
import { spawn as launchChildProcess, type ChildProcess } from 'node:child_process'
import { accessSync, constants as fsConstants, existsSync, statSync } from 'node:fs'
import { join } from 'node:path'

const SHELL_META = /[\r\n;&|`<>$]/

/**
 * 平台自身凭据:不得随 process.env 继承给 harness 子进程。
 * 引擎需要的 provider key 与 AW_ 身份变量由各 impl 的显式 env 传入(cleanEnv 或 bridgeEnv),
 * 这里只剥离"平台会话/管理员口令/隧道令牌"这类与引擎无关的秘密。
 */
const PLATFORM_SECRET_ENV = [
  'NUXT_SESSION_PASSWORD',
  'AW_DESKTOP_INSTANCE',
  'AW_STOP_TOKEN',
  'AW_MCP_DISPATCH_TURN',
  'AW_ADMIN_PASSWORD',
  'AW_E2E_ADMIN_PASSWORD',
  'AW_E2E_PASSWORD',
  'AW_E2E_TOKEN',
  'AW_E2E_ADMIN_TOKEN',
  'SCHED_E2E_PASSWORD',
  'AW_TUI_PASSWORD',
  'ADMIN_TOKEN',
  'CLOUDFLARE_TUNNEL_TOKEN',
  'AW_DAQ_OBJECTSTORE_SECRETKEY',
  'AW_DAQ_INGEST_TOKEN',
  'AW_AGENT_TOKEN',
] as const

/**
 * 名称即秘密的通用规则。显式名单永远追不上运维在宿主环境里导出的
 * HUGGINGFACEHUB_API_TOKEN / NPM_TOKEN / AWS_SECRET_ACCESS_KEY 之类变量;
 * 2026-11-25 实机验收中 agent 的 bash 工具用 `env` 读到了宿主 HF/npm 令牌,
 * 证明只靠显式名单不足。带这些后缀/前缀的键一律不透传,引擎需要的
 * provider key 由 options.env 显式注入(合并在清洗之后)。
 */
const SENSITIVE_ENV_SUFFIX = /(TOKEN|SECRET|SECRETKEY|SECRET_KEY|PASSWORD|PASSWD|APIKEY|API_KEY|ACCESS_KEY|PRIVATE_KEY|CREDENTIALS?)$/i
/** `PGPASSWORD`/`MYSQL_PWD` 这类不带分隔符的宿主口令变量 */
const SENSITIVE_ENV_PWD = /(^|_)PWD$/i
const SENSITIVE_ENV_PREFIX = /^(HUGGINGFACE|HF_|NPM_|NODE_AUTH_TOKEN|GITHUB_|GH_|AWS_|OPENAI_|ANTHROPIC_|AZURE_|GOOGLE_API|COHERE_|MISTRAL_|GROQ_)/i
/** 引擎侧显式占位(测试/适配器用于传递引擎 provider 凭据):放行 */
const ENGINE_PASSTHROUGH = /^AW_ENGINE_/i

function isSensitiveEnvKey(key: string): boolean {
  if (ENGINE_PASSTHROUGH.test(key)) return false
  return SENSITIVE_ENV_SUFFIX.test(key) || SENSITIVE_ENV_PWD.test(key) || SENSITIVE_ENV_PREFIX.test(key)
}

/**
 * 剥离平台自身秘密(会话口令/管理员口令/隧道令牌 + 名称即秘密的通用规则)。
 * 导出给不经 spawnLineProcess 的启动器(omp RPC 客户端)复用,避免两套口径。
 * 注意:调用方应在**清洗之后的合并顺序**里叠加显式 options.env,否则引擎
 * provider key 会被一并剥掉。
 */
export function scrubPlatformSecrets(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const deny = new Set<string>(PLATFORM_SECRET_ENV)
  return Object.fromEntries(Object.entries(env).filter(([k]) => !deny.has(k) && !isSensitiveEnvKey(k)))
}

/** 拒绝 shell 元字符(命令只能是纯可执行路径) */
export function assertPlainExecutable(command: string): string {
  if (!command || SHELL_META.test(command)) {
    throw new Error(`非法 harness 命令(含 shell 元字符或为空): ${JSON.stringify(command.slice(0, 80))}`)
  }
  return command
}

/** PATH 解析裸命令名 → 绝对路径。Windows 按 PATHEXT 解析;POSIX 要求可执行位。
 *  显式路径(含目录分隔符/盘符)只在文件实际存在且可执行时返回该路径。
 *  导出:harness 可用性探测(harness-availability.ts)复用同一解析规则,保证「探测可用」与「真实拉起」同源。 */
export function resolveOnPath(command: string): string | null {
  if (!command) return null
  const hasDir = command.includes('/') || command.includes('\\') || /^[A-Za-z]:/.test(command)
  if (process.platform !== 'win32') {
    const isExecutable = (p: string): boolean => {
      try {
        if (!existsSync(p) || !statSync(p).isFile()) return false
        accessSync(p, fsConstants.X_OK)
        return true
      }
      catch {
        return false
      }
    }
    if (hasDir) return isExecutable(command) ? command : null
    for (const dir of (process.env.PATH ?? process.env.Path ?? '').split(':').filter(Boolean)) {
      const full = join(dir, command)
      if (isExecutable(full)) return full
    }
    return null
  }
  const isFile = (p: string): boolean => {
    try {
      return existsSync(p) && statSync(p).isFile()
    }
    catch {
      return false
    }
  }
  const exts = ((process.env.PATHEXT ?? process.env.PathExt)?.split(';').filter(Boolean) ?? ['.EXE', '.CMD', '.BAT', '.COM']).map(e => e.toLowerCase())
  const bases = hasDir
    ? [command]
    : (process.env.PATH ?? process.env.Path ?? '').split(';').filter(Boolean).map(dir => join(dir, command))
  // PATHEXT 顺序(.exe → .cmd → …)优先;裸名兜底(npm sh 脚本,win 上不可执行,仅最后回退)
  for (const base of bases) {
    for (const ext of exts) {
      const full = base + ext
      if (isFile(full)) return full
    }
  }
  for (const base of bases) {
    if (isFile(base)) return base
  }
  return null
}

/**
 * 命令解析:裸名经 PATH 解析,返回磁盘上的绝对路径;.cmd/.bat 标记 needsCmd。
 */
function resolveExecutable(command: string): { file: string, needsCmd: boolean } {
  assertPlainExecutable(command)
  const file = resolveOnPath(command) ?? command
  if (process.platform === 'win32') {
    const lower = file.toLowerCase()
    if (lower.endsWith('.cmd') || lower.endsWith('.bat')) return { file, needsCmd: true }
  }
  return { file, needsCmd: false }
}

export interface LineSpawnOptions {
  cwd?: string
  env?: Record<string, string>
  /** true = 完全替换环境变量(白名单语义,不继承 process.env —— Agent 可控代码的子进程必须用) */
  cleanEnv?: boolean
}

/** .cmd 包装时的逐参数校验(引号/控制字符会改变 cmd 解析,拒绝) */
function assertCmdSafeArg(arg: string): string {
  if (/["\r\n\0]/.test(arg)) {
    throw new Error(`参数含引号/控制字符,拒绝经 cmd 包装执行: ${JSON.stringify(arg.slice(0, 80))}`)
  }
  return arg
}

/** 拉起逐行 stdio 子进程(命令已经 resolveExecutable 校验) */
export function spawnLineProcess(command: string, args: string[], options: LineSpawnOptions = {}): ChildProcess {
  const { file, needsCmd } = resolveExecutable(command)
  const env = options.cleanEnv
    ? { ...options.env }
    : { ...scrubPlatformSecrets(process.env), ...options.env }
  if (needsCmd) {
    // Windows .cmd shim:固定包装器 'cmd.exe' + /d /s /c。
    // 可执行文件路径无条件引号包裹:无空格路径裸奔时,/s 模式的 cmd 会吞掉
    // 路径中的反斜杠(C:\Users\... → C:Users...),引擎进程立即退出(code=1)。
    // 整条命令行再包一层引号:/s 语义下 cmd 剥离最外层引号后执行剩余部分,
    // 内层引号(带空格的参数)原样保留 —— 否则「尾带引号参数」会让 cmd 把
    // 整行误解析为一个命令名(典型报错:不是内部或外部命令)。
    // 参数仍逐个经 assertCmdSafeArg 校验(拒绝引号与控制字符),引号包裹不引入注入面。
    const line = [
      `"${[`"${file}"`, ...args.map(a => assertCmdSafeArg(a)).map((token) => {
        token = token.replace(/[\];&`<>$]/g, '^$1')
        return token.includes(' ') ? `"${token}"` : token
      })].join(' ')}"`,
    ]
    return launchChildProcess('cmd.exe', ['/d', '/s', '/c', ...line], {
      stdio: ['pipe', 'pipe', 'pipe'],
      cwd: options.cwd ?? process.cwd(),
      env,
      windowsHide: true,
      shell: false,
      windowsVerbatimArguments: true,
    })
  }
  return launchChildProcess(file, args, {
    stdio: ['pipe', 'pipe', 'pipe'],
    cwd: options.cwd ?? process.cwd(),
    env,
    windowsHide: true,
    shell: false,
  })
}
