/** bash 子进程环境净化：平台密钥不进入模型可驱动的 shell（与子进程引擎同一条边界） */
import { scrubPlatformSecrets } from '../../adapters/line-spawn'

export interface SpawnContext {
  command: string
  cwd: string
  env: NodeJS.ProcessEnv
}

export function scrubSpawnContext(ctx: SpawnContext): SpawnContext {
  return { ...ctx, env: scrubPlatformSecrets(ctx.env) }
}
