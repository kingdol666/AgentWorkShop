#!/usr/bin/env node
/**
 * mcp/aw-mcp-server.mjs —— AgentWorkShop 工业 MCP server(stdio,共用 mcp/catalog 工具事实源)。
 *
 * 工具面与内置插件 server/plugins-builtin/mcp-adapter 的 Streamable HTTP MCP 完全一致:
 * 同一 buildCatalogTools()、同一 rt 接口、同一 mcp.enabled 总闸与结果截断保护。
 * stdio 特有优势:自动发现本机运行实例端口(锁文件 → 惯例端口 → config.yml)与断线重发现。
 *
 * 启动:  aw mcp            (或 node mcp/aw-mcp-server.mjs)
 * 诊断:  aw mcp --doctor
 * 客户端配置: aw mcp --print-config
 *
 * 环境变量(全部可选):
 *   AW_BASE_URL / AW_PORT / AW_HOME   实例定位与配置根
 *   AW_TOKEN 或 AW_EMAIL + AW_PASSWORD 平台用户鉴权
 *   AW_MCP_TIMEOUT_MS                 默认工具 HTTP 超时(默认 30000)
 *   AW_MCP_PLUGIN_WRITE=1             允许受控插件开发文件工具(仍需 confirm + admin)
 *   AW_MCP_ALLOW_SHARED_SIM_WRITE=1   允许写共享模拟器(仍需工具 confirm:true)
 */
import { createInterface } from 'node:readline'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { realpathSync } from 'node:fs'
import { readMcpEnabled } from './discovery.mjs'
import {
  AuthRequiredError,
  LoginError,
  MCP_DISABLED_TEXT,
  apiCall,
  attachRuntime,
  defaultIsMcpEnabled,
  doLogin,
  pinCredentials,
} from './catalog/http.mjs'
import { fail, truncateToolResult } from './catalog/helpers.mjs'
import { buildCatalogTools } from './catalog/index.mjs'
import { createHostBag } from './host-bag.mjs'

export { AuthRequiredError, LoginError, apiCall, doLogin }

export function createState(opts = {}) {
  const env = opts.env ?? process.env
  const state = {
    env,
    cwd: opts.cwd ?? process.cwd(),
    base: String(env.AW_BASE_URL ?? '').trim().replace(/\/$/, '') || null,
    port: null,
    source: null,
    token: env?.AW_TOKEN ?? null,
    user: null,
    loginError: null,
  }
  const port = Number(env.AW_PORT)
  pinCredentials(state, state.base || (Number.isInteger(port) && port > 0 ? `http://127.0.0.1:${port}` : null))
  return ensureRuntime(state)
}

function stdioHostBag(state) {
  const envOf = k => state.env?.[k] ?? process.env[k]
  return createHostBag({
    canWritePluginFiles: () => String(envOf('AW_MCP_PLUGIN_WRITE') ?? '').trim() === '1',
    allowSharedSimWrite: () => String(envOf('AW_MCP_ALLOW_SHARED_SIM_WRITE') ?? '').trim() === '1',
    simSourceDir: () => envOf('PLC_SIM_DIR') || envOf('SIM_DIR') || undefined,
    simDefaultBase: () => envOf('SIM_BASE') || 'http://127.0.0.1:4010',
  })
}

function ensureRuntime(state) {
  if (state._rtAttached) return state
  attachRuntime(state, {
    isMcpEnabledFn: () => defaultIsMcpEnabled(state),
    statusExtra: () => ({ transport: 'stdio', plugin: null, mcpUrl: null }),
  })
  state.host = stdioHostBag(state)
  state._rtAttached = true
  return state
}

/**
 * 工具面:共享 catalog 全量工具(与插件 HTTP 工具面同源)。
 * 返回元素含 { name, description, inputSchema, annotations, run }(另带 group/risk/routes 元数据)。
 */
export function buildToolDefs() {
  return buildCatalogTools()
}

let _defs = null
export function TOOL_DEFS() {
  if (!_defs) _defs = buildToolDefs()
  return _defs
}

/** MCP 集成总闸(与历史 stdio 3s 缓存行为一致) */
export function isMcpEnabled(state) {
  const now = Date.now()
  if (!state._mcpEnabledCache || now - state._mcpEnabledCache.at > 3000) {
    state._mcpEnabledCache = { at: now, value: readMcpEnabled({ cwd: state.cwd, env: state.env }) }
  }
  return state._mcpEnabledCache.value
}

/** 处理一条 JSON-RPC 消息;通知返回 null(保持既有调用契约与错误码) */
export async function handleMessage(state, msg) {
  ensureRuntime(state)
  const { id, method, params } = msg ?? {}
  const isRequest = id !== undefined && id !== null
  const respond = result => (isRequest ? { jsonrpc: '2.0', id, result } : null)
  const respondError = (code, message) => (isRequest ? { jsonrpc: '2.0', id, error: { code, message } } : null)

  try {
    switch (method) {
      case 'initialize':
        return respond({
          protocolVersion: params?.protocolVersion ?? '2024-11-05',
          capabilities: { tools: { listChanged: false } },
          serverInfo: { name: 'aw-industrial-mcp', title: 'AgentWorkShop industrial MCP', version: '2.0.0' },
        })
      case 'notifications/initialized':
      case 'initialized':
        return null
      case 'ping':
        return respond({})
      case 'tools/list':
        return respond({
          tools: TOOL_DEFS().map(t => ({
            name: t.name,
            description: t.description,
            inputSchema: t.inputSchema,
            ...(t.annotations ? { annotations: t.annotations } : {}),
          })),
        })
      case 'tools/call': {
        const name = params?.name
        if (!name) return respondError(-32602, 'tools/call 缺少 name')
        if (name !== 'aw_status' && !isMcpEnabled(state)) {
          return respond(fail(MCP_DISABLED_TEXT))
        }
        const def = TOOL_DEFS().find(t => t.name === name)
        if (!def) return respondError(-32602, `未知工具: ${name}`)
        try {
          const result = await def.run(params?.arguments ?? {}, state)
          return respond(truncateToolResult(result, 100_000))
        }
        catch (err) {
          return respond(fail(`工具执行异常(${name}): ${err?.message ?? err}`))
        }
      }
      default:
        return respondError(-32601, `方法不存在: ${method}`)
    }
  }
  catch (err) {
    return respondError(-32603, err?.message ?? String(err))
  }
}

function write(msg) {
  process.stdout.write(JSON.stringify(msg) + '\n')
}

export function runStdio() {
  const state = createState()
  const rl = createInterface({ input: process.stdin })
  rl.on('line', (line) => {
    const trimmed = line.trim()
    if (!trimmed) return
    let msg
    try {
      msg = JSON.parse(trimmed)
    }
    catch {
      return
    }
    handleMessage(state, msg)
      .then((out) => {
        if (out) write(out)
      })
      .catch((err) => {
        write({ jsonrpc: '2.0', id: msg?.id ?? null, error: { code: -32603, message: err?.message ?? String(err) } })
      })
  })
  process.stdin.on('end', () => process.exit(0))
  process.stdout.on('error', () => process.exit(0))
}

// argv 先 realpath 再比较(nvm-windows 目录 junction 兼容,历史 0.7.58 实测教训)
const isMain = process.argv[1] && import.meta.url === pathToFileURL(realpathSync(resolve(process.argv[1]))).href
if (isMain) {
  runStdio()
}
