/**
 * 模型目录探测：进程级 ModelRuntime 读受管 models.json（含管理员登记的自定义网关）。
 * 只在 kernel 目录内 import pi；结果 5 分钟缓存由 harness-models.ts 负责。
 */
import { join } from 'node:path'
import { loadPi } from './load'
import { awPiAgentDir } from './paths'

export interface PiModelEntry {
  provider: string
  id: string
  reasoning: boolean
}

export async function listPiModels(): Promise<PiModelEntry[]> {
  const pi = await loadPi()
  const dir = awPiAgentDir()
  const runtime = await pi.ModelRuntime.create({
    authPath: join(dir, 'auth.json'),
    modelsPath: join(dir, 'models.json'),
    allowModelNetwork: false,
  })
  const models = runtime.getModels()
  return models.map(m => ({ provider: m.provider, id: m.id, reasoning: m.reasoning === true }))
}
