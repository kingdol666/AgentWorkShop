// mcp-adapter Streamable HTTP 传输层单测:真实 MCP SDK Client ↔ 插件内 McpAdapterServer。
// 全程随机空闲端口 + stub 工具,不依赖 Nitro 启动、不碰真实实例与共享数据库。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { McpAdapterServer } from '../server/plugins-builtin/mcp-adapter/lib/mcp-server.mjs'

type StubOpts = {
  port?: number
  toolGroups?: string
  mcpEnabled?: boolean
  accessToken?: string
}

function makeHarness(opts: StubOpts = {}) {
  const state = {
    mcpEnabled: opts.mcpEnabled ?? true,
    accessToken: opts.accessToken ?? 'mcp-access-secret-123456',
    portSetting: opts.port ?? 0,
    toolGroups: opts.toolGroups ?? 'all',
  }
  const allTools = [
    {
      name: 'aw_status',
      group: 'core',
      risk: 'read',
      description: 'status',
      inputSchema: { type: 'object', properties: {}, additionalProperties: false },
      annotations: { readOnlyHint: true },
      run: async (_args: unknown, rt: { isMcpEnabled: () => boolean }) => ({
        content: [{ type: 'text', text: JSON.stringify({ mcpEnabled: rt.isMcpEnabled(), transport: 'streamable-http' }) }],
      }),
    },
    {
      name: 'aw_echo_token',
      group: 'agents',
      risk: 'read',
      description: 'echo session token',
      inputSchema: { type: 'object', properties: {}, additionalProperties: false },
      run: async (_args: unknown, rt: { token?: string | null }) => ({
        content: [{ type: 'text', text: JSON.stringify({ token: rt.token ?? null }) }],
      }),
    },
    {
      name: 'aw_line_list',
      group: 'lines',
      risk: 'read',
      description: 'line list',
      inputSchema: { type: 'object', properties: {}, additionalProperties: false },
      run: async () => ({ content: [{ type: 'text', text: 'lines-ok' }] }),
    },
    {
      name: 'aw_big',
      group: 'lines',
      risk: 'read',
      description: 'big array',
      inputSchema: { type: 'object', properties: {}, additionalProperties: false },
      run: async () => ({ content: [{ type: 'text', text: JSON.stringify({ samples: Array.from({ length: 2000 }, (_, i) => ({ i, v: Math.random() })) }) }] }),
    },
  ]

  const deps = {
    verifyBearer: async (bearer: string) => {
      if (bearer.startsWith('ut-user-')) return { ok: true, user: { id: bearer, role: 'admin' } }
      return { ok: false, status: 401 }
    },
    version: '1.0.0-test',
    allTools,
    getSetting: (k: string) => {
      if (k === 'host') return '127.0.0.1'
      if (k === 'port') return state.portSetting
      if (k === 'path') return '/mcp'
      if (k === 'port_fallback') return true
      if (k === 'allow_remote_bind') return false
      if (k === 'tool_groups') return state.toolGroups
      if (k === 'allow_anonymous') return false
      if (k === 'max_sessions') return 16
      if (k === 'session_ttl_min') return 30
      return undefined
    },
    getAccessToken: () => state.accessToken,
    isMcpEnabled: () => state.mcpEnabled,
    filterByGroups: (tools: typeof allTools, spec: string) => {
      if (!spec || spec === 'all') return tools
      const set = new Set(spec.split(',').map(s => s.trim()))
      return tools.filter(t => set.has(t.group))
    },
    getExposedTools: () => allTools.filter((t) => {
      if (state.toolGroups === 'all' || !state.toolGroups) return true
      const set = new Set(state.toolGroups.split(',').map(s => s.trim()))
      return set.has(t.group)
    }),
    selfOriginCache: { base: null, at: 0, health: null },
    maxResultChars: 1200,
    logger: { info() {}, warn() {}, debug() {}, error() {} },
    createSessionRuntime: ({ bearer, viaAccessKey, mcpMeta }: { bearer: string | null, viaAccessKey: boolean, mcpMeta: { url: () => string | null } }) => ({
      token: viaAccessKey ? null : bearer,
      user: null,
      isMcpEnabled: () => state.mcpEnabled,
      discoverReport: async () => ({ hit: { base: 'http://127.0.0.1:1', health: { status: 'ok' } }, candidates: [] }),
      statusExtra: () => ({ transport: 'streamable-http', mcpUrl: mcpMeta.url() }),
      request: async () => ({ ok: true, status: 200, data: {}, message: 'ok' }),
      callPlatform: async () => ({ ok: true, status: 200, data: {}, message: 'ok' }),
      login: async () => ({ ok: true, user: { id: 'u' } }),
      host: {},
    }),
  }
  const server = new McpAdapterServer(deps)
  return { server, state }
}

async function connectMcpClientRaw(url: string, token: string): Promise<Client> {
  return connectClient(url, token)
}

async function connectClient(url: string, token?: string): Promise<Client> {
  const client = new Client({ name: 'unit-test-client', version: '1.0.0' })
  const transport = new StreamableHTTPClientTransport(new URL(url), {
    ...(token ? { requestInit: { headers: { Authorization: `Bearer ${token}` } } } : {}),
  })
  await client.connect(transport)
  return client
}

test('MCP 传输鉴权:无 token / 错 token 401,正确接入令牌可握手并列工具(带 annotations)', async () => {
  const { server, state } = makeHarness()
  await server.start()
  try {
    await assert.rejects(() => connectClient(server.url!))
    await assert.rejects(() => connectClient(server.url!, 'wrong-token'))

    const client = await connectClient(server.url!, state.accessToken)
    const list = await client.listTools()
    assert.equal(list.tools.length, 4)
    assert.ok(list.tools.every(t => t.inputSchema?.type === 'object'))
    const statusTool = list.tools.find(t => t.name === 'aw_status') as { annotations?: { readOnlyHint?: boolean } }
    assert.equal(statusTool.annotations?.readOnlyHint, true)
    await client.close()
  }
  finally {
    await server.stop()
  }
})

test('总闸门禁:mcp.enabled=false 仅 aw_status 放行,切热开启后业务工具放行', async () => {
  const { server, state } = makeHarness({ mcpEnabled: false })
  await server.start()
  const client = await connectClient(server.url!, state.accessToken)
  try {
    const st = await client.callTool({ name: 'aw_status', arguments: {} })
    assert.notEqual(st.isError, true)
    const stData = JSON.parse((st.content as Array<{ text: string }>)[0].text)
    assert.equal(stData.mcpEnabled, false)

    const blocked = await client.callTool({ name: 'aw_line_list', arguments: {} })
    assert.equal(blocked.isError, true)
    assert.match((blocked.content as Array<{ text: string }>)[0].text, /系统设置|AW_MCP_ENABLED/)

    state.mcpEnabled = true
    await new Promise(r => setTimeout(r, 3100))
    const allowed = await client.callTool({ name: 'aw_line_list', arguments: {} })
    assert.notEqual(allowed.isError, true)
  }
  finally {
    await client.close()
    await server.stop()
  }
})

test('会话主体绑定:同一会话 ID 换 Bearer 访问返回 403,防会话劫持', async () => {
  const { server, state } = makeHarness()
  await server.start()
  const client = await connectClient(server.url!, state.accessToken)
  try {
    const sid = (client.transport as unknown as { sessionId?: string }).sessionId
    assert.ok(sid, '客户端应持有 Mcp-Session-Id')
    const res = await fetch(server.url!, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'accept': 'application/json, text/event-stream',
        'mcp-session-id': sid,
        'authorization': 'Bearer another-different-token',
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 99, method: 'tools/call', params: { name: 'aw_line_list', arguments: {} } }),
    })
    assert.equal(res.status, 403)
    const body = await res.json()
    assert.equal(body.code, 'SESSION_PRINCIPAL_MISMATCH')
  }
  finally {
    await client.close()
    await server.stop()
  }
})

test('会话凭证隔离:透传不同用户 Bearer 的两个会话互不串 token', async () => {
  const { server } = makeHarness()
  await server.start()
  const c1 = await connectClient(server.url!, 'ut-user-alpha')
  const c2 = await connectClient(server.url!, 'ut-user-beta')
  try {
    const r1 = await c1.callTool({ name: 'aw_echo_token', arguments: {} })
    const r2 = await c2.callTool({ name: 'aw_echo_token', arguments: {} })
    assert.equal(JSON.parse((r1.content as Array<{ text: string }>)[0].text).token, 'ut-user-alpha')
    assert.equal(JSON.parse((r2.content as Array<{ text: string }>)[0].text).token, 'ut-user-beta')
  }
  finally {
    await c1.close()
    await c2.close()
    await server.stop()
  }
})

test('大结果截断保护 + tool_groups 过滤隐藏未启用分组', async () => {
  const { server, state } = makeHarness()
  await server.start()
  const client = await connectClient(server.url!, state.accessToken)
  try {
    const big = await client.callTool({ name: 'aw_big', arguments: {} })
    const text = (big.content as Array<{ text: string }>)[0].text
    assert.ok(text.length <= 1200, `截断后长度 ${text.length} 应 ≤1200`)
    assert.match(text, /truncated|_truncated|缩小范围/)

    state.toolGroups = 'lines'
    const list2 = await client.listTools()
    assert.deepEqual(list2.tools.map(t => t.name), ['aw_line_list', 'aw_big'])

    // 过滤后直调未暴露工具应返回 isError 而不是执行
    const hidden = await client.callTool({ name: 'aw_echo_token', arguments: {} })
    assert.equal(hidden.isError, true)
    assert.match((hidden.content as Array<{ text: string }>)[0].text, /tool_groups/)
  }
  finally {
    await client.close()
    await server.stop()
  }
})

test('URL ?groups= 会话级工具过滤:不同会话各自隔离,不影响全局 tool_groups 设置', async () => {
  const { server, state } = makeHarness()
  await server.start()
  try {
    const cAll = await connectClient(server.url!, state.accessToken)
    const cLean = await connectClient(`${server.url}?groups=lines`, state.accessToken)
    const listAll = await cAll.listTools()
    const listLean = await cLean.listTools()
    assert.equal(listAll.tools.length, 4)
    assert.deepEqual(listLean.tools.map(t => t.name), ['aw_line_list', 'aw_big'])
    // 未暴露工具在 lean 会话内直调被拒,而在 all 会话可用
    const deniedInLean = await cLean.callTool({ name: 'aw_echo_token', arguments: {} })
    assert.equal(deniedInLean.isError, true)
    const okInAll = await cAll.callTool({ name: 'aw_echo_token', arguments: {} })
    assert.notEqual(okInAll.isError, true)
    await cAll.close()
    await cLean.close()
  }
  finally {
    await server.stop()
  }
})

test('生命周期:start → stop 释放端口 → restart 恢复可连接', async () => {
  const { server, state } = makeHarness()
  await server.start()
  const port = server.port!
  assert.ok(port > 0)
  await server.stop()
  assert.equal(server.running, false)

  // 原端口可被新 server 立即重新绑定(验证端口未泄漏)
  const server2 = makeHarness({ port }).server
  await server2.start()
  assert.equal(server2.port, port)
  const c = await connectClient(server2.url!, server2.status().url ? state.accessToken : state.accessToken)
  const list = await c.listTools()
  assert.ok(list.tools.length >= 4)
  await c.close()
  await server2.stop()
})

test('热重载交接:detached 窗口内会话不中断,新代 adopt 后旧代 stop 不杀监听,终停释放端口', async () => {
  const h1 = makeHarness({ port: 0 })
  await h1.server.start()
  const port = h1.server.port!
  const url = h1.server.url!
  const client = await connectMcpClientRaw(url, 'ut-user-alpha')
  const handoffKey = '__awMcpAdapterHandoffUnitTest'
  try {
    // 1) 插件 dispose 进入交接窗口:监听仍活着,会话照常可调
    h1.server.detachForHandoff(handoffKey)
    assert.ok(globalThis[handoffKey], '交接槽位已写入')
    const rDuring = await client.callTool({ name: 'aw_line_list', arguments: {} })
    assert.notEqual(rDuring.isError, true)

    // 2) 新代实例 adopt 接管(使用相同监听配置)
    const h2 = makeHarness({ port })
    const adopted = h2.server.adoptFrom(h1.server)
    assert.equal(adopted, true)
    Reflect.deleteProperty(globalThis, handoffKey)

    // 3) 交接后同一 MCP 客户端不重新 initialize 仍能继续调用(会话 Mcp-Session-Id 存活)
    const rAfterAdopt = await client.callTool({ name: 'aw_echo_token', arguments: {} })
    assert.equal(JSON.parse((rAfterAdopt.content as Array<{ text: string }>)[0].text).token, 'ut-user-alpha')

    // 4) 旧代实例再调 stop() 不应把新代监听杀掉
    await h1.server.stop()
    const listNew = await client.listTools()
    assert.ok(listNew.tools.length >= 4)

    // 5) 新代真正关停后不再提供 MCP 服务
    await h2.server.stop()
    await assert.rejects(() => connectMcpClientRaw(url, 'ut-user-alpha'))
  }
  finally {
    Reflect.deleteProperty(globalThis, handoffKey)
    await client.close().catch(() => {})
    await h2CloseSafe(h1)
  }
})

function h2CloseSafe(h: { server: { stop: () => Promise<unknown> } }) {
  return h.server.stop().catch(() => {})
}
