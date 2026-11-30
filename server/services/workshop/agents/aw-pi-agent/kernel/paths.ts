/** aw-pi 的受管路径：全部经运行模式解析（隔离实例/项目模式共用一套逻辑） */
import { join } from 'node:path'
import { resolveRunMode } from '@/shared/config/home.mjs'

export function awPiAgentDir(): string {
  return join(resolveRunMode().configRoot, 'harness', 'aw-pi')
}

export function awPiSessionDirFor(agentId: string): string {
  const run = resolveRunMode()
  return join(run.dataDir, 'harness', 'aw-pi', 'sessions', agentId || 'unknown')
}

export function awPiModelsPath(): string {
  return join(awPiAgentDir(), 'models.json')
}
