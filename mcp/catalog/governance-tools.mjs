/**
 * mcp/catalog/governance-tools.mjs —— HITL、复核审批、Agent 工具审批、权限与审计日志、DCW 例外申请治理域(group: 'governance')。
 * 字段名与裁决布尔键(approve vs approved)严格对照 server/api/workshop 对应路由源码。
 */
import { arr, b, en, i, n, obj, rest, s, sub } from './helpers.mjs'

const GROUP = 'governance'

const HITL_KINDS = [
  'omp-dialog',
  'dcw-approval',
  'codex-approval',
  'opencode-permission',
  'dsh-permission',
  'claude-permission',
  'qwen-permission',
  'hermes-permission',
]

export function buildGovernanceTools() {
  return [
    rest('GET', '/api/workshop/hitl/pending', {
      name: 'aw_hitl_pending',
      group: GROUP,
      risk: 'read',
      description: '查询当前用户有权裁决的 HITL 待办快照（按频道可见性、审批策略与产线 grant 过滤）。可选 query: channelId、sessionId。返回 { items }。',
      inputSchema: obj({
        channelId: s('按频道 id 过滤(可选，空=全部可见频道)'),
        sessionId: s('按平台会话 id 过滤(可选)'),
      }, []),
      query: ['channelId', 'sessionId'],
    }),

    rest('GET', '/api/workshop/hitl/history', {
      name: 'aw_hitl_history',
      group: GROUP,
      risk: 'read',
      description: '查询 HITL 持久化历史（含终态）。非 admin 必须指定 channelId 且有可见性；admin 缺省查全局最近记录。query: channelId/sessionId/limit(≤500，默认100)。',
      inputSchema: obj({
        channelId: s('频道 id（非 admin 必填）'),
        sessionId: s('按平台会话 id 过滤(可选)'),
        limit: i('返回条数(1~500，默认 100)', { minimum: 1, maximum: 500 }),
      }, []),
      query: ['channelId', 'sessionId', 'limit'],
    }),

    rest('POST', '/api/workshop/hitl/respond', {
      name: 'aw_hitl_respond',
      group: GROUP,
      risk: 'write',
      description: '单张 HITL 卡裁决(kind+id 定位，confirmed/choice/answers/comment 按类型传)。红线：生产/真实设备审批须负责人在界面裁决；本调用以用户身份落审计，严禁批量盲批物理产线审批卡。',
      inputSchema: obj({
        kind: en('HITL 请求类型(必填，取待办卡片的 kind)', HITL_KINDS),
        id: s('HITL 请求 id(必填，从 aw_hitl_pending 获取)'),
        value: s('字符串应答值(部分原生对话框使用)'),
        answers: arr('提问型 HITL 的结构化答案列表(codex 提问等)', sub('单题答案', {
          id: s('题目 id(可选)'),
          answer: { description: '答案内容(字符串或原始值)' },
        })),
        confirmed: b('是否确认批准(dcw-approval 等审批卡：true=批准 / false=拒绝)'),
        cancelled: b('是否取消请求(true=取消，取消优先)'),
        response: s('文本响应(原生对话框/自由文本提问)'),
        comment: s('裁决备注(落审计)'),
        choice: i('结构化审批方案整数序号(按卡片方案下标)'),
      }, ['kind', 'id']),
      body: ['kind', 'id', 'value', 'answers', 'confirmed', 'cancelled', 'response', 'comment', 'choice'],
    }),

    rest('GET', '/api/workshop/approvals', {
      name: 'aw_approvals_list',
      group: GROUP,
      risk: 'read',
      description: '查询 R3 高危操作双人复核(write_intent 复核)记录列表。query scope: pending(默认待审) | all(近200条含已裁决)。非 admin/editor 仅见本人发起记录。',
      inputSchema: obj({
        scope: en('复核范围：pending(默认) 或 all', ['pending', 'all']),
      }, []),
      query: ['scope'],
    }),

    rest('POST', '/api/workshop/approvals/:id/decide', {
      name: 'aw_approval_decide',
      group: GROUP,
      risk: 'write',
      description: '裁决高危操作 maker-checker 复核单（仅 admin，且硬校验申请人≠批核人）。body.approved 必填显式布尔（注意字段是 approved 不是 approve），comment 可选；用于 write_intent 审批。',
      inputSchema: obj({
        id: s('复核记录 id'),
        approved: b('是否批准(true=批准 / false=拒绝；必须显式布尔)'),
        comment: s('裁决意见(可选，≤2000 字)', { maxLength: 2000 }),
      }, ['id', 'approved']),
      body: ['approved', 'comment'],
    }),

    rest('GET', '/api/workshop/agent-tools/approvals', {
      name: 'aw_agent_tool_approvals',
      group: GROUP,
      risk: 'read',
      description: '查询手动确认模式的 Agent 工具执行审批（dcw-approval 族）。query: agentId(可选)、scope(pending 默认 | history)。按 Channel 可见性与审批资格过滤。',
      inputSchema: obj({
        agentId: s('按 Agent 实例 id 过滤(可选)'),
        scope: en('范围：pending(待审，默认) 或 history(历史)', ['pending', 'history']),
      }, []),
      query: ['agentId', 'scope'],
    }),

    rest('POST', '/api/workshop/agent-tools/approvals/:id/decide', {
      name: 'aw_agent_tool_approval_decide',
      group: GROUP,
      risk: 'write',
      description: '裁决单条 Agent 工具执行审批（仅人类用户 token，拒 Agent token）。body.approved 必填显式布尔（true=批准/false=拒绝），cancelled/comment/choice 可选；裁决后自动落审计与通知。',
      inputSchema: obj({
        id: s('审批记录 id'),
        approved: b('是否批准(true=批准 / false=拒绝；必须显式布尔)'),
        cancelled: b('是否取消该审批请求(布尔，可选)'),
        comment: s('裁决备注(可选)'),
        choice: i('方案整数序号(可选，多方案审批单使用)'),
      }, ['id', 'approved']),
      body: ['approved', 'cancelled', 'comment', 'choice'],
    }),

    rest('GET', '/api/workshop/permissions', {
      name: 'aw_permissions_list',
      group: GROUP,
      risk: 'read',
      description: '查询产线授权管理面（admin 看全量；产线管理者看自己管理的产线，无管理产线则 403）。返回 { lines, users, scope, canAssignManager }，users 内含 grants。',
      inputSchema: obj({}),
      query: [],
    }),

    rest('PUT', '/api/workshop/permissions', {
      name: 'aw_permissions_put',
      group: GROUP,
      risk: 'write',
      description: '批量设置某用户产线授权（body: userId 必填，grants 可选数组 [{lineId, mode}]）。mode: readonly/operate/manager，传 null 撤销；manager 仅超级管理员可授，产线管理者不可改本人权限。',
      inputSchema: obj({
        userId: s('目标用户 id(必填，可用 aw_user_list 查询)'),
        grants: arr('授权变更列表(可选；每项 lineId 与 mode，mode=null 表示撤销)', sub('单条产线授权', {
          lineId: s('产线 id'),
          mode: {
            type: ['string', 'null'],
            enum: ['readonly', 'operate', 'manager', null],
            description: '授权档位 readonly/operate/manager；传 null 撤销该线授权',
          },
        }, ['lineId'])),
      }, ['userId']),
      body: ['userId', 'grants'],
    }),

    rest('GET', '/api/workshop/audit', {
      name: 'aw_audit_list',
      group: GROUP,
      risk: 'read',
      description: '查询平台审计日志（R1）。admin 可查全部并按 action/targetId 过滤；其他角色仅见本人条目。query: action/targetId/limit(1~500，默认100)。返回 { entries }。',
      inputSchema: obj({
        action: s('按动作名过滤(如 approval.approve，可选)'),
        targetId: s('按目标资源 id 过滤(可选)'),
        limit: i('返回条数(1~500，默认 100)', { minimum: 1, maximum: 500 }),
      }, []),
      query: ['action', 'targetId', 'limit'],
    }),

    rest('GET', '/api/workshop/ops-logs', {
      name: 'aw_ops_logs',
      group: GROUP,
      risk: 'read',
      description: '查询产线/系统运维日志（只读 GET）。query: scope(line默认/system/all，后两者仅 admin)、lineId、productId、recipeId、actorKind、kind、level、q、from、to、limit(≤500)、beforeTs+beforeId 游标。',
      inputSchema: obj({
        scope: en('日志域：line(产线域默认) / system(全局事件) / all(全部，需 admin)', ['line', 'system', 'all']),
        lineId: s('按产线 id 过滤(可选)'),
        productId: s('按产品 id 过滤(可选)'),
        recipeId: s('按配方 id 过滤(可选)'),
        actorKind: s('按操作者类型过滤(如 user/system/agent，可选)'),
        kind: s('按日志分类 kind 过滤(可选)'),
        level: s('按严重级别过滤(如 info/warn/error，可选)'),
        q: s('关键词全文过滤(可选)'),
        from: s('起始时间(Date.parse 可解析或 ISO 字符串)'),
        to: s('截止时间(Date.parse 可解析或 ISO 字符串)'),
        limit: i('分页大小(1~500，默认 200)', { minimum: 1, maximum: 500 }),
        beforeTs: s('游标时间(需与 beforeId 同时提供)'),
        beforeId: s('游标记录 id(需与 beforeTs 同时提供)'),
      }, []),
      query: ['scope', 'lineId', 'productId', 'recipeId', 'actorKind', 'kind', 'level', 'q', 'from', 'to', 'limit', 'beforeTs', 'beforeId'],
    }),

    rest('GET', '/api/workshop/dcw/exception-requests', {
      name: 'aw_exception_requests_list',
      group: GROUP,
      risk: 'read',
      description: '查询 DCW 配方超限例外申请列表（例外流程治理面，登录用户可读）。query 可选 recipeId、status 过滤。返回 { requests }。',
      inputSchema: obj({
        recipeId: s('按配方 id 过滤(可选)'),
        status: s('按申请状态过滤(可选，如 pending/approved/rejected/consumed/expired)'),
      }, []),
      query: ['recipeId', 'status'],
    }),

    rest('POST', '/api/workshop/dcw/exception-requests', {
      name: 'aw_exception_request_create',
      group: GROUP,
      risk: 'write',
      description: '发起 DCW 配方超限例外申请（仅限人类用户 token，拒 Agent token；需该线 operate）。overrides 生效值须至少一项超常规限界且不超绝对物理限界；返回一次性明文 token 请保存。',
      inputSchema: obj({
        recipeId: s('目标配方 id(必填)'),
        overrides: arr('申请覆盖的参数值列表', sub('参数覆盖项', {
          nodeId: s('配方内参数节点 id'),
          value: n('申请设定值(有限数值)'),
        }, ['nodeId', 'value'])),
        reason: s('申请理由说明'),
        risk: s('风险与缓解措施说明文本(字符串)'),
        ttlMs: n('申请有效时长 TTL(毫秒)'),
      }, ['recipeId']),
      body: ['recipeId', 'overrides', 'reason', 'risk', 'ttlMs'],
    }),

    rest('POST', '/api/workshop/dcw/exception-requests/:id/decide', {
      name: 'aw_exception_request_decide',
      group: GROUP,
      risk: 'write',
      description: '审批 DCW 例外申请（仅人类用户 token + 该产线 operate 权限）。body.approved 必填显式布尔，comment 可选。批准仅授予窗口内例外资格，不立即下发，仍受平台四层限界/窗口约束。',
      inputSchema: obj({
        id: s('例外申请 id'),
        approved: b('是否批准例外申请(true=批准 / false=拒绝)'),
        comment: s('审批意见备注(可选)'),
      }, ['id', 'approved']),
      body: ['approved', 'comment'],
    }),

    rest('POST', '/api/workshop/dcw/exception-requests/:id/execute', {
      name: 'aw_exception_request_execute',
      group: GROUP,
      risk: 'write',
      description: '执行已批准的 DCW 例外（单次消费）。仅限申请人本人持人类用户 token + operate 权限调用；把已批 override 经配方下发链写入产线，受批次/版本、TTL、窗口与四层限界约束。',
      inputSchema: obj({
        id: s('已批准的例外申请 id'),
      }, ['id']),
      bodyOf: () => ({}),
    }),
  ]
}
