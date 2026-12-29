/**
 * mcp/catalog/system-tools.mjs —— 系统健康/工具注册表/工作区/频道消息与会话绑定/邮箱/运行时设置/个人令牌运维域(group: 'ops')。
 * 严格对照 server/api/** 对应路由源码；aw_settings_* 递归脱敏，aw_token_list 仅返回元数据。
 */
import {
  arr,
  b,
  en,
  enc,
  fail,
  i,
  needConfirm,
  obj,
  ok,
  omit,
  rec,
  rest,
  s,
} from './helpers.mjs'

const GROUP = 'ops'

const SECRET_KEY_RE = /token|password|passwd|secret|apikey|api_key|credential|accesskey|access_key|privatekey|private_key/i

/** 递归脱敏：凡键名含 token/password/secret/apikey/api_key/credential 等凭据语义的值一律替换为 '***' */
function redactSecrets(value) {
  if (Array.isArray(value)) return value.map(redactSecrets)
  if (value && typeof value === 'object') {
    const out = {}
    for (const [k, v] of Object.entries(value)) {
      out[k] = SECRET_KEY_RE.test(k) ? '***' : redactSecrets(v)
    }
    return out
  }
  return value
}

async function safeRequest(rt, method, path, opts) {
  try {
    return await rt.request(method, path, opts)
  }
  catch (err) {
    return { ok: false, status: 0, data: null, message: err?.message ?? String(err) }
  }
}

export function buildSystemTools() {
  return [
    {
      name: 'aw_system_health',
      group: GROUP,
      risk: 'read',
      description: '组合系统健康检查（只读）：并发探测 /api/health(免鉴权)、/api/workshop/runtime 与 /api/system/monitor。任一非关键子项失败降级记录不拖垮整体，返回 { healthy, health, runtime, monitor, checkedAt }。',
      inputSchema: obj({}),
      routes: [
        { method: 'GET', path: '/api/health' },
        { method: 'GET', path: '/api/workshop/runtime' },
        { method: 'GET', path: '/api/system/monitor' },
      ],
      run: async (_args, rt) => {
        const [h, rtRes, mon] = await Promise.all([
          safeRequest(rt, 'GET', '/api/health', { auth: false, timeoutMs: 10_000 }),
          safeRequest(rt, 'GET', '/api/workshop/runtime', { auth: true, timeoutMs: 10_000 }),
          safeRequest(rt, 'GET', '/api/system/monitor', { timeoutMs: 10_000 }),
        ])
        const healthy = Boolean(h?.ok === true && h?.data && h.data.status === 'ok')
        return ok({
          healthy,
          health: h?.data ?? { error: h?.message ?? 'unreachable', status: h?.status ?? 0 },
          runtime: rtRes?.ok ? rtRes.data : { error: rtRes?.message ?? 'unavailable', status: rtRes?.status ?? 0 },
          monitor: mon?.ok
            ? mon.data
            : {
                unavailable: true,
                forbidden: mon?.status === 403,
                status: mon?.status ?? 0,
                error: mon?.message ?? 'unavailable',
              },
          checkedAt: new Date().toISOString(),
        })
      },
    },

    rest('GET', '/api/workshop/tools', {
      name: 'aw_tools_list',
      group: GROUP,
      risk: 'read',
      description: '查询平台全局工具注册表（仅 admin；含内置 builtin 与插件 plugin 工具的元数据、available、被各 Channel 启停情况）。支持本地过滤 source/onlyAvailable，保留原始 stats 并附 filteredCount。',
      inputSchema: obj({
        source: en('按工具来源客户端过滤(可选)：builtin 内置 / plugin 插件', ['builtin', 'plugin']),
        onlyAvailable: b('仅返回当前可用(available=true)的工具(可选)'),
      }, []),
      query: [],
      map: (data, a) => {
        const view = data && typeof data === 'object' ? data : {}
        const all = Array.isArray(view.tools) ? view.tools : []
        const filtered = all.filter((t) => {
          if (a?.source && t?.source !== a.source) return false
          if (a?.onlyAvailable === true && t?.available !== true) return false
          return true
        })
        return {
          lastSyncedAt: view.lastSyncedAt ?? null,
          stats: view.stats ?? null,
          summary: view.stats ?? null,
          total: all.length,
          filteredCount: filtered.length,
          tools: filtered,
        }
      },
    }),

    rest('GET', '/api/workshop/tools/:name', {
      name: 'aw_tool_detail',
      group: GROUP,
      risk: 'read',
      description: '查询单个平台工具的注册详情（仅 admin）：参数 JSON Schema、角色资格、可用性及在各 Channel 的启停状态。路径参数 name 为工具名。',
      inputSchema: obj({ name: s('工具名(路径参数 name)') }, ['name']),
      query: [],
    }),

    rest('GET', '/api/workshop/agent-tools/list', {
      name: 'aw_agent_tools_list',
      group: GROUP,
      risk: 'read',
      description: '查询指定 Agent 实例实际装配的工具面 schema 列表（与 omp 注入面同源）。query agentId 必填；需为该 Agent 所属 Channel 的 admin 或成员。',
      inputSchema: obj({ agentId: s('Agent 实例 id(必填 query)') }, ['agentId']),
      query: ['agentId'],
    }),

    rest('GET', '/api/workshop/plugins/:name', {
      name: 'aw_plugin_get',
      group: GROUP,
      risk: 'read',
      description: '获取单个插件的清单详情（name/version/description/scope/enabled/routes/settingsCount/error 等；不存在返回 404）。插件全量列表用 legacy aw_plugin_list。',
      inputSchema: obj({ name: s('插件名(路径参数 name)') }, ['name']),
      query: [],
    }),

    rest('GET', '/api/workshop/workspaces', {
      name: 'aw_workspaces_list',
      group: GROUP,
      risk: 'read',
      description: '列出当前用户的工作区（workspace）列表（含挂载的 Channel 信息，Bearer 用户 token）。',
      inputSchema: obj({}),
      query: [],
    }),

    rest('POST', '/api/workshop/workspaces', {
      name: 'aw_workspaces_create',
      group: GROUP,
      risk: 'write',
      description: '创建新工作区（归属当前用户；body: name 必填 1~64 字符，禁止乱码）。',
      inputSchema: obj({
        name: s('工作区名称(1~64 字符)', { minLength: 1, maxLength: 64 }),
      }, ['name']),
      body: ['name'],
    }),

    rest('GET', '/api/workshop/channels/:id/messages', {
      name: 'aw_messages_list',
      group: GROUP,
      risk: 'read',
      description: '读取指定频道的消息历史（按时间倒序，最新在前；含 parts/metadata/role/fromAgentId/toAgentId）。路径 id 为频道 id，query limit 默认 50（1~500）。',
      inputSchema: obj({
        id: s('频道 id'),
        limit: i('返回消息条数(1~500，默认 50)', { minimum: 1, maximum: 500 }),
      }, ['id']),
      query: ['limit'],
    }),

    rest('POST', '/api/workshop/channels/:id/messages', {
      name: 'aw_message_send',
      group: GROUP,
      risk: 'write',
      description: '向频道发送工作指令/消息（发送者身份为当前用户；可用于唤醒未推进任务）。body 必填 text；priority=task(默认排队)或 immediate(实时注入)；toAgentId 与 toChannelId 二选一。',
      inputSchema: obj({
        id: s('频道 id'),
        text: s('消息文本正文(必填非空；注意源码字段是 text 不是 content)', { minLength: 1 }),
        toAgentId: s('目标 Agent id(可选；与 toChannelId 互斥，不可同传)'),
        fromAgentId: s('代发 Agent id(可选；跨 Channel 发送 toChannelId 时必填且须为本频道 lead)'),
        fromLabel: s('人类发送者显示名(可选，默认当前用户名)'),
        priority: en('投递优先级：task=进 mailbox 排队(默认)；immediate=忙碌时实时 steer 注入运行会话', ['immediate', 'task']),
        requireReply: b('是否要求接收方回执(执行结果 + in_reply_to 关联)'),
        toChannelId: s('跨 Channel 目标频道 id 或名称(可选；与 toAgentId 二选一，需配 fromAgentId=lead)'),
        sessionId: s('目标会话 id(可选)'),
        productId: s('关联产品 id(可选)'),
      }, ['id', 'text']),
      body: ['text', 'toAgentId', 'fromAgentId', 'fromLabel', 'priority', 'requireReply', 'toChannelId', 'sessionId', 'productId'],
    }),

    rest('GET', '/api/workshop/channels/:id/sessions', {
      name: 'aw_sessions_list',
      group: GROUP,
      risk: 'read',
      description: '列出当前用户在指定频道下可见的会话（含权限能力与 brief）。query: status(active/closed/all 默认 all)、limit(1~100 默认30)、paged(传 "1" 返回分页对象，默认数组)、cursor。',
      inputSchema: obj({
        id: s('频道 id'),
        status: en('会话状态过滤(active/closed/all，默认 all)', ['active', 'closed', 'all']),
        limit: i('分页大小(1~100，默认 30)', { minimum: 1, maximum: 100 }),
        paged: en('是否分页返回：传 "1" 返回 {items,total,...}，否则返回数组', ['0', '1']),
        cursor: s('分页游标(paged="1" 时取上一页 nextCursor)'),
      }, ['id']),
      query: ['status', 'limit', 'paged', 'cursor'],
    }),

    rest('GET', '/api/workshop/channels/:id/sessions/:sid/binding', {
      name: 'aw_session_binding_get',
      group: GROUP,
      risk: 'read',
      description: '读取指定频道会话(session)的产品/配方绑定范围有效视图（返回 SessionBindingView，含 revision、productId、lineId 等）。需会话可读权限。',
      inputSchema: obj({
        id: s('频道 id'),
        sid: s('会话 session id(路径参数 sid)'),
      }, ['id', 'sid']),
      query: [],
    }),

    {
      name: 'aw_session_binding_patch',
      group: GROUP,
      risk: 'write',
      description: '修改会话的产品/配方绑定范围（下一回合热生效 next_turn；需会话管理权限）。body strict；expectedRevision 未传时自动先 GET 当前绑定读取 revision 再 PATCH，防并发覆盖。',
      inputSchema: obj({
        id: s('频道 id'),
        sid: s('会话 session id(路径参数 sid)'),
        expectedRevision: i('乐观锁期望 revision(非负整数；未传时自动 GET 读取当前值)'),
        reset: b('是否重置为频道默认绑定范围(可选)'),
        productId: s('绑定的产品 id(1~200 字符，可选)'),
        recipeIds: arr('绑定的配方 id 列表(≤200 个，可选)', s('配方 id'), { maxItems: 200 }),
      }, ['id', 'sid']),
      routes: [
        { method: 'GET', path: '/api/workshop/channels/:id/sessions/:sid/binding' },
        { method: 'PATCH', path: '/api/workshop/channels/:id/sessions/:sid/binding' },
      ],
      run: async (args, rt) => {
        const a = args ?? {}
        if (!a.id || !a.sid) return fail('缺少路径参数 id 或 sid')
        const path = `/api/workshop/channels/${enc(a.id)}/sessions/${enc(a.sid)}/binding`
        let expectedRevision = a.expectedRevision
        if (expectedRevision === undefined || expectedRevision === null) {
          const cur = await safeRequest(rt, 'GET', path, { timeoutMs: 10_000 })
          if (!cur.ok) return fail(`GET ${path} 获取当前绑定 revision 失败 → HTTP ${cur.status}: ${cur.message}`)
          expectedRevision = cur.data?.revision ?? cur.data?.binding?.revision
          if (typeof expectedRevision !== 'number' || !Number.isInteger(expectedRevision) || expectedRevision < 0) {
            return fail('无法从 GET 结果解析当前 revision，请显式传 expectedRevision')
          }
        }
        const body = { expectedRevision }
        for (const k of ['reset', 'productId', 'recipeIds']) {
          if (a[k] !== undefined) body[k] = a[k]
        }
        const r = await safeRequest(rt, 'PATCH', path, { body, timeoutMs: 15_000 })
        if (!r.ok) return fail(`PATCH ${path} → HTTP ${r.status}: ${r.message}`)
        return ok(r.data)
      },
    },

    rest('GET', '/api/workshop/mailbox/all', {
      name: 'aw_mailbox_list',
      group: GROUP,
      risk: 'read',
      description: '查询频道内部 Agent 间邮件全览（GET /api/workshop/mailbox/all）。注意：源码 resolveCaller 要求 lead Agent 的 Bearer token 并校验 lead 资格，用户 token 会返回 401；用户视角请用 aw_messages_list。',
      inputSchema: obj({
        limit: i('返回条数(>0，默认 200)', { minimum: 1 }),
        agentId: s('按参与方 Agent id 过滤(可选)'),
      }, []),
      query: ['limit', 'agentId'],
    }),

    rest('GET', '/api/system/settings', {
      name: 'aw_settings_get',
      group: GROUP,
      risk: 'read',
      description: '读取系统运行时设置快照（需 admin/editor 角色），返回 descriptors/effective/overrides/sources 等。本工具额外递归脱敏：含 token/password/secret/apiKey/credential 的键值一律替换为 ***。',
      inputSchema: obj({}),
      query: [],
      map: redactSecrets,
    }),

    rest('PATCH', '/api/system/settings', {
      name: 'aw_settings_patch',
      group: GROUP,
      risk: 'admin',
      timeoutMs: 60_000,
      description: '修改系统运行时设置（仅 admin 生效）。入参 override 对象包成 { override } 提交，值为 null 清除覆盖；live 键热生效、restart 键需重启。严禁用于关闭 HITL 或绕过安全边界。',
      inputSchema: obj({
        override: rec('设置覆盖键值映射，如 {"plugins.mcp-adapter.enable_plugin_file_write": true}；某键值为 null 表示删除该覆盖'),
      }, ['override']),
      bodyOf: a => ({
        override: a?.override && typeof a.override === 'object' && !Array.isArray(a.override) ? a.override : {},
      }),
      map: redactSecrets,
    }),

    rest('GET', '/api/users/me', {
      name: 'aw_user_me',
      group: GROUP,
      risk: 'read',
      description: '获取当前 Bearer token 对应的平台用户身份信息（id/name/email/role/createdAt/mustChangePassword），用于权限核对与身份自证。',
      inputSchema: obj({}),
      query: [],
    }),

    rest('GET', '/api/users/tokens', {
      name: 'aw_token_list',
      group: GROUP,
      risk: 'read',
      description: '列出当前用户的个人访问令牌元数据（不含明文：仅 id/label/createdAt/lastUsedAt/preview/hasPlain 等；本工具再剔除任何明文 token 字段）。',
      inputSchema: obj({}),
      query: [],
      map: (data) => {
        const rows = Array.isArray(data) ? data : (Array.isArray(data?.tokens) ? data.tokens : [])
        return rows.map(t => omit(t, ['token', 'tokenPlain', 'raw']))
      },
    }),

    rest('POST', '/api/users/tokens', {
      name: 'aw_token_create',
      group: GROUP,
      risk: 'write',
      description: '为当前用户创建个人访问令牌（平台要求 Bearer 头鉴权，rt.request 已自动携带；label 可选 ≤64 字）。返回含一次性明文 token：请立即妥善保存并配到外部 MCP 客户端 Bearer，切勿贴公开日志。',
      inputSchema: obj({
        label: s('令牌用途标签(可选，≤64 字符)', { maxLength: 64 }),
      }, []),
      body: ['label'],
    }),

    {
      name: 'aw_token_revoke',
      group: GROUP,
      risk: 'destructive',
      description: '吊销当前用户名下指定 id 的个人访问令牌（不可逆，吊销后立即失效；若吊销的是当前 MCP 会话正在使用的 token，后续请求需重新配置有效 token）。需 confirm:true。',
      inputSchema: obj({
        id: s('令牌 id(非明文 token；先用 aw_token_list 查询 id)'),
        confirm: b('确认吊销该访问令牌(必须传 true)'),
      }, ['id', 'confirm']),
      routes: [{ method: 'DELETE', path: '/api/users/tokens/:id' }],
      run: async (args, rt) => {
        const denied = needConfirm(args, '吊销个人访问令牌')
        if (denied) return denied
        const id = args?.id
        if (!id) return fail('缺少路径参数 id')
        const path = `/api/users/tokens/${enc(id)}`
        const r = await safeRequest(rt, 'DELETE', path, { timeoutMs: 15_000 })
        if (!r.ok) return fail(`DELETE ${path} → HTTP ${r.status}: ${r.message}`)
        return ok(r.data)
      },
    },

    rest('GET', '/api/users', {
      name: 'aw_user_list',
      group: GROUP,
      risk: 'read',
      description: '分页查询平台用户列表（仅 admin）。query: page(默认1)、pageSize(可选)、keyword(按用户名/邮箱模糊过滤，≤64字)。用于给用户做产线授权前查 userId。',
      inputSchema: obj({
        page: i('页码(≥1，默认 1)', { minimum: 1 }),
        pageSize: i('每页条数(≥1，可选)', { minimum: 1 }),
        keyword: s('搜索关键词(用户名/邮箱，≤64 字)', { maxLength: 64 }),
      }, []),
      query: ['page', 'pageSize', 'keyword'],
    }),
  ]
}
