/**
 * mcp/catalog/channel-config.mjs —— 频道配置、产线/产品/插件/工具策略、成员实例与个性化/Harness Profile 工具域(Job A)。
 * 纯 Node ESM，零别名依赖；所有平台调用经 rt.request。
 */
import { obj, sub, s, n, i, b, arr, en, rec, enc, ok, fail, needConfirm, rest } from './helpers.mjs'

/** 删除/确认闸工具包装：补 confirm 必填并在 run 开头执行 needConfirm */
function withConfirm(tool, label, risk = 'destructive') {
  return {
    ...tool,
    risk,
    inputSchema: {
      ...tool.inputSchema,
      properties: {
        ...tool.inputSchema.properties,
        confirm: b('确认执行该高危或不可逆操作，必须显式传 true'),
      },
      required: [...new Set([...(tool.inputSchema.required ?? []), 'confirm'])],
    },
    run: async (args, rt) => {
      const c = needConfirm(args, label)
      if (c) return c
      return tool.run(args, rt)
    },
  }
}

const DEFAULT_PERSONALIZATION = {
  customInstructions: { enabled: false, text: '' },
  memory: true,
  knowledge: true,
  disabledTools: [],
}

export function buildChannelConfigTools() {
  return [
    rest('GET', '/api/workshop/channels/:id', {
      name: 'aw_channel_get',
      group: 'channels',
      risk: 'read',
      description: '获取频道详情（含 workspace、lineId、version 与成员摘要 agents；config 仅属主/admin 可见且剔除启动敏感键，永不回显 token）。',
      inputSchema: obj({ id: s('频道 id') }, ['id']),
    }),
    rest('PATCH', '/api/workshop/channels/:id', {
      name: 'aw_channel_update',
      group: 'channels',
      risk: 'write',
      description: '更新频道设置（仅 owner/admin）：name/channelMode/description/scenarioPrompt/workspace/enabled/llm(null 清除)/群聊策略/version 乐观锁。lineId 不在此接口，绑线用 aw_channel_line_bind。',
      inputSchema: obj({
        id: s('频道 id'),
        name: s('频道名称'),
        channelMode: en('频道模式', ['generic', 'production_line_integrated']),
        description: s('频道描述'),
        scenarioPrompt: s('场景纪律 prompt'),
        workspace: s('工作目录路径'),
        enabled: i('启用状态：1 启用，0 停用', { minimum: 0, maximum: 1 }),
        llm: {
          type: ['object', 'null'],
          description: '频道默认 LLM（null=清除回引擎默认；不传=不变）',
          additionalProperties: false,
          properties: {
            provider: s('provider id'),
            model: s('model id'),
            effort: s('推理强度'),
          },
        },
        visibility: en('可见性', ['private', 'public']),
        joinPolicy: en('加入策略', ['open', 'owner_approve']),
        approvalPolicy: en('HITL 审批策略', ['owner_only', 'any_member']),
        chatEnabled: i('群聊开关：1 开启，0 关闭', { minimum: 0, maximum: 1 }),
        version: i('乐观锁版本号（与当前不一致返回 409 VERSION_CONFLICT）', { minimum: 0 }),
      }, ['id']),
      body: ['name', 'channelMode', 'description', 'scenarioPrompt', 'workspace', 'enabled', 'llm', 'visibility', 'joinPolicy', 'approvalPolicy', 'chatEnabled', 'version'],
    }),
    withConfirm(rest('DELETE', '/api/workshop/channels/:id', {
      name: 'aw_channel_delete',
      group: 'channels',
      risk: 'destructive',
      description: '删除频道并级联删除其成员关系、消息与任务（仅 owner/admin；active 项目的办公室频道不可删需先暂停/归档项目，不可逆）。必填 id 与 confirm:true。',
      inputSchema: obj({ id: s('频道 id') }, ['id']),
    }), '删除频道'),
    rest('PATCH', '/api/workshop/channels/:id/execution-mode', {
      name: 'aw_channel_execution_mode',
      group: 'channels',
      risk: 'write',
      description: '切换频道执行模式 mode（仅 owner/admin）：observe(只观察)/manual(人工审批)/auto(自动下发)。升档（observe→manual/auto、manual→auto）平台强制要求 body confirm:true 否则 400 MODE_CONFIRM_REQUIRED；降档与同名免 confirm。',
      inputSchema: obj({
        id: s('频道 id'),
        mode: en('目标执行模式', ['observe', 'manual', 'auto']),
        confirm: b('风险确认：升档（如切到 manual/auto 放开写面）时必须传 true'),
      }, ['id', 'mode']),
      keepConfirm: true,
      body: ['mode', 'confirm'],
    }),
    rest('PUT', '/api/workshop/channels/:id/line', {
      name: 'aw_channel_line_bind',
      group: 'channels',
      risk: 'write',
      description: '绑定或解绑频道产线（仅 owner/admin；绑线者需对该产线至少 readonly 权限）。lineId 传产线 id 绑定、传 null 或省略解绑。绑线只扩只读上下文，参数下发写仍需节点绑定授权。',
      inputSchema: obj({
        id: s('频道 id'),
        lineId: { type: ['string', 'null'], description: '产线 id；null 或省略表示解绑' },
      }, ['id']),
      body: ['lineId'],
    }),
    rest('GET', '/api/workshop/channels/:id/products', {
      name: 'aw_channel_products_get',
      group: 'channels',
      risk: 'read',
      description: '读取频道当前绑定的产品 id 列表与乐观锁版本号，返回 { channelId, productIds, revision }。',
      inputSchema: obj({ id: s('频道 id') }, ['id']),
    }),
    {
      name: 'aw_channel_products_put',
      group: 'channels',
      risk: 'write',
      description: '全量替换频道绑定的产品集（仅 owner/admin）。productIds 必填数组（≤100 个，须全部属于同一产线且与频道已绑产线一致）；expectedRevision 省略时自动先 GET 当前 revision 再 PUT。',
      inputSchema: obj({
        id: s('频道 id'),
        productIds: arr('产品 id 列表（全量替换；须同一产线）', s('产品 id'), { maxItems: 100 }),
        expectedRevision: i('乐观锁期望版本（≥0 整数；省略自动读取当前 revision）', { minimum: 0 }),
      }, ['id', 'productIds']),
      routes: [
        { method: 'GET', path: '/api/workshop/channels/:id/products' },
        { method: 'PUT', path: '/api/workshop/channels/:id/products' },
      ],
      run: async (args, rt) => {
        const path = `/api/workshop/channels/${enc(args.id)}/products`
        let expectedRevision = args.expectedRevision
        if (!Number.isInteger(expectedRevision) || expectedRevision < 0) {
          const g = await rt.request('GET', path)
          if (!g.ok) return fail(`GET ${path} → HTTP ${g.status}: ${g.message}`)
          expectedRevision = Number.isInteger(g.data?.revision) ? g.data.revision : 0
        }
        const r = await rt.request('PUT', path, { body: { expectedRevision, productIds: args.productIds } })
        if (!r.ok) return fail(`PUT ${path} → HTTP ${r.status}: ${r.message}`)
        return ok(r.data)
      },
    },
    rest('GET', '/api/workshop/channels/:id/plugins', {
      name: 'aw_channel_plugins_get',
      group: 'channels',
      risk: 'read',
      description: '读取频道插件开关视图（owner/admin；遗留公共频道需 admin），返回 { plugins: [{name,description,builtin,enabled}], source, isAdmin }。',
      inputSchema: obj({ id: s('频道 id') }, ['id']),
    }),
    rest('PUT', '/api/workshop/channels/:id/plugins', {
      name: 'aw_channel_plugins_put',
      group: 'channels',
      risk: 'write',
      description: '全量替换频道插件开关 { plugins: [{ name, enabled }] }（owner/admin；未知或未启用插件名忽略）。立即热刷新在跑成员工具清单，被关插件工具即刻不可调用。',
      inputSchema: obj({
        id: s('频道 id'),
        plugins: arr('插件开关全量列表 [{name,enabled}]', sub('插件开关项', {
          name: s('插件名'),
          enabled: b('是否启用'),
        }, ['name', 'enabled'])),
      }, ['id', 'plugins']),
      body: ['plugins'],
    }),
    rest('GET', '/api/workshop/channels/:id/tools', {
      name: 'aw_channel_tools_get',
      group: 'channels',
      risk: 'read',
      description: '读取频道工具透明化视图（全部注册工具、lead/worker 硬规则资格、当前策略选择与统计；需属主或 admin）。配置前先用本接口确认工具名与 eligibility。',
      inputSchema: obj({ id: s('频道 id') }, ['id']),
    }),
    rest('PUT', '/api/workshop/channels/:id/tools', {
      name: 'aw_channel_tools_put',
      group: 'channels',
      risk: 'write',
      description: '全量保存频道工具策略（属主/admin）。tools 必填数组 [{name,enabled}]（≤500 条且不重复）；mode=all 默认全启用(记黑名单)，selected 仅启用勾选工具（启用不可用/硬规则排除工具会 409）。',
      inputSchema: obj({
        id: s('频道 id'),
        mode: en('工具策略模式（缺省 all）', ['all', 'selected']),
        tools: arr('工具选择列表（全量提交，name 不可重复，≤500 条）', sub('工具开关项', {
          name: s('工具名（如 daq_query，^[a-z][a-z0-9_]{1,63}$）'),
          enabled: b('是否启用（缺省按 false 处理，建议显式传）'),
        }, ['name', 'enabled']), { maxItems: 500 }),
      }, ['id', 'tools']),
      body: ['mode', 'tools'],
    }),
    rest('POST', '/api/workshop/channels/:id/tools/reset', {
      name: 'aw_channel_tools_reset',
      group: 'channels',
      risk: 'write',
      description: '清除频道自定义工具策略，恢复平台默认（全部合格工具启用）；需频道属主或 admin。返回重置后的工具视图。',
      inputSchema: obj({ id: s('频道 id') }, ['id']),
      body: [],
    }),
    rest('GET', '/api/workshop/channels/:id/agents', {
      name: 'aw_channel_agents',
      group: 'channels',
      risk: 'read',
      description: '列出频道成员实例（每项 id 为成员实例 id、templateId 为全局模板 id、含 role/harness/prefabBinding 等；config 与个性化文本仅属主/admin 可见，不含 token）。返回数组。',
      inputSchema: obj({ id: s('频道 id') }, ['id']),
    }),
    rest('POST', '/api/workshop/channels/:id/agents', {
      name: 'aw_channel_agent_add',
      group: 'channels',
      risk: 'write',
      description: '在频道内放置成员实例（仅 owner/admin）：传 agentId（全局模板 id）克隆已有模板，或传 name+harness 新建模板并放入。role 默认 worker，已有 lead 再加 lead 报 409；config 非 admin 禁 command/args/cwd/env。',
      inputSchema: obj({
        id: s('频道 id'),
        agentId: s('可选：全局 Agent 模板 id（传入则克隆该模板）'),
        name: s('可选：新成员名称（未传 agentId 时与 harness 一起必填）'),
        harness: s('可选：引擎 id（未传 agentId 时与 name 一起必填）'),
        role: en('成员角色（默认 worker）', ['lead', 'worker']),
        config: rec('可选：成员 config（克隆时作为覆盖项；LLM 用 provider/model）'),
      }, ['id']),
      body: ['agentId', 'name', 'harness', 'role', 'config'],
    }),
    rest('PATCH', '/api/workshop/channels/:id/agents/:agentId', {
      name: 'aw_channel_agent_update',
      group: 'channels',
      risk: 'write',
      description: '更新频道成员实例（仅 owner/admin）：支持 name/harness/config/enabled(0|1)/reason。注意 config 为整体替换而非深合并（改 LLM 推荐 aw_member_llm_bind 防丢 modelRef 等键）；活动会话成员不可在此改（409）。',
      inputSchema: obj({
        id: s('频道 id'),
        agentId: s('成员实例 id（非模板 id）'),
        name: s('新显示名'),
        harness: s('新引擎 id（变更会触发结构与 Prefab dry-run）'),
        config: rec('完整 config 对象（整体替换现有 config）'),
        enabled: i('启用状态：1 启用，0 停用', { minimum: 0, maximum: 1 }),
        reason: s('变更原因（审计用）'),
      }, ['id', 'agentId']),
      body: ['name', 'harness', 'config', 'enabled', 'reason'],
    }),
    withConfirm(rest('DELETE', '/api/workshop/channels/:id/agents/:agentId', {
      name: 'aw_channel_agent_remove',
      group: 'channels',
      risk: 'destructive',
      description: '从频道移除指定成员实例（仅 owner/admin）；只删除频道成员关系，不删除全局 Agent 模板定义。必填 id、agentId(成员实例 id) 与 confirm:true。',
      inputSchema: obj({
        id: s('频道 id'),
        agentId: s('成员实例 id'),
      }, ['id', 'agentId']),
    }), '从频道移除成员实例'),
    rest('POST', '/api/workshop/channels/:id/agents/:agentId/stop', {
      name: 'aw_channel_agent_stop',
      group: 'channels',
      risk: 'write',
      description: '独立中断指定成员运行时（HITL 急停，仅 owner/admin）：保留成员记录，强制 stop+detach 运行时；停止 lead 同时停调度循环，下次任务提交会自动重激活。',
      inputSchema: obj({
        id: s('频道 id'),
        agentId: s('成员实例 id'),
      }, ['id', 'agentId']),
    }),
    {
      name: 'aw_member_llm_bind',
      group: 'channels',
      risk: 'write',
      description: '给频道成员绑定 LLM（读-合并-写）：先读成员现有 config，合并 provider/model 后 PATCH，完整保留 modelRef(外观模型)/homeX 等其他键；model 传空字符串清除已设 model。成员 LLM 走 config.provider/config.model。',
      inputSchema: obj({
        id: s('频道 id'),
        agentId: s('成员实例 id（非模板 id）'),
        provider: s('LLM provider id'),
        model: s('LLM model id（可选；传空字符串清除当前 model 键）'),
      }, ['id', 'agentId', 'provider']),
      routes: [
        { method: 'GET', path: '/api/workshop/channels/:id/agents' },
        { method: 'PATCH', path: '/api/workshop/channels/:id/agents/:agentId' },
      ],
      run: async (args, rt) => {
        const listPath = `/api/workshop/channels/${enc(args.id)}/agents`
        const g = await rt.request('GET', listPath)
        if (!g.ok) return fail(`GET ${listPath} → HTTP ${g.status}: ${g.message}`)
        const list = Array.isArray(g.data) ? g.data : (Array.isArray(g.data?.agents) ? g.data.agents : [])
        const member = list.find(m => m && m.id === args.agentId)
        if (!member) {
          return fail(`频道 ${args.id} 中未找到成员实例 ${args.agentId}（请确认传的是成员实例 id 而非模板 id，可先调 aw_channel_agents）`)
        }
        const baseConfig = member.config && typeof member.config === 'object' ? member.config : {}
        const merged = { ...baseConfig, provider: args.provider }
        if (args.model !== undefined) {
          const modelText = String(args.model).trim()
          if (modelText) merged.model = modelText
          else delete merged.model
        }
        const patchPath = `/api/workshop/channels/${enc(args.id)}/agents/${enc(args.agentId)}`
        const r = await rt.request('PATCH', patchPath, { body: { config: merged } })
        if (!r.ok) return fail(`PATCH ${patchPath} → HTTP ${r.status}: ${r.message}`)
        return ok(r.data)
      },
    },
    rest('GET', '/api/workshop/channels/:id/agents/:agentId/personalization', {
      name: 'aw_member_personalization_get',
      group: 'channels',
      risk: 'read',
      description: '读取成员个性化设置（需频道 owner/admin），返回 { agentId, personalization: {customInstructions,memory,knowledge,disabledTools}, availableTools }。会话 clone 返回基础成员生效设置。',
      inputSchema: obj({
        id: s('频道 id'),
        agentId: s('成员实例 id'),
      }, ['id', 'agentId']),
    }),
    {
      name: 'aw_member_personalization_patch',
      group: 'channels',
      risk: 'write',
      description: '部分更新成员个性化（内部读-合并-写完整四字段，避免 strict zod 400；需 owner/admin）。可单传 customInstructions(子字段可只传一个)/memory/knowledge/disabledTools；disabledTools 为整表替换，不可含受保护工具；会话 clone 不可直接改。',
      inputSchema: obj({
        id: s('频道 id'),
        agentId: s('基础成员实例 id（会话 clone 不支持直接改，报 400）'),
        customInstructions: sub('自定义指令（可只传部分子字段，其余沿用当前值）', {
          enabled: b('是否启用（启用时 text 不能为空）'),
          text: s('指令文本（≤4000 字符）'),
        }),
        memory: b('是否启用记忆读写'),
        knowledge: b('是否启用知识库工具'),
        disabledTools: arr('要停用的工具名列表（整体替换原列表，≤64 项）', s('工具名（^[a-z0-9_]{1,64}$）'), { maxItems: 64 }),
      }, ['id', 'agentId']),
      routes: [
        { method: 'GET', path: '/api/workshop/channels/:id/agents/:agentId/personalization' },
        { method: 'PATCH', path: '/api/workshop/channels/:id/agents/:agentId/personalization' },
      ],
      run: async (args, rt) => {
        const path = `/api/workshop/channels/${enc(args.id)}/agents/${enc(args.agentId)}/personalization`
        const g = await rt.request('GET', path)
        if (!g.ok) return fail(`GET ${path} → HTTP ${g.status}: ${g.message}`)
        const raw = g.data?.personalization && typeof g.data.personalization === 'object'
          ? g.data.personalization
          : (g.data && typeof g.data === 'object' ? g.data : {})
        const curCI = raw.customInstructions && typeof raw.customInstructions === 'object'
          ? raw.customInstructions
          : DEFAULT_PERSONALIZATION.customInstructions
        const nextCI = args.customInstructions !== undefined
          ? {
              enabled: args.customInstructions.enabled ?? curCI.enabled ?? false,
              text: args.customInstructions.text ?? curCI.text ?? '',
            }
          : { enabled: curCI.enabled ?? false, text: curCI.text ?? '' }
        const body = {
          customInstructions: nextCI,
          memory: args.memory ?? raw.memory ?? DEFAULT_PERSONALIZATION.memory,
          knowledge: args.knowledge ?? raw.knowledge ?? DEFAULT_PERSONALIZATION.knowledge,
          disabledTools: args.disabledTools ?? raw.disabledTools ?? DEFAULT_PERSONALIZATION.disabledTools,
        }
        const r = await rt.request('PATCH', path, { body })
        if (!r.ok) return fail(`PATCH ${path} → HTTP ${r.status}: ${r.message}`)
        return ok(r.data)
      },
    },
    rest('PATCH', '/api/workshop/channels/:id/agents/:agentId/range', {
      name: 'aw_member_range_patch',
      group: 'channels',
      risk: 'write',
      description: '保存成员 3D 活动范围（需 owner/admin），写入 config.range 并保留其他 config 键。range 必填 x/z/radiusX/radiusZ（半径最小 30，shape 默认 ellipse）；range 传 null 或省略则清除范围回退频道边界。',
      inputSchema: obj({
        id: s('频道 id'),
        agentId: s('成员实例 id'),
        range: {
          type: ['object', 'null'],
          description: '活动范围 {x,z,radiusX,radiusZ,shape?,rotationY?}；null 或省略清除',
          additionalProperties: false,
          properties: {
            x: n('中心点 x 坐标'),
            z: n('中心点 z 坐标'),
            radiusX: n('X 方向半径（服务端钳制 ≥30）'),
            radiusZ: n('Z 方向半径（服务端钳制 ≥30）'),
            shape: en('范围形状（默认 ellipse）', ['ellipse', 'rect']),
            rotationY: n('旋转角度'),
          },
        },
      }, ['id', 'agentId']),
      body: ['range'],
    }),
    rest('PATCH', '/api/workshop/channels/:id/agents/:agentId/position', {
      name: 'aw_member_position_patch',
      group: 'channels',
      risk: 'write',
      description: '保存成员 3D 小镇落点（需 owner/admin），合并写入 config.homeX/homeZ 并保留 modelRef 等其他 config 键；x 或 z 缺省时清除对应 home 坐标。',
      inputSchema: obj({
        id: s('频道 id'),
        agentId: s('成员实例 id'),
        x: n('3D 小镇世界 X 坐标'),
        z: n('3D 小镇世界 Z 坐标'),
      }, ['id', 'agentId']),
      body: ['x', 'z'],
    }),
    rest('PATCH', '/api/workshop/channels/:id/agents/:agentId/prefab', {
      name: 'aw_member_prefab_patch',
      group: 'channels',
      risk: 'write',
      description: '绑定或解绑成员 AgentPrefab（需 owner/admin）；给成员分配 skill/工具/插件能力应在 Prefab capabilities 声明后绑定到成员。绑定需 prefabId+已发布 revision；clear:true 解绑；已绑定时不能直接替换（409），须先 clear 解绑。',
      inputSchema: obj({
        id: s('频道 id'),
        agentId: s('成员实例 id'),
        prefabId: s('Prefab id（非 clear 解绑时必填）'),
        revision: i('已发布版本号（非 clear 解绑时必填，≥1 整数）', { minimum: 1 }),
        slotValues: rec('提示词插槽取值映射 { slotKey: string }（仅限 Prefab 声明的 key）'),
        expectedBindingVersion: s('可选：并发保护，期望的当前 prefabBindingVersion'),
        clear: b('传 true 显式解绑当前 Prefab（无需 prefabId/revision）'),
      }, ['id', 'agentId']),
      body: ['prefabId', 'revision', 'slotValues', 'expectedBindingVersion', 'clear'],
    }),
    withConfirm(rest('POST', '/api/workshop/channels/:id/agents/:agentId/rotate-token', {
      name: 'aw_member_rotate_token',
      group: 'channels',
      risk: 'write',
      description: '轮换成员 Agent token（需 owner/admin，须 confirm:true）。新 token 立即生效，旧 token 有约 60s 宽限窗（prevTokenUntil）后彻底失效；全量新 token 仅此一次在 token 字段返回，请妥善保存。',
      inputSchema: obj({
        id: s('频道 id'),
        agentId: s('成员实例 id'),
      }, ['id', 'agentId']),
    }), '轮换成员 Agent token（旧 token 将在宽限期后失效）', 'write'),
    rest('PATCH', '/api/workshop/channels/:id/agents/:agentId/model', {
      name: 'aw_member_appearance_bind',
      group: 'channels',
      risk: 'write',
      description: '绑定成员角色外观模型（3D 小镇精灵皮肤，非 LLM；需 owner/admin）。modelRef 为角色资产 assetId（传空字符串清除外观绑定）；服务端自动合并 config 保留其他键。',
      inputSchema: obj({
        id: s('频道 id'),
        agentId: s('成员实例 id'),
        modelRef: s('角色外观 3D 资产 id（assetId）；空字符串表示清除'),
      }, ['id', 'agentId', 'modelRef']),
      body: ['modelRef'],
    }),
    rest('GET', '/api/workshop/channels/:id/harness-profiles', {
      name: 'aw_harness_profiles_get',
      group: 'channels',
      risk: 'read',
      description: '读取频道 Harness Profile 版本列表、当前 active 版本与实际注入 prompt 预览 preview（需 owner/admin），返回 { active, versions, preview }。',
      inputSchema: obj({ id: s('频道 id') }, ['id']),
    }),
    rest('POST', '/api/workshop/channels/:id/harness-profiles', {
      name: 'aw_harness_profile_create',
      group: 'channels',
      risk: 'write',
      description: '新建频道 Harness Profile 版本（owner/admin），一律落为 candidate 不直接生效，需经 aw_harness_profile_promote 晋升。overlay ≤800 字符、pins ≤5 条（超限 400 拒绝不截断）。',
      inputSchema: obj({
        id: s('频道 id'),
        overlay: s('经验覆盖提示文本（≤800 字符）'),
        pins: arr('固定提示条目列表（≤5 条，每条非空）', s('非空提示条目'), { maxItems: 5 }),
        origin: rec('可选：来源元数据对象'),
      }, ['id']),
      body: ['overlay', 'pins', 'origin'],
    }),
    rest('POST', '/api/workshop/channels/:id/harness-profiles/promote', {
      name: 'aw_harness_profile_promote',
      group: 'channels',
      risk: 'write',
      description: '晋升或回滚频道 Harness Profile（owner/admin）：{profileId,to:"shadow"} 或 {profileId,to:"active",benchRunId}（晋升 active 必须引用已落库配对评测 benchRunId）或 {rollback:true} 回滚。',
      inputSchema: obj({
        id: s('频道 id'),
        profileId: s('目标 Profile id（晋升时与 to 一起必填）'),
        to: en('目标阶段（晋升时必填）', ['shadow', 'active']),
        rollback: b('传 true 回滚到上一 active Profile（无需 profileId/to）'),
        benchRunId: s('已落库的配对评测运行 id（to=active 时必填）'),
      }, ['id']),
      body: ['profileId', 'to', 'rollback', 'benchRunId'],
    }),
  ]
}
