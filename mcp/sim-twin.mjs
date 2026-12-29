/**
 * mcp/sim-twin.mjs —— 模拟器孪生纯函数模块(零 fs / 零网络 / 零子进程依赖)。
 *
 * 从 scripts/onboarding/sim-twin.mjs 提炼并加固:
 * - hook 信号名一律 JSON.stringify 注入,消除单引号/反斜杠语法注入隐患;
 * - 保留首拍 Number.isFinite(state.v) ? state.v : fallback 防 NaN 毒化;
 * - causalHook follows[].sp 双解析(id → name / name 本身),未解析引用一律 fail-fast,
 *   绝不物化退化成常量的死动力学设备;
 * - 蓝图量程 min/max 缺失或非法直接抛错(量程缺失禁止猜测红线);
 * - buildNodePayloads 先全量纯预检再物化,evaluateLiveness 按信号 id 对齐避免索引错位。
 */

export const SHADOW_PORT_MIN = 4006
export const SHADOW_PORT_MAX = 4056
export const BROKER_BASE_PORT = 18830
export const SHADOW_BROKER_OFFSET_BASE = 4010

export const SIM_PROTOCOLS = Object.freeze(['modbus-tcp', 'modbus-rtu', 'mqtt', 'opcua', 'http'])
export const LISTENER_PROTOCOLS = Object.freeze(['modbus-tcp', 'modbus-rtu', 'opcua'])

const HOOK_FORBIDDEN_RE = /\b(import|require|process|globalThis)\b/
const HOOK_MAX_CODE_LEN = 20_000

const hasOwn = (obj, key) => obj != null && typeof obj === 'object' && Object.prototype.hasOwnProperty.call(obj, key)

const finNum = (v, dflt) => {
  const n = typeof v === 'number' ? v : Number.NaN
  return Number.isFinite(n) ? n : dflt
}

const posNum = (v, dflt) => {
  const n = finNum(v, dflt)
  return n > 0 ? n : dflt
}

/** 剥离 PV/实测/实际/回读/值 后缀用于 SP↔PV 同名匹配 */
export function normSignalName(name) {
  return String(name ?? '').replace(/(PV|实测|实际|回读|值)$/g, '').trim()
}

/** 内置 MQTT broker 端口 = 18830 + (simPort - 4010) * 1000 */
export function brokerPortFor(simPort) {
  return BROKER_BASE_PORT + (Number(simPort) - SHADOW_BROKER_OFFSET_BASE) * 1000
}

/** 托管影子端口校验:整数且 4006..4056 且 !== 4010,同时保证 broker 与重映射端口不溢出 */
export function validateSimPort(port) {
  const brokerPort = brokerPortFor(port)
  const fail = reason => ({ ok: false, port, brokerPort, reason })
  if (!Number.isInteger(port)) return fail('端口必须是整数(收到 ' + String(port) + ')')
  if (port === SHADOW_BROKER_OFFSET_BASE) return fail('4010 是共享默认模拟器端口,禁止作为托管影子端口')
  if (port < SHADOW_PORT_MIN || port > SHADOW_PORT_MAX) {
    return fail(`端口 ${port} 超出安全窗口 [${SHADOW_PORT_MIN}, ${SHADOW_PORT_MAX}](broker=${brokerPort};4057 起 broker 溢出 65535)`)
  }
  if (brokerPort < 1024 || brokerPort > 65535) return fail(`broker 端口 ${brokerPort} 超出 [1024, 65535]`)
  if (5840 + (port - SHADOW_BROKER_OFFSET_BASE) * 1000 < 1024) return fail('协议端口重映射偏移后小于 1024')
  return { ok: true, port, brokerPort }
}

/** SP 一阶滞后跟随 hook(vars 键为信号 name) */
export function lagHook(spName, tau, noise, fallback) {
  const key = JSON.stringify(String(spName))
  const fb = finNum(fallback, 0)
  const t = posNum(tau, 10)
  const n = finNum(noise, 0.8)
  return `const cur = Number.isFinite(state.v) ? state.v : ${fb};`
    + `const tgt = Number.isFinite(vars[${key}]) ? vars[${key}] : ${fb};`
    + `const k = Math.min(1, dt / 1000 / ${t}); state.v = cur + (tgt - cur) * k + (rand() - 0.5) * ${n}; return state.v`
}

/**
 * 因果耦合 hook:target = base + Σ gain * (SP当前值 - SP标称值),一阶滞后逼近。
 * follows[].sp 解析顺序:nameById[f.sp](id→name) → nominals[f.sp] 存在则 f.sp 本身是 name → unresolved。
 */
export function causalHook(d = {}, fallback = 0, nominals = {}, nameById = {}) {
  const src = d && typeof d === 'object' ? d : {}
  const nomMap = nominals && typeof nominals === 'object' ? nominals : {}
  const idMap = nameById && typeof nameById === 'object' ? nameById : {}
  const unresolved = []
  const follows = Array.isArray(src.follows) ? src.follows : []
  const terms = follows.map((f) => {
    const item = f && typeof f === 'object' ? f : {}
    let spName = null
    if (hasOwn(idMap, item.sp) && idMap[item.sp] !== undefined && idMap[item.sp] !== null && idMap[item.sp] !== '') {
      spName = String(idMap[item.sp])
    }
    else if (item.sp !== undefined && item.sp !== null && nomMap[item.sp] !== undefined) {
      spName = String(item.sp)
    }
    if (spName === null) {
      unresolved.push(item.sp)
      spName = String(item.sp ?? '')
    }
    const rawNom = Number.isFinite(item.at) ? item.at : (nomMap[spName] ?? 0)
    const nom = finNum(rawNom, 0)
    const gain = finNum(item.gain, 1)
    const key = JSON.stringify(spName)
    return `${gain} * ((Number.isFinite(vars[${key}]) ? vars[${key}] : 0) - ${nom})`
  })
  const fb = finNum(fallback, 0)
  const base = finNum(src.base, fb)
  const tau = posNum(src.tau, 8)
  const noise = finNum(src.noise, 1)
  const code = `const tgt = ${base}${terms.length ? ' + ' + terms.join(' + ') : ''};`
    + `const cur = Number.isFinite(state.v) ? state.v : ${fb};`
    + `const k = Math.min(1, dt / 1000 / ${tau}); state.v = cur + (tgt - cur) * k + (rand() - 0.5) * ${noise}; return state.v`
  return { code, unresolved }
}

/** 有界随机游走 hook(±4*span 软边界) */
export function wanderHook(mid, span) {
  const m = finNum(mid, 0)
  const s = posNum(span, 0.2)
  const hi = Number((m + s * 4).toFixed(6))
  const lo = Number((m - s * 4).toFixed(6))
  return `state.v = (Number.isFinite(state.v) ? state.v : ${m}) + (rand() - 0.5) * ${s}; `
    + `if (state.v > ${hi}) state.v = ${hi}; if (state.v < ${lo}) state.v = ${lo}; return state.v`
}

/**
 * 模式 A:平台 DCW(SP)/ DAQ(PV) 节点 → 孪生设备列表。
 * 协议族归并:modbus-tcp / modbus-rtu / mqtt 保留,其余(mes-rest/http/opcua 等)归 modbus-tcp。
 */
export function fromPlatformNodes({ dcwNodes = [], daqNodes = [], dynamics = {} } = {}) {
  const dcw = Array.isArray(dcwNodes) ? dcwNodes : []
  const daq = Array.isArray(daqNodes) ? daqNodes : []
  const dyn = dynamics && typeof dynamics === 'object' ? dynamics : {}
  const dcwIds = new Set(dcw.map(n => n?.id))
  const famOf = (n) => {
    const drv = n?.driver ?? n?.protocol
    return ['modbus-tcp', 'modbus-rtu', 'mqtt'].includes(drv) ? drv : 'modbus-tcp'
  }
  const grouped = new Map()
  for (const n of [...dcw, ...daq]) {
    if (!n || typeof n !== 'object') continue
    const family = famOf(n)
    if (!grouped.has(family)) grouped.set(family, [])
    grouped.get(family).push(n)
  }

  const devices = []
  let idx = 0
  for (const [family, nodes] of grouped.entries()) {
    const curIdx = idx++
    const id = `twin-${family}-${curIdx + 1}`
    const spNodes = nodes.filter(n => dcwIds.has(n.id))
    const spByNorm = new Map()
    for (const s of spNodes) {
      const key = normSignalName(s.name)
      if (!spByNorm.has(key)) spByNorm.set(key, s)
    }
    const nominals = {}
    const nameById = {}
    for (const s of spNodes) {
      const sMin = finNum(s.min, 0)
      const sMax = finNum(s.max, 100)
      const nom = finNum(s.value, finNum(Number(((sMin + sMax) / 2).toFixed(3)), (sMin + sMax) / 2))
      nominals[s.name] = nom
      nameById[s.id] = s.name
    }

    const signals = nodes.map((n) => {
      const isSp = dcwIds.has(n.id)
      const min = finNum(n.min, 0)
      const max = finNum(n.max, 100)
      const mid = finNum(Number(((min + max) / 2).toFixed(3)), (min + max) / 2)
      if (isSp) {
        return {
          id: n.id,
          name: n.name ?? String(n.id),
          unit: n.unit ?? '',
          min,
          max,
          decimals: n.decimals ?? 2,
          kind: 'sp',
          format: n.format ?? 'scalar',
          initial: finNum(n.value, mid),
        }
      }
      const d = dyn[n.name] && typeof dyn[n.name] === 'object' ? dyn[n.name] : {}
      const spNode = spByNorm.get(normSignalName(n.name))
      const spName = spNode ? spNode.name : null
      let code
      if (d.follows?.length || d.base != null) {
        const res = causalHook(d, mid, nominals, nameById)
        if (res.unresolved.length) {
          throw new Error(`平台 PV「${n.name}」(${n.id}) 动力学 follows.sp 存在未解析引用: ${res.unresolved.join(', ')}(请改用同设备 SP 信号名或信号 id)`)
        }
        code = res.code
      }
      else if (spName) {
        code = lagHook(spName, d.tau ?? 10, d.noise ?? 0.8, mid)
      }
      else {
        code = wanderHook(mid, Math.max((max - min) / 200, 0.2))
      }
      return {
        id: n.id,
        name: n.name ?? String(n.id),
        unit: n.unit ?? '',
        min,
        max,
        decimals: n.decimals ?? 3,
        kind: 'pv',
        format: n.format ?? 'scalar',
        code,
        dynamics: {
          ...(d.follows?.length || d.base != null ? d : {}),
          tau: d.tau ?? 10,
          noise: d.noise ?? 0.8,
          sp: spName ?? null,
        },
      }
    })

    devices.push({
      id,
      family,
      protocol: family,
      unitId: 1,
      config: {},
      nodes,
      signals,
    })
  }
  return devices
}

/** 模式 B:蓝图 JSON → 内部设备列表(严格校验协议与量程,缺量程直接抛错) */
export function fromBlueprintSpec(bp) {
  if (!bp || typeof bp !== 'object' || Array.isArray(bp)) {
    throw new Error('蓝图 blueprint 必须是 JSON 对象')
  }
  if (!Array.isArray(bp.devices) || bp.devices.length === 0) {
    throw new Error('蓝图 blueprint.devices 必须是非空数组')
  }
  const devices = bp.devices.map((d, i) => {
    if (!d || typeof d !== 'object' || Array.isArray(d)) {
      throw new Error(`蓝图第 ${i + 1} 个设备不是对象`)
    }
    const protocol = d.protocol ?? 'modbus-tcp'
    const devLabel = d.id ? String(d.id) : `#${i + 1}`
    if (!SIM_PROTOCOLS.includes(protocol)) {
      throw new Error(`蓝图设备 ${devLabel} 的 protocol "${String(d.protocol)}" 不受支持(仅支持 ${SIM_PROTOCOLS.join('/')})`)
    }
    const id = d.id !== undefined && d.id !== null && String(d.id).trim() !== '' ? String(d.id) : `twin-${protocol}-${i + 1}`
    if (!Array.isArray(d.signals) || d.signals.length === 0) {
      throw new Error(`蓝图设备 ${id} 的 signals 必须是非空数组`)
    }
    const signals = d.signals.map((s, j) => {
      if (!s || typeof s !== 'object' || Array.isArray(s)) {
        throw new Error(`蓝图设备 ${id} 第 ${j + 1} 个信号不是对象`)
      }
      const sigLabel = s.id ?? s.name ?? `第${j + 1}个`
      if (typeof s.min !== 'number' || !Number.isFinite(s.min) || typeof s.max !== 'number' || !Number.isFinite(s.max)) {
        throw new Error(`蓝图设备 ${id} 信号 ${String(sigLabel)} 缺少有效量程 min/max(必须为有限数;量程缺失禁止猜测)`)
      }
      if (!(s.min < s.max)) {
        throw new Error(`蓝图设备 ${id} 信号 ${String(sigLabel)} 量程非法:要求 min < max,收到 min=${s.min}, max=${s.max}`)
      }
      const sid = s.id !== undefined && s.id !== null && s.id !== '' ? s.id : `${id}-s${j + 1}`
      const kind = s.kind ?? (String(sid).endsWith('-sp') ? 'sp' : 'pv')
      return {
        id: sid,
        name: s.name ?? String(sid),
        unit: s.unit ?? '',
        min: s.min,
        max: s.max,
        decimals: s.decimals ?? 2,
        kind,
        format: s.format ?? 'scalar',
        initial: s.initial,
        code: s.code,
        dynamics: s.dynamics ?? {},
        ...(s.strategy ? { strategy: s.strategy } : {}),
        ...(s.description ? { description: s.description } : {}),
      }
    })
    return {
      id,
      family: protocol,
      protocol,
      port: d.port,
      unitId: d.unitId ?? 1,
      mqtt: d.mqtt,
      config: d.config && typeof d.config === 'object' ? { ...d.config } : {},
      ...(d.tickMs !== undefined ? { tickMs: d.tickMs } : {}),
      ...(d.enabled !== undefined ? { enabled: d.enabled } : {}),
      signals,
    }
  })
  return { devices, mqttPort: bp.mqttPort }
}

/**
 * 生成模拟器 POST /api/nodes 请求体列表(纯函数,零网络)。
 * 两遍预检:第一遍校验协议/量程/监听端口冲突/未解析 follows/hook 黑名单并分配端口;
 * 第二遍物化 config 与 strategy。任何违规在返回前抛 Error,调用方保证此后才发网络 POST。
 */
export function buildNodePayloads(devices, { mqttPort, startPort = 37540, simPort, brokerPort, basePort } = {}) {
  if (!Array.isArray(devices)) throw new Error('devices 必须是数组')
  const effectiveMqttPort = mqttPort ?? brokerPort ?? (Number.isInteger(simPort) ? brokerPortFor(simPort) : BROKER_BASE_PORT)

  // ── 第一遍:纯预检与端口分配 ──
  const reservedPorts = new Set()
  for (const p of [simPort, brokerPort, effectiveMqttPort]) {
    if (Number.isInteger(p)) reservedPorts.add(p)
  }
  const claimedListenerPorts = new Set()
  const explicitListener = devices.map((dev, i) => {
    const d = dev && typeof dev === 'object' ? dev : {}
    const protocol = d.family ?? d.protocol
    const devLabel = d.id ?? `#${i + 1}`
    if (!SIM_PROTOCOLS.includes(protocol)) {
      throw new Error(`设备 ${String(devLabel)} 协议 "${String(protocol)}" 不受支持(支持 ${SIM_PROTOCOLS.join('/')})`)
    }
    if (!Array.isArray(d.signals) || d.signals.length === 0) {
      throw new Error(`设备 ${String(devLabel)} signals 必须是非空数组`)
    }
    if (!LISTENER_PROTOCOLS.includes(protocol)) return undefined
    const ep = d.port ?? d.config?.port
    if (ep === undefined || ep === null) return undefined
    if (!Number.isInteger(ep) || ep < 1024 || ep > 65535) {
      throw new Error(`设备 ${String(devLabel)} 指定的监听端口 ${String(ep)} 非法:必须是 1024..65535 的整数`)
    }
    if (reservedPorts.has(ep)) {
      throw new Error(`设备 ${String(devLabel)} 监听端口 ${ep} 与模拟器 API 端口(${simPort})或 broker 端口(${brokerPort ?? effectiveMqttPort})冲突`)
    }
    if (claimedListenerPorts.has(ep)) {
      throw new Error(`监听端口冲突:端口 ${ep} 被多个设备重复指定(含设备 ${String(devLabel)})`)
    }
    claimedListenerPorts.add(ep)
    return ep
  })

  let cursor = Number.isInteger(basePort) ? basePort : (Number.isInteger(startPort) ? startPort : 37540)
  if (cursor < 1024) cursor = 37540
  const assignedPorts = devices.map((dev, i) => {
    const d = dev && typeof dev === 'object' ? dev : {}
    const protocol = d.family ?? d.protocol
    if (!LISTENER_PROTOCOLS.includes(protocol)) return undefined
    if (explicitListener[i] !== undefined) return explicitListener[i]
    for (;;) {
      cursor += 2
      if (cursor > 65535) throw new Error('自动分配设备监听端口耗尽(超过 65535),请减少设备或指定 port/basePort')
      if (!reservedPorts.has(cursor) && !claimedListenerPorts.has(cursor)) {
        claimedListenerPorts.add(cursor)
        return cursor
      }
    }
  })

  const unresolvedAll = []
  const prepared = devices.map((dev, i) => {
    const id = dev.id !== undefined && dev.id !== null && String(dev.id) !== '' ? String(dev.id) : `twin-${dev.family ?? dev.protocol}-${i + 1}`
    const protocol = dev.family ?? dev.protocol
    const nominals = {}
    const nameById = {}
    for (const s of dev.signals) {
      if (s.kind === 'sp') {
        const mid = (finNum(s.min, 0) + finNum(s.max, 100)) / 2
        nominals[s.name ?? String(s.id)] = finNum(s.initial, mid)
      }
      nameById[s.id] = s.name ?? String(s.id)
    }
    const signals = dev.signals.map((s) => {
      const sid = s.id !== undefined && s.id !== null ? s.id : `${id}-sig`
      const sname = s.name ?? String(sid)
      const min = finNum(s.min, 0)
      const max = finNum(s.max, 100)
      const mid = (min + max) / 2
      let strategy
      if (s.strategy) {
        strategy = s.strategy
      }
      else if (s.kind === 'sp') {
        strategy = { kind: 'manual', value: s.initial ?? mid }
      }
      else if (s.dynamics && (s.dynamics.follows?.length || s.dynamics.base != null)) {
        const { code, unresolved } = causalHook(s.dynamics, mid, nominals, nameById)
        unresolvedAll.push(...unresolved.map(k => `${id}:${sid}→${String(k)}`))
        strategy = { kind: 'hook', code: s.code ?? code }
      }
      else {
        strategy = { kind: 'hook', code: s.code ?? wanderHook(mid, Math.max((max - min) / 200, 0.2)) }
      }
      if (strategy.kind === 'hook') {
        const code = strategy.code
        if (typeof code !== 'string' || code.length === 0 || code.length > HOOK_MAX_CODE_LEN) {
          throw new Error(`设备 ${id} 信号 ${sname}(${sid}) hook.code 缺失或长度非法(须为 1..20000 字符)`)
        }
        if (HOOK_FORBIDDEN_RE.test(code)) {
          throw new Error(`设备 ${id} 信号 ${sname}(${sid}) hook.code 含禁用标识符(import/require/process/globalThis),与模拟器 compileHook 安全红线冲突`)
        }
      }
      return {
        id: sid,
        name: sname,
        description: s.description ?? `孪生:${sname}`,
        unit: s.unit ?? '',
        min,
        max,
        decimals: s.decimals ?? 2,
        format: s.format ?? 'scalar',
        strategy,
      }
    })
    return { id, dev, protocol, signals }
  })

  if (unresolvedAll.length) {
    throw new Error(`存在未解析的 follows.sp 动力学引用(拒绝物化死动力学设备): ${unresolvedAll.join(', ')}`)
  }

  // ── 第二遍:物化 config 与 payload ──
  const payloads = prepared.map(({ id, dev, protocol, signals }, i) => {
    const config = { ...(dev.config && typeof dev.config === 'object' ? dev.config : {}) }
    if (protocol === 'modbus-tcp' || protocol === 'modbus-rtu') {
      config.host = '127.0.0.1'
      config.port = assignedPorts[i]
      config.unitId = dev.unitId ?? 1
      config.registerMaps = config.registerMaps ?? signals.map((s, j) => ({
        address: 40001 + j * 2,
        area: 'holding',
        signalId: s.id,
        dataType: 'float32',
        byteOrder: 'big',
      }))
    }
    else if (protocol === 'mqtt') {
      if (dev.mqtt && typeof dev.mqtt === 'object' && !Array.isArray(dev.mqtt)) {
        for (const [k, v] of Object.entries(dev.mqtt)) if (config[k] === undefined) config[k] = v
      }
      config.brokerUrl ??= `mqtt://127.0.0.1:${effectiveMqttPort}`
      config.topics ??= dev.signals
        .map((s, j) => ({ s, sig: signals[j] }))
        .filter(x => x.s.kind === 'pv')
        .map(({ sig }) => ({
          topic: `aw/twin/${id}/${sig.id}`,
          signalId: sig.id,
          payloadTemplate: '{"data":{"' + sig.id + '":${value}}}',
          qos: 0,
        }))
      const spIdx = dev.signals.findIndex(s => s.kind === 'sp')
      if (spIdx >= 0) {
        if (!config.commandTopic) config.commandTopic = `aw/twin/${id}/set`
        if (config.commandSignalId === undefined) config.commandSignalId = signals[spIdx].id
      }
    }
    else if (protocol === 'opcua') {
      config.host ??= '127.0.0.1'
      config.port = assignedPorts[i]
      config.namespaceUri ??= `urn:aw:twin:${id}`
      config.opcVars ??= signals.map((s, j) => ({
        nodeId: `ns=2;s=${id}.${s.id}`,
        signalId: s.id,
        dataType: 'Double',
        writable: dev.signals[j].kind === 'sp',
      }))
    }
    else if (protocol === 'http') {
      config.paths ??= dev.signals.map((s, j) => {
        const sig = signals[j]
        const format = s.format ?? 'scalar'
        return {
          path: `/api/${sig.id}`,
          signalId: sig.id,
          writable: s.kind === 'sp',
          responseTemplate: format === 'vector'
            ? '{"points":${points},"value":${value}}'
            : format === 'image'
              ? '${image}'
              : '{"value":${value}}',
        }
      })
    }

    return {
      id,
      name: `${id}(孪生)`,
      description: dev.description ?? `aw-mcp sim-twin 生成:${signals.length} 信号(${protocol})`,
      protocol,
      enabled: dev.enabled !== false,
      tickMs: dev.tickMs ?? 1000,
      signals,
      config,
    }
  })

  return { payloads, mqttPort: effectiveMqttPort, unresolved: [] }
}

/**
 * 孪生活性纯函数对比:按信号 id 建 Map 对齐比较快照 A/B 中 hook/expression 信号值。
 * nodesBefore / nodesAfter 可为节点数组或 { data: 节点数组 }。
 */
export function evaluateLiveness(nodesBefore, nodesAfter, createdIds) {
  const listA = Array.isArray(nodesBefore) ? nodesBefore : (Array.isArray(nodesBefore?.data) ? nodesBefore.data : [])
  const listB = Array.isArray(nodesAfter) ? nodesAfter : (Array.isArray(nodesAfter?.data) ? nodesAfter.data : [])
  const beforeById = new Map(listA.map(n => [n?.id, n]))
  const afterById = new Map(listB.map(n => [n?.id, n]))
  const targets = [...new Set(Array.isArray(createdIds) ? createdIds : [])]
  let moved = 0
  const deadIds = []
  for (const id of targets) {
    const a = beforeById.get(id)
    const b = afterById.get(id)
    if (!b) {
      deadIds.push(id)
      continue
    }
    const beforeSigById = new Map((a?.signals ?? []).map(s => [s.id, s.value]))
    const pvSignals = (b.signals ?? []).filter(s => s?.strategy?.kind === 'hook' || s?.strategy?.kind === 'expression')
    const changed = pvSignals.some(s => beforeSigById.has(s.id) && Number(s.value) !== Number(beforeSigById.get(s.id)))
    if (changed) moved++
    else deadIds.push(id)
  }
  const devices = targets.length
  return { devices, moved, deadIds, pass: devices > 0 && moved === devices }
}
