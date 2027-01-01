import { statSync } from 'node:fs'
import { resolve } from 'node:path'
import type { StdioJsonRpcClient } from './adapters/stdio-jsonrpc'
import { generateMcpBridgeEnv, type McpBridgeEnvInput } from './harness-env'

// ACP stdio has no "type" discriminator. Never put the lease in the engine's
// environment, where an unrelated, globally configured MCP server could inherit it.
export function acpBridgeServer(input: Omit<McpBridgeEnvInput, 'extra'>) {
  if (!input.agentId || !input.token) throw new Error('ACP 工具桥缺少成员身份或凭证，请检查当前成员绑定。')
  const { bridgeEnv, bridgePath } = generateMcpBridgeEnv(input)
  const path = resolve(bridgePath)
  if (!statSync(path, { throwIfNoEntry: false })?.isFile()) throw new Error('ACP 工具桥脚本不存在，请检查安装包或 mcpBridgePath。')
  return {
    name: 'aw_session',
    command: process.execPath,
    args: [path],
    env: Object.entries(bridgeEnv).map(([name, value]) => ({ name, value })),
  }
}

export async function openAcpSession(
  client: StdioJsonRpcClient,
  harness: 'dsh' | 'hermes',
  methods: { initialize: string, sessionNew: string },
  cwd: string,
  server: ReturnType<typeof acpBridgeServer>,
): Promise<string> {
  try {
    await client.request(methods.initialize, { protocolVersion: 1, clientCapabilities: {} }, 30_000)
      .catch(async (error) => {
        await client.request(methods.initialize, { protocolVersion: '2025-06-01', clientCapabilities: {} }, 30_000)
          .catch(() => { throw error })
      })
    // Some older CLIs echo the entire rejected request, including the token.
    const created = await client.request<{ sessionId?: string, id?: string }>(methods.sessionNew, {
      cwd, mcpServers: [server],
    }, 60_000).catch(() => {
      throw new Error(`${harness} session/new 失败。请确认 CLI 支持 ACP 会话级 stdio mcpServers，并检查工作目录、模型和平台工具桥。`)
    })
    const id = created?.sessionId ?? created?.id
    if (!id || typeof id !== 'string') throw new Error(`${harness} session/new 未返回 sessionId`)
    return id
  }
  catch (error) {
    await client.dispose().catch(() => {})
    throw error
  }
}
