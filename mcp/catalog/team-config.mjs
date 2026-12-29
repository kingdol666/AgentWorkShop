/**
 * mcp/catalog/team-config.mjs —— AgentTeam 编组/成员/部署/插件与 Agent 工业绑定治理工具域(Job A)。
 * 纯 Node ESM，零别名依赖；所有平台调用经 rt.request。
 */
import { obj, sub, s, n, b, arr, en, rest, needConfirm } from './helpers.mjs'

/** 删除/破坏性工具包装：补 confirm 必填并在 run 开头执行 needConfirm 闸 */
function withConfirm(tool, label) {
  return {
    ...tool,
    risk: 'destructive',
    inputSchema: {
      ...tool.inputSchema,
      properties: {
        ...tool.inputSchema.properties,
        confirm: b('确认执行该删除或高危操作，必须显式传 true'),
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

function pluginsArrSchema(description) {
  return arr(description, sub('插件开关项', {
    name: s('插件名（仅已注册且启用的插件生效）'),
    enabled: b('是否启用'),
  }, ['name', 'enabled']))
}

export function buildTeamConfigTools() {
  return [
    rest('GET', '/api/workshop/teams', {
      name: 'aw_team_list',
      group: 'teams',
      risk: 'read',
      description: '列出当前用户可见的 AgentTeam 编组（本人私有+全部 public 含内置；admin 全量并附创建者名）。返回数组。',
      inputSchema: obj(),
    }),
    rest('GET', '/api/workshop/teams/:id', {
      name: 'aw_team_get',
      group: 'teams',
      risk: 'read',
      description: '获取 AgentTeam 详情（含成员模板快照 members）；属主/public/admin 可读。成员项的 templateId 为全局模板 id。',
      inputSchema: obj({ id: s('Team id') }, ['id']),
    }),
    rest('POST', '/api/workshop/teams', {
      name: 'aw_team_create',
      group: 'teams',
      risk: 'write',
      description: '创建 AgentTeam 编组容器（仅编组模板，不直接建频道实例）。必填 name；可选 description、visibility(默认 private)、plugins([{name,enabled}]，deploy 时传导到目标频道)。',
      inputSchema: obj({
        name: s('团队名称（必填）'),
        description: s('团队描述'),
        visibility: en('可见性（默认 private）', ['private', 'public']),
        plugins: pluginsArrSchema('可选：建队时勾选启用的插件开关列表'),
      }, ['name']),
      body: ['name', 'description', 'visibility', 'plugins'],
    }),
    rest('PATCH', '/api/workshop/teams/:id', {
      name: 'aw_team_update',
      group: 'teams',
      risk: 'write',
      description: '更新 AgentTeam 的 name/description/visibility（仅属主或 admin；内置编组不可改）。修改成员用成员接口，修改插件开关用 aw_team_plugins_put。',
      inputSchema: obj({
        id: s('Team id'),
        name: s('新团队名称'),
        description: s('新团队描述'),
        visibility: en('可见性', ['private', 'public']),
      }, ['id']),
      body: ['name', 'description', 'visibility'],
    }),
    withConfirm(rest('DELETE', '/api/workshop/teams/:id', {
      name: 'aw_team_delete',
      group: 'teams',
      risk: 'destructive',
      description: '删除 AgentTeam 编组（仅属主或 admin；内置编组不可删）。只删除编组关系，不删除成员 Agent 模板及已部署实例；需 confirm:true。',
      inputSchema: obj({ id: s('Team id') }, ['id']),
    }), '删除 AgentTeam 编组'),
    rest('GET', '/api/workshop/teams/:id/members', {
      name: 'aw_team_members',
      group: 'teams',
      risk: 'read',
      description: '列出团队成员模板列表（快照含模板当前 name/harness/role）；属主/public/admin 可读。返回数组。',
      inputSchema: obj({ id: s('Team id') }, ['id']),
    }),
    rest('POST', '/api/workshop/teams/:id/members', {
      name: 'aw_team_member_add',
      group: 'teams',
      risk: 'write',
      description: '把全局 Agent 模板加入团队（仅属主/admin）。agentId 必填（模板 id，非频道实例 id）；role 默认 worker，团队至多一个 lead（已有报 409），重复加入报 409。',
      inputSchema: obj({
        id: s('Team id'),
        agentId: s('全局 Agent 模板 id（非频道成员实例 id）'),
        role: en('团队角色（默认 worker）', ['lead', 'worker']),
      }, ['id', 'agentId']),
      body: ['agentId', 'role'],
    }),
    withConfirm(rest('DELETE', '/api/workshop/teams/:id/members/:agentId', {
      name: 'aw_team_member_remove',
      group: 'teams',
      risk: 'destructive',
      description: '从团队移除 Agent 模板（仅属主/admin）。agentId 为模板 id；仅解除编组关系，不动模板本身与已部署实例；需 confirm:true。',
      inputSchema: obj({
        id: s('Team id'),
        agentId: s('要移除的全局 Agent 模板 id'),
      }, ['id', 'agentId']),
    }), '从团队移除成员模板'),
    rest('POST', '/api/workshop/teams/:id/deploy', {
      name: 'aw_team_deploy',
      group: 'teams',
      risk: 'write',
      description: '把团队批量部署到指定频道：为每个成员模板克隆独立实例（需目标频道 owner 权限，团队/成员模板可读）。必填 channelId。频道已有 lead 且团队含 lead → 409（先前克隆保留）；含 lead 时自动启动调度。',
      inputSchema: obj({
        id: s('Team id'),
        channelId: s('目标频道 id（需当前用户拥有该频道）'),
      }, ['id', 'channelId']),
      body: ['channelId'],
    }),
    rest('GET', '/api/workshop/teams/:id/plugins', {
      name: 'aw_team_plugins_get',
      group: 'teams',
      risk: 'read',
      description: '读取团队级插件开关视图（属主/admin 或 public 可读），返回 { plugins: [{name,description,builtin,enabled}], source, isAdmin }。',
      inputSchema: obj({ id: s('Team id') }, ['id']),
    }),
    rest('PUT', '/api/workshop/teams/:id/plugins', {
      name: 'aw_team_plugins_put',
      group: 'teams',
      risk: 'write',
      description: '全量写入团队级插件开关 { plugins: [{ name, enabled }] }（仅属主/admin；未知或未启用插件名忽略）。热刷新已部署团队的在跑 Agent，并在 deploy 时传导到目标频道。',
      inputSchema: obj({
        id: s('Team id'),
        plugins: pluginsArrSchema('插件开关全量列表 [{name,enabled}]'),
      }, ['id', 'plugins']),
      body: ['plugins'],
    }),
    rest('GET', '/api/workshop/agent-tools/bindings', {
      name: 'aw_agent_tool_bindings',
      group: 'teams',
      risk: 'read',
      description: '查询 Agent 工业绑定列表（kind 含 dcw/daq/recipe/line-recipe/api），返回 { bindings }。可选 query agentId（频道成员实例 id）按成员过滤；不填时按当前用户可见产线过滤（admin/editor 全量）。',
      inputSchema: obj({
        agentId: s('可选：频道成员实例 id（注意非模板 id）'),
      }),
      query: ['agentId'],
    }),
    withConfirm(rest('DELETE', '/api/workshop/agent-tools/bindings/:id', {
      name: 'aw_agent_tool_unbind',
      group: 'teams',
      risk: 'destructive',
      description: '解除指定 Agent 节点/配方绑定（id 为绑定 id 而非节点 id）。需产线权限且为所属频道 owner；解绑会连带取消该绑定挂起审批（按拒绝收敛）；需 confirm:true。',
      inputSchema: obj({
        id: s('绑定记录 id（binding.id）'),
      }, ['id']),
    }), '解除 Agent 工具绑定'),
    rest('PATCH', '/api/workshop/agent-tools/bindings/:id', {
      name: 'aw_agent_tool_binding_patch',
      group: 'teams',
      risk: 'write',
      description: '修改绑定控制模式 mode 或调试元数据 tuning（需产线权限且为频道 owner）。红线：manual→auto 摘除审批闸门，平台强制要求同时传 confirm:true；传 tuning 时仅更新 tuning（不改 mode）。',
      inputSchema: obj({
        id: s('绑定记录 id（binding.id）'),
        mode: en('目标模式（不传则不变更；manual→auto 须 confirm:true）', ['auto', 'manual']),
        confirm: b('风险确认：manual→auto 时平台强制要求布尔 true（透传给服务端）'),
        tuning: sub('调试元数据（与 mode 二选一；传入时只更新 tuning）', {
          min: n('调试范围下界（缺省取节点 min）'),
          max: n('调试范围上界（缺省取节点 max）'),
          step: n('每步调试跨度/激励步长'),
          note: s('调试备注（物理意义/禁忌，注入工况提示词）'),
        }),
      }, ['id']),
      keepConfirm: true,
      body: ['mode', 'confirm', 'tuning'],
    }),
    rest('POST', '/api/workshop/agent-tools/bindings/grant', {
      name: 'aw_agent_tool_grant',
      group: 'teams',
      risk: 'write',
      description: 'lead 把自身已绑定节点授权给同频道 worker（需频道归属者权限，公共频道需 admin）。nodeIds 须全在 lead 绑定面内（全成全败）；mode 缺省 manual，平台未透传 confirm，改 auto 易 400，建议保持 manual。',
      inputSchema: obj({
        channelId: s('频道 id'),
        agentId: s('目标 worker 的频道成员实例 id（非模板 id）'),
        nodeIds: arr('要授权的节点 id 数组（非空，须属于 lead 绑定面）', s('节点 id'), { minItems: 1 }),
        mode: en('授予模式（默认 manual，安全不继承 lead 的 auto）', ['manual', 'auto']),
      }, ['channelId', 'agentId', 'nodeIds']),
      body: ['channelId', 'agentId', 'nodeIds', 'mode'],
    }),
    rest('POST', '/api/workshop/agent-tools/bindings/revoke', {
      name: 'aw_agent_tool_revoke',
      group: 'teams',
      risk: 'write',
      description: 'lead 收回授予给 worker 的节点授权（需频道归属者权限，公共频道需 admin）。必填 channelId、agentId(worker 成员实例 id)、nodeIds；返回逐项 results（不可收回项 revoked:false）。',
      inputSchema: obj({
        channelId: s('频道 id'),
        agentId: s('目标 worker 的频道成员实例 id'),
        nodeIds: arr('要收回的节点 id 数组（非空）', s('节点 id'), { minItems: 1 }),
      }, ['channelId', 'agentId', 'nodeIds']),
      body: ['channelId', 'agentId', 'nodeIds'],
    }),
  ]
}
