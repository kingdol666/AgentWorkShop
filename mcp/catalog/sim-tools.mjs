/**
 * mcp/catalog/sim-tools.mjs —— 模拟器托管与孪生工具组(group: 'sim')。
 *
 * 这些工具直连模拟器控制面 `${simBase}/api/...`(非平台 Nitro /api 路由),因此 routes 一律为 []。
 * 安全纪律:
 * - 只读工具(status/nodes_list/node_get/export/presets_list/preset_blueprint)可指向共享 4010;
 * - 模拟器写工具一律要求 confirm:true,且受非托管写安全闸约束;
 * - 整包替换型预设(film-line/cast-film-physics/biax-line)在非托管模拟器上一律拒绝;
 * - 所有工具返回绝不泄露完整 nonce(仅 noncePrefix 前 8 位)。
 */
import {
  obj, rec, s, n, i, b, en, omit, pick, ok, fail, needConfirm, enc, finalizeTool,
} from './helpers.mjs'
import { SimManager, simRequest } from '../sim-manager.mjs'
import {
  fromPlatformNodes, fromBlueprintSpec, buildNodePayloads, evaluateLiveness,
  validateSimPort, brokerPortFor, SIM_PROTOCOLS, LISTENER_PROTOCOLS,
} from '../sim-twin.mjs'

const REPLACE_ALL_PRESETS = ['film-line', 'cast-film-physics', 'biax-line']
const WRITE_GUARD_MESSAGE = '非托管模拟器写保护:共享或外部模拟器默认只读。请用 aw_sim_start 托管影子实例，或显式传 simBase(非4010)+confirm:true(或在插件设置开启 allow_shared_sim_write 后 confirm:true)'
const EXPORT_COMPACT_KEYS = ['signal', 'driver', 'driverConfig', 'unit', 'min', 'max', 'decimals', 'description']

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))
const trimSlash = v => String(v ?? '').replace(/\/+$/, '')

const fallbackManagers = new WeakMap()
function simManagerOf(rt) {
  if (rt?.host?.simManager) return rt.host.simManager
  const hostObj = rt?.host && (typeof rt.host === 'object' || typeof rt.host === 'function') ? rt.host : null
  const key = hostObj ?? rt ?? globalThis
  let mgr = fallbackManagers.get(key)
  if (!mgr) {
    mgr = new SimManager({ shadowRoot: typeof rt?.host?.simShadowRoot === 'string' ? rt.host.simShadowRoot : undefined })
    try {
      fallbackManagers.set(key, mgr)
    }
    catch {
      /* ignore */
    }
  }
  return mgr
}

function defaultBaseOf(rt) {
  let b
  try {
    const raw = rt?.host?.simDefaultBase
    b = typeof raw === 'function' ? raw.call(rt.host) : raw
  }
  catch { b = undefined }
  if (typeof b === 'string' && /^https?:\/\//i.test(b.trim())) return trimSlash(b.trim())
  return 'http://127.0.0.1:4010'
}

function allowSharedSimWriteOf(rt) {
  try {
    const raw = rt?.host?.allowSharedSimWrite
    return typeof raw === 'function' ? Boolean(raw.call(rt.host)) : Boolean(raw)
  }
  catch { return false }
}

function writeGuardError(target, args, rt) {
  if (target.managed === true) return null
  if (args?.confirm !== true) return WRITE_GUARD_MESSAGE
  if (target.explicitSimBase && target.port !== 4010) return null
  if (allowSharedSimWriteOf(rt)) return null
  return WRITE_GUARD_MESSAGE
}

/** 解析目标模拟器并(在 forWrite 时)执行非托管写安全闸 */
async function resolveTarget(args = {}, rt, { forWrite = false } = {}) {
  const mgr = simManagerOf(rt)
  const a = args ?? {}
  const portArg = a.port ?? a.simPort
  let simBase
  let port
  let explicitSimBase = false

  if (portArg !== undefined && portArg !== null && portArg !== '') {
    const p = Number(portArg)
    if (!Number.isInteger(p) || p < 1 || p > 65535) return { ok: false, message: `非法模拟器端口: ${String(portArg)}` }
    const recRow = mgr.get(p)
    simBase = recRow?.simBase ? trimSlash(recRow.simBase) : `http://127.0.0.1:${p}`
    port = p
  }
  else if (typeof a.simBase === 'string' && a.simBase.trim() !== '') {
    const raw = a.simBase.trim()
    if (!/^https?:\/\//i.test(raw)) {
      return { ok: false, message: `simBase 必须是 http:// 或 https:// URL(拒绝 file:// 等非 http 协议): ${raw}` }
    }
    try {
      const u = new URL(raw)
      if (u.protocol !== 'http:' && u.protocol !== 'https:') {
        return { ok: false, message: `simBase 协议非法: ${u.protocol}` }
      }
      simBase = trimSlash(u.toString())
      port = Number(u.port || (u.protocol === 'https:' ? 443 : 80))
      explicitSimBase = true
    }
    catch {
      return { ok: false, message: `simBase URL 解析失败: ${raw}` }
    }
  }
  else {
    simBase = defaultBaseOf(rt)
    try {
      const u = new URL(simBase)
      port = Number(u.port || (u.protocol === 'https:' ? 443 : 80))
    }
    catch {
      return { ok: false, message: `插件默认 simDefaultBase 非法: ${simBase}` }
    }
  }

  const vm = await mgr.verifyManaged(simBase, port)
  const target = {
    ok: true,
    simBase,
    port,
    managed: Boolean(vm.managed),
    record: vm.record ?? null,
    explicitSimBase,
  }
  if (forWrite) {
    const guard = writeGuardError(target, a, rt)
    if (guard) return { ...target, ok: false, message: guard }
  }
  return target
}

async function simApi(mgr, simBase, method, apiPath, body, { timeoutMs = 15_000, tries = 1, retryDelayMs = 800 } = {}) {
  const total = Math.max(1, tries)
  let last = null
  for (let k = 0; k < total; k++) {
    last = await simRequest(mgr.fetch, simBase, method, apiPath, body, timeoutMs)
    if (last.ok) return last
    const transient = last.status === 0 || last.status >= 500 || /非 JSON/.test(last.message ?? '')
    if (!transient || k === total - 1) return last
    await sleep(retryDelayMs)
  }
  return last
}

function compactExportItems(data) {
  const items = Array.isArray(data) ? data : (Array.isArray(data?.items) ? data.items : [])
  return items.map(it => pick(it ?? {}, EXPORT_COMPACT_KEYS))
}

function publicManagedRecord(recRow) {
  const out = omit(recRow ?? {}, 'nonce')
  out.noncePrefix = typeof recRow?.nonce === 'string' ? recRow.nonce.slice(0, 8) : null
  out.attested = Boolean(recRow?.attested ?? recRow?.status === 'running')
  return out
}

function extractPlatformNodes(data) {
  if (Array.isArray(data)) return data
  if (Array.isArray(data?.nodes)) return data.nodes
  if (Array.isArray(data?.data?.nodes)) return data.data.nodes
  return []
}

const targetProps = {
  port: i('目标托管模拟器端口(4006..4056 且非 4010)'),
  simBase: s('显式模拟器 base URL(仅 http/https,如 http://127.0.0.1:4030)'),
}
const readSchema = () => obj({ ...targetProps })
const writeTargetProps = {
  ...targetProps,
  confirm: b('确认写入模拟器现场(模拟器写操作必填 true,防误改共享产线)'),
}

export function buildSimTools() {
  return [
    finalizeTool({
      name: 'aw_sim_status',
      group: 'sim',
      risk: 'read',
      routes: [],
      timeoutMs: 30_000,
      description: '只读探测目标模拟器可达性、attestation 归属、节点数/启用数/协议分布,并列出全部托管影子实例状态(隐藏完整 nonce)。',
      inputSchema: readSchema(),
      run: async (rawArgs, rt) => {
        const a = rawArgs ?? {}
        const mgr = simManagerOf(rt)
        const target = await resolveTarget(a, rt)
        if (!target.ok) return fail(target.message)

        const [att, nodesR, managedList] = await Promise.all([
          mgr.attest(target.simBase),
          simApi(mgr, target.simBase, 'GET', '/nodes', undefined, { timeoutMs: 8000, tries: 2, retryDelayMs: 500 }),
          mgr.list(),
        ])
        const nodes = nodesR.ok && Array.isArray(nodesR.data) ? nodesR.data : null
        const protocols = {}
        if (nodes) {
          for (const nd of nodes) {
            const p = nd?.protocol ?? 'unknown'
            protocols[p] = (protocols[p] ?? 0) + 1
          }
        }
        const attested = Boolean(att.ok && (att.nonce !== null || target.managed))
        return ok({
          simBase: target.simBase,
          port: target.port,
          managed: target.managed,
          reachable: Boolean(att.ok || nodesR.ok),
          attestationOk: att.ok,
          attested,
          noncePrefix: typeof att.nonce === 'string' ? att.nonce.slice(0, 8) : null,
          simPid: att.pid,
          simPort: att.simPort,
          nodesApiOk: nodesR.ok,
          nodes: nodes
            ? { total: nodes.length, enabled: nodes.filter(nd => nd.enabled !== false).length, protocols }
            : null,
          ...(nodesR.ok ? {} : { nodesError: nodesR.message }),
          managedSimulators: managedList.map(publicManagedRecord),
        })
      },
    }),

    finalizeTool({
      name: 'aw_sim_start',
      group: 'sim',
      risk: 'write',
      routes: [],
      timeoutMs: 150_000,
      description: '启动托管隔离影子模拟器(自动分配或指定 4006..4056 非 4010 端口;影子复制、端口重映射、nonce 归属自证与 broker 端口守卫)。',
      inputSchema: obj({
        port: i('指定托管端口(4006..4056 且非 4010);省略自动分配首个双空闲端口'),
        fresh: b('清空影子 data 重建空节点配置(默认 false,复用已有影子配置)'),
        timeoutMs: i('启动超时毫秒(默认 90000)'),
      }),
      run: async (rawArgs, rt) => {
        const a = rawArgs ?? {}
        const mgr = simManagerOf(rt)
        try {
          const r = await mgr.start({
            port: a.port,
            fresh: a.fresh === true,
            ...(a.timeoutMs !== undefined ? { timeoutMs: a.timeoutMs } : {}),
          })
          return ok({
            simBase: r.simBase,
            port: r.port,
            brokerPort: r.brokerPort,
            pid: r.pid,
            shadowDir: r.shadowDir,
            managed: true,
            attested: true,
            ...(r.reused ? { reused: true } : {}),
            hint: '用 aw_sim_export 取 driverConfig，或用 aw_sim_twin_build 生成孪生信号',
          })
        }
        catch (err) {
          return fail(err?.message ?? String(err))
        }
      },
    }),

    finalizeTool({
      name: 'aw_sim_stop',
      group: 'sim',
      risk: 'destructive',
      routes: [],
      timeoutMs: 45_000,
      description: '停止本管理器托管的影子模拟器(仅停注册表内且实时 nonce+pid 双重匹配的实例;绝不停止共享 4010 或非托管进程)。需 confirm:true。',
      inputSchema: obj({
        port: i('要停止的托管模拟器端口(必填)'),
        confirm: b('确认停止该托管模拟器(必填 true)'),
      }, ['port', 'confirm']),
      run: async (rawArgs, rt) => {
        const a = rawArgs ?? {}
        const c = needConfirm(a, '停止托管模拟器')
        if (c) return c
        if (Number(a.port) === 4010) return fail('拒绝停止共享 4010 模拟器')
        const mgr = simManagerOf(rt)
        try {
          const r = await mgr.stop({ port: a.port })
          if (!r.stopped) {
            return fail(`停止被拒(${r.reason ?? 'unknown'}): ${r.message ?? (r.reason === 'nonce-or-pid-mismatch' ? '目标端口进程 nonce/PID 与注册表不匹配,绝不强杀' : '仅允许停止本管理器托管的实例')}`)
          }
          return ok({ ...r, managed: true })
        }
        catch (err) {
          return fail(err?.message ?? String(err))
        }
      },
    }),

    finalizeTool({
      name: 'aw_sim_nodes_list',
      group: 'sim',
      risk: 'read',
      routes: [],
      timeoutMs: 30_000,
      description: '只读列出目标模拟器设备清单。默认 summaryOnly=true 仅返回 id/name/protocol/enabled/port/signalCount;传 detail:true 返回完整节点 JSON。',
      inputSchema: obj({
        ...targetProps,
        summaryOnly: b('精简摘要模式(默认 true)'),
        detail: b('返回完整节点 JSON(默认 false,优先级高于 summaryOnly)'),
      }),
      run: async (rawArgs, rt) => {
        const a = rawArgs ?? {}
        const mgr = simManagerOf(rt)
        const target = await resolveTarget(a, rt)
        if (!target.ok) return fail(target.message)
        const r = await simApi(mgr, target.simBase, 'GET', '/nodes', undefined, { timeoutMs: 15_000 })
        if (!r.ok) return fail(`GET /api/nodes 失败: ${r.message}`)
        const all = Array.isArray(r.data) ? r.data : []
        const summaryOnly = a.detail === true ? false : (a.summaryOnly !== false)
        const nodes = summaryOnly
          ? all.map(nd => ({
              id: nd.id,
              name: nd.name,
              protocol: nd.protocol,
              enabled: nd.enabled,
              port: nd.config?.port ?? null,
              signalCount: Array.isArray(nd.signals) ? nd.signals.length : 0,
            }))
          : all
        return ok({ simBase: target.simBase, managed: target.managed, count: nodes.length, summaryOnly, nodes })
      },
    }),

    finalizeTool({
      name: 'aw_sim_node_get',
      group: 'sim',
      risk: 'read',
      routes: [],
      timeoutMs: 30_000,
      description: '只读按 nodeId 查询模拟器单个设备详情(从 /api/nodes 列表过滤),并附 exportUrl 指引取 driverConfig。',
      inputSchema: obj({ nodeId: s('模拟器设备 id'), ...targetProps }, ['nodeId']),
      run: async (rawArgs, rt) => {
        const a = rawArgs ?? {}
        const mgr = simManagerOf(rt)
        const target = await resolveTarget(a, rt)
        if (!target.ok) return fail(target.message)
        const r = await simApi(mgr, target.simBase, 'GET', '/nodes', undefined, { timeoutMs: 15_000 })
        if (!r.ok) return fail(`GET /api/nodes 失败: ${r.message}`)
        const found = (Array.isArray(r.data) ? r.data : []).find(nd => nd.id === a.nodeId)
        if (!found) return fail(`模拟器 ${target.simBase} 中不存在设备 ${String(a.nodeId)}(可用 aw_sim_nodes_list 查看现有设备)`)
        return ok({
          simBase: target.simBase,
          managed: target.managed,
          node: found,
          exportUrl: `${target.simBase}/api/nodes/${enc(found.id)}/export`,
          hint: '用 aw_sim_export 取该设备各信号的 driver 与 driverConfig(不要手抄地址/主题/nodeId)',
        })
      },
    }),

    finalizeTool({
      name: 'aw_sim_node_create',
      group: 'sim',
      risk: 'write',
      routes: [],
      timeoutMs: 45_000,
      description: '向模拟器写入一个 DeviceNode(POST /api/nodes,同 id 存在则替换)。需 confirm:true;非托管模拟器另需非4010显式simBase或allowSharedSimWrite。',
      inputSchema: obj({
        node: rec('模拟器 DeviceNode:{id?,name,protocol(modbus-tcp/modbus-rtu/mqtt/opcua/http),enabled?,tickMs?,signals:[...],config:{...}}'),
        ...writeTargetProps,
      }, ['node', 'confirm']),
      run: async (rawArgs, rt) => {
        const a = rawArgs ?? {}
        const c = needConfirm(a, '创建模拟器设备')
        if (c) return c
        if (!a.node || typeof a.node !== 'object' || Array.isArray(a.node)) return fail('node 必须是 DeviceNode 对象')
        if (!SIM_PROTOCOLS.includes(a.node.protocol)) {
          return fail(`node.protocol 必须是 ${SIM_PROTOCOLS.join(' / ')} 之一(收到 ${String(a.node.protocol)})`)
        }
        if (!Array.isArray(a.node.signals) || a.node.signals.length === 0) {
          return fail('node.signals 必须是非空数组')
        }
        const mgr = simManagerOf(rt)
        const target = await resolveTarget(a, rt, { forWrite: true })
        if (!target.ok) return fail(target.message)
        if (LISTENER_PROTOCOLS.includes(a.node.protocol) && a.node.config?.port !== undefined && a.node.config?.port !== null) {
          const cp = a.node.config.port
          if (!Number.isInteger(cp) || cp < 1024 || cp > 65535) {
            return fail(`node.config.port=${String(cp)} 非法(须为 1024..65535 整数)`)
          }
          const recBroker = target.record?.brokerPort ?? brokerPortFor(target.port)
          if (cp === target.port || cp === recBroker) {
            return fail(`node.config.port=${cp} 与模拟器 API 端口(${target.port})或 broker 端口(${recBroker})冲突`)
          }
        }
        const r = await simApi(mgr, target.simBase, 'POST', '/nodes', a.node, { timeoutMs: 30_000 })
        if (!r.ok) return fail(`POST /api/nodes 失败: ${r.message}`)
        return ok({
          simBase: target.simBase,
          managed: target.managed,
          nodeId: r.data?.id ?? a.node.id ?? null,
          node: r.data,
          hint: '随后用 aw_sim_export 取各信号 driver 与 driverConfig 接入平台',
        })
      },
    }),

    finalizeTool({
      name: 'aw_sim_node_update',
      group: 'sim',
      risk: 'write',
      routes: [],
      timeoutMs: 45_000,
      description: 'PATCH 更新模拟器设备字段(name/description/enabled/tickMs/signals/config)。需 confirm:true 并受非托管写安全闸约束。',
      inputSchema: obj({
        nodeId: s('要更新的设备 id'),
        patch: rec('更新字段子集 {name?,description?,enabled?,tickMs?,signals?,config?}(signals/config 为整字段替换)'),
        ...writeTargetProps,
      }, ['nodeId', 'patch', 'confirm']),
      run: async (rawArgs, rt) => {
        const a = rawArgs ?? {}
        const c = needConfirm(a, '更新模拟器设备')
        if (c) return c
        if (!a.patch || typeof a.patch !== 'object' || Array.isArray(a.patch)) return fail('patch 必须是对象')
        const mgr = simManagerOf(rt)
        const target = await resolveTarget(a, rt, { forWrite: true })
        if (!target.ok) return fail(target.message)
        const r = await simApi(mgr, target.simBase, 'PATCH', `/nodes/${enc(a.nodeId)}`, a.patch, { timeoutMs: 30_000 })
        if (!r.ok) return fail(`PATCH /api/nodes/${a.nodeId} 失败: ${r.message}`)
        return ok({ simBase: target.simBase, managed: target.managed, node: r.data })
      },
    }),

    finalizeTool({
      name: 'aw_sim_node_delete',
      group: 'sim',
      risk: 'destructive',
      routes: [],
      timeoutMs: 30_000,
      description: '删除模拟器设备(DELETE /api/nodes/:id)。需 confirm:true 并受非托管写安全闸约束。',
      inputSchema: obj({
        nodeId: s('要删除的设备 id'),
        ...writeTargetProps,
      }, ['nodeId', 'confirm']),
      run: async (rawArgs, rt) => {
        const a = rawArgs ?? {}
        const c = needConfirm(a, '删除模拟器设备')
        if (c) return c
        const mgr = simManagerOf(rt)
        const target = await resolveTarget(a, rt, { forWrite: true })
        if (!target.ok) return fail(target.message)
        const r = await simApi(mgr, target.simBase, 'DELETE', `/nodes/${enc(a.nodeId)}`, undefined, { timeoutMs: 20_000 })
        if (!r.ok) return fail(`DELETE /api/nodes/${a.nodeId} 失败: ${r.message}`)
        return ok({ simBase: target.simBase, managed: target.managed, nodeId: a.nodeId, deleted: true })
      },
    }),

    finalizeTool({
      name: 'aw_sim_node_control',
      group: 'sim',
      risk: 'write',
      routes: [],
      timeoutMs: 45_000,
      description: '启动或停止模拟器内某设备的协议端点与信号 tick(action: start|stop,POST /api/nodes/:id/start|stop)。需 confirm:true。',
      inputSchema: obj({
        nodeId: s('设备 id'),
        action: en('控制动作:start 启动 / stop 停止', ['start', 'stop']),
        ...writeTargetProps,
      }, ['nodeId', 'action', 'confirm']),
      run: async (rawArgs, rt) => {
        const a = rawArgs ?? {}
        const c = needConfirm(a, '控制模拟器设备启停')
        if (c) return c
        if (a.action !== 'start' && a.action !== 'stop') return fail('action 必须是 "start" 或 "stop"')
        const mgr = simManagerOf(rt)
        const target = await resolveTarget(a, rt, { forWrite: true })
        if (!target.ok) return fail(target.message)
        const r = await simApi(mgr, target.simBase, 'POST', `/nodes/${enc(a.nodeId)}/${a.action}`, undefined, { timeoutMs: 30_000 })
        if (!r.ok) return fail(`POST /api/nodes/${a.nodeId}/${a.action} 失败: ${r.message}`)
        return ok({ simBase: target.simBase, managed: target.managed, node: r.data })
      },
    }),

    finalizeTool({
      name: 'aw_sim_signal_manual',
      group: 'sim',
      risk: 'write',
      routes: [],
      timeoutMs: 30_000,
      description: '手动覆写模拟器某信号给定值(body {value},策略切为 manual 并联动 writebackTarget)。需 confirm:true 并受非托管写安全闸约束。',
      inputSchema: obj({
        nodeId: s('设备 id'),
        signalId: s('信号 id'),
        value: n('手动给定数值(有限数)'),
        ...writeTargetProps,
      }, ['nodeId', 'signalId', 'value', 'confirm']),
      run: async (rawArgs, rt) => {
        const a = rawArgs ?? {}
        const c = needConfirm(a, '手动覆写模拟器信号')
        if (c) return c
        if (typeof a.value !== 'number' || !Number.isFinite(a.value)) return fail('value 必须是有限数字')
        const mgr = simManagerOf(rt)
        const target = await resolveTarget(a, rt, { forWrite: true })
        if (!target.ok) return fail(target.message)
        const r = await simApi(mgr, target.simBase, 'POST', `/nodes/${enc(a.nodeId)}/signals/${enc(a.signalId)}/manual`, { value: a.value }, { timeoutMs: 20_000 })
        if (!r.ok) return fail(`手动覆写失败: ${r.message}`)
        return ok({ simBase: target.simBase, managed: target.managed, ...r.data })
      },
    }),

    finalizeTool({
      name: 'aw_sim_signal_strategy',
      group: 'sim',
      risk: 'write',
      routes: [],
      timeoutMs: 30_000,
      description: '整体替换模拟器某信号的生成策略(body {strategy},须含 kind 如 manual/hook/first-order/sine/random-walk)。需 confirm:true。',
      inputSchema: obj({
        nodeId: s('设备 id'),
        signalId: s('信号 id'),
        strategy: rec('信号生成策略对象,必须含 kind(如 {kind:"manual",value:50} 或 {kind:"hook",code:"..."})'),
        ...writeTargetProps,
      }, ['nodeId', 'signalId', 'strategy', 'confirm']),
      run: async (rawArgs, rt) => {
        const a = rawArgs ?? {}
        const c = needConfirm(a, '替换模拟器信号策略')
        if (c) return c
        if (!a.strategy || typeof a.strategy !== 'object' || Array.isArray(a.strategy) || !a.strategy.kind) {
          return fail('strategy 必须是含 kind 字段的对象')
        }
        const mgr = simManagerOf(rt)
        const target = await resolveTarget(a, rt, { forWrite: true })
        if (!target.ok) return fail(target.message)
        const r = await simApi(mgr, target.simBase, 'POST', `/nodes/${enc(a.nodeId)}/signals/${enc(a.signalId)}/strategy`, { strategy: a.strategy }, { timeoutMs: 20_000 })
        if (!r.ok) return fail(`设置信号策略失败: ${r.message}`)
        return ok({ simBase: target.simBase, managed: target.managed, ...r.data })
      },
    }),

    finalizeTool({
      name: 'aw_sim_export',
      group: 'sim',
      risk: 'read',
      routes: [],
      timeoutMs: 30_000,
      description: '只读取模拟器设备对接导出(GET /api/nodes/:id/export 真值)。默认 compact 返回精简 driver/driverConfig/unit/min/max 等,raw 含 curl。',
      inputSchema: obj({
        nodeId: s('设备 id'),
        ...targetProps,
        format: en('导出格式:compact(默认精简) / raw(完整含 curl)', ['raw', 'compact']),
      }, ['nodeId']),
      run: async (rawArgs, rt) => {
        const a = rawArgs ?? {}
        const mgr = simManagerOf(rt)
        const target = await resolveTarget(a, rt)
        if (!target.ok) return fail(target.message)
        const r = await simApi(mgr, target.simBase, 'GET', `/nodes/${enc(a.nodeId)}/export`, undefined, { timeoutMs: 15_000 })
        if (!r.ok) return fail(`GET /api/nodes/${a.nodeId}/export 失败: ${r.message}`)
        const fmt = a.format ?? 'compact'
        if (fmt === 'raw') {
          return ok({ simBase: target.simBase, managed: target.managed, nodeId: a.nodeId, format: 'raw', export: r.data })
        }
        return ok({
          simBase: target.simBase,
          managed: target.managed,
          nodeId: a.nodeId,
          format: 'compact',
          device: r.data?.device ?? null,
          items: compactExportItems(r.data),
        })
      },
    }),

    finalizeTool({
      name: 'aw_sim_presets_list',
      group: 'sim',
      risk: 'read',
      routes: [],
      timeoutMs: 30_000,
      description: '只读列出模拟器内置场景预设(GET /api/presets),标注哪些属于整包替换型。',
      inputSchema: readSchema(),
      run: async (rawArgs, rt) => {
        const a = rawArgs ?? {}
        const mgr = simManagerOf(rt)
        const target = await resolveTarget(a, rt)
        if (!target.ok) return fail(target.message)
        const r = await simApi(mgr, target.simBase, 'GET', '/presets', undefined, { timeoutMs: 15_000 })
        if (!r.ok) return fail(`GET /api/presets 失败: ${r.message}`)
        const list = Array.isArray(r.data) ? r.data : []
        return ok({
          simBase: target.simBase,
          managed: target.managed,
          count: list.length,
          presets: list.map(p => ({ ...p, replaceAll: REPLACE_ALL_PRESETS.includes(p?.key) })),
        })
      },
    }),

    finalizeTool({
      name: 'aw_sim_preset_blueprint',
      group: 'sim',
      risk: 'read',
      routes: [],
      timeoutMs: 30_000,
      description: '只读 dry-run 预览某预设的节点清单与 plantModel(GET /api/presets/:key),绝不改动模拟器现场。',
      inputSchema: obj({
        key: s('预设 key,如 film-line / cast-film-physics / biax-line / injection-line / wwtp-line / anneal-line'),
        ...targetProps,
      }, ['key']),
      run: async (rawArgs, rt) => {
        const a = rawArgs ?? {}
        const mgr = simManagerOf(rt)
        const target = await resolveTarget(a, rt)
        if (!target.ok) return fail(target.message)
        const r = await simApi(mgr, target.simBase, 'GET', `/presets/${enc(a.key)}`, undefined, { timeoutMs: 20_000 })
        if (!r.ok) return fail(`GET /api/presets/${a.key} 失败: ${r.message}`)
        return ok({
          simBase: target.simBase,
          managed: target.managed,
          dryRun: true,
          key: r.data?.key ?? a.key,
          replaceAll: REPLACE_ALL_PRESETS.includes(a.key),
          nodes: r.data?.nodes ?? [],
          plantModel: r.data?.plantModel ?? null,
        })
      },
    }),

    finalizeTool({
      name: 'aw_sim_preset_apply',
      group: 'sim',
      risk: 'destructive',
      routes: [],
      timeoutMs: 90_000,
      description: '应用模拟器场景预设(POST /api/presets/:key)。需 confirm:true;film-line/cast-film-physics/biax-line 整包替换型在非托管实例上一律拒绝。',
      inputSchema: obj({
        key: s('预设 key'),
        ...writeTargetProps,
      }, ['key', 'confirm']),
      run: async (rawArgs, rt) => {
        const a = rawArgs ?? {}
        const c = needConfirm(a, '应用模拟器场景预设')
        if (c) return c
        const mgr = simManagerOf(rt)
        const target = await resolveTarget(a, rt, { forWrite: true })
        if (!target.ok) return fail(target.message)
        const isReplaceAll = REPLACE_ALL_PRESETS.includes(a.key)
        if (isReplaceAll && !target.managed) {
          return fail(`拒绝在非托管模拟器(${target.simBase})应用整包替换型预设 ${a.key}:它会停止并替换全部现有设备,即使开启 allowSharedSimWrite 也一律拒绝。请先用 aw_sim_start 拉起托管影子实例。`)
        }
        const r = await simApi(mgr, target.simBase, 'POST', `/presets/${enc(a.key)}`, undefined, { timeoutMs: 60_000, tries: 2, retryDelayMs: 1000 })
        if (!r.ok) return fail(`POST /api/presets/${a.key} 失败: ${r.message}`)
        const created = Array.isArray(r.data) ? r.data : []
        return ok({
          simBase: target.simBase,
          managed: target.managed,
          key: a.key,
          applied: true,
          replaceAll: isReplaceAll,
          createdCount: created.length,
          devices: created.map(nd => ({ id: nd.id, name: nd.name, protocol: nd.protocol })),
          ...(isReplaceAll ? { warning: `已在托管影子实例 ${target.simBase} 上执行整包替换,该影子原有节点已重置` } : {}),
          hint: '用 aw_sim_export 获取各信号最新 driverConfig,再用 aw_onboarding_provision 接入平台',
        })
      },
    }),

    finalizeTool({
      name: 'aw_sim_twin_build',
      group: 'sim',
      risk: 'write',
      routes: [],
      timeoutMs: 180_000,
      description: '一键构造孪生模拟现场:支持 from-platform(按产线DCW/DAQ)或 blueprint。默认自动拉起隔离托管影子(零共享风险、无需confirm);显式传外部 simBase 则受写安全闸约束。',
      inputSchema: obj({
        mode: en('构造模式:from-platform(按平台产线 DCW/DAQ 反构) / blueprint(按蓝图 JSON)', ['from-platform', 'blueprint']),
        lineId: s('from-platform 模式必填:平台产线 id'),
        blueprint: rec('blueprint 模式必填:{devices:[{id?,protocol,port?,unitId?,config?,signals:[{id,name?,unit?,min,max,decimals?,kind?,format?,initial?,code?,dynamics?}]}],mqttPort?}'),
        dynamics: rec('from-platform 可选:按 PV 信号名覆盖 {base,tau,noise,follows:[{sp,gain,at?}]}(sp 可为 SP 名称或信号 id)'),
        ...targetProps,
        autoStart: b('未传 simBase 时是否自动拉起托管影子模拟器(默认 true)'),
        fresh: b('托管影子启动时清空 data 重建空配置(默认 false)'),
        mqttPort: i('可选:显式指定 MQTT broker 端口(覆盖 blueprint.mqttPort 与默认推导)'),
        confirm: b('显式写外部/共享 simBase 时的确认(true);默认托管影子路径无需传'),
        livenessCheck: b('物化后是否做 PV 活性自检(默认 true)'),
        livenessTimeoutMs: i('活性自检时间预算毫秒(默认 20000)'),
        includeExports: b('是否收集各设备 export 精简 driverConfig(默认 true)'),
      }, ['mode']),
      run: async (rawArgs, rt) => {
        const a = rawArgs ?? {}
        const mgr = simManagerOf(rt)
        if (a.mode !== 'from-platform' && a.mode !== 'blueprint') {
          return fail('mode 必须是 "from-platform" 或 "blueprint"')
        }

        // 阶段 1:拉平台数据 / 校验蓝图 → 纯函数构造内部设备模型(此时零模拟器写入、零进程启动)
        let devices
        let bpMqttPort
        try {
          if (a.mode === 'from-platform') {
            if (!a.lineId || typeof a.lineId !== 'string') return fail('from-platform 模式必须提供 lineId')
            if (typeof rt?.request !== 'function') {
              return fail('当前运行时缺少 rt.request,无法读取平台 DCW/DAQ 节点;请改用 mode="blueprint"')
            }
            const [dcwR, daqR] = await Promise.all([
              rt.request('GET', '/api/workshop/dcw', { query: { limit: 200 }, timeoutMs: 60_000 }),
              rt.request('GET', '/api/workshop/daq', { query: { limit: 300 }, timeoutMs: 60_000 }),
            ])
            if (!dcwR?.ok || !daqR?.ok) {
              return fail(`拉取平台节点失败: GET /api/workshop/dcw HTTP ${dcwR?.status} (${dcwR?.message ?? ''}); GET /api/workshop/daq HTTP ${daqR?.status} (${daqR?.message ?? ''})`)
            }
            const dcwAll = extractPlatformNodes(dcwR.data)
            const daqAll = extractPlatformNodes(daqR.data)
            const dcwNodes = dcwAll.filter(nd => nd?.lineId === a.lineId)
            const daqNodes = daqAll.filter(nd => nd?.lineId === a.lineId)
            if (!dcwNodes.length && !daqNodes.length) {
              return fail(`平台产线 ${a.lineId} 下无 DCW/DAQ 节点(全平台 dcw=${dcwAll.length}, daq=${daqAll.length} 均不属于该 lineId)。请先创建平台节点,或改用 mode="blueprint"。`)
            }
            devices = fromPlatformNodes({ dcwNodes, daqNodes, dynamics: a.dynamics ?? {} })
          }
          else {
            const bpRes = fromBlueprintSpec(a.blueprint)
            devices = bpRes.devices
            bpMqttPort = bpRes.mqttPort
          }
        }
        catch (err) {
          return fail(`孪生模型构造失败(零设备写入、未启动任何进程): ${err?.message ?? String(err)}`)
        }

        // 阶段 2:确定目标计划(纯计算端口与目标 URL;外部 simBase 走写安全闸)
        const hasExternalSimBase = typeof a.simBase === 'string' && a.simBase.trim() !== ''
          && (a.port === undefined || a.port === null)
          && (a.simPort === undefined || a.simPort === null)
        const autoStart = a.autoStart !== false

        const plan = {
          kind: 'managed-auto',
          simBase: null,
          simPort: null,
          brokerPort: null,
          mqttPort: null,
          managed: true,
        }

        if (hasExternalSimBase) {
          const target = await resolveTarget({ simBase: a.simBase }, rt, { forWrite: true })
          if (!target.ok) return fail(target.message)
          plan.kind = 'external'
          plan.simBase = target.simBase
          plan.simPort = target.port
          plan.managed = target.managed
          const recRow = target.record
          const knownBroker = plan.managed && recRow?.brokerPort ? recRow.brokerPort : null
          plan.mqttPort = a.mqttPort ?? bpMqttPort ?? knownBroker ?? (plan.managed ? brokerPortFor(plan.simPort) : 18830)
          plan.brokerPort = knownBroker ?? (plan.managed ? brokerPortFor(plan.simPort) : plan.mqttPort)
        }
        else {
          const reqPort = a.port ?? a.simPort
          let targetPort = null
          if (reqPort !== undefined && reqPort !== null) {
            const v = validateSimPort(reqPort)
            if (!v.ok) return fail(`托管影子端口校验失败: ${v.reason}`)
            targetPort = reqPort
          }
          if (autoStart) {
            if (targetPort === null) {
              try {
                targetPort = await mgr.allocatePort()
              }
              catch (err) {
                return fail(`自动分配托管端口失败: ${err?.message ?? String(err)}`)
              }
            }
            plan.kind = 'managed-auto'
            plan.simPort = targetPort
            plan.brokerPort = brokerPortFor(targetPort)
            plan.mqttPort = a.mqttPort ?? bpMqttPort ?? plan.brokerPort
          }
          else {
            if (targetPort === null) return fail('autoStart=false 且未传 simBase 时必须指定已运行的托管端口 port')
            const target = await resolveTarget({ port: targetPort }, rt, { forWrite: true })
            if (!target.ok) return fail(target.message)
            plan.kind = 'managed-existing'
            plan.simBase = target.simBase
            plan.simPort = targetPort
            plan.managed = target.managed
            plan.brokerPort = target.record?.brokerPort ?? brokerPortFor(targetPort)
            plan.mqttPort = a.mqttPort ?? bpMqttPort ?? plan.brokerPort
          }
        }

        // 阶段 3:纯函数全量预检(follows/量程/监听端口/hook 黑名单)。失败时绝不拉起模拟器、绝不写任何设备!
        let built
        try {
          built = buildNodePayloads(devices, {
            mqttPort: plan.mqttPort,
            simPort: plan.simPort,
            brokerPort: plan.brokerPort,
          })
        }
        catch (err) {
          return fail(`孪生预检失败(零设备写入、未启动新进程): ${err?.message ?? String(err)}`)
        }

        // 阶段 4:预检通过后,必要时拉起托管影子
        let simBase = plan.simBase
        let simPort = plan.simPort
        let brokerPort = plan.brokerPort
        let managed = plan.managed
        if (plan.kind === 'managed-auto') {
          try {
            const started = await mgr.start({ port: simPort, fresh: a.fresh === true })
            simBase = started.simBase
            simPort = started.port
            brokerPort = started.brokerPort ?? brokerPort
            managed = true
          }
          catch (err) {
            return fail(`托管影子启动失败(预检已通过,未写入任何孪生设备): ${err?.message ?? String(err)}`)
          }
        }

        // 阶段 5:逐设备 POST /api/nodes(带超时与重试 2 次处理 HTML/未就绪;id 稳定幂等)
        const created = []
        for (let idx = 0; idx < built.payloads.length; idx++) {
          const payload = built.payloads[idx]
          const devModel = devices[idx]
          const r = await simApi(mgr, simBase, 'POST', '/nodes', payload, { timeoutMs: 20_000, tries: 3, retryDelayMs: 1000 })
          if (!r.ok) {
            return fail(JSON.stringify({
              error: `写入第 ${idx + 1} 个孪生设备 ${payload.id} 失败(已中止后续设备写入)`,
              message: r.message,
              status: r.status,
              simBase,
              managed,
              port: simPort,
              brokerPort,
              created,
              failedDeviceId: payload.id,
            }, null, 2))
          }
          created.push({
            id: payload.id,
            name: payload.name,
            protocol: payload.protocol,
            port: payload.config?.port ?? null,
            signals: payload.signals.length,
            signalIds: payload.signals.map(sg => sg.id),
            sourceNodes: Array.isArray(devModel?.nodes) ? devModel.nodes.map(n2 => n2.id) : null,
          })
        }

        // 阶段 6:活性自检(快照 A → 等待 → 快照 B,按信号 id 对齐对比)
        const createdIds = created.map(c => c.id)
        let liveness
        let warning
        if (a.livenessCheck === false) {
          liveness = { skipped: true, devices: createdIds.length, moved: 0, deadIds: [], pass: null }
        }
        else {
          const budget = Number.isFinite(a.livenessTimeoutMs) ? Math.max(3000, a.livenessTimeoutMs) : 20_000
          const waitMs = Math.max(1000, Math.min(6000, budget - 3500))
          const snapA = await simApi(mgr, simBase, 'GET', '/nodes', undefined, { timeoutMs: 10_000, tries: 2, retryDelayMs: 500 })
          if (!snapA.ok) {
            liveness = { devices: createdIds.length, moved: 0, deadIds: createdIds, pass: false, error: `活性自检快照 A 失败: ${snapA.message}` }
          }
          else {
            await sleep(waitMs)
            const snapB = await simApi(mgr, simBase, 'GET', '/nodes', undefined, { timeoutMs: 10_000, tries: 2, retryDelayMs: 500 })
            if (!snapB.ok) {
              liveness = { devices: createdIds.length, moved: 0, deadIds: createdIds, pass: false, error: `活性自检快照 B 失败: ${snapB.message}` }
            }
            else {
              liveness = evaluateLiveness(snapA.data, snapB.data, createdIds)
            }
          }
          if (!liveness.pass) {
            warning = `孪生活性自检未通过(pass=false, 活动 ${liveness.moved}/${liveness.devices}${liveness.deadIds?.length ? ', 冻结设备: ' + liveness.deadIds.join(',') : ''})。设备已写入但部分 PV 未观测到波动,请用 aw_sim_node_get 核查信号策略与运行时错误。`
          }
        }

        // 阶段 7:收集各设备 export 真值 driverConfig
        let exportsMap
        if (a.includeExports !== false) {
          exportsMap = {}
          for (const c of created) {
            const er = await simApi(mgr, simBase, 'GET', `/nodes/${enc(c.id)}/export`, undefined, { timeoutMs: 15_000, tries: 2, retryDelayMs: 500 })
            exportsMap[c.id] = er.ok ? compactExportItems(er.data) : []
          }
        }

        return ok({
          simBase,
          managed,
          port: simPort,
          brokerPort,
          devices: created,
          liveness,
          ...(exportsMap ? { exports: exportsMap } : {}),
          ...(warning ? { warning } : {}),
          nextHint: '用 exports 中各信号的 driver 和 driverConfig 调 aw_daq_test_driver 预检与 aw_onboarding_provision / aw_daq_create / aw_dcw_create 接入平台（永不手抄）',
        })
      },
    }),
  ]
}
