/**
 * mcp/catalog/mes-config.mjs —— MES REST 映射/模板/凭据引用/数据集工具(Job B,group 'mes')。
 * 纯 Node ESM、零别名依赖,全部走平台 REST。
 * 说明:不封装 POST /api/workshop/mes/bridge(aw_mes_bridge)——该端点会把历史数据真实写入平台 TSDB
 * (数据面写,需 operate 且 10 次/60s 频控),不在本次固定工具清单内,避免模型误触批量写库。
 * 注意路由源码事实:PUT 凭据端点是 /api/workshop/mes/secrets(index.put.ts,body {ref, value}),
 * 并非 /mes/secrets/:ref;只有 DELETE 走 :ref 路径参数。
 */
import { obj, s, n, i, b, en, sub, rec, needConfirm, rest } from './helpers.mjs'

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

export function buildMesConfigTools() {
  return [
    rest('POST', '/api/workshop/dcw/mes-test-read', {
      name: 'aw_mes_test_read',
      group: 'mes',
      risk: 'admin',
      description: 'MES REST 映射试读预检(仅 admin/editor)。按 driverConfig.readMap 实读一次 mes-rest 驱动,返回 {ok, eng, ts, latencyMs, message};私网/环回放行只认服务端 env AW_TEST_DRIVER_ALLOW_PRIVATE=1。',
      inputSchema: obj({
        driverConfig: rec('mes-rest 驱动配置(readMap 需含路径/响应映射;readMap/historyMap 对象服务端兼容或先字符串化,建议字符串化 JSON)'),
        domain: sub('试读工程量程域(缺省 min=0,max=100)', {
          min: n('量程下限'),
          max: n('量程上限'),
        }),
      }),
      body: ['driverConfig', 'domain'],
      timeoutMs: 60000,
    }),
    rest('GET', '/api/workshop/mes/points', {
      name: 'aw_mes_points',
      group: 'mes',
      risk: 'read',
      description: '获取 MES 调试台可见点位目录(返回 {points, count};仅含当前用户可读产线上的 mes-rest 节点,跨线与孤儿点位不可见;服务端忽略 query)。',
      inputSchema: obj(),
      query: [],
    }),
    rest('GET', '/api/workshop/mes/templates', {
      name: 'aw_mes_templates',
      group: 'mes',
      risk: 'read',
      description: '列出 MES 映射模板库目录(返回 {templates, count};仅模板元数据:路径骨架/参数/格式能力位,不含任何凭据或节点配置)。',
      inputSchema: obj(),
      query: [],
    }),
    rest('POST', '/api/workshop/mes/templates', {
      name: 'aw_mes_template_create',
      group: 'mes',
      risk: 'write',
      description: '应用 MES 映射模板生成 driverConfig 片段(纯函数:不联网、不落盘、不含凭据明文,只写 secretRef 引用名)。返回可直接 PATCH 到 mes-rest 节点的 driverConfig 与接入 notes。',
      inputSchema: obj({
        template_id: s('模板 id(GET /api/workshop/mes/templates 可查,如 rest-scalar)'),
        baseUrl: s('MES 服务根地址(必填,http/https;内网地址需同时开 allowPrivateHost)'),
        tag: s('点位/标签编码(必填,替换路径中的 {tag} 占位)'),
        pathPrefix: s('业务路径前缀(缺省按模板内置,如 /api)'),
        secretRef: s('凭据引用名(零明文;运行时从凭据仓/env 解析 token)'),
        authType: en('认证方式', ['bearer', 'header', 'none']),
        authHeaderName: s('authType=header 时的自定义请求头名'),
        allowPrivateHost: b('是否允许内网/私有网段 MES 地址(SSRF 防护默认拒绝私网)'),
        dictionaryPath: s('响应内字段字典路径(可选,写入 read/history response.dictionaryPath)'),
        rateLimitPerSec: n('每秒请求限速覆盖(>0 生效)'),
        maxConcurrent: n('最大并发数覆盖(>0 生效)'),
      }, ['template_id', 'baseUrl', 'tag']),
      body: ['template_id', 'baseUrl', 'tag', 'pathPrefix', 'secretRef', 'authType', 'authHeaderName', 'allowPrivateHost', 'dictionaryPath', 'rateLimitPerSec', 'maxConcurrent'],
    }),
    rest('POST', '/api/workshop/mes/preview', {
      name: 'aw_mes_preview',
      group: 'mes',
      risk: 'read',
      description: 'MES 点位取数预览(返回结构化统计+≤3 行采样+字段字典+脱敏请求回显;窗 ≤7 天、行 ≤5000、频控 30 次/60s)。from/to 缺省取最近 1 小时(ISO 时间)。',
      inputSchema: obj({
        node_id: s('目标 mes-rest 节点 id(必填)'),
        from: s('起始时间 ISO 字符串(缺省为当前时间前 1 小时)'),
        to: s('结束时间 ISO 字符串(缺省为当前时间)'),
        max_rows: i('最大拉取行数护栏(上限 5000)'),
      }, ['node_id']),
      body: ['node_id', 'from', 'to', 'max_rows'],
      timeoutMs: 60000,
    }),
    rest('GET', '/api/workshop/mes/secrets', {
      name: 'aw_mes_secrets_list',
      group: 'mes',
      risk: 'read',
      description: '列出 MES 运行时凭据引用(仅 admin)。返回 {refs:[{ref, updatedAt, updatedBy}], count}——只回引用名与更新时间,服务端永不返回 value 明文。',
      inputSchema: obj(),
      query: [],
    }),
    rest('PUT', '/api/workshop/mes/secrets', {
      name: 'aw_mes_secret_put',
      group: 'mes',
      risk: 'admin',
      description: '写入/轮换 MES 运行时凭据(仅 admin;body 为 {ref, value},value 永不回显)。用于 mes-rest 驱动 secretRef 凭据托管以避免明文写在 driverConfig;解析优先级 env AW_MES_<REF>_TOKEN > 本凭据仓 > 设置 mes.secret.<ref>。',
      inputSchema: obj({
        ref: s('凭据引用名(1-200 字符,与节点 driverConfig.secretRef 对应)'),
        value: s('凭据 token 明文值(1-65536 字符,仅本次传输写入服务端加密/存储仓,不回显)'),
      }, ['ref', 'value']),
      body: ['ref', 'value'],
    }),
    withConfirm(rest('DELETE', '/api/workshop/mes/secrets/:ref', {
      name: 'aw_mes_secret_delete',
      group: 'mes',
      risk: 'destructive',
      description: '删除 MES 运行时凭据引用(仅 admin)。删除后该 secretRef 按无凭据处理(env AW_MES_<REF>_TOKEN 环境变量覆盖仍优先);引用不存在返回 404。必须 confirm:true。',
      inputSchema: obj({
        ref: s('要删除的凭据引用名'),
        confirm: b('确认删除该凭据引用请传 true'),
      }, ['ref', 'confirm']),
    }), '删除 MES 运行时凭据引用'),
    rest('GET', '/api/workshop/mes/datasets', {
      name: 'aw_mes_datasets',
      group: 'mes',
      risk: 'read',
      description: '查询 MES 数据集台账(返回 {datasets, count}:id/nodeId/lineId/时间窗/行数/状态/错误摘要;仅含本用户可读产线或本人创建的数据集,不暴露绝对文件内容)。',
      inputSchema: obj(),
      query: [],
    }),
    rest('POST', '/api/workshop/dcw/mes-hook-test', {
      name: 'aw_mes_hook_test',
      group: 'mes',
      risk: 'admin',
      description: 'MES 历史拉通与数据钩子试运行(仅 admin,非纯只读!)。实拉 historyMap 最近窗口(默认30min,上限1440min)≤50行历史;requestHook 仅校验构造;若配 dataHook 会在服务端子进程真实执行该 JS 并把产物落盘到隔离目录。',
      inputSchema: obj({
        driverConfig: rec('mes-rest 驱动配置(必须含 historyMap;可含 dataHook / requestHook 代码)'),
        param: { description: '传给 requestHook/dataHook 的参数(任意 JSON 类型)' },
        node_id: s('试运行节点标识(仅允许字母数字下划线短横,产物目录名据此清洗隔离;缺省 test-node)'),
        window_minutes: n('历史试拉窗口分钟(默认 30,范围 1~1440)'),
      }, ['driverConfig']),
      body: ['driverConfig', 'param', 'node_id', 'window_minutes'],
      timeoutMs: 120000,
    }),
  ]
}
