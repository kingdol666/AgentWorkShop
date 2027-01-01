/**
 * CodexAgentImplClient —— codex 子进程与客户端管理
 * (拆分层,承 CodexAgentImplHitl;方法体与原文件逐行一致)
 */
import { CodexAgentImplHitl } from './hitl'
import type { AgentRunContext } from '../agent-interface'
import { StdioJsonRpcClient } from '../adapters/stdio-jsonrpc'
import { bindHarnessProcess, markHarnessProcessExit, registerHarnessProcess } from '../harness-process'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { generateMcpBridgeEnv } from '../harness-env'
import { harnessSettings } from '../../settings'
import { basename, dirname, join, resolve } from 'node:path'
import { log } from './helpers'
import { randomUUID } from 'node:crypto'
import { tmpdir } from 'node:os'

export abstract class CodexAgentImplClient extends CodexAgentImplHitl {
  protected async ensureClient(ctx: AgentRunContext): Promise<void> {
    if (!this.workspace) this.workspace = ctx.workspace
    if (!this.agentInfo) {
      this.channelId = ctx.channelId
      this.agentRole = ctx.role
      this.refreshIdentity()
    }
    if (this.client?.alive && this.threadId) return
    if (this.client && !this.client.alive) {
      this.client = null
      this.threadId = null
    }
    this.clientStarting ??= this.startClient().finally(() => {
      this.clientStarting = null
    })
    await this.clientStarting
  }

  protected async startClient(): Promise<void> {
    const command = this.config.command ?? harnessSettings().codex_command
    // CODEX_HOME and the MCP definition must exist before app-server reads its startup config.
    let env: Record<string, string>
    try {
      env = this.writeCodexHomeConfig()
    }
    catch (error) {
      this.releaseIsolatedHome(this.isolatedHome)
      throw error
    }
    const client = new StdioJsonRpcClient({
      name: 'codex',
      command,
      args: [...(this.config.args ?? []), 'app-server'],
      cwd: this.config.cwd ?? process.cwd(),
      env,
      requestTimeoutMs: 60_000,
    })
    const pidRef = { pid: undefined as number | undefined }
    client.onExit((code) => {
      if (pidRef.pid) markHarnessProcessExit(pidRef.pid, code)
      if (this.client !== client) return
      this.client = null
      this.threadId = null
      this.releaseIsolatedHome(this.isolatedHome)
      log.warn(`[CodexAgent:${this.selfAgentId}] codex app-server 退出(code=${code});下回合自动重生`)
    })
    // Make a partially initialized client reachable by cancellation during the handshake.
    this.client = client
    try {
      await client.start()
      pidRef.pid = client.pid
      if (client.pid) {
        registerHarnessProcess(client.pid, { harness: 'codex', command, args: ['app-server'] })
        bindHarnessProcess(client.pid, { agentId: this.selfAgentId, channelId: this.channelId, name: this.agentName, role: this.agentRole })
      }

      // 握手
      await client.request('initialize', {
        clientInfo: { name: 'agentworkshop', title: 'AgentWorkShop', version: '0.8.0' },
      }, 30_000)
      client.notify('initialized', {})

      // 建会话
      const result = await client.request('thread/start', {
        ...(this.config.model ? { model: this.config.model } : {}),
        cwd: this.config.cwd ?? process.cwd(),
        approvalPolicy: this.config.approvalPolicy ?? 'on-request',
        sandbox: this.config.sandbox ?? 'workspace-write',
      }, 60_000) as Record<string, unknown>
      const thread = (result?.thread ?? result) as Record<string, unknown>
      if (this.client !== client || !client.alive) throw new Error('codex app-server 在握手期间已停止')
      this.threadId = typeof thread?.id === 'string' ? thread.id : null
      if (!this.threadId) throw new Error('codex thread/start 未返回 thread id')

      // 事件监听挂接(通知在 streamTurn 内按回合订阅;此处仅挂请求处理器)
      client.onRequest((req) => {
        if (req.method === 'item/commandExecution/requestApproval' || req.method === 'item/fileChange/requestApproval') {
          const p = (req.params ?? {}) as Record<string, unknown>
          this.registerApprovalHitl(req.id, String(p.itemId ?? randomUUID()), req.method === 'item/fileChange/requestApproval' ? 'file' : 'command', p)
        }
        else if (req.method === 'tool/requestUserInput') {
          const p = (req.params ?? {}) as Record<string, unknown>
          this.registerUserInputHitl(req.id, p)
        }
        else {
          client.respondError(req.id, -32601, `方法不存在: ${req.method}`)
        }
      })
    }
    catch (error) {
      if (this.client === client) await this.dispose()
      else await client.dispose()
      throw error
    }
  }

  private isolatedHome?: string

  override async dispose(): Promise<void> {
    const home = this.isolatedHome
    this.isolatedHome = undefined
    try {
      await super.dispose()
    }
    finally {
      this.releaseIsolatedHome(home)
    }
  }

  private releaseIsolatedHome(home: string | undefined): void {
    if (!home) return
    if (this.isolatedHome === home) this.isolatedHome = undefined
    const target = resolve(home)
    if (dirname(target) !== resolve(tmpdir()) || !/^aw-codex-[A-Za-z0-9]{6}$/.test(basename(target))) return
    try {
      rmSync(target, { recursive: true, force: true, maxRetries: 3 })
    }
    catch (error) {
      log.warn(`[CodexAgent:${this.selfAgentId}] 临时 CODEX_HOME 清理失败`, error)
    }
  }

  /** Codex reads MCP settings at app-server startup. Persist names only, never agent or turn credentials. */
  protected writeCodexHomeConfig(): Record<string, string> {
    const home = this.config.codexHome || (this.isolatedHome ??= mkdtempSync(join(tmpdir(), 'aw-codex-')))
    mkdirSync(home, { recursive: true, mode: 0o700 })
    const configFile = join(home, 'config.toml')
    const seed = join(process.env.HOME ?? process.env.USERPROFILE ?? '', '.codex')
    if (!this.config.codexHome) {
      for (const file of ['auth.json', 'cc-switch-model-catalog.json']) {
        const src = join(seed, file)
        if (existsSync(src) && !existsSync(join(home, file))) copyFileSync(src, join(home, file))
      }
    }
    const existing = existsSync(configFile) ? readFileSync(configFile, 'utf8') : null
    const seedConfig = join(seed, 'config.toml')
    const source = existing ?? (!this.config.codexHome && existsSync(seedConfig) ? readFileSync(seedConfig, 'utf8') : '')
    const bridge = generateMcpBridgeEnv({
      agentId: this.selfAgentId,
      token: this.config.token,
      baseUrl: this.config.baseUrl,
      bridgePath: this.config.mcpBridgePath,
    })
    // Replace our own sections (including legacy static .env) only. Never forward credentials
    // to an unrelated server which happens to be called "aw".
    const marker = '[mcp_servers.aw] # AgentWorkShop'
    const sections = source.split(/(?=^\[)/m)
    const header = /^\[mcp_servers\.aw\][ \t]*(?:#[^\r\n]*)?\r?$/m
    const old = sections.find(section => header.test(section))
    if (old && !old.startsWith(marker) && !/^args\s*=\s*\[.*aw-mcp-bridge\.mjs["']\s*\]/m.test(old)) {
      throw new Error('CODEX_HOME 含其他名为 aw 的 MCP 服务，请为该 Agent 指定独立目录。')
    }
    let retained = sections.filter(section => section !== old && !(old && section.startsWith('[mcp_servers.aw.env]'))).join('')
    if (this.config.effort) {
      retained = `model_reasoning_effort = ${JSON.stringify(this.config.effort)}\n`
        + retained.replace(/^model_reasoning_effort[ \t]*=[^\r\n]*\r?\n?/m, '')
    }
    const section = [
      marker,
      'env_vars = ["AW_BASE_URL", "AW_AGENT_ID", "AW_AGENT_TOKEN", "AW_MCP_TOOL_TIMEOUT_MS", "AW_MCP_DISPATCH_TURN"]',
      `command = ${JSON.stringify(process.execPath)}`,
      `args = [${JSON.stringify(bridge.bridgePath)}]`,
      'required = true',
      '',
    ].join('\n')
    const next = retained + (retained && !retained.endsWith('\n') ? '\n' : '') + section
    if (existing !== next) writeFileSync(configFile, next, { encoding: 'utf8', mode: 0o600 })
    return { CODEX_HOME: home, ...bridge.bridgeEnv }
  }
}
