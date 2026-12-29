// shared/daq/infra-plan.mjs 的类型声明（供服务端 TS / 单测引用）

export type DepKey = 'mqtt' | 'timescale' | 'objectstore'
export type DepState = 'ours' | 'free' | 'relocated' | 'external' | 'unavailable'

export interface DaqDependency {
  key: DepKey
  label: string
  /** compose 服务名 */
  service: string
  /** 容器内端口 */
  containerPort: number
  defaultPort: number
  /** 覆盖宿主机端口的 compose 插值变量 */
  env: string
}

export interface PortMapping {
  /** 发布到的宿主机地址；为空表示全部地址 */
  host: string
  published: number
  target: number
}

export interface DockerInventory {
  containers: { name: string, state: string, project: string | null, ports: PortMapping[] }[]
  volumes: Set<string>
}

export interface DockerCli {
  lastError?: string | null
  /** 一次 ps + 一次 volume ls 取全量清单；守护进程不可达时返回 null */
  inventory(): Promise<DockerInventory | null>
  /** 读容器环境变量（停止的容器也读得到）；读不到返回 null */
  containerEnv(name: string): Promise<Record<string, string> | null>
}

export interface InfraPlanInput {
  /** 配置 daq 段 */
  cfg: {
    mqtt: { host?: string, port?: number }
    timescale: { host?: string, port?: number }
    objectstore?: { host?: string, port?: number }
  }
  /** daq.startInfrastructure */
  policy: 'auto' | 'always' | 'never'
  /** 数据目录：规划文件落在这里，也是派生身份的来源 */
  dataDir: string
  /** compose 文件；缺省按启动目录 → 包内种子查找 */
  composeFile?: string | null
  docker: DockerCli | null
  isPortFree?: (host: string, port: number) => Promise<boolean>
  creds?: { tsSecret: string, osAccessId: string, osSecret: string, fresh?: boolean } | null
  /** 运维显式配置了凭据的依赖（须在把本机凭据注入环境变量之前判定） */
  operatorOwned?: Partial<Record<DepKey, boolean>>
  /** 不能选的端口（应用自己的监听端口） */
  avoid?: number[]
  /** 本机凭据的 env 文件（与规划变量一起交给 compose --env-file） */
  credentialEnvFiles?: string[]
  /** 拉起失败后的重试依据 */
  forced?: { stack?: string | null, rejectPorts?: Iterable<number> }
}

export interface DepStatus {
  host: string
  port: number
  configuredPort: number
  state: DepState
  container: string | null
  reason: string | null
}

export interface Relocation {
  dependency: DepKey
  label: string
  from: number | null
  to: number
  reason: string
}

export interface InfraPlan {
  version: 1
  /** false = 不规划（只直连），reason 说明原因 */
  managed: boolean
  reason?: string
  dataDir: string
  planFile: string
  composeFile: string | null
  project: string | null
  /** null = 默认身份 awshop-daq-* */
  stack: string | null
  identityReason: string | null
  cfgPorts: Record<DepKey, number>
  ports: Record<DepKey, number>
  deps: Partial<Record<DepKey, DepStatus>>
  relocated: Relocation[]
  needsUp: boolean
  upServices: string[]
  startedBy: 'docker' | 'direct'
  compose: {
    project: string
    composeFile: string
    overrideFile: string | null
    overrideYml: string | null
    planEnvFile: string
    env: Record<string, string>
    /** 运维照此可手动复现同一套栈 */
    args: string[]
  } | null
  persistError?: string
}

export declare const PLAN_FILE: 'daq-infra-plan.json'
export declare const PLAN_ENV_FILE: 'daq-infra-plan.env'
export declare const STACK_ENV: 'AW_DAQ_STACK'
export declare const LEGACY_STACK: 'awshop'
export declare const DAQ_DEPENDENCIES: readonly DaqDependency[]

export declare function isLoopbackHost(host: string | null | undefined): boolean
export declare function composeProjectName(dir: string): string
export declare function deriveStackId(dataDir: string): string
export declare function containerName(stack: string | null, service: string): string
export declare function parsePortMappings(text: string): PortMapping[]
export declare function parseInventory(psText: string, volumeText: string): DockerInventory
export declare function classifyComposeError(text: string | undefined): 'name-conflict' | 'port-bind' | 'image-pull' | 'missing-variable' | 'unknown'
/** compose 报错里出错的那个服务(如 daq-minio);认不出返回 null */
export declare function failedComposeService(text: string | undefined): string | null
/** 可选依赖:镜像拉不下来时可以先不拉起,平台按既有语义降级(图像帧落本地磁盘) */
export declare const OPTIONAL_SERVICES: readonly string[]
export declare function supportsPlanInterpolation(text: string): boolean
export declare function buildOverrideYml(o: { stack: string | null, ports: Record<DepKey, number>, cfgPorts: Record<DepKey, number> }): string | null
export declare function composeUpArgs(o: { composeFile: string, overrideFile?: string | null, project: string, envFiles?: string[], services: string[] }): string[]
export declare function applyPlanToConfig<T extends { mqtt: { port: number }, timescale: { port: number }, objectstore?: { port: number } }>(cfg: T, plan: { managed: boolean, ports?: Partial<Record<DepKey, number>> } | null | undefined): T
export declare function portIsFree(host: string, port: number, timeoutMs?: number): Promise<boolean>
export declare function createDockerCli(o?: { exec?: (...args: any[]) => Promise<{ stdout: string, stderr: string }> }): DockerCli
export declare function runCompose(o: { args: string[], cwd: string, env: NodeJS.ProcessEnv, timeoutMs: number }): Promise<{ ok: boolean, stdout?: string, stderr?: string, timedOut?: boolean, error?: string }>
export declare function startComposeDetached(o: { args: string[], cwd: string, env: NodeJS.ProcessEnv, logFile: string }): import('node:child_process').ChildProcess
export declare function planFilePath(dataDir: string): string
export declare function embeddedFallbackPath(dataDir: string): string
export declare function hasEmbeddedFallback(dataDir: string): boolean
export declare function readPlanFile(file: string): { version: number, cfgPorts: Record<DepKey, number>, ports?: Record<DepKey, number>, stack?: string | null, identityReason?: string | null } | null
export declare function writePlanFile(file: string, plan: object): void
export declare function planEnvContent(env: Record<string, string>): string
export declare function locateComposeFile(o?: { cwd?: string, packageRoot?: string | null }): string | null
/** 上次规划过且配置未变 → 规划后的端口;否则配置端口(aw start 预检 / aw doctor 只读) */
export declare function plannedConfig<T extends InfraPlanInput['cfg']>(cfg: T, dataDir: string | null | undefined): { cfg: T, plan: { ports: Record<DepKey, number>, relocated?: Relocation[] } | null }
export declare function planDaqInfrastructure(o: InfraPlanInput): Promise<InfraPlan>
