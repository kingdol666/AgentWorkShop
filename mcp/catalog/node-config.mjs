/**
 * mcp/catalog/node-config.mjs —— DAQ 数采 / DCW 写控 / 工艺参数映射配置工具(Job B)。
 * 纯 Node ESM、零别名依赖;全部经平台 REST,权限/限界/审批/审计由平台原生执行。
 */
import { obj, s, n, i, b, en, arr, sub, rec, needConfirm, rest } from './helpers.mjs'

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

const transformSchema = sub('数据语义标定钩子(linear 时 scale 非 0;kind=none 透传)', {
  kind: en('换算方式', ['none', 'linear']),
  scale: n('线性斜率'),
  offset: n('线性截距'),
}, ['kind'])

const conversionSchema = sub('PLC 标准转换模式(工程量 ↔ 原始值线性换算)', {
  mode: en('转换模式', ['float32', 'int16-scaled', 'int32-scaled']),
  byteOrder: en('字节序', ['big', 'little', 'wordSwap']),
  engMin: n('工程量程下限(int16/int32-scaled 必填)'),
  engMax: n('工程量程上限'),
  rawMin: n('原始值下限'),
  rawMax: n('原始值上限'),
}, ['mode'])

const deviceBindProps = {
  id: s('节点 id'),
  deviceId: { type: ['string', 'null'], description: '排他绑定单个设备孪生 id;传 null 解绑(与 deviceIds 二选一)' },
  deviceIds: arr('多对多整体设定绑定设备 id 数组(传数组时优先于 deviceId,全量替换)', s('设备孪生 id')),
}

export function buildNodeConfigTools() {
  return [
    // ── DAQ 数采(group: nodes) ──
    rest('GET', '/api/workshop/daq', {
      name: 'aw_daq_list',
      group: 'nodes',
      risk: 'read',
      description: '列出 DAQ 数采节点与采集总控状态(GET /daq 快照,含 controller/nodes/drivers/templates/meta/infra)。可选 lineId 在客户端过滤 nodes,其它字段原样保留。',
      inputSchema: obj({ lineId: s('可选:按产线 id 过滤返回的 nodes(客户端过滤,不改服务端数据)') }),
      query: [],
      map: (data, a) => {
        if (!a?.lineId || !data || typeof data !== 'object') return data
        const nodes = Array.isArray(data.nodes) ? data.nodes.filter(n => (n.lineId ?? '') === a.lineId) : []
        return { ...data, nodes, filteredLineId: a.lineId, filteredNodeCount: nodes.length }
      },
    }),
    rest('GET', '/api/workshop/daq/:id', {
      name: 'aw_daq_get',
      group: 'nodes',
      risk: 'read',
      description: '获取单个 DAQ 数采节点详情(返回 {node},含驱动/量程/预警带/采样间隔/启停;需本线 readonly)。',
      inputSchema: obj({ id: s('DAQ 节点 id(dn-...)') }, ['id']),
    }),
    rest('PATCH', '/api/workshop/daq/:id', {
      name: 'aw_daq_update',
      group: 'nodes',
      risk: 'write',
      description: '编辑 DAQ 节点参数(需本线 operate)。driver/driverConfig 仅 admin 可改,割接真实设备前先停线/快照并核对量程与单位;min/max 是安全量程,warnLow/warnHigh 是预警限;不支持改 templateRef。',
      inputSchema: obj({
        id: s('DAQ 节点 id'),
        name: s('节点名称'),
        driver: s('驱动类型(仅 admin 可改,如 modbus-tcp/opcua/mqtt/http/mock)'),
        driverConfig: rec('驱动连接配置(仅 admin 可改;值限 string/number/boolean;割接前须停线快照核对落点)'),
        transform: transformSchema,
        unit: s('工程单位'),
        decimals: i('小数位数(0-4)'),
        min: n('安全量程下限'),
        max: n('安全量程上限'),
        warnLow: n('预警下限(null 清除预警)'),
        warnHigh: n('预警上限(null 清除预警)'),
        metricRules: rec('节点级派生指标阈值覆盖(键须在模板 metrics 内,值在节点量程内)'),
        intervalMs: n('采样间隔 ms(null 跟随全局)'),
        publishIntervalMs: n('WS 实时下发间隔 ms(null 跟随全局,0 每帧)'),
        enabled: b('是否启用该节点采集'),
        posX: n('场景坐标 X'),
        posZ: n('场景坐标 Z'),
        lineId: s('所属产线 id(空字符串解除挂载)'),
        semantics: s('节点级采集语义备注(覆盖模板说明)'),
        chamber: s('腔室/设备标签'),
        unitPath: s('层级路径标签'),
      }, ['id']),
      body: ['name', 'driver', 'driverConfig', 'transform', 'unit', 'decimals', 'min', 'max', 'warnLow', 'warnHigh', 'metricRules', 'intervalMs', 'publishIntervalMs', 'enabled', 'posX', 'posZ', 'lineId', 'semantics', 'chamber', 'unitPath'],
    }),
    withConfirm(rest('DELETE', '/api/workshop/daq/:id', {
      name: 'aw_daq_delete',
      group: 'nodes',
      risk: 'destructive',
      description: '删除 DAQ 数采节点(需本线 operate)。会级联清理该节点的 Agent 绑定与配方监控窗口(绑定设备本身不受影响),不可恢复。必须 confirm:true。',
      inputSchema: obj({
        id: s('DAQ 节点 id'),
        confirm: b('确认删除该数采节点请传 true'),
      }, ['id', 'confirm']),
    }), '删除 DAQ 数采节点'),
    rest('POST', '/api/workshop/daq/:id/test', {
      name: 'aw_daq_test',
      group: 'nodes',
      risk: 'write',
      description: '用节点已保存的驱动参数做连接测试(返回 {test};只读探测不落库,但会真实建连设备/端点;需本线 readonly)。',
      inputSchema: obj({ id: s('DAQ 节点 id') }, ['id']),
      body: [],
      timeoutMs: 60000,
    }),
    rest('POST', '/api/workshop/daq/test-driver', {
      name: 'aw_daq_test_driver',
      group: 'nodes',
      risk: 'admin',
      description: 'DAQ 驱动连接预检(仅 admin/editor,建连读一次不落库)。driverConfig 值限原始标量 string/number/boolean。环回/私网 HTTP 预检受 SSRF 保护:仅服务端 env AW_TEST_DRIVER_ALLOW_PRIVATE=1 放行(仅限隔离测试环境开启),调用方自填 allowPrivateHost 无效。',
      inputSchema: obj({
        driver: s('驱动类型(必填,如 modbus-tcp/opcua/mqtt/http/mock)'),
        driverConfig: rec('驱动连接配置(值限 string/number/boolean 原始标量;不允许嵌套对象)'),
      }, ['driver']),
      body: ['driver', 'driverConfig'],
      timeoutMs: 60000,
    }),
    rest('GET', '/api/workshop/daq/:id/frames', {
      name: 'aw_daq_frames',
      group: 'nodes',
      risk: 'read',
      description: '查询 DAQ 节点多形态帧历史元数据(向量/图像;返回 {frames} 含 metrics/meta/contentUrl,不含图像像素本体;需本线 readonly)。',
      inputSchema: obj({
        id: s('DAQ 节点 id(或 MES 桥接帧命名空间 id)'),
        from: n('起始时间 epoch ms'),
        to: n('结束时间 epoch ms'),
        limit: i('返回帧数(默认 100,上限 1000)'),
        kind: en('帧类型过滤', ['vector', 'image']),
      }, ['id']),
      query: ['from', 'to', 'limit', 'kind'],
    }),
    rest('GET', '/api/workshop/daq/export', {
      name: 'aw_daq_export',
      group: 'nodes',
      risk: 'read',
      description: '查询当前用户可见的 DAQ 导出任务台账(JSON:{jobs, count},新→旧,含任务状态与产物清单描述;不下载二进制)。产物 CSV/manifest 文件下载请用平台 export-file 下载接口。',
      inputSchema: obj({ limit: i('返回任务条数(默认 50)') }),
      query: ['limit'],
    }),
    rest('GET', '/api/workshop/daq/storage', {
      name: 'aw_daq_storage',
      group: 'nodes',
      risk: 'read',
      description: '查询时序库存储运维概览(只读 JSON:{retention, layout},含原始/聚合/逐产线保留期与聚合水位)。',
      inputSchema: obj(),
    }),
    rest('GET', '/api/workshop/daq/alarms', {
      name: 'aw_daq_alarms',
      group: 'nodes',
      risk: 'read',
      description: '查询 DAQ 报警列表(返回 {alarms},已按可见产线过滤;scope=open 未确认(默认)或 all 含已确认历史,limit 上限 500)。',
      inputSchema: obj({
        scope: en('报警范围:open 未确认(默认)/all 全部', ['open', 'all']),
        limit: i('返回条数(1-500,默认 100)'),
      }),
      query: ['scope', 'limit'],
    }),
    rest('POST', '/api/workshop/daq/alarms/:id/ack', {
      name: 'aw_daq_alarm_ack',
      group: 'nodes',
      risk: 'write',
      description: '确认一条 DAQ 报警(需该报警所属产线 operate 权限;记录 acked_by/acked_at 裁决留痕,返回 {acked, id})。',
      inputSchema: obj({ id: s('报警 id') }, ['id']),
      body: [],
    }),
    rest('POST', '/api/workshop/daq/:id/bind', {
      name: 'aw_daq_device_bind',
      group: 'nodes',
      risk: 'write',
      description: '绑定/解绑 DAQ 节点与设备孪生(需本线 operate)。传 deviceId 排他绑定(null 解绑)或 deviceIds 数组多对多全量设定;绑定后通道值实时回写设备 telemetry。',
      inputSchema: obj(deviceBindProps, ['id']),
      body: ['deviceId', 'deviceIds'],
    }),

    // ── DCW 写控(group: nodes) ──
    rest('GET', '/api/workshop/dcw/:id', {
      name: 'aw_dcw_get',
      group: 'nodes',
      risk: 'read',
      description: '获取单个 DCW 写控节点详情(返回 {node},含量程/stepLimit/writeLockSeconds/holdIntervalMs/当前设定与回读值;需本线 readonly)。',
      inputSchema: obj({ id: s('DCW 控制节点 id(dw-...)') }, ['id']),
    }),
    rest('PATCH', '/api/workshop/dcw/:id', {
      name: 'aw_dcw_update',
      group: 'nodes',
      risk: 'write',
      description: '编辑 DCW 写控节点(需本线 operate)。driver/driverConfig/transform/min/max/decimals/stepLimit/writeLockSeconds/lineId 仅 admin;手动改限界/步幅用 min/max/stepLimit 等且不得超物理安全约束。',
      inputSchema: obj({
        id: s('DCW 节点 id'),
        name: s('节点名称(operate 可改)'),
        driver: s('驱动类型(仅 admin)'),
        driverConfig: rec('驱动落点与连接配置(仅 admin;决定往哪个设备写,割接前必须停线快照核对)'),
        transform: transformSchema,
        holdIntervalMs: n('保写心跳间隔 ms(null 不自动保写;仅手动下发)'),
        holdObserve: sub('transport-ack 保写观测证实声明(null 清除,回到回读证实口径)', {
          daqId: s('观测 DAQ 节点 id'),
          tolerance: n('容差'),
          timeoutMs: n('超时 ms'),
        }, ['daqId']),
        readIntervalMs: n('周期读间隔 ms(null 网关默认,0 关闭周期读)'),
        unit: s('工程单位(注意非 admin 也受 operate 约束)'),
        decimals: i('小数位(仅 admin)'),
        min: n('工艺安全量程下限(仅 admin;写入硬校验)'),
        max: n('工艺安全量程上限(仅 admin;写入硬校验)'),
        enabled: b('是否启用节点(operate 可改)'),
        posX: n('场景坐标 X'),
        posZ: n('场景坐标 Z'),
        lineId: s('所属产线 id(仅 admin;换线需对新产线也有 operate)'),
        semantics: s('工艺语义备注(operate 可改)'),
        writeLockSeconds: n('写后保持锁窗秒数(仅 admin,最小 60s 在线锁生效)'),
        stepLimit: n('单次控制步长上限(仅 admin;null 清除回安全默认,探索期无界写入会被拒)'),
      }, ['id']),
      body: ['name', 'driver', 'driverConfig', 'transform', 'holdIntervalMs', 'holdObserve', 'readIntervalMs', 'unit', 'decimals', 'min', 'max', 'enabled', 'posX', 'posZ', 'lineId', 'semantics', 'writeLockSeconds', 'stepLimit'],
    }),
    withConfirm(rest('DELETE', '/api/workshop/dcw/:id', {
      name: 'aw_dcw_delete',
      group: 'nodes',
      risk: 'destructive',
      description: '删除 DCW 写控节点(仅 admin)。会级联清理参数映射与 Agent 绑定,不可恢复;approvalGate 开启时返回 202 {pending:true,requestId},批准后携 approvalId 重放。必须 confirm:true。',
      inputSchema: obj({
        id: s('DCW 节点 id'),
        approvalId: s('审批批准后的 approvalId(通过 query 传递,approvalGate 开启且已批准时填)'),
        confirm: b('确认删除该写控节点请传 true'),
      }, ['id', 'confirm']),
      query: ['approvalId'],
    }), '删除 DCW 写控节点'),
    rest('POST', '/api/workshop/dcw/:id/test', {
      name: 'aw_dcw_test',
      group: 'nodes',
      risk: 'write',
      description: '对存量 DCW 写控节点做驱动连接测试(返回 {test};会真实触发驱动交互,需本线 operate 权限)。',
      inputSchema: obj({ id: s('DCW 节点 id') }, ['id']),
      body: [],
      timeoutMs: 60000,
    }),
    rest('POST', '/api/workshop/dcw/test-driver', {
      name: 'aw_dcw_test_driver',
      group: 'nodes',
      risk: 'admin',
      description: 'DCW 驱动连接预检(仅 admin/editor;按 driverConfig 试写/连接测试原语,不落库)。driverConfig 值限标量;私网/环回预检受 SSRF 保护,仅服务端 env AW_TEST_DRIVER_ALLOW_PRIVATE=1 放行(仅隔离测试环境开)。',
      inputSchema: obj({
        driver: s('写控驱动类型(必填,如 modbus-tcp/opcua/mqtt/http/mock/mes-rest)'),
        driverConfig: rec('驱动连接配置(值限 string/number/boolean 原始标量)'),
      }, ['driver']),
      body: ['driver', 'driverConfig'],
      timeoutMs: 60000,
    }),
    rest('GET', '/api/workshop/dcw/journal', {
      name: 'aw_dcw_journal',
      group: 'nodes',
      risk: 'read',
      description: '查询 DCW 参数变更账本/写审计 journal(V6 审计面,append-only)。返回 {anchors, count, total, hasMore, nextCursor};游标 before_at 与 before_id 必须成对提供。',
      inputSchema: obj({
        lineId: s('按产线 id 过滤(需本线 readonly)'),
        nodeId: s('按控制节点 id 过滤'),
        source: s('按写来源过滤(如 manual/agent/recipe/rollback)'),
        limit: i('页大小(默认 100,上限 500)'),
        before_at: s('分页游标时间(须与 before_id 同时提供)'),
        before_id: s('分页游标锚点 id(须与 before_at 同时提供)'),
      }),
      query: ['lineId', 'nodeId', 'source', 'limit', 'before_at', 'before_id'],
    }),
    withConfirm(rest('POST', '/api/workshop/dcw/journal/node/:nodeId/rollback', {
      name: 'aw_dcw_rollback',
      group: 'nodes',
      risk: 'write',
      description: '节点级单步回退(需 admin/editor):回退经平台 write 咽喉继承量程/联锁/步长门控并入册。body.to 指定锚点 id,缺省取最近稳定锚 prevValue;须 confirm:true。',
      inputSchema: obj({
        nodeId: s('目标 DCW 控制节点 id'),
        to: s('可选:回退目标 journal 锚点 anchorId(不传则撤销最近一步,回到最近稳定锚 prevValue)'),
        confirm: b('确认执行节点回退写请传 true'),
      }, ['nodeId', 'confirm']),
      body: ['to'],
      timeoutMs: 60000,
    }), '执行 DCW 节点回退写', 'write'),
    rest('POST', '/api/workshop/dcw/controller', {
      name: 'aw_dcw_controller',
      group: 'nodes',
      risk: 'admin',
      description: '写控制网关总控(仅 admin):action 必填 start/stop/pause/resume。可能返回 HTTP 202 {pending:true,requestId} 表示挂起等待审批(并非已执行),批准后携 approvalId 重放;成功返回 {controller}。',
      inputSchema: obj({
        action: en('总控动作(start 启动/stop 停止/pause 暂停/resume 恢复)', ['start', 'stop', 'pause', 'resume']),
        approvalId: s('可选:审批批准后的 approvalId(approvalGate 重放用)'),
      }, ['action']),
      body: ['action', 'approvalId'],
      timeoutMs: 60000,
    }),
    rest('POST', '/api/workshop/dcw/:id/bind', {
      name: 'aw_dcw_device_bind',
      group: 'nodes',
      risk: 'write',
      description: '绑定/解绑 DCW 节点与设备孪生(需本线 operate)。传 deviceId 排他绑定(null 解绑)或 deviceIds 数组多对多整体设定,返回 {node}。',
      inputSchema: obj(deviceBindProps, ['id']),
      body: ['deviceId', 'deviceIds'],
    }),

    // ── 工艺参数映射(group: nodes) ──
    rest('POST', '/api/workshop/dcw/params', {
      name: 'aw_param_create',
      group: 'nodes',
      risk: 'write',
      description: '创建工艺参数映射(需目标线/执行节点所属线 operate)。路径一传 nodeId 映射既有 DCW 节点;路径二传 access+lineId 按 conversion 自动建执行节点。注意 nodeId 是 DCW 节点 id。',
      inputSchema: obj({
        nodeId: s('目标 DCW 执行节点 id(路径一;与 access 二选一)'),
        access: sub('接入规格(路径二:连接+寄存器+conversion 自动建执行节点)', {
          driver: en('驱动类别(默认 modbus-tcp)', ['modbus-tcp', 'modbus-rtu']),
          host: s('设备地址 PLC/网关 IP'),
          port: i('端口(modbus-tcp 默认 502)'),
          unitId: i('从站地址(默认 1)'),
          register: i('保持寄存器地址(4xxxx)'),
          conversion: conversionSchema,
        }, ['host', 'register', 'conversion']),
        lineId: s('access 路径新执行节点挂载的产线 id'),
        key: s('参数键(产线内唯一;缺省由模板/名称派生)'),
        name: s('参数显示名称'),
        desc: s('参数描述(影响什么工艺量)'),
        templateRef: s('语义模板引用'),
        unit: s('工程单位'),
        decimals: i('小数位数'),
        min: n('参数基准下限(null 不额外约束;受节点安全量程交集约束)'),
        max: n('参数基准上限(null 不额外约束)'),
        conversion: conversionSchema,
        stepLimit: n('参数默认单步变化上限(null 跟随节点默认)'),
      }),
      body: ['key', 'name', 'desc', 'templateRef', 'unit', 'decimals', 'min', 'max', 'nodeId', 'access', 'lineId', 'conversion', 'stepLimit'],
    }),
    rest('PATCH', '/api/workshop/dcw/params/:id', {
      name: 'aw_param_update',
      group: 'nodes',
      risk: 'write',
      description: '编辑工艺参数映射语义面与基准限界(需执行节点所属线 operate)。这是改工艺参数上下限(min/max)与单步限幅(stepLimit)的核心工具;nodeId 映射目标不可变(换绑请删建),限界与节点/产品/配方层取交集。',
      inputSchema: obj({
        id: s('参数映射 id(pp-...,注意不是 DCW 节点 id)'),
        key: s('参数键(产线内唯一,不可与其它参数冲突)'),
        name: s('参数显示名称'),
        desc: s('参数工艺描述'),
        templateRef: s('语义模板引用(不可空字符串)'),
        unit: s('工程单位'),
        decimals: i('小数位数(0-4)'),
        min: n('参数基准下限(null 不约束;仅收窄有效交集)'),
        max: n('参数基准上限(null 不约束;不得宽于节点安全量程)'),
        conversion: conversionSchema,
        stepLimit: n('参数层单步变化上限(null 清除覆盖回到节点默认)'),
      }, ['id']),
      body: ['key', 'name', 'desc', 'templateRef', 'unit', 'decimals', 'min', 'max', 'conversion', 'stepLimit'],
    }),
    withConfirm(rest('DELETE', '/api/workshop/dcw/params/:id', {
      name: 'aw_param_delete',
      group: 'nodes',
      risk: 'destructive',
      description: '删除工艺参数映射语义面(需执行节点所属线 operate)。仅删参数映射行,底层 DCW 执行节点不受影响;必须 confirm:true。',
      inputSchema: obj({
        id: s('参数映射 id(pp-...)'),
        confirm: b('确认删除该参数映射请传 true'),
      }, ['id', 'confirm']),
    }), '删除工艺参数映射'),
  ]
}
