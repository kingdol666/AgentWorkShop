/**
 * mcp/catalog/legacy-tools.mjs —— 既有 aw 工业 MCP 工具的无损迁移(原名/原参/原返回契约)。
 * 统一以 rt(会话 state 扩展)访问平台,与 stdio 和插件 Streamable HTTP 共用同一实现。
 */
import { randomUUID } from 'node:crypto'
import { queryOf, omit, pick, obj, s, b, n, i, arr, rec, en, ok, fail } from './helpers.mjs'
import { INVOKE_TIMEOUT_MS } from './http.mjs'

/** legacy REST 工具片段(原行为:GET 不带 body;非 GET body 默认透传 args) */
function lr(method, pathOf, opts = {}) {
  const { timeoutMs, auth = true, bodyOf } = opts
  const template = typeof pathOf === 'string' ? pathOf : null
  const routes = template ? [{ method: String(method).toUpperCase(), path: template }] : []
  const run = async (args, rt) => {
    const rawPath = typeof pathOf === 'function' ? pathOf(args) : pathOf
    const body = method === 'GET' ? undefined : (bodyOf ? bodyOf(args) : args)
    let r
    try {
      r = await rt.callPlatform(method, rawPath, body, { timeoutMs, auth })
    }
    catch (err) {
      return fail(err?.message ?? String(err))
    }
    if (!r.ok) return fail(`${method} ${rawPath} → HTTP ${r.status}: ${r.message}`)
    return ok(r.data)
  }
  return { run, ...(routes.length ? { routes } : {}) }
}

// The DAQ REST endpoint accepts epoch milliseconds only. Preserve ISO inputs
// from older clients without silently widening an invalid window to all time.
function sampleTime(value) {
  if (typeof value === 'number') return Number.isSafeInteger(value) ? value : NaN
  if (typeof value !== 'string') return NaN
  const text = value.trim()
  if (/^-?\d+$/.test(text)) return sampleTime(Number(text))
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:\d{2})$/i.test(text)) return NaN
  const day = Date.parse(text.slice(0, 10))
  if (!Number.isFinite(day) || new Date(day).toISOString().slice(0, 10) !== text.slice(0, 10)) return NaN
  return Date.parse(text)
}

// Both transports truncate at 100k characters. A top-level array cannot carry
// truncation metadata, so fit the whole list or explicitly ask for pagination.
function taskListResult(tasks, args) {
  const { limit = 30, offset = 0 } = args
  const paged = args.paged === '1' || args.limit !== undefined || args.offset !== undefined
  const render = (items) => {
    const end = offset + items.length
    return ok(paged ? { items, total: tasks.length, nextOffset: end < tasks.length ? end : null } : items)
  }
  const fits = result => result.content[0].text.length <= 100_000
  let items = paged ? tasks.slice(offset, offset + limit) : tasks
  let result = render(items)
  // Shorten only the tail, computing nextOffset from the actual page length.
  while (paged && !fits(result) && items.length > 1) {
    items = items.slice(0, Math.ceil(items.length / 2))
    result = render(items)
  }
  if (fits(result)) return result
  const summaries = render(items.map(task => ({
    ...pick(task, ['id', 'channelId', 'sessionId', 'parentId', 'assigneeId', 'state', 'progress', 'progressDerived', 'pausedAt', 'createdAt', 'updatedAt']),
    title: task.title?.slice(0, 256),
    _summary: true,
  })))
  if (fits(summaries)) return summaries
  return fail(items.length > 1 ? '任务摘要超出单次返回上限，请传 paged="1" 分页或 taskId 精确查询。' : '单条任务摘要超出单次返回上限。')
}

function buildLegacyTools() {
  const defs = [
    // ── 连接与鉴权 ──
    {
      name: 'aw_status',
      description: '发现并探测本机 AgentWorkShop 实例:返回实际端口/发现来源/健康摘要/鉴权状态。任何流程的第一步。',
      inputSchema: obj(),
      routes: [{ method: 'GET', path: '/api/health' }, { method: 'GET', path: '/api/users/setup-status' }],
      run: async (_args, rt) => {
        const report = await rt.discoverReport()
        if (!report.hit) {
          if (!rt._fixedBase) rt.base = null
          return fail(`未发现运行实例。探测记录:\n${JSON.stringify(report.candidates, null, 2)}`)
        }
        rt.base = report.hit.base
        rt.port = report.hit.base ? Number(new URL(report.hit.base).port) || null : null
        rt.source = report.hit.source
        let setup = null
        try {
          const r = await rt.callPlatform('GET', '/api/users/setup-status', undefined, { auth: false })
          if (r.ok) setup = r.data
        }
        catch { setup = null }
        const authed = Boolean(rt.token && (!rt._tokenBase || rt._tokenBase === report.hit.base))
        return ok({
          base: report.hit.base,
          port: rt.port,
          discoveredVia: report.hit.source,
          health: report.hit.health,
          needsSetup: setup?.needsSetup ?? null,
          authed,
          mcpEnabled: rt.isMcpEnabled(),
          mcpEnableHint: '系统设置 → MCP 集成 → 启动 MCP 集成(或 MCP 适配插件面板开启,或 env AW_MCP_ENABLED=true)',
          user: authed ? rt.user : null,
          candidates: report.candidates,
          ...rt.statusExtra(),
        })
      },
    },
    {
      name: 'aw_login',
      description: '登录平台换取 token(email 或用户名 + 密码;缺省回落 AW_EMAIL/AW_PASSWORD 环境变量)。返回当前用户。',
      inputSchema: obj({
        email: s('邮箱或用户名(缺省用环境变量 AW_EMAIL)'),
        password: s('密码(缺省用环境变量 AW_PASSWORD;不会回显)'),
      }),
      routes: [{ method: 'POST', path: '/api/users/login' }],
      run: async (args, rt) => {
        const r = await rt.login(args?.email, args?.password)
        if (!r.ok) return fail(r.message)
        return ok({ user: r.user, authed: true })
      },
    },

    // ── 产线 / 产品 / 配方(执行侧)──
    {
      name: 'aw_line_list',
      description: '产线列表(含运行状态)。返回 data 为产线数组。',
      inputSchema: obj(),
      ...lr('GET', '/api/workshop/dcw/lines'),
    },
    {
      name: 'aw_line_create',
      description: '新建产线。{ name, color?, description? } → 返回 { line }。',
      inputSchema: obj({ name: s('产线名'), color: s('颜色,如 #35e0a0'), description: s('描述') }, ['name']),
      ...lr('POST', '/api/workshop/dcw/lines'),
    },
    {
      name: 'aw_line_start',
      description: '开批并激活打标采集窗。未配置运行点时按配方下发。已绑定运行点时仅在实读为 1 时接管采集，其余情况拒绝开批。不会自动启机。{ lineId, recipeId }(recipe 须属本产线产品)。',
      inputSchema: obj({ lineId: s('产线 id'), recipeId: s('配方 id') }, ['lineId', 'recipeId']),
      run: async (args, rt) => {
        const r = await rt.callPlatform('POST', `/api/workshop/dcw/lines/${args.lineId}/start`, { recipeId: args.recipeId })
        if (!r.ok) return fail(`开跑失败 → HTTP ${r.status}: ${r.message}`)
        return ok(r.data)
      },
    },
    {
      name: 'aw_line_stop',
      description: '结束批次并停止采集。不会向设备发送停车指令，须独立确认现场状态。{ lineId }。',
      inputSchema: obj({ lineId: s('产线 id') }, ['lineId']),
      run: async (args, rt) => {
        const r = await rt.callPlatform('POST', `/api/workshop/dcw/lines/${args.lineId}/stop`, {})
        if (!r.ok) return fail(`停线失败 → HTTP ${r.status}: ${r.message}`)
        return ok(r.data)
      },
    },
    {
      name: 'aw_product_create',
      description: '创建产品(产线隔离顶层归属)。{ lineId, name, description?, paramLimits? }(paramLimits: 参数 key → {min,max},仅可收窄)。',
      inputSchema: obj({ lineId: s('产线 id'), name: s('产品名'), description: s('描述'), paramLimits: rec('参数限界对象') }, ['lineId', 'name']),
      run: async (args, rt) => {
        const { lineId, ...body } = args
        const r = await rt.callPlatform('POST', '/api/workshop/dcw/products', { ...body, lineId })
        if (!r.ok) return fail(`创建产品失败 → HTTP ${r.status}: ${r.message}`)
        return ok(r.data)
      },
    },
    {
      name: 'aw_recipe_create',
      description: '创建配方(节点级参数绑定)。{ productId?, name, description?, params?: [{nodeId, value, min?, max?, stepLimit?}], daqWindows?: [{nodeId, min?, max?}] }。description 是配方的元字段:用一句话写明目标工况(如「目标:膜厚 50±2μm;线速 99/模口 0.97;探索收敛于 2026-09-27」),便于按目标检索与区分不同目标保存的配方。',
      inputSchema: obj({
        productId: s('产品 id'),
        name: s('配方名'),
        description: s('配方描述(元字段):优化目标/工况要点/来源,建议一句话讲清"这个配方是为了什么"'),
        params: arr('参数绑定数组', rec('配置项')),
        daqWindows: arr('数采监控窗口数组', rec('配置项')),
      }, ['name']),
      ...lr('POST', '/api/workshop/dcw/recipes'),
    },
    {
      name: 'aw_recipe_list',
      description: '配方列表(含 description 元字段/params/版本/lastGoodRunId)+ 批次列表。{ productId?, lineId? } 过滤可选。用于核对"不同目标保存的不同配方"。',
      inputSchema: obj({ productId: s('按产品过滤'), lineId: s('按产线过滤') }),
      run: async (args, rt) => {
        const r = await rt.callPlatform('GET', '/api/workshop/dcw/recipes', undefined)
        if (!r.ok) return fail(`HTTP ${r.status}: ${r.message}`)
        const data = r.data ?? {}
        let recipes = Array.isArray(data) ? data : (data.recipes ?? [])
        if (args.productId) recipes = recipes.filter(x => x.productId === args.productId)
        if (args.lineId) recipes = recipes.filter(x => x.lineId === args.lineId)
        return ok({ recipes: recipes.map(x => ({ id: x.id, name: x.name, description: x.description, productId: x.productId, lineId: x.lineId, params: x.params, version: x.version, lastGoodRunId: x.lastGoodRunId ?? null })), runs: data.runs ?? [] })
      },
    },
    {
      name: 'aw_recipe_update',
      description: '编辑配方(params 变更自动版本化入史;description/name 可直接改)。{ id, name?, description?, params? }。优化收敛后用本工具把最佳参数与目标描述写回配方。',
      inputSchema: obj({
        id: s('配方 id'),
        name: s('新名称'),
        description: s('新描述(元字段)'),
        params: arr('新参数绑定数组(自动版本化)', rec('配置项')),
      }, ['id']),
      run: async (args, rt) => {
        const { id, ...body } = args
        const r = await rt.callPlatform('PATCH', `/api/workshop/dcw/recipes/${id}`, body)
        if (!r.ok) return fail(`更新被拒 → HTTP ${r.status}: ${r.message}`)
        return ok(r.data)
      },
    },
    {
      name: 'aw_recipe_mark_good',
      description: '标记已知良好批次(lastGoodRunId,回退/基准恢复的目标)。{ id, runId }。',
      inputSchema: obj({ id: s('配方 id'), runId: s('批次 id(该配方的已完结批次)') }, ['id', 'runId']),
      run: async (args, rt) => {
        const r = await rt.callPlatform('POST', `/api/workshop/dcw/recipes/${args.id}/mark-good`, { runId: args.runId })
        if (!r.ok) return fail(`标记失败 → HTTP ${r.status}: ${r.message}`)
        return ok(r.data)
      },
    },

    // ── DCW 写控制节点与参数映射 ──
    {
      name: 'aw_dcw_snapshot',
      description: 'DCW 全量快照:controller/nodes/params/templates/drivers/recipes/runs/products/lines。查模板 ref 与现有拓扑的标准入口。',
      inputSchema: obj(),
      ...lr('GET', '/api/workshop/dcw'),
    },
    {
      name: 'aw_dcw_create',
      description: '创建写控制节点(PLC 执行面)。必填 templateRef(模板 ref,如 dcw-temp-sp);driver+driverConfig 必须取自模拟器 export 或真实设备规约,禁止手抄;建议显式传 lineId/unit/min/max/decimals/holdIntervalMs。节点创建即自动生成同名工艺参数映射。',
      inputSchema: obj({
        templateRef: s('模板 ref(dcw-<key>)'),
        name: s('节点名'),
        lineId: s('所属产线 id'),
        driver: s('驱动:modbus-tcp | modbus-rtu | opcua | mqtt | http'),
        driverConfig: rec('驱动配置对象(取自设备 export)'),
        unit: s('工程单位'), min: n('量程下限'), max: n('量程上限'), decimals: n('小数位(量化精度)'),
        holdIntervalMs: n('保持周期 ms'), readIntervalMs: n('回读周期 ms'), writeLockSeconds: n('写锁秒数'), stepLimit: n('单步限幅'),
        semantics: s('工艺语义文案'),
        transform: rec('量程变换 {kind,scale,offset}'),
      }, ['templateRef']),
      ...lr('POST', '/api/workshop/dcw'),
    },
    {
      name: 'aw_dcw_write',
      description: '节点直写(核心写命令,四层限界联锁生效,越界 400 并点名约束层)。{ id, value }。',
      inputSchema: obj({ id: s('节点 id'), value: n('工程量纲目标值') }, ['id', 'value']),
      run: async (args, rt) => {
        const r = await rt.callPlatform('POST', `/api/workshop/dcw/${args.id}/write`, { value: args.value })
        if (!r.ok) return fail(`写入被拒 → HTTP ${r.status}: ${r.message}`)
        return ok(r.data)
      },
    },
    {
      name: 'aw_dcw_read',
      description: '读节点 PLC 实时值(被动观测免审批)。{ id }。',
      inputSchema: obj({ id: s('节点 id') }, ['id']),
      run: async (args, rt) => {
        const r = await rt.callPlatform('POST', `/api/workshop/dcw/${args.id}/read`, {})
        if (!r.ok) return fail(`读失败 → HTTP ${r.status}: ${r.message}`)
        return ok(r.data)
      },
    },
    {
      name: 'aw_param_list',
      description: '工艺参数映射列表(语义面,不透出寄存器细节)。{ lineId?, limits? }(limits=1 附四层写入限界剖面)。',
      inputSchema: obj({ lineId: s('按产线过滤'), limits: s('是否附限界剖面(1/0)') }),
      run: async (args, rt) => {
        const r = await rt.callPlatform('GET', `/api/workshop/dcw/params${queryOf(args)}`, undefined)
        if (!r.ok) return fail(`HTTP ${r.status}: ${r.message}`)
        return ok(r.data)
      },
    },
    {
      name: 'aw_param_write',
      description: '参数映射标准写入口(工程量纲;四层限界联锁:参数基准 ∩ 产品限界 ∩ 配方窗 ∩ 节点量程)。{ id, value }。',
      inputSchema: obj({ id: s('参数映射 id'), value: n('工程量纲目标值') }, ['id', 'value']),
      run: async (args, rt) => {
        const r = await rt.callPlatform('POST', `/api/workshop/dcw/params/${args.id}/write`, { value: args.value })
        if (!r.ok) return fail(`写入被拒 → HTTP ${r.status}: ${r.message}`)
        return ok(r.data)
      },
    },
    {
      name: 'aw_param_read',
      description: '读参数映射当前工程量纲值。{ id }。',
      inputSchema: obj({ id: s('参数映射 id') }, ['id']),
      run: async (args, rt) => {
        const r = await rt.callPlatform('POST', `/api/workshop/dcw/params/${args.id}/read`, {})
        if (!r.ok) return fail(`读失败 → HTTP ${r.status}: ${r.message}`)
        return ok(r.data)
      },
    },

    // ── DAQ 数采 ──
    {
      name: 'aw_daq_create',
      description: '创建数采节点(观测面;不下发)。{ templateRef, name?, lineId?, driver?, driverConfig?, unit?, min?, max?, decimals?, warnLow?, warnHigh?, intervalMs?, semantics? }。',
      inputSchema: obj({
        templateRef: s('数采模板 ref(如 daq-temp-tc)'),
        name: s('节点名'), lineId: s('所属产线 id'),
        driver: s('驱动'), driverConfig: rec('驱动配置对象'),
        unit: s('单位'), min: n('量程下限'), max: n('量程上限'), decimals: n('小数位'),
        normalValues: { type: 'array', items: { type: 'integer' }, minItems: 1, maxItems: 64, uniqueItems: true, description: '离散量正常值列表，例如状态 [3]、跳车码 [0]，不可与预警带并用' },
        warnLow: n('低警线'), warnHigh: n('高警线'), intervalMs: n('采样周期 ms'),
        semantics: s('语义标注(场景编译 target 词表推断依据,建议写明"…质量输出")'),
      }, ['templateRef']),
      ...lr('POST', '/api/workshop/daq'),
    },
    {
      name: 'aw_daq_controller',
      description: '数采采集总控。{ action: start|stop|pause|resume|config, defaultIntervalMs? }。重启实例后必须显式 start;未开产线不采样是设计。',
      inputSchema: obj({ action: s('start | stop | pause | resume | config'), defaultIntervalMs: n('默认采样周期 ms') }, ['action']),
      ...lr('POST', '/api/workshop/daq/controller'),
    },
    {
      name: 'aw_daq_samples',
      description: '数采时序历史(点序旧→新,末元素=最新!)。{ id, bucketMs?, limit?, from?, to? }。窗口截断时保留的是最新 limit 个点,取「最新值」读末元素。',
      inputSchema: obj({ id: s('数采节点 id'), bucketMs: n('桶化毫秒'), limit: n('条数上限'), from: { type: ['string', 'integer'], description: '起始时间，含时区的 ISO 时间或毫秒时间戳' }, to: { type: ['string', 'integer'], description: '结束时间，含时区的 ISO 时间或毫秒时间戳' } }, ['id']),
      run: async (args, rt) => {
        const { id, ...query } = args
        for (const key of ['from', 'to']) {
          if (query[key] === undefined) continue
          query[key] = sampleTime(query[key])
          if (!Number.isFinite(query[key])) return fail(`${key} 必须为带时区的 ISO 时间或毫秒时间戳`)
        }
        if (query.from > query.to) return fail('起始时间不得晚于结束时间')
        const r = await rt.callPlatform('GET', `/api/workshop/daq/${encodeURIComponent(id)}/samples${queryOf(query)}`, undefined)
        if (!r.ok) return fail(`HTTP ${r.status}: ${r.message}`)
        return ok(r.data)
      },
    },

    // ── 场景优化 Channel 与闭环 ──
    {
      name: 'aw_channel_list',
      description: '频道(Agent 团队)列表。',
      inputSchema: obj(),
      ...lr('GET', '/api/workshop/channels'),
    },
    {
      name: 'aw_channel_create',
      description: '直接创建频道。{ name, channelMode?, lineId?, workspaceId?, scenarioPrompt?, workspace? } → { channelId }。要建「优化闭环频道」优先用 aw_channel_template_instantiate。',
      inputSchema: obj({
        name: s('频道名'),
        channelMode: en('频道模式', ['generic', 'production_line_integrated']),
        lineId: s('绑定的产线 id'),
        workspaceId: s('挂载的工作区 id'),
        scenarioPrompt: s('场景纪律 prompt'),
        workspace: s('工作目录'),
      }, ['name']),
      ...lr('POST', '/api/workshop/channels'),
    },
    {
      name: 'aw_channel_template_list',
      description: '频道模板列表(含内置 seed:chtpl-aml-optimization-default 工艺优化通道、chtpl-aml-training-default 训练通道等)。',
      inputSchema: obj(),
      ...lr('GET', '/api/workshop/channel-templates'),
    },
    {
      name: 'aw_channel_template_instantiate',
      description: '从模板实例化优化频道。{ id, name?, toolProfile?(\u0027aml_optimization\u0027等), controlPolicy?(\u0027recommendation_only\u0027|\u0027hitl_governed\u0027|\u0027bounded_auto\u0027), optimizationMode?(\u0027exploration\u0027|\u0027aml\u0027), boundModelId?, objective?, scene?, scenePackId?, providerId? } → { channelId, leadAgentId }。',
      inputSchema: obj({
        id: s('模板 id'),
        name: s('新频道名'),
        toolProfile: s('legacy | hybrid_twin | aml_training | aml_optimization'),
        controlPolicy: s('recommendation_only | hitl_governed | bounded_auto'),
        optimizationMode: s('exploration | aml'),
        boundModelId: s('绑定 AML 模型 id(可选)'),
        objective: rec('优化目标对象'),
        scene: rec('场景对象 {sceneId,sceneVersion,lineId,productId,recipeId}'),
      }, ['id']),
      ...lr('POST', args => `/api/workshop/channel-templates/${args.id}/instantiate`, { bodyOf: args => omit(args, 'id') }),
    },
    {
      name: 'aw_team_provision',
      description: '组装频道剧组(组合工具):建 lead+worker 两个 agent → 建 team → 加成员 → deploy 到频道 → 返回频道内实例 agent 列表(绑定节点工具用实例 id)。',
      inputSchema: obj({
        channelId: s('目标频道 id'),
        lead: rec('lead 定义 {name, harness, config?}'),
        worker: rec('worker 定义 {name, harness, config?}'),
        teamName: s('团队名(缺省自动)'),
      }, ['channelId', 'lead', 'worker']),
      run: async (args, rt) => {
        const mkAgent = async (def, role) => {
          const r = await rt.callPlatform('POST', '/api/workshop/agents', { name: def.name, harness: def.harness ?? 'omp', config: def.config ?? {} })
          if (!r.ok) throw new Error(`创建 ${role} agent 失败: HTTP ${r.status} ${r.message}`)
          return r.data
        }
        try {
          const lead = await mkAgent(args.lead, 'lead')
          const worker = await mkAgent(args.worker, 'worker')
          const teamR = await rt.callPlatform('POST', '/api/workshop/teams', { name: args.teamName ?? `team-${Date.now()}` })
          if (!teamR.ok) throw new Error(`建 team 失败: HTTP ${teamR.status} ${teamR.message}`)
          const teamId = teamR.data?.id ?? teamR.data?.team?.id
          for (const [agentId, role] of [[lead.id, 'lead'], [worker.id, 'worker']]) {
            const m = await rt.callPlatform('POST', `/api/workshop/teams/${teamId}/members`, { agentId, role })
            if (!m.ok) throw new Error(`加成员 ${role} 失败: HTTP ${m.status} ${m.message}`)
          }
          const d = await rt.callPlatform('POST', `/api/workshop/teams/${teamId}/deploy`, { channelId: args.channelId })
          if (!d.ok) throw new Error(`deploy 失败: HTTP ${d.status} ${d.message}`)
          const inst = await rt.callPlatform('GET', `/api/workshop/channels/${args.channelId}/agents`, undefined)
          const instances = inst.data ?? []
          return ok({
            channelId: args.channelId,
            teamId,
            leadInstanceId: instances.find(a => a.role === 'lead')?.id ?? null,
            workerInstanceId: instances.find(a => a.role === 'worker')?.id ?? null,
            instances,
          })
        }
        catch (err) {
          return fail(err.message)
        }
      },
    },
    {
      name: 'aw_agent_tool_bind',
      description: '把节点授权给频道成员实例(Agent 工具鉴权基础)。{ agentId(实例 id,非模板 id), nodeId, kind: dcw|daq, mode: auto|manual }。',
      inputSchema: obj({ agentId: s('频道成员实例 id'), nodeId: s('节点 id'), kind: s('dcw | daq'), mode: s('auto | manual') }, ['agentId', 'nodeId', 'kind']),
      ...lr('POST', '/api/workshop/agent-tools/bindings'),
    },
    {
      name: 'aw_agent_tool_invoke',
      description: '以频道成员实例身份调用宿主工具(optimization_explore / mpc_optimize / twin_* / dcw_control / param_control / daq_query 等,面见 GET /api/workshop/agent-tools/list)。可能阻塞(HITL 审批)。',
      inputSchema: obj({ agentId: s('实例 id'), tool: s('工具名'), args: rec('工具参数对象') }, ['agentId', 'tool']),
      timeoutMs: INVOKE_TIMEOUT_MS,
      run: async (args, rt) => {
        const r = await rt.callPlatform('POST', '/api/workshop/agent-tools/invoke', { agentId: args.agentId, tool: args.tool, args: args.args ?? {} }, { timeoutMs: INVOKE_TIMEOUT_MS })
        if (!r.ok) return fail(`工具调用失败(${args.tool}) → HTTP ${r.status}: ${r.message}`)
        // 宿主工具的业务错误(HTTP 200 但 result.isError)必须透传为 MCP isError
        const result = r.data?.result
        if (result?.isError) return { content: [{ type: 'text', text: String(result.text ?? '') }], isError: true }
        return ok(r.data)
      },
    },
    {
      name: 'aw_twin_profile_get',
      description: '读频道孪生 profile(优化维度):toolProfile/optimizationMode(exploration|aml)/boundModelId/objective/controlPolicy;?agentId 附 promptPreview。',
      inputSchema: obj({ channelId: s('频道 id'), agentId: s('可选:附该成员的 prompt 预览') }, ['channelId']),
      run: async (args, rt) => {
        const { channelId, agentId } = args
        const q = agentId ? `?agentId=${encodeURIComponent(agentId)}` : ''
        const r = await rt.callPlatform('GET', `/api/workshop/channels/${channelId}/twin-profile${q}`, undefined)
        if (!r.ok) return fail(`HTTP ${r.status}: ${r.message}`)
        return ok(r.data)
      },
    },
    {
      name: 'aw_twin_profile_patch',
      description: '切换频道优化模式/绑定模型(闭环开关)。{ channelId, optimizationMode?, controlPolicy?, objective?, boundModelId? }。绑模型即自动 exploration→aml(fail-closed:谱系一致+门禁全过,否则 409);boundModelId=null 解绑自动回落 exploration。',
      inputSchema: obj({
        channelId: s('频道 id'),
        optimizationMode: s('exploration | aml'),
        controlPolicy: s('recommendation_only | hitl_governed | bounded_auto'),
        objective: rec('优化目标对象'),
        boundModelId: { type: ['string', 'null'], description: '绑定模型 id，传 null 解绑并回到 exploration' },
      }, ['channelId']),
      ...lr('PATCH', args => `/api/workshop/channels/${args.channelId}/twin-profile`, { bodyOf: args => omit(args, 'channelId') }),
    },
    {
      name: 'aw_task_create',
      description: '向频道下达任务。传 sessionId 复用本频道已有可写会话，省略则新建会话。goal 模式通过 modeConfig.goalCriteria 指定验收判据。',
      inputSchema: obj({
        channelId: s('频道 id'), title: s('任务标题'),
        clientTaskId: s('任务幂等键。调用方重试同一任务时应复用原键，省略则为本次调用生成新键', { minLength: 1, maxLength: 128, pattern: '\\S' }),
        sessionId: s('可选：本频道已有可写会话 id，可从 aw_sessions_list 获取', { minLength: 1, pattern: '\\S' }),
        parts: arr('任务书分段 [{text}]', rec('任务分段')),
        mode: s('执行模式(如 goal)'),
        modeConfig: rec('模式配置,如 {goalCriteria}'),
      }, ['channelId', 'title', 'parts']),
      run: async (args, rt) => {
        const { channelId, ...body } = args
        if (body.sessionId !== undefined && (typeof body.sessionId !== 'string' || !body.sessionId.trim())) return fail('sessionId 必须为非空字符串')
        if (body.clientTaskId === undefined) body.clientTaskId = randomUUID()
        if (typeof body.clientTaskId !== 'string' || !body.clientTaskId.trim() || body.clientTaskId.length > 128) return fail('clientTaskId 必须为 1–128 字符的非空字符串')
        const uncertain = `任务结果未确认，请先查任务列表，重试须复用 clientTaskId=${body.clientTaskId}`
        let r
        try {
          r = await rt.callPlatform('POST', `/api/workshop/channels/${encodeURIComponent(channelId)}/tasks`, body)
        }
        catch (err) {
          return fail(`${uncertain}：${err?.message ?? String(err)}`)
        }
        if (r.ok ? !r.data?.id : !r.status) return fail(uncertain)
        if (!r.ok) return fail(`下达失败 → HTTP ${r.status}: ${r.message} (clientTaskId=${body.clientTaskId})`)
        return ok(r.data)
      },
    },
    {
      name: 'aw_task_list',
      description: '频道任务列表。默认返回数组，可按 taskId 精确筛选。传 paged="1" 或 limit/offset 返回 {items,total,nextOffset}，按 nextOffset 续查至 null。超限时缩短分页或返回 _summary=true 的任务摘要。',
      inputSchema: obj({
        channelId: s('频道 id'),
        taskId: s('仅返回指定任务，未匹配则为空数组', { minLength: 1, maxLength: 256 }),
        paged: en('传 "1" 启用分页', ['0', '1']),
        limit: i('每页最多条数(默认 30)', { minimum: 1, maximum: 100 }),
        offset: i('起始位置(默认 0)，续查传上一页 nextOffset', { minimum: 0, maximum: Number.MAX_SAFE_INTEGER }),
      }, ['channelId']),
      run: async (args, rt) => {
        const { channelId, taskId, paged, limit, offset } = args
        if (typeof channelId !== 'string' || !channelId.trim() || channelId === '.' || channelId === '..') return fail('无效的 channelId')
        if (taskId !== undefined && (typeof taskId !== 'string' || !taskId.trim() || taskId.length > 256)) return fail('taskId 必须为 1–256 字符的非空字符串')
        if (paged !== undefined && paged !== '0' && paged !== '1') return fail('paged 必须为 "0" 或 "1"')
        if (limit !== undefined && (!Number.isInteger(limit) || limit < 1 || limit > 100)) return fail('limit 必须为 1–100 的整数')
        if (offset !== undefined && (!Number.isSafeInteger(offset) || offset < 0)) return fail('offset 必须为非负安全整数')
        const r = await rt.callPlatform('GET', `/api/workshop/channels/${encodeURIComponent(channelId)}/tasks`, undefined)
        if (!r.ok) return fail(`HTTP ${r.status}: ${r.message}`)
        if (!Array.isArray(r.data)) return fail('频道任务列表响应格式异常')
        return taskListResult(taskId === undefined ? r.data : r.data.filter(task => task.id === taskId), args)
      },
    },
    {
      name: 'aw_model_list',
      description: 'AML 模型列表(含 stage: candidate|shadow|production|retired 与门禁摘要)。{ lineId?, stage? } 等 query 透传。',
      inputSchema: obj({ lineId: s('按产线过滤'), stage: s('按阶段过滤') }),
      run: async (args, rt) => {
        const r = await rt.callPlatform('GET', `/api/workshop/aml/models${queryOf(args)}`, undefined)
        if (!r.ok) return fail(`HTTP ${r.status}: ${r.message}`)
        return ok(r.data)
      },
    },
    {
      name: 'aw_model_promote',
      description: '模型阶段晋升(candidate→shadow→production;production 前做 ONNX 深检)。{ id, toStage }。',
      inputSchema: obj({ id: s('模型 id'), toStage: s('目标阶段 shadow | production') }, ['id', 'toStage']),
      run: async (args, rt) => {
        const r = await rt.callPlatform('POST', `/api/workshop/aml/models/${args.id}/promote`, { toStage: args.toStage })
        if (!r.ok) return fail(`晋升被拒 → HTTP ${r.status}: ${r.message}`)
        return ok(r.data)
      },
    },
    {
      name: 'aw_optimization_judge',
      description: '优化 step 落判定(判定与执行分离)。{ id, verdict: keep|rollback|uncertain, reason }。',
      inputSchema: obj({ id: s('优化记录 id'), verdict: s('keep | rollback | uncertain'), reason: s('判定理由') }, ['id', 'verdict', 'reason']),
      run: async (args, rt) => {
        const { id, ...body } = args
        const r = await rt.callPlatform('POST', `/api/workshop/dcw/optimizations/${id}/judge`, body)
        if (!r.ok) return fail(`判定失败 → HTTP ${r.status}: ${r.message}`)
        return ok(r.data)
      },
    },

    // ── 插件 ──
    {
      name: 'aw_plugin_list',
      description: '插件管理清单(含启停状态/路由/装载失败 failures)。热重载验证入口。',
      inputSchema: obj(),
      ...lr('GET', '/api/workshop/plugins'),
    },
    {
      name: 'aw_plugin_toggle',
      description: '启用/停用插件(写 plugins-state.json,宿主 ~1s 热重载,无需重启)。{ name, enabled }。',
      inputSchema: obj({ name: s('插件名'), enabled: b('true=启用 false=停用') }, ['name', 'enabled']),
      run: async (args, rt) => {
        if (typeof args.enabled !== 'boolean') return fail('enabled 必须为布尔值')
        const action = args.enabled ? 'enable' : 'disable'
        const r = await rt.callPlatform('POST', `/api/workshop/plugins/${encodeURIComponent(args.name)}/${action}`, {})
        if (!r.ok) return fail(`${action} 失败 → HTTP ${r.status}: ${r.message}`)
        return ok(r.data)
      },
    },

    // ── 工业本体(ONT;只读四件)──
    // 写面(起草/编译预览/发布提议)刻意不暴露在本面:本面是用户身份的 REST 投影,
    // 没有 channel 上下文,治理(引用面/收权即失活/HITL)不生效。写路径请用频道 Agent
    // 工具桥(host 面 10 工具)或 aw_agent_tool_invoke。
    {
      name: 'ontology_scene_inspect',
      description: '只读查询某产线的已发布工业本体:实体/语义绑定/已验证影响关系/约束规则编译决策/运行时守卫。用于确认变量语义、单位、受哪条规则限制及其来源版本。',
      inputSchema: obj({
        lineId: s('产线 id(必填)'),
        limit: n('每页实体数(1-200,缺省 50)'),
      }, ['lineId']),
      ...lr('GET', args => `/api/workshop/ontology/scene${queryOf({ lineId: args.lineId, limit: args.limit })}`),
    },
    {
      name: 'ontology_node_neighbors',
      description: '只读查询某产线已发布本体中以实体为中心的邻接/多跳子图:中心实体与平台绑定、各跳邻居(key/hop/类型/角色)、关联边(类型/方向/证据档/hop)与截断标记。用于回答「这个变量直接/间接关联什么」。',
      inputSchema: obj({
        lineId: s('产线 id(必填)'),
        entityKey: s('中心实体 key(必填,可先用 ontology_scene_inspect 查)'),
        hops: n('跳数 1-3(缺省 1)'),
        direction: s('both | out | in(缺省 both)'),
        kinds: s('关系类型过滤,逗号分隔(缺省=全部)'),
      }, ['lineId', 'entityKey']),
      ...lr('GET', args => `/api/workshop/ontology/scene${queryOf({
        lineId: args.lineId,
        entity: args.entityKey,
        hops: args.hops,
        direction: args.direction,
        kinds: args.kinds,
      })}`),
    },
    {
      name: 'ontology_rule_explain',
      description: '只读解释一条本体规则的来源与编译决策(DSL/证据级别/生命周期/decision 与 decisionCode/落到哪类产物/适用配方与工况)。用于回答「为什么这条建议受限制」。',
      inputSchema: obj({
        ontologyId: s('本体 id(必填)'),
        ruleId: s('规则 id 或 key(必填)'),
        version: n('本体版本号(缺省=最近版本)'),
      }, ['ontologyId', 'ruleId']),
      ...lr('GET', args => `/api/workshop/ontology/traces/${encodeURIComponent(args.ontologyId)}${queryOf({ ruleId: args.ruleId, version: args.version })}`),
    },
    {
      name: 'ontology_version_compare',
      description: '只读比较本体两个已发布版本的差异(实体/关系/规则/绑定四段:新增/删除/变更)。用于回答「这份本体改了什么、为什么控制行为变了」。',
      inputSchema: obj({
        ontologyId: s('本体 id(必填)'),
        from: n('起始版本号'),
        to: n('目标版本号'),
      }, ['ontologyId', 'from', 'to']),
      ...lr('GET', args => `/api/workshop/ontology/versions/${encodeURIComponent(args.ontologyId)}/compare${queryOf({ from: args.from, to: args.to })}`),
    },

    // ── 逃生舱 ──
    {
      name: 'aw_request',
      description: '通用平台 REST 调用(逃生舱:覆盖工具面未覆盖的端点,如 aml/datasets、aml/jobs、optimizations 查询)。path 必须以 /api/ 开头。',
      inputSchema: obj({
        method: s('GET | POST | PATCH | PUT | DELETE'),
        path: s('路径,必须 /api/ 开头,可含 query'),
        body: rec('请求体对象'),
        auth: b('是否携带鉴权(缺省 true)'),
      }, ['method', 'path']),
      run: async (args, rt) => {
        if (args.auth !== undefined && typeof args.auth !== 'boolean') return fail('auth 必须为布尔值')
        const path = String(args.path ?? '')
        if (!path.startsWith('/api/')) return fail('path 必须以 /api/ 开头(本工具只访问平台 API,不代理任意外网)。')
        if (path.split('?')[0] === '/api/system/shutdown') return fail('出于安全考虑,MCP 不开放远程关闭宿主进程的端点(/api/system/shutdown)。')
        if (!['GET', 'POST', 'PATCH', 'PUT', 'DELETE'].includes(String(args.method).toUpperCase())) return fail(`不支持的 method: ${args.method}`)
        const r = await rt.callPlatform(String(args.method).toUpperCase(), path, args.body, { auth: args.auth !== false })
        if (!r.ok) return fail(`${args.method} ${path} → HTTP ${r.status}: ${r.message}`)
        return ok(r.data)
      },
    },
  ]
  return defs
}
const EXTRA_ROUTES = {
  aw_line_start: [{ method: 'POST', path: '/api/workshop/dcw/lines/:lineId/start' }],
  aw_line_stop: [{ method: 'POST', path: '/api/workshop/dcw/lines/:lineId/stop' }],
  aw_recipe_update: [{ method: 'PATCH', path: '/api/workshop/dcw/recipes/:id' }],
  aw_recipe_mark_good: [{ method: 'POST', path: '/api/workshop/dcw/recipes/:id/mark-good' }],
  aw_dcw_write: [{ method: 'POST', path: '/api/workshop/dcw/:id/write' }],
  aw_dcw_read: [{ method: 'POST', path: '/api/workshop/dcw/:id/read' }],
  aw_param_write: [{ method: 'POST', path: '/api/workshop/dcw/params/:id/write' }],
  aw_param_read: [{ method: 'POST', path: '/api/workshop/dcw/params/:id/read' }],
  aw_daq_samples: [{ method: 'GET', path: '/api/workshop/daq/:id/samples' }],
  aw_channel_template_instantiate: [{ method: 'POST', path: '/api/workshop/channel-templates/:id/instantiate' }],
  aw_twin_profile_get: [{ method: 'GET', path: '/api/workshop/channels/:id/twin-profile' }],
  aw_twin_profile_patch: [{ method: 'PATCH', path: '/api/workshop/channels/:id/twin-profile' }],
  aw_task_create: [{ method: 'POST', path: '/api/workshop/channels/:id/tasks' }],
  aw_task_list: [{ method: 'GET', path: '/api/workshop/channels/:id/tasks' }],
  aw_model_promote: [{ method: 'POST', path: '/api/workshop/aml/models/:id/promote' }],
  aw_optimization_judge: [{ method: 'POST', path: '/api/workshop/dcw/optimizations/:id/judge' }],
  aw_plugin_toggle: [{ method: 'POST', path: '/api/workshop/plugins/:name/enable' }, { method: 'POST', path: '/api/workshop/plugins/:name/disable' }],
  ontology_scene_inspect: [{ method: 'GET', path: '/api/workshop/ontology/scene' }],
  ontology_node_neighbors: [{ method: 'GET', path: '/api/workshop/ontology/scene' }],
  ontology_rule_explain: [{ method: 'GET', path: '/api/workshop/ontology/traces/:ontologyId' }],
  ontology_version_compare: [{ method: 'GET', path: '/api/workshop/ontology/versions/:ontologyId/compare' }],
  aw_product_create: [{ method: 'POST', path: '/api/workshop/dcw/products' }],
  aw_recipe_list: [{ method: 'GET', path: '/api/workshop/dcw/recipes' }],
  aw_param_list: [{ method: 'GET', path: '/api/workshop/dcw/params' }],
  aw_team_provision: [
    { method: 'POST', path: '/api/workshop/agents' },
    { method: 'POST', path: '/api/workshop/teams' },
    { method: 'POST', path: '/api/workshop/teams/:teamId/members' },
    { method: 'POST', path: '/api/workshop/teams/:teamId/deploy' },
    { method: 'GET', path: '/api/workshop/channels/:channelId/agents' },
  ],
  aw_agent_tool_invoke: [{ method: 'POST', path: '/api/workshop/agent-tools/invoke' }],
  aw_model_list: [{ method: 'GET', path: '/api/workshop/aml/models' }],
}

export function buildLegacyToolDefs() {
  return buildLegacyTools().map((def) => {
    const routes = EXTRA_ROUTES[def.name] ?? def.routes ?? []
    if (def.name === 'aw_request') return { group: 'core', risk: 'write', ...def, genericEscapeHatch: true, routes: [] }
    const group = def.name.startsWith('ontology_')
      ? 'ontology'
      : /aw_(line|product|recipe)/.test(def.name)
        ? 'lines'
        : /aw_(dcw|param|daq)/.test(def.name)
          ? 'nodes'
          : /aw_(channel|twin_profile)/.test(def.name)
            ? 'channels'
            : /aw_(team|agent_tool)/.test(def.name)
              ? 'teams'
              : /aw_(task|model|optimization)/.test(def.name) ? 'aml' : 'core'
    const risk = ['aw_status', 'aw_line_list', 'aw_dcw_snapshot', 'aw_dcw_read', 'aw_param_list', 'aw_param_read', 'aw_recipe_list', 'aw_channel_list', 'aw_channel_template_list', 'aw_task_list', 'aw_model_list', 'aw_twin_profile_get', 'aw_plugin_list', 'ontology_scene_inspect', 'ontology_node_neighbors', 'ontology_rule_explain', 'ontology_version_compare'].includes(def.name) ? 'read' : 'write'
    return { group, risk, ...def, routes }
  })
}
