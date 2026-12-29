/**
 * mcp/catalog/line-config.mjs —— 产线 / 产品 / 配方与批次 / 优化记录配置工具(Job B)。
 * 纯 Node ESM、零别名依赖;全部经 rt.request 走平台 REST,平台权限/限界/HITL/审计原生生效。
 */
import { obj, s, i, b, en, arr, sub, rec, omit, enc, ok, fail, needConfirm, rest } from './helpers.mjs'

function withConfirm(tool, label, risk = 'destructive') {
  return {
    ...tool,
    risk,
    run: async (args, rt) => {
      const guard = needConfirm(args, label)
      if (guard) return guard
      return tool.run(args, rt)
    },
  }
}

const linePermMode = desc => ({
  type: ['string', 'null'],
  enum: ['readonly', 'operate', 'manager', null],
  description: desc,
})

export function buildLineConfigTools() {
  return [
    // ── 产线(group: lines) ──
    rest('GET', '/api/workshop/dcw/lines/:id', {
      name: 'aw_line_get',
      group: 'lines',
      risk: 'read',
      description: '获取单条产线详情与运行状态(返回 {line, state},含 simulated/controlMode/活动批次;需本线只读权限)。',
      inputSchema: obj({ id: s('产线 id(ln-...)') }, ['id']),
    }),
    rest('PATCH', '/api/workshop/dcw/lines/:id', {
      name: 'aw_line_update',
      group: 'lines',
      risk: 'write',
      description: '编辑产线(需本线 manager/admin)。simulated:true 常用来标记测试/模拟线;controlMode 改为 auto(或 observe 放开)必须在 body 传 confirm:true,否则报 MODE_CONFIRM_REQUIRED。',
      inputSchema: obj({
        id: s('产线 id'),
        name: s('产线名称'),
        color: s('光晕色 Hex(如 #3aa0ff)'),
        description: s('产线描述'),
        simulated: b('是否模拟产线(测试/模拟线标记;V2/V3 测试写硬门要求 simulated=true)'),
        simSceneId: s('模拟器场景 id(诊断展示字段)'),
        controlMode: en('线级控制总闸:manual 强制审批/auto 按绑定 mode/observe 观察', ['auto', 'manual', 'observe']),
        confirm: b('显式确认放开控制模式(manual→auto 或 observe 放开时须传 true,随 body 透传平台)'),
      }, ['id']),
      body: ['name', 'color', 'description', 'simulated', 'simSceneId', 'controlMode', 'confirm'],
      keepConfirm: true,
    }),
    withConfirm(rest('DELETE', '/api/workshop/dcw/lines/:id', {
      name: 'aw_line_delete',
      group: 'lines',
      description: '删除产线(需本线 manager;purge 仅 admin)。默认停线并仅解绑节点/产品/配方、保留历史;purge:true 会连带删除本线全部子节点(含绑定)、产品、配方,不可恢复!必须 confirm:true。',
      inputSchema: obj({
        id: s('产线 id'),
        purge: b('是否级联清理本线节点/产品/配方(默认 false 仅解绑;true 强烈破坏性,连带删除且不可恢复)'),
        confirm: b('确认删除产线请显式传 true'),
      }, ['id', 'confirm']),
      queryOf: a => (a.purge === undefined ? {} : { purge: a.purge === true || a.purge === '1' || a.purge === 'true' ? '1' : '0' }),
    }), '删除产线(尤其 purge 级联清理不可恢复)'),

    rest('GET', '/api/workshop/dcw/lines/:id/permissions', {
      name: 'aw_line_permissions_get',
      group: 'lines',
      risk: 'read',
      description: '查询产线授权清单(返回本线信息、全部用户及各自 readonly/operate/manager 档位;需本线 manager 或 admin)。',
      inputSchema: obj({ id: s('产线 id') }, ['id']),
    }),
    rest('PUT', '/api/workshop/dcw/lines/:id/permissions', {
      name: 'aw_line_permissions_put',
      group: 'lines',
      risk: 'write',
      description: '设置用户在本产线的权限(需本线 manager/admin)。单用户传 userId+mode 或批量传 grants 数组;mode 传 null 撤销;manager 档仅 admin 可授,非 admin 不能改自己权限。',
      inputSchema: obj({
        id: s('产线 id'),
        userId: s('目标用户 id(与 grants 二选一;grants 优先)'),
        mode: linePermMode('授权档位:readonly/operate/manager 或 null(撤销)'),
        grants: arr('批量授权项数组(非空;每项 userId 必填,mode 为档位或 null 撤销)', sub('授权项', {
          userId: s('目标用户 id'),
          mode: linePermMode('readonly/operate/manager 或 null 撤销'),
        }, ['userId'])),
      }, ['id']),
      body: ['userId', 'mode', 'grants'],
    }),

    // ── 产品(group: recipes) ──
    rest('GET', '/api/workshop/dcw', {
      name: 'aw_product_list',
      group: 'recipes',
      risk: 'read',
      description: '列出产品(从 GET /api/workshop/dcw 聚合快照提取 products,支持可选 lineId 过滤;返回 {products, count};服务端已按可见产线过滤)。',
      inputSchema: obj({ lineId: s('可选:按产线 id 过滤(客户端过滤)') }),
      query: [],
      map: (data, a) => {
        const all = Array.isArray(data?.products) ? data.products : []
        const products = a?.lineId ? all.filter(p => (p.lineId ?? '') === a.lineId) : all
        return { products, count: products.length }
      },
    }),
    rest('PATCH', '/api/workshop/dcw/products/:id', {
      name: 'aw_product_update',
      group: 'recipes',
      risk: 'write',
      description: '编辑产品名称/描述/归属产线/产品级参数限界 paramLimits(需本线 operate)。产品 paramLimits 是四层限界之一,仅可收窄其它层且不可放宽节点安全量程。',
      inputSchema: obj({
        id: s('产品 id'),
        name: s('产品名称'),
        description: s('产品描述'),
        lineId: s('所属产线 id(换线会级联更新旗下配方 lineId)'),
        paramLimits: rec('产品级参数限界字典:键为工艺参数 key,值为 { min?, max? }(仅可收窄)'),
      }, ['id']),
      body: ['name', 'description', 'lineId', 'paramLimits'],
    }),
    withConfirm(rest('DELETE', '/api/workshop/dcw/products/:id', {
      name: 'aw_product_delete',
      group: 'recipes',
      risk: 'destructive',
      description: '删除产品(需本线 operate)。若产品正作为本线活动批次产品则 409 拒绝(须先停线)。必须显式传 confirm:true 确认。',
      inputSchema: obj({
        id: s('产品 id'),
        confirm: b('确认删除请传 true'),
      }, ['id', 'confirm']),
    }), '删除产品'),

    // ── 配方与批次(group: recipes) ──
    rest('GET', '/api/workshop/dcw/recipes/:id/versions', {
      name: 'aw_recipe_versions',
      group: 'recipes',
      risk: 'read',
      description: '查询配方参数版本历史(旧→新,尾行为当前版;每条含 version/at/actorName/description/params;需本线 readonly)。',
      inputSchema: obj({ id: s('配方 id(rc-...)') }, ['id']),
    }),
    rest('POST', '/api/workshop/dcw/recipes/:id/apply', {
      name: 'aw_recipe_apply',
      group: 'recipes',
      risk: 'write',
      description: '一键下发配方创建批次并逐参数写(需本线 operate)。走平台写治理/四层限界/HITL 审批闸,不保证免审即时落机;approvalGate 开启时返回 {pending:true,requestId},批准后携 approvalId 重放。',
      inputSchema: obj({
        id: s('配方 id'),
        approvalId: s('审批通过后回填的 approvalId/请求 id(重放已批准下发用)'),
        reason: s('下发理由(写入审计与归因)'),
        recovery: b('漂移恢复模式:true 表示按活动批次冻结基线恢复设定(需当前处于漂移态且快照未变)'),
        runId: s('recovery 模式核对的活动批次 id(防陈旧确认)'),
        expectedCheckedAt: s('recovery 模式核对的漂移检查时间戳(防陈旧确认)'),
      }, ['id']),
      body: ['approvalId', 'reason', 'recovery', 'runId', 'expectedCheckedAt'],
      timeoutMs: 120000,
    }),
    {
      name: 'aw_recipe_revert',
      group: 'recipes',
      risk: 'write',
      description: '回退配方参数到指定历史版本(version)或最近良好版本(toLastGood=true),生成新版本非破坏。version 与 toLastGood 至少传一(需本线 operate)。',
      inputSchema: obj({
        id: s('配方 id'),
        version: i('目标历史版本号(与 toLastGood 至少传一)'),
        toLastGood: b('是否回退到最近已知良好版本(与 version 至少传一)'),
        reason: s('回退原因(记入版本账本描述)'),
      }, ['id']),
      routes: [{ method: 'POST', path: '/api/workshop/dcw/recipes/:id/revert' }],
      run: async (args, rt) => {
        const a = args ?? {}
        if (!a.id) return fail('缺少路径参数 id')
        if (a.version == null && a.toLastGood !== true) return fail('需提供 version(历史版本号)或 toLastGood=true(至少传一)')
        const body = omit(a, 'id', 'confirm')
        try {
          const r = await rt.request('POST', `/api/workshop/dcw/recipes/${enc(a.id)}/revert`, { body, timeoutMs: 30000 })
          if (!r.ok) return fail(`POST /api/workshop/dcw/recipes/${enc(a.id)}/revert → HTTP ${r.status}: ${r.message}`)
          return ok(r.data)
        }
        catch (err) {
          return fail(`aw_recipe_revert 调用异常: ${err?.message ?? String(err)}`)
        }
      },
    },
    rest('POST', '/api/workshop/dcw/recipes/:id/rollback-good', {
      name: 'aw_recipe_rollback_good',
      group: 'recipes',
      risk: 'write',
      description: '基准恢复:重新下发该配方 lastGood 已知良好批次冻结的参数集(需本线 operate)。逐参数经平台写咽喉与治理,返回逐项 outcomes(可能部分受频控/审批限制)。',
      inputSchema: obj({ id: s('配方 id') }, ['id']),
      body: [],
      timeoutMs: 120000,
    }),
    withConfirm(rest('DELETE', '/api/workshop/dcw/recipes/:id', {
      name: 'aw_recipe_delete',
      group: 'recipes',
      risk: 'destructive',
      description: '删除配方定义(需本线 operate;仍有未关闭活动批次则 409 须先停线/关批次)。仅删配方行,历史批次/样本/AML 数据集与模型均保留。必须 confirm:true。',
      inputSchema: obj({
        id: s('配方 id'),
        confirm: b('确认删除配方请传 true'),
      }, ['id', 'confirm']),
    }), '删除配方'),
    rest('GET', '/api/workshop/dcw/runs', {
      name: 'aw_runs_list',
      group: 'recipes',
      risk: 'read',
      description: '列出生产批次列表({runs})。服务端按调用者产线授权过滤全部批次;可选 lineId/limit 在本工具内做客户端过滤截取。',
      inputSchema: obj({
        lineId: s('可选:按产线 id 过滤(客户端过滤)'),
        limit: i('可选:最多返回条数(按平台返回顺序截取前 N 条)'),
      }),
      query: [],
      map: (data, a) => {
        const all = Array.isArray(data?.runs) ? data.runs : []
        const matched = a?.lineId ? all.filter(r => (r.lineId ?? '') === a.lineId) : all
        const lim = a?.limit !== undefined && Number.isFinite(Number(a.limit)) ? Math.max(1, Math.floor(Number(a.limit))) : null
        const runs = lim ? matched.slice(0, lim) : matched
        return { runs, count: runs.length, totalMatched: matched.length }
      },
    }),
    rest('GET', '/api/workshop/dcw/runs/:id/data', {
      name: 'aw_run_data',
      group: 'recipes',
      risk: 'read',
      description: '获取批次窗口数据视图(返回 {run, daq, writes}:批次信息、窗口内数采汇总 latest/avg/min/max/cnt 与写历史;需本线 readonly)。',
      inputSchema: obj({ id: s('批次 run id') }, ['id']),
      timeoutMs: 60000,
    }),
    rest('POST', '/api/workshop/dcw/runs/:id/close', {
      name: 'aw_run_close',
      group: 'recipes',
      risk: 'write',
      description: '关闭生产批次(结束数据隔离窗口,需本线 operate)。关闭批次用于配方批次完结与 AML 数据集构建前置;关窗后历史样本与写记录仍保留可查。',
      inputSchema: obj({ id: s('批次 run id') }, ['id']),
      body: [],
    }),

    // ── 优化记录(group: recipes) ──
    rest('GET', '/api/workshop/dcw/optimizations', {
      name: 'aw_optimizations_list',
      group: 'recipes',
      risk: 'read',
      description: '查询 Agent 优化记录(返回 {records};query 支持 lineId/recipeId/nodeId/status/agentId/limit,limit 上限 500 默认 100;需只读权限)。',
      inputSchema: obj({
        lineId: s('按产线 id 过滤'),
        recipeId: s('按配方 id 过滤'),
        nodeId: s('按控制节点 id 过滤'),
        status: s('按记录状态过滤(如 open/closed 等平台状态)'),
        agentId: s('按 Agent id 过滤'),
        limit: i('返回条数上限(最大 500,默认 100)'),
      }),
      query: ['lineId', 'recipeId', 'nodeId', 'status', 'agentId', 'limit'],
    }),
    rest('GET', '/api/workshop/dcw/optimizations/:id', {
      name: 'aw_optimization_get',
      group: 'recipes',
      risk: 'read',
      description: '获取单条优化记录详情(含 judge 判定与指标快照全文;需记录所属产线 readonly 权限)。',
      inputSchema: obj({ id: s('优化记录 id') }, ['id']),
    }),
    withConfirm(rest('POST', '/api/workshop/dcw/optimizations/:id/rollback', {
      name: 'aw_optimization_rollback',
      group: 'recipes',
      risk: 'write',
      description: '执行优化记录回退(把参数写回该记录 from 值,需 admin/editor)。approvalGate 开启时返回 202 {pending:true,requestId},批准后携 approvalId 重放。须 confirm:true。',
      inputSchema: obj({
        id: s('优化记录 id'),
        approvalId: s('双人复核批准后的 approvalId(可选)'),
        confirm: b('确认执行参数回退写请传 true'),
      }, ['id', 'confirm']),
      body: ['approvalId'],
      timeoutMs: 120000,
    }), '执行优化记录回退', 'write'),
  ]
}
