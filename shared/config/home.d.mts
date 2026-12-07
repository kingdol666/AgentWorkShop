// shared/config/home.mjs 的类型声明（供 nuxt 构建期 TS / 服务端引用）

export declare const HOME_DIRNAME: string

/**
 * 路径规范化为长路径形式:Windows 展开 8.3 短名(保留给定盘符/UNC 根),其余平台原样返回。
 * 路径尚不存在时按最近存在的祖先规范化;解析不出则原样返回。本函数不抛错。
 *
 * 背景:Node 24 的 libuv 对含短名分量的被监听目录 fs.watch 会在首个事件上 abort 进程,
 * 配置根/数据根与一切 fs.watch 目标都必须先经此函数展开为长路径。
 */
export declare function canonicalPath(input: string): string

/** 就地规范化配置根相关环境变量(AW_HOME / AW_DESKTOP_HOME / AW_DATA_DIR),返回同一 env 对象 */
export declare function canonicalHomeEnv(env?: NodeJS.ProcessEnv): NodeJS.ProcessEnv

/** 配置根：AW_HOME 环境变量 > ~/.AgentWorkShop(长路径形式) */
export declare function awHome(env?: NodeJS.ProcessEnv): string

/** 桌面端数据根(AW_DESKTOP_HOME > AW_HOME > ~/.AgentWorkShop;长路径形式) */
export declare function desktopHome(env?: NodeJS.ProcessEnv): string

/** 是否为 AgentWorkShop 项目检出（config.yml + nuxt.config.ts 齐备） */
export declare function isRepoRoot(dir: string | null | undefined): boolean

/** 从指定目录向上找项目检出根；找不到返回 null */
export declare function findRepoRoot(startDir?: string): string | null

/** 从指定目录向上找项目级配置根(<dir>/.AgentWorkShop 真实存在);找不到返回 null */
export declare function findLocalConfigRoot(startDir?: string): string | null

export interface RunModeInfo {
  mode: 'repo' | 'home'
  root: string | null
  /** 用户级根 ~/.AgentWorkShop（AW_HOME 可重定向） */
  home: string
  /** 当前生效配置根（repo=<repo>/.AgentWorkShop; home=~/.AgentWorkShop） */
  configRoot: string
  configPath: string
  settingsPath: string
  dataDir: string
}

/** 解析当前运行模式与全部路径（配置/设置/数据的单一判定入口） */
export declare function resolveRunMode(opts?: {
  cwd?: string
  packageRoot?: string
  env?: NodeJS.ProcessEnv
}): RunModeInfo

/** 运行数据目录：AW_DATA_DIR > home 模式配置根/data > repo 模式 cwd/.AgentWorkShop/data > cwd/data */
export declare function dataDirFor(cwd?: string, env?: NodeJS.ProcessEnv): string

/** 确保数据目录存在 + 旧位置(cwd/data、cwd/server/data)运行时文件迁入配置根（幂等） */
export declare function ensureDataDir(cwd?: string, env?: NodeJS.ProcessEnv): string

export interface AmlRootInfo {
  /** AML 数据根绝对路径 */
  dir: string
  /** 解析来源:AW_AML_DIR > repo 模式检出根 > home 模式配置根 > cwd 兜底 */
  mode: 'env' | 'repo' | 'home' | 'cwd'
  /** mode=repo 时的检出根;其余为 null */
  projectRoot: string | null
}

/** 解析 AML 数据根（AW_AML_DIR > 检出根/aml > 配置根/aml > cwd/aml） */
export declare function resolveAmlRoot(opts?: {
  cwd?: string
  env?: NodeJS.ProcessEnv
}): AmlRootInfo

/** AML 数据根绝对路径(仅解析,不创建) */
export declare function amlDirFor(cwd?: string, env?: NodeJS.ProcessEnv): string

/** 确保 AML 数据根存在并落标准子目录骨架（幂等）;返回该根路径 */
export declare function ensureAmlDir(cwd?: string, env?: NodeJS.ProcessEnv): string

declare const _default: {
  HOME_DIRNAME: string
  awHome: typeof awHome
  canonicalPath: typeof canonicalPath
  canonicalHomeEnv: typeof canonicalHomeEnv
  isRepoRoot: typeof isRepoRoot
  findRepoRoot: typeof findRepoRoot
  findLocalConfigRoot: typeof findLocalConfigRoot
  resolveRunMode: typeof resolveRunMode
  dataDirFor: typeof dataDirFor
  ensureDataDir: typeof ensureDataDir
  resolveAmlRoot: typeof resolveAmlRoot
  amlDirFor: typeof amlDirFor
  ensureAmlDir: typeof ensureAmlDir
}
export default _default
