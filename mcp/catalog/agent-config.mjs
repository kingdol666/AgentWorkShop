/**
 * mcp/catalog/agent-config.mjs —— 全局 Agent 模板、引擎与模型目录、Prefab、系统提示词与受管 Skill 工具域(Job A)。
 * 纯 Node ESM，零别名依赖；所有平台调用经 rt.request。
 */
import { obj, sub, s, i, b, arr, en, rec, pick, enc, ok, fail, needConfirm, rest } from './helpers.mjs'

/** 删除/破坏性工具包装：补 confirm 必填并在 run 开头执行 needConfirm 闸 */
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

function promptSchema() {
  return sub('提示词配置 { role?, scenario?, slots? }', {
    role: s('角色提示（低信任业务指导，≤20000 字符）'),
    scenario: s('场景提示（≤20000 字符）'),
    slots: arr('提示词插槽数组（≤20 个）', sub('插槽定义', {
      key: s('插槽 key：小写字母开头，含小写字母/数字/_/-（2-32 字符）'),
      label: s('插槽显示名（必填，≤80 字符）'),
      description: s('插槽说明（≤500 字符）'),
      defaultValue: s('默认值'),
      required: b('是否必填（默认 false）'),
      allowMemberOverride: b('是否允许成员覆盖（默认 true）'),
      maxLength: i('最大字符数（1-20000，默认 4000）'),
    }, ['key', 'label'])),
  })
}

function profileSchema() {
  return sub('默认模型配置（仅引擎支持的字段生效，禁启动面参数）', {
    provider: s('LLM provider id'),
    model: s('LLM model id'),
    effort: s('推理强度（如 low/medium/high，依引擎支持）'),
    settings: rec('引擎原生标量设置（禁 command/args/env/cwd/token/secret 等键）'),
  })
}

function capabilitiesSchema() {
  return arr('能力引用列表（分配 Skill 用 kind=skill + id 为受管 Skill id/name）', sub('能力引用', {
    kind: en('能力类型', ['tool', 'plugin-tool', 'skill', 'mcp-tool']),
    id: s('标识：工具注册名/插件工具名/受管 Skill id 或 name/MCP exposedName'),
    version: s('版本哈希（skill 为完整 content hash，mcp-tool 为 schema hash）'),
    required: b('是否必需能力（默认 false）'),
    label: s('显示标签（≤80 字符）'),
  }, ['kind', 'id']), { maxItems: 100 })
}

function draftBodyOf(a) {
  return {
    draft: {
      name: a.name,
      description: a.description ?? '',
      visibility: a.visibility ?? 'private',
      prompt: { slots: [], ...(a.prompt ?? {}) },
      profile: a.profile ?? {},
      capabilities: a.capabilities ?? [],
    },
  }
}

export function buildAgentConfigTools() {
  const tools = [
    rest('GET', '/api/workshop/agents', {
      name: 'aw_agent_list',
      group: 'agents',
      risk: 'read',
      description: '列出当前用户可见的全局 Agent 模板（本人私有+全部 public；admin 全量并附创建者名）。返回数组，含 id/name/harness/config/visibility 等。',
      inputSchema: obj(),
    }),
    rest('GET', '/api/workshop/agents/:id', {
      name: 'aw_agent_get',
      group: 'agents',
      risk: 'read',
      description: '获取全局 Agent 模板详情（含运行时装配状态）；需本人/public/admin 可读。LLM 选择位于 config.provider/config.model。',
      inputSchema: obj({ id: s('Agent 模板 id') }, ['id']),
    }),
    rest('POST', '/api/workshop/agents', {
      name: 'aw_agent_create',
      group: 'agents',
      risk: 'write',
      description: '创建全局可复用 Agent 模板。必填 name、harness；可选 config（LLM 走 config.provider/config.model）与 visibility（默认 private）。红线：非 admin 不可在 config 指定 command/args/cwd/env。',
      inputSchema: obj({
        name: s('模板名称（必填）'),
        harness: s('执行引擎 id，如 omp/codex/claude/opencode 等（可先调 aw_harness_list）'),
        config: rec('引擎配置（含 provider/model 等；非 admin 禁 command/args/cwd/env）'),
        visibility: en('可见性（默认 private）', ['private', 'public']),
      }, ['name', 'harness']),
      body: ['name', 'harness', 'config', 'visibility'],
    }),
    rest('PATCH', '/api/workshop/agents/:id', {
      name: 'aw_agent_update',
      group: 'agents',
      risk: 'write',
      description: '更新全局 Agent 模板 name/harness/config/enabled(0|1)/visibility；仅属主或 admin，内置模板不可改。config 为整体传入对象；非 admin 禁改 command/args/cwd/env。',
      inputSchema: obj({
        id: s('Agent 模板 id'),
        name: s('新名称'),
        harness: s('新引擎 id'),
        config: rec('完整 config 对象（含 provider/model 等）'),
        enabled: i('启用状态：1 启用，0 停用', { minimum: 0, maximum: 1 }),
        visibility: en('可见性', ['private', 'public']),
      }, ['id']),
      body: ['name', 'harness', 'config', 'enabled', 'visibility'],
    }),
    withConfirm(rest('DELETE', '/api/workshop/agents/:id', {
      name: 'aw_agent_delete',
      group: 'agents',
      risk: 'destructive',
      description: '删除全局 Agent 模板并级联移除其成员关系与订阅（仅属主/admin；内置模板不可删，不可逆）。必填 id 与 confirm:true。',
      inputSchema: obj({ id: s('Agent 模板 id') }, ['id']),
    }), '删除全局 Agent 模板'),
    rest('GET', '/api/workshop/harnesses', {
      name: 'aw_harness_list',
      group: 'agents',
      risk: 'read',
      description: '列出可用执行引擎注册表（含 harness 元数据、profile 支持矩阵与各引擎 CLI 可用性探测）。可选 refresh:true 跳过 30s 缓存强制重探。返回 { harnesses }。',
      inputSchema: obj({
        refresh: b('是否强制重新探测引擎可用性（跳过 30s 缓存）'),
      }),
      queryOf: a => (a.refresh ? { refresh: '1' } : {}),
    }),
    rest('GET', '/api/workshop/harnesses/:id/providers', {
      name: 'aw_harness_models',
      group: 'agents',
      risk: 'read',
      description: '查询指定 harness 已配置的 LLM provider/model 目录（5 分钟缓存），返回 { catalog }。用于在配置 config.provider/config.model 前核对可选模型。',
      inputSchema: obj({ id: s('引擎 harness id，如 omp/codex/opencode') }, ['id']),
    }),
    rest('GET', '/api/workshop/agent-personalization', {
      name: 'aw_agent_personalization_get',
      group: 'agents',
      risk: 'read',
      description: '聚合列出当前用户可管理频道中所有基础成员的个性化设置（不含会话 clone；含 channelId/agentId/name/role/personalization）。单成员修改用 aw_member_personalization_patch。',
      inputSchema: obj(),
    }),
    rest('GET', '/api/system/prompts', {
      name: 'aw_system_prompt_list',
      group: 'agents',
      risk: 'read',
      description: '列出平台系统提示词文件名与当前内容（仅 admin 可读）。返回 { dir, prompts: [{ name, content }] }；修改用 aw_system_prompt_update。',
      inputSchema: obj(),
    }),
    rest('PUT', '/api/system/prompts/:name', {
      name: 'aw_system_prompt_update',
      group: 'agents',
      risk: 'admin',
      description: '写入平台系统提示词（仅 admin，直接改服务器提示词文件）。name 须匹配 ^(mode-(auto|manual|observe)|rsi-loop(\\.en)?|[a-z0-9][a-z0-9-]{0,63})$，且只能是已有提示词或 mode-auto/manual/observe；content ≤200000 字符。',
      inputSchema: obj({
        name: s('提示词名称（不含 .md；须符合 NAME_RE 且已存在或为 mode-*）'),
        content: s('完整提示词文本（≤200000 字符，整体覆盖）'),
      }, ['name', 'content']),
      body: ['content'],
    }),
    rest('GET', '/api/workshop/agent-prefabs', {
      name: 'aw_prefab_list',
      group: 'agents',
      risk: 'read',
      description: '列出当前用户可见的 Agent Prefab（本人私有/public；admin 全量），返回 { prefabs }（含解析后的 draft、headRevision、updatedAt、canEdit）。',
      inputSchema: obj(),
    }),
    rest('GET', '/api/workshop/agent-prefabs/:id', {
      name: 'aw_prefab_get',
      group: 'agents',
      risk: 'read',
      description: '获取指定 Agent Prefab 草稿、发布版本摘要列表 revisions 及 canEdit/headRevision/updatedAt（需可见性权限）。更新前可用本接口读取 draft 与并发时间戳。',
      inputSchema: obj({ id: s('Prefab id') }, ['id']),
    }),
    rest('GET', '/api/workshop/agent-prefabs/catalog', {
      name: 'aw_prefab_catalog',
      group: 'agents',
      risk: 'read',
      description: '列出当前系统可发现的 Prefab 能力目录（tool/plugin-tool/skill/mcp-tool 的 kind、id、enabled、version、reviewStatus 等），返回 { entries }；不含凭据。',
      inputSchema: obj(),
    }),
    rest('GET', '/api/workshop/agent-prefabs/templates', {
      name: 'aw_prefab_templates',
      group: 'agents',
      risk: 'read',
      description: '读取内置 Agent Prefab 只读模板目录（含可预填的 draft），返回 { items }。不会自动创建、发布或绑定到任何频道。',
      inputSchema: obj({
        locale: en('文案语言（默认 zh）', ['zh', 'en']),
      }),
      query: ['locale'],
    }),
    rest('GET', '/api/workshop/agent-prefabs/:id/revisions/:revision', {
      name: 'aw_prefab_revision_get',
      group: 'agents',
      risk: 'read',
      description: '读取 Agent Prefab 指定已发布不可变 revision 的快照（含 draft 与 contentHash）。revision 为 ≥1 整数，用于绑定前查看 prompt slots。',
      inputSchema: obj({
        id: s('Prefab id'),
        revision: i('已发布版本号（≥1 整数）', { minimum: 1 }),
      }, ['id', 'revision']),
    }),
    rest('POST', '/api/workshop/agent-prefabs', {
      name: 'aw_prefab_create',
      group: 'agents',
      risk: 'write',
      description: '创建 Agent Prefab 草稿（归当前用户）。工具入参平铺 draft 属性、服务端自动包 { draft }：name 必填；capabilities 中 kind=skill 即声明分配 Skill；创建后需 publish 发布才能绑定成员。',
      inputSchema: obj({
        name: s('草稿名称（必填，≤80 字符）'),
        description: s('描述（≤2000 字符）'),
        visibility: en('可见性（默认 private）', ['private', 'public']),
        prompt: promptSchema(),
        profile: profileSchema(),
        capabilities: capabilitiesSchema(),
      }, ['name']),
      bodyOf: draftBodyOf,
    }),
    {
      name: 'aw_prefab_update',
      group: 'agents',
      risk: 'write',
      description: '更新 Agent Prefab 草稿（仅 owner/admin，CAS 保护，不影响已发布 revision）。入参平铺待改 draft 字段，内部先读后合并再提交完整 draft；expectedUpdatedAt 省略时自动取当前值。',
      inputSchema: obj({
        id: s('Prefab id'),
        expectedUpdatedAt: s('期望的草稿 updatedAt（并发保护；省略自动读取当前值）'),
        name: s('名称（≤80 字符）'),
        description: s('描述（≤2000 字符）'),
        visibility: en('可见性', ['private', 'public']),
        prompt: promptSchema(),
        profile: profileSchema(),
        capabilities: capabilitiesSchema(),
      }, ['id']),
      routes: [
        { method: 'GET', path: '/api/workshop/agent-prefabs/:id' },
        { method: 'PATCH', path: '/api/workshop/agent-prefabs/:id' },
      ],
      run: async (args, rt) => {
        const path = `/api/workshop/agent-prefabs/${enc(args.id)}`
        const g = await rt.request('GET', path)
        if (!g.ok) return fail(`GET ${path} → HTTP ${g.status}: ${g.message}`)
        const expectedUpdatedAt = args.expectedUpdatedAt ?? g.data?.updatedAt
        if (typeof expectedUpdatedAt !== 'string' || !expectedUpdatedAt) {
          return fail('缺少 expectedUpdatedAt，且未能从 Prefab 详情读取 updatedAt')
        }
        const curDraft = g.data?.draft && typeof g.data.draft === 'object' ? g.data.draft : {}
        const draft = { ...curDraft, ...pick(args, ['name', 'description', 'visibility', 'prompt', 'profile', 'capabilities']) }
        const r = await rt.request('PATCH', path, { body: { draft, expectedUpdatedAt } })
        if (!r.ok) return fail(`PATCH ${path} → HTTP ${r.status}: ${r.message}`)
        return ok(r.data)
      },
    },
    withConfirm(rest('DELETE', '/api/workshop/agent-prefabs/:id', {
      name: 'aw_prefab_delete',
      group: 'agents',
      risk: 'destructive',
      description: '删除未发布 Agent Prefab 草稿（已有发布版本的预制件由平台归档）。仅 owner/admin；必填 id、expectedUpdatedAt（并发保护）与 confirm:true。',
      inputSchema: obj({
        id: s('Prefab id'),
        expectedUpdatedAt: s('当前草稿 updatedAt（并发编辑保护，必填）'),
      }, ['id', 'expectedUpdatedAt']),
      allowDeleteBody: true,
      body: ['expectedUpdatedAt'],
    }), '删除或归档 Agent Prefab'),
    rest('POST', '/api/workshop/agent-prefabs/:id/publish', {
      name: 'aw_prefab_publish',
      group: 'agents',
      risk: 'write',
      description: '发布 Agent Prefab 为不可变 revision（仅 owner/admin）。必填 expectedHead（当前 headRevision，首次发布为 0，CAS 并发保护）；可选 expectedUpdatedAt。返回新 revision 号与 contentHash。',
      inputSchema: obj({
        id: s('Prefab id'),
        expectedHead: i('当前 headRevision（首次发布为 0，≥0 整数）', { minimum: 0 }),
        expectedUpdatedAt: s('可选：期望的草稿 updatedAt'),
      }, ['id', 'expectedHead']),
      body: ['expectedHead', 'expectedUpdatedAt'],
    }),
    rest('GET', '/api/system/skills', {
      name: 'aw_skill_list',
      group: 'skills',
      risk: 'read',
      description: '列出平台受管 Skill revision 清单与发现根（需 admin 或 editor 角色），返回 { managed, roots }；不含 Skill 正文与 secret，正文用 aw_skill_file 读取。',
      inputSchema: obj(),
    }),
    rest('GET', '/api/system/skills/discover', {
      name: 'aw_skill_discover',
      group: 'skills',
      risk: 'read',
      description: '只读扫描内置/全局/配置根下可导入的 Skill 元数据与诊断（需 admin 或 editor，不执行 Skill 内容），返回 { discovered }；取 catalogId 供 aw_skill_import 导入。',
      inputSchema: obj(),
    }),
    rest('POST', '/api/system/skills/import', {
      name: 'aw_skill_import',
      group: 'skills',
      risk: 'admin',
      description: '从发现目录导入不可变受管 Skill revision（仅 admin）。必填 catalogId（来自 aw_skill_discover），不接受文件系统路径；导入后默认未启用，需用 aw_skill_toggle 启用。',
      inputSchema: obj({
        catalogId: s('发现目录条目 id（来自 aw_skill_discover）'),
      }, ['catalogId']),
      body: ['catalogId'],
    }),
    rest('PATCH', '/api/system/skills/:id', {
      name: 'aw_skill_toggle',
      group: 'skills',
      risk: 'admin',
      description: '启用/停用受管 Skill revision（仅 admin）。id 为 name@hashPrefix 格式，必填 enabled 布尔值。给成员分配 Skill 须另经 Prefab capabilities(kind=skill) 绑定实现。',
      inputSchema: obj({
        id: s('受管 Skill revision id（name@hashPrefix）'),
        enabled: b('true 启用，false 停用'),
      }, ['id', 'enabled']),
      body: ['enabled'],
    }),
    withConfirm(rest('DELETE', '/api/system/skills/:id', {
      name: 'aw_skill_delete',
      group: 'skills',
      risk: 'destructive',
      description: '删除受管 Skill revision（仅 admin，高危）：已固定引用该版本的 Prefab/成员将失效（fail closed），但不会删除源目录文件。必填 id 与 confirm:true。',
      inputSchema: obj({
        id: s('受管 Skill revision id（name@hashPrefix）'),
      }, ['id']),
    }), '删除受管 Skill revision'),
    rest('GET', '/api/system/skills/:id/file', {
      name: 'aw_skill_file',
      group: 'skills',
      risk: 'read',
      description: '受控读取受管 Skill revision 内的文本资源（需 admin 或 editor）。id 为 name@hashPrefix，query 参数 path 必填（相对路径如 SKILL.md）；路径穿越/二进制/超限拒绝。返回 { path, text }。',
      inputSchema: obj({
        id: s('受管 Skill revision id（name@hashPrefix）'),
        path: s('Skill 内相对文件路径（必填，如 SKILL.md 或 references/x.md）'),
      }, ['id', 'path']),
      query: ['path'],
    }),
  ]
  return tools
}
