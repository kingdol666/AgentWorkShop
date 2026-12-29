/**
 * 数采基础设施凭据引导(必须在任何配置解析之前跑)。
 *
 * Nitro 按文件名排序装载插件:`00-daq-credentials` < `00-local-time` < `system-config`,
 * 因此本插件写入的 `AW_DAQ_*` 环境变量会被 system-config 的 env 覆盖解析捕获。
 *
 * 凭据来源优先级(见 infra-credentials.ts):运维显式配置 > 本机凭据文件 >
 * 存量容器自省 > 随机生成。内置模式和显式直连不访问 Docker。
 */
import { loadEffective } from '@/shared/config/engine.mjs'
import { dataDirFor, resolveRunMode } from '@/shared/config/home.mjs'
import { DAQ_DEPENDENCIES, hasEmbeddedFallback, isLoopbackHost } from '@/shared/daq/infra-plan.mjs'
import { loadOrCreateCredentials, publishCredentialsToEnv } from '@/server/services/workshop/daq/infra-credentials'

export default defineNitroPlugin(() => {
  if (process.env.DAQ_TSDB_URL || process.env.DAQ_MQTT_URL) return
  const { configPath, settingsPath } = resolveRunMode({ cwd: process.cwd(), packageRoot: process.env.AW_PACKAGE_ROOT ?? process.cwd(), env: process.env })
  const { effective } = loadEffective({ configPath, settingsPath }) as { effective: Record<string, unknown> }
  const mode = process.env.AW_DAQ_MODE?.trim().toLowerCase() || effective['daq.mode']
  const policy = process.env.AW_DAQ_STARTINFRASTRUCTURE?.trim().toLowerCase() || effective['daq.startInfrastructure']
  if (mode !== 'auto' && mode !== 'external') return
  if (mode === 'auto' && policy === 'auto' && hasEmbeddedFallback(dataDirFor())) return
  const adopt = !process.env.DAQ_OS_URL && (policy === 'auto' || policy === 'always')
    && DAQ_DEPENDENCIES.every(d => isLoopbackHost(String(effective[`daq.${d.key}.host`] ?? '127.0.0.1')))
  const creds = loadOrCreateCredentials({ adopt })
  publishCredentialsToEnv(creds)
})
