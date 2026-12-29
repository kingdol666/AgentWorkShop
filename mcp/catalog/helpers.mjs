/**
 * mcp/catalog/helpers.mjs —— 共享 MCP 工具目录的统一构造与结果工具(纯 Node ESM,零别名依赖)。
 * 同时供内置插件 mcp-adapter(Streamable HTTP)与 mcp/aw-mcp-server.mjs(stdio)使用。
 */

/** 严格对象 Schema(默认 additionalProperties:false) */
export function obj(properties = {}, required = [], extra = {}) {
  const out = { type: 'object', properties, additionalProperties: false }
  if (required && required.length) out.required = [...required]
  return { ...out, ...extra }
}

/** 自由键值对象 Schema(如 config / driverConfig / args) */
export function rec(description) {
  return { type: 'object', description, additionalProperties: true }
}

/** 嵌套对象 Schema(可带 description) */
export function sub(description, properties = {}, required = [], extra = {}) {
  return obj(properties, required, { description, ...extra })
}

export function s(description, extra = {}) {
  return { type: 'string', description, ...extra }
}

export function n(description, extra = {}) {
  return { type: 'number', description, ...extra }
}

export function i(description, extra = {}) {
  return { type: 'integer', description, ...extra }
}

export function b(description, extra = {}) {
  return { type: 'boolean', description, ...extra }
}

export function arr(description, items = {}, extra = {}) {
  return { type: 'array', description, items: items ?? {}, ...extra }
}

export function en(description, values, extra = {}) {
  const type = values.length && typeof values[0] === 'number' ? 'number' : 'string'
  return { type, description, enum: values, ...extra }
}

/** 路径参数 URL 编码 */
export function enc(v) {
  return encodeURIComponent(String(v))
}

export function omit(src, ...keys) {
  const out = { ...(src ?? {}) }
  for (const k of keys.flat()) delete out[k]
  return out
}

export function pick(src, keys) {
  const out = {}
  for (const k of keys ?? []) {
    if (src && src[k] !== undefined) out[k] = src[k]
  }
  return out
}

/** query 对象清理:去掉 undefined/null,数组转逗号分隔,保留 0 与 false */
export function cleanQuery(query = {}) {
  const out = {}
  for (const [k, v] of Object.entries(query ?? {})) {
    if (v === undefined || v === null) continue
    out[k] = Array.isArray(v) ? v.map(x => String(x)).join(',') : v
  }
  return out
}

export function queryOf(args = {}) {
  const qs = new URLSearchParams()
  for (const [k, v] of Object.entries(cleanQuery(args))) {
    qs.set(k, String(v))
  }
  const q = qs.toString()
  return q ? `?${q}` : ''
}

export function ok(data) {
  return { content: [{ type: 'text', text: JSON.stringify(data === undefined ? null : data, null, 2) }] }
}

export function fail(message) {
  return { content: [{ type: 'text', text: String(message ?? 'unknown error') }], isError: true }
}

/** 高危/删除操作显式确认闸:未传 confirm:true 返回 isError 结果,否则返回 null */
export function needConfirm(args, label = '该操作') {
  if (args?.confirm !== true) {
    return fail(`${label}属于高危或不可逆操作:确认执行请显式传 confirm: true(如误触请勿确认)。`)
  }
  return null
}

const ANNOTATIONS_BY_RISK = {
  read: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
  write: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
  destructive: { readOnlyHint: false, destructiveHint: true, openWorldHint: false },
  admin: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
}

/**
 * 声明式 REST 工具工厂。
 * - pathOf:冒号模板字符串,如 '/api/workshop/daq/:id'(推荐;自动生成 routes 元数据供路由存在性单测核验);
 *   或函数 (args) => path(此时必须显式传 opts.route,如 'POST /api/workshop/daq')。
 * - opts.group / opts.risk / opts.description 由调用方在包装 def 时补齐或在此传入。
 * - opts.pathKeys:额外声明函数型 pathOf 的路径参数名(冒号模板自动提取)。
 * - opts.query:放入 query 的参数 key 数组(GET/DELETE 缺省放全部非路径、非 confirm 参数)。
 * - opts.body:数组白名单或函数 (args)=>body;缺省 POST/PATCH/PUT 放剩余字段(剔除路径/query/confirm 等内部键)。
 * - opts.omit:额外从 body 剔除的 key 数组。
 * - opts.keepConfirm:true 时不从 body 剥离 confirm(平台部分端点要求 body.confirm===true)。
 * - opts.allowDeleteBody:true 时 DELETE 仍发送 body。
 * - opts.map:(data, args) => any 对成功返回的 data 做后处理。
 * - opts.timeoutMs:单次 HTTP 超时。
 * - opts.routeMetaExtra:追加的手写路由声明 [{ method, path }]。
 */
export function rest(method, pathOf, opts = {}) {
  const httpMethod = String(method).toUpperCase()
  const templatePath = typeof pathOf === 'string' ? pathOf : (opts.route ? String(opts.route).split(/\s+/)[1] : null)
  const colonParams = typeof pathOf === 'string'
    ? [...pathOf.matchAll(/:([A-Za-z_][A-Za-z0-9_]*)/g)].map(m => m[1])
    : []
  const pathKeys = [...new Set([...(opts.pathKeys ?? []), ...colonParams])]

  const makePath = (args) => {
    if (typeof pathOf === 'function') return pathOf(args)
    let p = pathOf
    for (const k of colonParams) {
      const v = args?.[k]
      if (v === undefined || v === null || v === '') throw new Error(`缺少路径参数: ${k}`)
      p = p.replace(`:${k}`, enc(v))
    }
    return p
  }

  const routes = []
  if (opts.route) {
    const [m, ...restParts] = String(opts.route).trim().split(/\s+/)
    routes.push({ method: m.toUpperCase(), path: restParts.join(' ') })
  }
  else if (templatePath) {
    routes.push({ method: httpMethod, path: templatePath })
  }
  for (const r of opts.routeMetaExtra ?? []) routes.push(r)

  const run = async (args, rt) => {
    const a = args ?? {}
    let path
    try {
      path = makePath(a)
    }
    catch (err) {
      return fail(err?.message ?? String(err))
    }
    if (!path.startsWith('/api/')) return fail(`内部路由配置错误(非 /api/ 路径): ${path}`)

    const query = opts.queryOf
      ? opts.queryOf(a)
      : Array.isArray(opts.query)
        ? pick(a, opts.query)
        : (httpMethod === 'GET' || (httpMethod === 'DELETE' && !opts.allowDeleteBody && !opts.body))
            ? omit(a, ...pathKeys, 'confirm', 'confirmTestWrite', ...(opts.omit ?? []))
            : {}

    let body
    if (httpMethod === 'GET') {
      body = undefined
    }
    else if (httpMethod === 'DELETE' && !opts.allowDeleteBody && !opts.body && !opts.bodyOf) {
      body = undefined
    }
    else if (opts.bodyOf) {
      body = opts.bodyOf(a)
    }
    else if (typeof opts.body === 'function') {
      body = opts.body(a)
    }
    else if (Array.isArray(opts.body)) {
      body = pick(a, opts.body)
    }
    else {
      const exclude = [...pathKeys, ...(Array.isArray(opts.query) ? opts.query : []), 'confirmTestWrite', ...(opts.omit ?? [])]
      if (!opts.keepConfirm) exclude.push('confirm')
      body = omit(a, ...exclude)
    }

    let r
    try {
      r = await rt.request(httpMethod, path, { query, body, timeoutMs: opts.timeoutMs })
    }
    catch (err) {
      return fail(`${httpMethod} ${path} → 调用异常: ${err?.message ?? String(err)}`)
    }
    if (!r.ok) return fail(`${httpMethod} ${path} → HTTP ${r.status}: ${r.message}`)
    return ok(opts.map ? opts.map(r.data, a) : r.data)
  }

  return {
    name: opts.name,
    group: opts.group ?? 'core',
    risk: opts.risk ?? (httpMethod === 'GET' ? 'read' : (httpMethod === 'DELETE' ? 'destructive' : 'write')),
    description: opts.description ?? '',
    inputSchema: opts.inputSchema,
    ...(opts.timeoutMs ? { timeoutMs: opts.timeoutMs } : {}),
    ...(opts.annotations ? { annotations: opts.annotations } : {}),
    routes,
    run,
  }
}

/** 按 risk 推导 MCP annotations(可在 def.annotations 上显式覆盖) */
export function annotationsOf(def) {
  return def.annotations ?? ANNOTATIONS_BY_RISK[def.risk ?? 'write'] ?? ANNOTATIONS_BY_RISK.write
}

/** 公共字段清洗:补默认 risk/group 并冻结基础注解 */
export function finalizeTool(def) {
  const risk = def.risk ?? (def.routes?.[0]?.method === 'GET' ? 'read' : 'write')
  return {
    timeoutMs: 30_000,
    ...def,
    risk,
    group: def.group ?? 'core',
    annotations: annotationsOf({ ...def, risk }),
  }
}

/**
 * 大响应截断保护:防止超大时序/审计数组撑爆外部 Agent 上下文窗口。
 * 仅在 text 超过 maxChars 时介入,返回新的结果对象(不改原对象)。
 */
export function truncateToolResult(result, maxChars = 100_000) {
  if (!result || result.isError || !Array.isArray(result.content)) return result
  const first = result.content[0]
  if (!first || typeof first.text !== 'string' || first.text.length <= maxChars) return result
  const text = first.text
  const note = '结果超过单次返回字符上限已截断:请使用 limit/from/to/分页或过滤参数缩小范围后重试'

  let parsed
  try {
    parsed = JSON.parse(text)
  }
  catch { parsed = undefined }

  if (parsed !== undefined) {
    const arrKeys = ['samples', 'items', 'data', 'results', 'list', 'rows', 'nodes', 'recipes', 'events', 'runs', 'versions', 'bindings', 'channels', 'projects', 'logs', 'lines', 'params']
    const findArray = (obj) => {
      if (Array.isArray(obj)) return { holder: null, key: null, arr: obj }
      if (!obj || typeof obj !== 'object') return null
      for (const k of arrKeys) {
        if (Array.isArray(obj[k]) && obj[k].length > 1) return { holder: obj, key: k, arr: obj[k] }
      }
      for (const v of Object.values(obj)) {
        if (v && typeof v === 'object') {
          const found = findArray(v)
          if (found) return found
        }
      }
      return null
    }
    const hit = findArray(parsed)
    if (hit) {
      const original = hit.arr.slice()
      const setArr = (arrSlice) => {
        if (hit.holder) hit.holder[hit.key] = arrSlice
        else if (hit.key === null) {
          if (Array.isArray(parsed)) parsed.splice(0, parsed.length, ...arrSlice)
        }
      }
      const withMeta = (obj, meta) => {
        if (obj && typeof obj === 'object' && !Array.isArray(obj)) obj._truncated = meta
        return obj
      }
      const render = (arrSlice) => {
        setArr(arrSlice)
        const meta = { total: original.length, returned: arrSlice.length, hint: note }
        if (hit.holder || !Array.isArray(parsed)) withMeta(parsed, meta)
        const pretty = JSON.stringify(parsed, null, 2)
        return pretty.length <= maxChars ? pretty : JSON.stringify(parsed)
      }
      let lo = 1
      let hi = original.length - 1
      let best = 1
      while (lo <= hi) {
        const mid = Math.floor((lo + hi) / 2)
        const out = render(original.slice(0, mid))
        if (out.length <= maxChars) {
          best = mid
          lo = mid + 1
        }
        else {
          hi = mid - 1
        }
      }
      const finalText = render(original.slice(0, best))
      return { ...result, content: [{ type: 'text', text: finalText }] }
    }
  }

  const budget = Math.max(200, maxChars - 300)
  const wrapped = JSON.stringify({ truncated: true, message: note, partial: text.slice(0, budget) })
  return { ...result, content: [{ type: 'text', text: wrapped }] }
}
