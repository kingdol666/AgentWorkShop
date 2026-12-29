/**
 * mcp/catalog/project-tools.mjs —— Project 编排、交付物/工作项、L1/L2 成果验收与蓝图工具域(group: 'projects')。
 * 字段名与方法严格对照 server/api/workshop/projects/** 与 project-blueprints/** 源码 zod/readBody。
 */
import {
  arr,
  b,
  en,
  enc,
  fail,
  i,
  n,
  needConfirm,
  obj,
  ok,
  rec,
  rest,
  s,
  sub,
} from './helpers.mjs'

const GROUP = 'projects'

function confirmed(tool, label) {
  const baseRun = tool.run
  return {
    ...tool,
    risk: 'destructive',
    run: async (args, rt) => {
      const denied = needConfirm(args, label)
      if (denied) return denied
      return baseRun(args, rt)
    },
  }
}

const MODE_ENUM = ['observe', 'supervised', 'auto']
const ROUTING_ENUM = ['legacy', 'technical']
const ROUTE_GATE_ENUM = ['none', 'leader']

const LIFECYCLE_ACTIONS = ['activate', 'pause', 'resume', 'complete', 'archive', 'continue', 'reconcile', 'terminate']

function buildBlueprintDocSchema(desc) {
  return sub(desc, {
    name: s('蓝图内项目名(必填)'),
    objective: s('项目目标(必填)'),
    description: s('项目描述'),
    routingPolicy: en('派发路由策略(默认 technical)', ROUTING_ENUM),
    planApprovalRequired: b('计划是否需要审批(false 时实例化后直接激活项目)'),
    autoDispatch: b('计划批准后是否按 dependsOn 就绪顺序自动派发'),
    mode: en('项目执行模式', MODE_ENUM),
    leaderHarness: s('Leader 执行引擎 harness(缺省平台默认 aw-pi)'),
    leaderProvider: s('Leader LLM provider'),
    leaderModel: s('Leader 模型名'),
    channels: arr('蓝图编组 Channel 列表(1~12 个)', sub('Channel 蓝图项', {
      key: s('蓝图内 Channel 唯一键(必填)'),
      name: s('Channel 显示名'),
      charter: s('Channel 职责宪章'),
      leadHarness: s('Lead Agent harness'),
      leadConfig: rec('Lead Agent 配置键值'),
    }, ['key']), { minItems: 1, maxItems: 12 }),
    plan: sub('初始计划(交付物与工作项)', {
      deliverables: arr('初始交付物对象列表(至少 1 项)', rec('交付物对象(遵循蓝图 deliverable 字段)'), { minItems: 1 }),
      work_items: arr('初始工作项对象列表', rec('工作项对象(遵循蓝图 work_item 字段)')),
    }, ['deliverables', 'work_items']),
  }, ['name', 'objective', 'channels', 'plan'])
}

export function buildProjectTools() {
  const tools = [
    rest('GET', '/api/workshop/projects', {
      name: 'aw_project_list',
      group: GROUP,
      description: '列出当前用户可见的 Project（owner/admin 可见口径，无需参数）。返回项目数组，含状态、目标、mode、routingPolicy 等。',
      inputSchema: obj({}),
      query: [],
    }),

    rest('GET', '/api/workshop/projects/:id', {
      name: 'aw_project_get',
      group: GROUP,
      description: '获取单个 Project 详情（需 owner 或 admin 权限）。路径参数 id 为项目 id。',
      inputSchema: obj({ id: s('项目 id') }, ['id']),
      query: [],
    }),

    rest('POST', '/api/workshop/projects', {
      name: 'aw_project_create',
      group: GROUP,
      description: '创建 Project（必填 name、objective），自动建 private 项目办公室频道与 project_leader。mode:observe/supervised/auto；routingPolicy 默认 technical；leaderHarness 缺省 aw-pi(测试可传 mock)。',
      inputSchema: obj({
        name: s('项目名称(必填，非空)', { minLength: 1 }),
        description: s('项目描述'),
        objective: s('项目目标(必填，非空)', { minLength: 1 }),
        successCriteria: arr('成功标准列表', s('单条成功标准')),
        mode: en('执行模式：observe=只观察 / supervised=人工监督 / auto=自动', MODE_ENUM),
        leaderHarness: s('Leader 执行引擎 harness；缺省用平台默认 aw-pi，演示/测试可显式传 mock'),
        leaderConfig: rec('Leader 引擎配置键值(如 provider/model)'),
        autoDispatch: b('计划批准后是否按 dependsOn 就绪顺序自动派发(默认 false)'),
        routingPolicy: en('Router 派发策略：legacy 或 technical(默认 technical)', ROUTING_ENUM),
        routeGate: en('Leader route gate：none=提案待 owner 应用；leader=mode=auto 时即时应用', ROUTE_GATE_ENUM),
        reviewerChannelId: s('指定独立评审 Channel id（L1 请求优先投递）'),
      }, ['name', 'objective']),
      body: ['name', 'description', 'objective', 'successCriteria', 'mode', 'leaderHarness', 'leaderConfig', 'autoDispatch', 'routingPolicy', 'routeGate', 'reviewerChannelId'],
    }),

    rest('PATCH', '/api/workshop/projects/:id', {
      name: 'aw_project_update',
      group: GROUP,
      description: '更新 Project 基本信息（仅 owner）。可改 name/description/objective/mode/autoDispatch/routeGate/reviewerChannelId(传空串清除)。',
      inputSchema: obj({
        id: s('项目 id'),
        name: s('新项目名称'),
        description: s('新项目描述'),
        objective: s('新项目目标(非空)'),
        mode: en('执行模式', MODE_ENUM),
        autoDispatch: b('项目级自动派发开关'),
        routeGate: en('Leader route gate', ROUTE_GATE_ENUM),
        reviewerChannelId: s('独立评审 Channel id（传空串清除）'),
      }, ['id']),
      body: ['name', 'description', 'objective', 'mode', 'autoDispatch', 'routeGate', 'reviewerChannelId'],
    }),

    rest('GET', '/api/workshop/projects/:id/channels', {
      name: 'aw_project_channels',
      group: GROUP,
      description: '列出 Project 已编组的成员 Channel 清单（含各自 charter 绑定信息）。',
      inputSchema: obj({ id: s('项目 id') }, ['id']),
      query: [],
    }),

    rest('POST', '/api/workshop/projects/:id/channels', {
      name: 'aw_project_channel_add',
      group: GROUP,
      description: '把已存在的 Channel 绑定编组到 Project（body: channelId 必填，charter 可选职责说明）。只绑定已有频道，不新建频道。',
      inputSchema: obj({
        id: s('项目 id'),
        channelId: s('要绑定的 Channel id(必填)'),
        charter: s('该频道在本项目中的职责宪章(可选)'),
      }, ['id', 'channelId']),
      body: ['channelId', 'charter'],
    }),

    confirmed(rest('DELETE', '/api/workshop/projects/:id/channels/:channelId', {
      name: 'aw_project_channel_remove',
      group: GROUP,
      description: '把 Channel 从 Project 解绑（只解除编组关系，不删除 Channel 本身）。需 confirm:true 确认。',
      inputSchema: obj({
        id: s('项目 id'),
        channelId: s('要解绑的 Channel id'),
        confirm: b('确认解绑该频道(必须传 true)'),
      }, ['id', 'channelId', 'confirm']),
    }), '解绑项目频道'),

    rest('GET', '/api/workshop/projects/:id/deliverables', {
      name: 'aw_project_deliverables',
      group: GROUP,
      description: '列出 Project 的交付物清单及各交付物验收状态、必需标记与 ownerChannelId。',
      inputSchema: obj({ id: s('项目 id') }, ['id']),
      query: [],
    }),

    rest('POST', '/api/workshop/projects/:id/deliverables', {
      name: 'aw_project_deliverable_add',
      group: GROUP,
      description: '为 Project 新增交付物（name 必填；acceptanceCriteria 为字符串数组；dependsOn 为前置交付物 id 数组）。',
      inputSchema: obj({
        id: s('项目 id'),
        name: s('交付物名称(必填)'),
        description: s('交付物说明'),
        ownerChannelId: s('负责该交付物的 Channel id'),
        required: b('是否必需交付物(完成门必需项)'),
        acceptanceCriteria: arr('验收标准字符串列表', s('单条验收标准')),
        dueAt: s('截止时间 ISO 字符串'),
        dependsOn: arr('前置依赖交付物 id 列表', s('交付物 id')),
      }, ['id', 'name']),
      body: ['name', 'description', 'ownerChannelId', 'required', 'acceptanceCriteria', 'dueAt', 'dependsOn'],
    }),

    rest('PATCH', '/api/workshop/projects/:id/deliverables/:did', {
      name: 'aw_project_deliverable_update',
      group: GROUP,
      description: '编辑交付物（仅 owner，且仅 planned/rejected 态可编辑）。可改 name/description/required/acceptanceCriteria/dueAt(null 清除)。',
      inputSchema: obj({
        id: s('项目 id'),
        did: s('交付物 id'),
        name: s('交付物名称'),
        description: s('交付物说明'),
        required: b('是否必需交付物'),
        acceptanceCriteria: arr('验收标准字符串列表', s('单条验收标准')),
        dueAt: { type: ['string', 'null'], description: '截止时间 ISO 字符串(传 null 清除)' },
      }, ['id', 'did']),
      body: ['name', 'description', 'required', 'acceptanceCriteria', 'dueAt'],
    }),

    rest('POST', '/api/workshop/projects/:id/deliverables/:did/waive', {
      name: 'aw_project_deliverable_waive',
      group: GROUP,
      description: 'owner 豁免某交付物（项目完成门豁免入口，reason 必填非空）。已验收(approved)或仍有待验收成果的交付物平台拒绝豁免。',
      inputSchema: obj({
        id: s('项目 id'),
        did: s('交付物 id'),
        reason: s('豁免理由(必填非空，落审计)', { minLength: 1 }),
      }, ['id', 'did', 'reason']),
      body: ['reason'],
    }),

    rest('GET', '/api/workshop/projects/:id/work-items', {
      name: 'aw_project_work_items',
      group: GROUP,
      description: '列出 Project 的全部工作项（含 state、channelId、deliverableId、dependsOn、当前 attempt 等）。',
      inputSchema: obj({ id: s('项目 id') }, ['id']),
      query: [],
    }),

    rest('GET', '/api/workshop/projects/:id/work-items/:wid', {
      name: 'aw_project_work_item_get',
      group: GROUP,
      description: '读取单个工作项详情行（主资源路径；执行链泳道详情另用 aw_project_observability）。',
      inputSchema: obj({ id: s('项目 id'), wid: s('工作项 id') }, ['id', 'wid']),
      query: [],
    }),

    rest('POST', '/api/workshop/projects/:id/work-items', {
      name: 'aw_project_work_item_add',
      group: GROUP,
      description: '新增工作项。zod 必填 deliverableId、channelId、title（均非空）；dependsOn/acceptanceCriteria 为字符串数组；execBudgetMinutes 1~1440。',
      inputSchema: obj({
        id: s('项目 id'),
        deliverableId: s('所属交付物 id(源码必填)'),
        channelId: s('执行该工作项的 Channel id(源码必填)'),
        title: s('工作项标题(必填)'),
        brief: s('工作项任务简报'),
        priority: n('优先级数值'),
        weight: n('权重(正数)', { exclusiveMinimum: 0 }),
        dependsOn: arr('前置工作项 id 列表', s('工作项 id')),
        acceptanceCriteria: arr('验收标准字符串列表', s('单条验收标准')),
        resultKey: s('产出结果键'),
        execBudgetMinutes: i('执行预算分钟数(正整数，最大 1440)', { minimum: 1, maximum: 1440 }),
        dedupeKey: s('去重键(防重复创建同语义工作项)'),
      }, ['id', 'deliverableId', 'channelId', 'title']),
      body: ['deliverableId', 'channelId', 'title', 'brief', 'priority', 'weight', 'dependsOn', 'acceptanceCriteria', 'resultKey', 'execBudgetMinutes', 'dedupeKey'],
    }),

    rest('PATCH', '/api/workshop/projects/:id/work-items/:wid', {
      name: 'aw_project_work_item_update',
      group: GROUP,
      description: '编辑工作项（仅 owner，DRAFT 态契约锁定前）。可改 title/brief/execBudgetMinutes/dependsOn/contract(可 null)/resultKey/priority。',
      inputSchema: obj({
        id: s('项目 id'),
        wid: s('工作项 id'),
        title: s('新标题(非空)'),
        brief: s('新任务简报'),
        execBudgetMinutes: n('执行预算分钟数(1~1440)', { minimum: 1, maximum: 1440 }),
        dependsOn: arr('前置工作项 id 列表', s('工作项 id')),
        contract: { type: ['object', 'null'], additionalProperties: true, description: '工作项契约对象(传 null 清除)' },
        resultKey: s('产出结果键(非空)'),
        priority: i('整数优先级'),
      }, ['id', 'wid']),
      body: ['title', 'brief', 'execBudgetMinutes', 'dependsOn', 'contract', 'resultKey', 'priority'],
    }),

    rest('POST', '/api/workshop/projects/:id/work-items/:wid/dispatch', {
      name: 'aw_project_work_item_dispatch',
      group: GROUP,
      description: '派发工作项到目标 Channel 执行（无需 body，内部传 {}）。依赖未就绪或状态不允许时由平台拒绝。',
      inputSchema: obj({ id: s('项目 id'), wid: s('工作项 id') }, ['id', 'wid']),
      bodyOf: () => ({}),
    }),

    rest('POST', '/api/workshop/projects/:id/work-items/:wid/retry', {
      name: 'aw_project_work_item_retry',
      group: GROUP,
      description: '重派工作项（仅 owner，无需 body，内部传 {}）。对 FAILED/CANCELED/已完成工作项发起新 attempt。',
      inputSchema: obj({ id: s('项目 id'), wid: s('工作项 id') }, ['id', 'wid']),
      bodyOf: () => ({}),
    }),

    rest('POST', '/api/workshop/projects/:id/work-items/:wid/cancel', {
      name: 'aw_project_work_item_cancel',
      group: GROUP,
      description: 'owner 取消工作项（reason 必填非空）。将工作项置 CANCELED、闭合当前 attempt 并级联取消对应任务树。已终结工作项幂等返回。',
      inputSchema: obj({
        id: s('项目 id'),
        wid: s('工作项 id'),
        reason: s('取消理由(必填非空，落审计)', { minLength: 1 }),
      }, ['id', 'wid', 'reason']),
      body: ['reason'],
    }),

    {
      name: 'aw_project_lifecycle',
      group: GROUP,
      risk: 'write',
      timeoutMs: 30000,
      description: 'Project 生命周期动作（映射 POST /projects/:id/<action>）：activate/pause/resume/complete/archive/continue/reconcile/terminate。continue 必传 message，terminate 必传 reason。',
      inputSchema: obj({
        id: s('项目 id'),
        action: en('生命周期动作(白名单，不含 kernel tick)', LIFECYCLE_ACTIONS),
        message: s('补充需求消息(action=continue 时必填，1~8000 字)'),
        clientMessageId: s('客户端幂等键(action=continue 可选，防重复投递)'),
        reason: s('终止理由(action=terminate 时必填，落审计)'),
      }, ['id', 'action']),
      routes: LIFECYCLE_ACTIONS.map(a => ({ method: 'POST', path: '/api/workshop/projects/:id/' + a })),
      run: async (args, rt) => {
        const a = args ?? {}
        if (!a.id || !LIFECYCLE_ACTIONS.includes(a.action)) {
          return fail(`非法 id 或 action（action 仅支持: ${LIFECYCLE_ACTIONS.join('|')}）`)
        }
        let body = {}
        if (a.action === 'continue') {
          const message = String(a.message ?? '').trim()
          if (!message) return fail('action=continue 必须提供非空 message')
          if (message.length > 8000) return fail('message 超过 8000 字上限')
          body = { message }
          if (a.clientMessageId !== undefined && a.clientMessageId !== '') body.clientMessageId = String(a.clientMessageId)
        }
        else if (a.action === 'terminate') {
          const reason = String(a.reason ?? '').trim()
          if (!reason) return fail('action=terminate 必须提供非空 reason（平台审计必填）')
          body = { reason }
        }
        const path = `/api/workshop/projects/${enc(a.id)}/${a.action}`
        const r = await rt.request('POST', path, { body, timeoutMs: 30000 })
        if (!r.ok) return fail(`POST ${path} → HTTP ${r.status}: ${r.message}`)
        return ok(r.data)
      },
    },

    rest('POST', '/api/workshop/projects/:id/kernel/tick', {
      name: 'aw_project_kernel_tick',
      group: GROUP,
      description: 'owner 手动推进编排内核单 tick（事件消费/reconcile/effects/watchdog 扫描，运维与验收跑通编排用）。内核未就绪返回 {ok:false, reason:KERNEL_NOT_INITIALIZED}。',
      inputSchema: obj({ id: s('项目 id') }, ['id']),
      bodyOf: () => ({}),
    }),

    rest('POST', '/api/workshop/projects/:id/plan/request-approval', {
      name: 'aw_project_plan_request_approval',
      group: GROUP,
      description: '提交项目计划审批申请（zod 必填 version 正整数、plan 计划对象）。创建计划审批记录，待 owner/审批人裁决后物化或生效。',
      inputSchema: obj({
        id: s('项目 id'),
        version: i('计划版本号(正整数)', { minimum: 1 }),
        plan: rec('计划内容对象(含交付物/工作项提案等)'),
      }, ['id', 'version', 'plan']),
      body: ['version', 'plan'],
    }),

    rest('GET', '/api/workshop/projects/:id/approvals', {
      name: 'aw_project_approvals',
      group: GROUP,
      description: '查询 Project 审批记录。query scope: pending(默认，仅待审批) 或 all(含已决策/过期/消费历史，倒序)。',
      inputSchema: obj({
        id: s('项目 id'),
        scope: en('审批范围：pending(默认) 或 all', ['pending', 'all']),
      }, ['id']),
      query: ['scope'],
    }),

    rest('POST', '/api/workshop/projects/:id/approvals/:aid/decide', {
      name: 'aw_project_approval_decide',
      group: GROUP,
      description: '裁决 Project 审批单（路径参数 aid；body 字段是 approve 布尔值，不是 approved，reason 可选）。以当前用户身份裁决并落审计。',
      inputSchema: obj({
        id: s('项目 id'),
        aid: s('审批记录 id'),
        approve: b('是否批准(true=批准，false=拒绝)'),
        reason: s('裁决理由(可选)'),
      }, ['id', 'aid', 'approve']),
      body: ['approve', 'reason'],
    }),

    rest('GET', '/api/workshop/projects/:id/observability', {
      name: 'aw_project_observability',
      group: GROUP,
      description: '获取 Project 执行工作台快照：项目/权限/摘要/Channel 泳道/交付物门/工作项 stage/route/kernel 一次返回。',
      inputSchema: obj({ id: s('项目 id') }, ['id']),
      query: [],
    }),

    rest('GET', '/api/workshop/projects/:id/report', {
      name: 'aw_project_report',
      group: GROUP,
      description: '获取 Project 一页纸周报指标（与数据库同源的交付物/工作项/验收统计）。',
      inputSchema: obj({ id: s('项目 id') }, ['id']),
      query: [],
    }),

    rest('GET', '/api/workshop/projects/:id/events', {
      name: 'aw_project_events',
      group: GROUP,
      description: '获取 Project 事件流列表（平台该项目下记录的事件序列，无额外 query 参数）。',
      inputSchema: obj({ id: s('项目 id') }, ['id']),
      query: [],
    }),

    rest('GET', '/api/workshop/projects/:id/ledger', {
      name: 'aw_project_ledger',
      group: GROUP,
      description: '获取 Project Progress Ledger 时间线尾部记录（query limit 默认 50）。',
      inputSchema: obj({
        id: s('项目 id'),
        limit: i('返回条数(默认 50)', { minimum: 1 }),
      }, ['id']),
      query: ['limit'],
    }),

    rest('GET', '/api/workshop/projects/:id/health', {
      name: 'aw_project_health',
      group: GROUP,
      description: '获取 Project HealthBoard（组件健康、effects 计数、计划版本与账本概览）。',
      inputSchema: obj({ id: s('项目 id') }, ['id']),
      query: [],
    }),

    rest('GET', '/api/workshop/projects/:id/snapshot', {
      name: 'aw_project_snapshot',
      group: GROUP,
      description: '获取 Project 只读聚合快照（项目核心状态与关联实体汇总）。',
      inputSchema: obj({ id: s('项目 id') }, ['id']),
      query: [],
    }),

    rest('GET', '/api/workshop/projects/:id/results', {
      name: 'aw_project_results',
      group: GROUP,
      description: '列出 Project 的成果（results）记录及各自状态（draft/submitted/reviewed/accepted/superseded 等）。',
      inputSchema: obj({ id: s('项目 id') }, ['id']),
      query: [],
    }),

    rest('POST', '/api/workshop/projects/:id/results/:rid/submit', {
      name: 'aw_project_result_submit',
      group: GROUP,
      description: '提交成果进入 L1 复核（路径 id、rid；body 字段均可选，传 title/summary/payload/evidence 等说明成果）。以当前用户 token 身份提交。',
      inputSchema: obj({
        id: s('项目 id'),
        rid: s('成果 id'),
        title: s('成果标题'),
        summary: s('成果摘要'),
        method: s('方法说明'),
        dataWindow: rec('数据时间窗(如 from/to)'),
        sampleCount: { type: ['integer', 'null'], minimum: 0, description: '样本数(非负整数或 null)' },
        confidence: { type: ['number', 'null'], minimum: 0, maximum: 1, description: '置信度 0~1(或 null)' },
        validityScope: s('有效适用范围说明'),
        payload: rec('成果负载数据'),
        evidence: arr('证据对象列表', rec('单条证据')),
        changeSummary: s('相对上一版的变更摘要'),
        openQuestions: s('遗留开放问题'),
      }, ['id', 'rid']),
      body: ['title', 'summary', 'method', 'dataWindow', 'sampleCount', 'confidence', 'validityScope', 'payload', 'evidence', 'changeSummary', 'openQuestions'],
    }),

    rest('POST', '/api/workshop/projects/:id/results/:rid/review', {
      name: 'aw_project_result_review',
      group: GROUP,
      description: 'L1 成果复核裁决（decision 必填：reviewed=复核通过 / rejected=驳回，reason 可选）。平台强制 SELF_APPROVAL_FORBIDDEN，L1 不得与提交人同人。',
      inputSchema: obj({
        id: s('项目 id'),
        rid: s('成果 id'),
        decision: en('复核决定：reviewed(通过) 或 rejected(驳回)', ['reviewed', 'rejected']),
        reason: s('复核意见/驳回原因(可选)'),
      }, ['id', 'rid', 'decision']),
      body: ['decision', 'reason'],
    }),

    rest('POST', '/api/workshop/projects/:id/results/:rid/request-acceptance', {
      name: 'aw_project_result_request_acceptance',
      group: GROUP,
      description: '为已复核(reviewed)成果发起 L2 验收请求（无需 body，内部传 {}），进入 owner 验收审批门。L1/L2 角色隔离由平台强制。',
      inputSchema: obj({ id: s('项目 id'), rid: s('成果 id') }, ['id', 'rid']),
      bodyOf: () => ({}),
    }),

    rest('POST', '/api/workshop/projects/:id/results/:rid/supersede', {
      name: 'aw_project_result_supersede',
      group: GROUP,
      description: '作废/取代某成果（reason 可选说明原因），用于提交新版本前关闭旧成果链。以当前用户身份执行并留痕。',
      inputSchema: obj({
        id: s('项目 id'),
        rid: s('成果 id'),
        reason: s('取代原因(可选)'),
      }, ['id', 'rid']),
      body: ['reason'],
    }),

    rest('GET', '/api/workshop/projects/:id/members', {
      name: 'aw_project_members',
      group: GROUP,
      description: '列出 Project 成员（owner/admin/成员可读；owner 隐式拥有全部权限）。',
      inputSchema: obj({ id: s('项目 id') }, ['id']),
      query: [],
    }),

    rest('POST', '/api/workshop/projects/:id/members', {
      name: 'aw_project_member_add',
      group: GROUP,
      description: '添加或更新 Project 成员（仅 owner；userId 必填，role 仅 viewer/approver 可选，默认 viewer）。重复添加不传 role 幂等不降级。',
      inputSchema: obj({
        id: s('项目 id'),
        userId: s('要添加的用户 id'),
        role: en('项目成员角色：viewer 或 approver', ['viewer', 'approver']),
      }, ['id', 'userId']),
      body: ['userId', 'role'],
    }),

    confirmed(rest('DELETE', '/api/workshop/projects/:id/members/:userId', {
      name: 'aw_project_member_remove',
      group: GROUP,
      description: '移除 Project 成员（仅 owner；不删除平台用户账号本身）。需 confirm:true 确认。',
      inputSchema: obj({
        id: s('项目 id'),
        userId: s('要移除的用户 id'),
        confirm: b('确认移除该成员(必须传 true)'),
      }, ['id', 'userId', 'confirm']),
    }), '移除项目成员'),

    rest('POST', '/api/workshop/projects/instantiate', {
      name: 'aw_project_instantiate',
      group: GROUP,
      description: '按蓝图一键实例化 Project（template 命名模板名与 blueprint 蓝图文档二选一必传，可带 nameOverride）。planApprovalRequired=false 直接 active，否则返回 pending_plan_approval。',
      inputSchema: obj({
        template: s('命名蓝图模板名(与 blueprint 二选一)'),
        blueprint: buildBlueprintDocSchema('内联蓝图文档(与 template 二选一)'),
        nameOverride: s('实例化项目名覆盖前缀(可选)'),
      }, []),
      body: ['template', 'blueprint', 'nameOverride'],
      timeoutMs: 60_000,
    }),

    rest('GET', '/api/workshop/project-blueprints', {
      name: 'aw_project_blueprints_list',
      group: GROUP,
      description: '列出当前用户可见的项目蓝图模板（owner 私有 + admin 全量），含 channels 键、objective 与 planApprovalRequired。',
      inputSchema: obj({}),
      query: [],
    }),

    rest('POST', '/api/workshop/project-blueprints', {
      name: 'aw_project_blueprints_create',
      group: GROUP,
      description: '命名保存/覆盖项目蓝图模板（body: name 模板名必填，blueprint 蓝图文档必填；同名同 owner 覆盖，admin 可覆盖任意）。保存后供 aw_project_instantiate 用 template 引用。',
      inputSchema: obj({
        name: s('蓝图模板名(必填)'),
        blueprint: buildBlueprintDocSchema('蓝图文档(name/objective/channels/plan 必填)'),
      }, ['name', 'blueprint']),
      body: ['name', 'blueprint'],
    }),
  ]

  return tools
}
