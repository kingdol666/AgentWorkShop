/**
 * mcp/catalog/aml-tools.mjs —— AML 数据集/训练作业/模型/建模计划(group: 'aml')、
 * 3D 场景设备资产孪生(group: 'twins')与本体写生命周期(group: 'ontology')。
 * 字段严格对照 server/api/workshop/aml/**、device-twins/**、ontology/** 及 aml/spec.ts zod。
 */
import {
  arr,
  b,
  en,
  i,
  n,
  needConfirm,
  obj,
  rec,
  rest,
  s,
  sub,
} from './helpers.mjs'

const AML_GROUP = 'aml'
const TWINS_GROUP = 'twins'
const ONTOLOGY_GROUP = 'ontology'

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

function datasetSpecFields() {
  return {
    lineId: s('产线 id(必填；数据集隔离三元组之一)'),
    productId: s('产品 id(必填；与产线/配方严格对应防串味)'),
    recipeId: s('配方 id(必填；隔离三元组之一)'),
    runIds: arr('指定批次 id 列表(可选，≤200 个；缺省=该配方全部已完结批次)', s('批次 id'), { maxItems: 200 }),
    nodes: arr('节点角色定义(2~64 个，至少含 1 个 target)', sub('数据集节点角色', {
      nodeId: s('平台数采/控制节点 id'),
      role: en('角色：control=可控输入(未来轨迹已知) / feature=仅历史特征 / target=预测目标', ['control', 'feature', 'target']),
    }, ['nodeId', 'role']), { minItems: 2, maxItems: 64 }),
    fromMs: i('时间窗起点(epoch 毫秒时间戳，非负整数)', { minimum: 0 }),
    toMs: i('时间窗终点(epoch 毫秒时间戳，非负整数)', { minimum: 0 }),
    beatMs: i('对齐节拍毫秒(必填，1000~3600000；与数采查询下限一致 ≥1000)', { minimum: 1000, maximum: 3600000 }),
    window: sub('滑动窗口步数(必填)', {
      historySteps: i('历史窗口步数(1~2048)', { minimum: 1, maximum: 2048 }),
      horizonSteps: i('预测视野步数(1~512)', { minimum: 1, maximum: 512 }),
    }, ['historySteps', 'horizonSteps']),
    cleaning: sub('数据清洗参数(可选)', {
      hampelK: i('Hampel 异常值滤波窗口半径(0=关闭，0~100)', { minimum: 0, maximum: 100 }),
      maxInterpMs: i('短缺口线性插值上限毫秒(≥0)', { minimum: 0 }),
      maxDropRatio: n('单批次缺失率超过即整批丢弃(0~1)', { minimum: 0, maximum: 1 }),
    }),
    split: sub('数据集划分(必填；valRatio+testRatio 须 ≤0.9 以保留 train 切分)', {
      valRatio: n('验证集比例(0~0.8)', { minimum: 0, maximum: 0.8 }),
      testRatio: n('测试集比例(0~0.8)', { minimum: 0, maximum: 0.8 }),
      seed: i('随机划分种子(整数)'),
    }, ['valRatio', 'testRatio', 'seed']),
    purpose: en('数据集用途(必填)：mpc_surrogate=代理模型 / quality_predict=质量预测 / virtual_metrology=软测量', ['mpc_surrogate', 'quality_predict', 'virtual_metrology']),
    note: s('数据集备注(≤2000 字)', { maxLength: 2000 }),
  }
}

const DATASET_REQUIRED = ['lineId', 'productId', 'recipeId', 'nodes', 'beatMs', 'window', 'split', 'purpose']

const SCENE_TWIN_PREFIX = '3D 场景中的设备外观/资产孪生（非 PLC 协议模拟器；PLC 模拟器用 aw_sim_*，物理模型 Provider 用 aw_aml_twin_providers）。'

const telemetryValuesDesc = '遥测键值对象(仅扁平 number 有限值/string≤512/boolean，≤64 键，键长≤64)'

/** 本体状态写工具不暴露在外置用户身份 MCP 面(无 channel 上下文,引用面/HITL 治理不生效;写走 aw_agent_tool_invoke)。 */
const ONTOLOGY_STATE_WRITE_TOOLS = new Set([
  'aw_ontology_draft_create',
  'aw_ontology_draft_update',
  'aw_ontology_draft_delete',
  'aw_ontology_draft_publish',
])

export function buildAmlTools() {
  const list = [
    // ===================== AML 数据集 =====================
    rest('GET', '/api/workshop/aml/datasets', {
      name: 'aw_aml_datasets',
      group: AML_GROUP,
      risk: 'read',
      description: '列出 AML 数据集快照（按产线可见性过滤，limit 上限 200）。可选 query: lineId、productId、recipeId。返回 { datasets }。',
      inputSchema: obj({
        lineId: s('按产线 id 过滤(可选)'),
        productId: s('按产品 id 过滤(可选)'),
        recipeId: s('按配方 id 过滤(可选)'),
      }, []),
      query: ['lineId', 'productId', 'recipeId'],
    }),

    rest('POST', '/api/workshop/aml/datasets', {
      name: 'aw_aml_dataset_create',
      group: AML_GROUP,
      risk: 'write',
      description: '同步构建 AML 数据集快照(需产线 readonly)。必填 lineId/productId/recipeId、nodes(含target)、beatMs(≥1000)、window、split(比例和≤0.9)、purpose；要求 beat 网格连续覆盖与已完结批次。',
      inputSchema: obj(datasetSpecFields(), DATASET_REQUIRED),
      body: Object.keys(datasetSpecFields()),
      timeoutMs: 120_000,
    }),

    rest('GET', '/api/workshop/aml/datasets/:id', {
      name: 'aw_aml_dataset_get',
      group: AML_GROUP,
      risk: 'read',
      description: '获取 AML 数据集详情（元数据行 + 实体目录装载信息、manifest/spec/report）。需该产线 readonly 权限。',
      inputSchema: obj({ id: s('数据集 id') }, ['id']),
      query: [],
    }),

    rest('GET', '/api/workshop/aml/datasets/:id/preview', {
      name: 'aw_aml_dataset_preview',
      group: AML_GROUP,
      risk: 'read',
      description: '预览 AML 数据集目标/特征序列（最多 512 窗抽样，画图用）。query: node(可选，默认首个 target)、limit(16~512，默认 256)。',
      inputSchema: obj({
        id: s('数据集 id'),
        node: s('节点 id(可选，须属于该数据集 target/feature/control 节点)'),
        limit: i('抽样窗口上限(16~512，默认 256)', { minimum: 16, maximum: 512 }),
      }, ['id']),
      query: ['node', 'limit'],
    }),

    rest('PATCH', '/api/workshop/aml/datasets/:id', {
      name: 'aw_aml_dataset_update',
      group: AML_GROUP,
      risk: 'write',
      description: '更新数据集元数据备注（body: note，≤2000 字）。实体数据与 sha256 不可变；需 admin/editor 角色 + 产线 operate 权限。',
      inputSchema: obj({
        id: s('数据集 id'),
        note: s('数据集备注(≤2000 字)', { maxLength: 2000 }),
      }, ['id']),
      body: ['note'],
    }),

    confirmed(rest('DELETE', '/api/workshop/aml/datasets/:id', {
      name: 'aw_aml_dataset_delete',
      group: AML_GROUP,
      description: '删除 AML 数据集元数据行与实体目录（需 admin/editor + 产线 operate）。被实验或模型引用时拒绝删除(409)以保护可复现性。需 confirm:true。',
      inputSchema: obj({
        id: s('数据集 id'),
        confirm: b('确认删除该数据集(必须传 true)'),
      }, ['id', 'confirm']),
    }), '删除 AML 数据集'),

    // ===================== AML 训练作业 =====================
    rest('GET', '/api/workshop/aml/jobs', {
      name: 'aw_aml_jobs',
      group: AML_GROUP,
      risk: 'read',
      description: '列出 AML 训练作业（按产线可见性过滤，limit 100）。可选 query: status(如 queued/training/succeeded/failed/canceled)、datasetId。返回 { jobs }。',
      inputSchema: obj({
        status: s('按作业状态过滤(可选)'),
        datasetId: s('按数据集 id 过滤(可选)'),
      }, []),
      query: ['status', 'datasetId'],
    }),

    rest('POST', '/api/workshop/aml/jobs', {
      name: 'aw_aml_job_create',
      group: AML_GROUP,
      risk: 'write',
      description: '提交 AML 训练作业（datasetId 必填；需产线 operate 权限）。可传 jobKind/purpose/params/seed/budget 或内联 train.py 代码 code(≤500KB，需 admin/editor)；返回 { job }。',
      inputSchema: obj({
        datasetId: s('训练数据集 id(必填)'),
        purpose: en('建模用途', ['mpc_surrogate', 'quality_predict']),
        jobKind: en('作业类型(默认 supervised；hybrid_residual 无 code 时用平台内置混合训练器)', ['supervised', 'physics_calibration', 'hybrid_residual', 'uncertainty_calibration']),
        parentExperimentId: s('父实验 id(谱系追溯，可选)'),
        changeNote: s('本次实验变更说明'),
        params: rec('训练超参数键值(如 epochs/lr 等，透传训练器)'),
        seed: n('随机种子数值'),
        budget: rec('训练预算配置(如 { maxExperiments: 5 })'),
        code: s('内联 train.py 代码(≤512000 字符；仅 admin/editor 可提交；不传用平台内置训练器)'),
        trainerRef: en('内置训练器引用(可选)', ['linear_arx@1', 'static_response@1']),
        sceneId: s('关联场景 id(混合孪生谱系，可选)'),
        sceneVersion: s('场景版本(可选)'),
        objectiveId: s('优化目标 id(可选)'),
        physicsSpec: rec('物理先验/校准规格(Hybrid Twin 字段，可选)'),
        twinSnapshot: rec('孪生快照配置(可选)'),
        objectiveProfile: rec('目标剖面配置(可选)'),
        providerId: s('物理模型 Provider id(可选)'),
        providerVersion: s('Provider 版本(可选)'),
        providerHash: s('Provider 哈希(可选)'),
        providerGeneration: i('Provider 代数(整数，可选)'),
        processModelSpec: rec('过程模型规格(可选)'),
        modelName: s('产出模型显示名(可选)'),
        modelDescription: s('产出模型描述(可选)'),
      }, ['datasetId']),
      body: ['datasetId', 'purpose', 'jobKind', 'parentExperimentId', 'changeNote', 'params', 'seed', 'budget', 'code', 'trainerRef', 'sceneId', 'sceneVersion', 'objectiveId', 'physicsSpec', 'twinSnapshot', 'objectiveProfile', 'providerId', 'providerVersion', 'providerHash', 'providerGeneration', 'processModelSpec', 'modelName', 'modelDescription'],
      timeoutMs: 60_000,
    }),

    rest('GET', '/api/workshop/aml/jobs/:id', {
      name: 'aw_aml_job_get',
      group: AML_GROUP,
      risk: 'read',
      description: '获取 AML 训练作业详情（含 job 行、解析后的 metrics 与门禁 gates 报告）。需数据集所属产线 readonly 权限。',
      inputSchema: obj({ id: s('训练作业 id') }, ['id']),
      query: [],
    }),

    rest('GET', '/api/workshop/aml/jobs/:id/logs', {
      name: 'aw_aml_job_logs',
      group: AML_GROUP,
      risk: 'read',
      description: '尾随 AML 作业运行日志（活跃作业读内存环，终态读 run.log）。query lines 默认 80（10~500）。需产线 readonly。',
      inputSchema: obj({
        id: s('训练作业 id'),
        lines: i('尾随日志行数(10~500，默认 80)', { minimum: 10, maximum: 500 }),
      }, ['id']),
      query: ['lines'],
    }),

    rest('POST', '/api/workshop/aml/jobs/:id/cancel', {
      name: 'aw_aml_job_cancel',
      group: AML_GROUP,
      risk: 'write',
      description: '取消排队中或运行中的 AML 训练作业（需产线 operate 权限；无需 body）。返回 { ok }。',
      inputSchema: obj({ id: s('训练作业 id') }, ['id']),
      bodyOf: () => ({}),
    }),

    rest('POST', '/api/workshop/aml/jobs/:id/retry', {
      name: 'aw_aml_job_retry',
      group: AML_GROUP,
      risk: 'write',
      description: '重试失败/中断的 AML 作业（平台限制 retry_count<2；需产线 operate 权限；无需 body）。返回 { job }。',
      inputSchema: obj({ id: s('训练作业 id') }, ['id']),
      bodyOf: () => ({}),
    }),

    confirmed(rest('DELETE', '/api/workshop/aml/jobs/:id', {
      name: 'aw_aml_job_delete',
      group: AML_GROUP,
      description: '删除 AML 作业及其级联实验记录与实体目录（需 admin/editor + 产线 operate）。运行中须先 cancel；已产出模型的作业拒绝删除(409)。需 confirm:true。',
      inputSchema: obj({
        id: s('训练作业 id'),
        confirm: b('确认删除该作业(必须传 true)'),
      }, ['id', 'confirm']),
    }), '删除 AML 训练作业'),

    // ===================== AML 模型详情与推理 =====================
    rest('GET', '/api/workshop/aml/models/:id', {
      name: 'aw_aml_model_get',
      group: AML_GROUP,
      risk: 'read',
      description: '获取单个 AML 模型详情（含 stage、datasetId、指标与元数据）。需模型所属数据集产线 readonly 权限；列表用 legacy aw_model_list。',
      inputSchema: obj({ id: s('模型 id') }, ['id']),
      query: [],
    }),

    rest('PATCH', '/api/workshop/aml/models/:id', {
      name: 'aw_aml_model_update',
      group: AML_GROUP,
      risk: 'write',
      description: '更新 AML 模型元数据（note/label/description，需 admin/editor + 产线 operate）。阶段晋升/退役不走此接口，须用 legacy aw_model_promote。',
      inputSchema: obj({
        id: s('模型 id'),
        note: s('模型备注(≤2000 字)'),
        label: s('模型显示名称'),
        description: s('模型描述'),
      }, ['id']),
      body: ['note', 'label', 'description'],
    }),

    rest('POST', '/api/workshop/aml/models/:id/predict', {
      name: 'aw_aml_model_predict',
      group: AML_GROUP,
      risk: 'write',
      description: '用指定 AML 模型做 what-if 预测（只读推理不写产线，需产线 readonly）。body: history 二维数组(行数=historySteps)、controls 未来控制序列(可选)、steps(可选)。存根模型不可预测。',
      inputSchema: obj({
        id: s('模型 id'),
        history: arr('历史输入序列(二维数组：[historySteps 行][特征维列] 数值)', arr('单拍特征向量', n('数值'))),
        controls: arr('未来控制输入轨迹(二维数组，形状按模型 io 要求，可选)', arr('单步控制向量', n('数值'))),
        steps: i('预测步数(可选，按模型 horizon 约束)'),
      }, ['id']),
      body: ['history', 'controls', 'steps'],
      timeoutMs: 60_000,
    }),

    confirmed(rest('DELETE', '/api/workshop/aml/models/:id', {
      name: 'aw_aml_model_delete',
      group: AML_GROUP,
      description: '删除 AML 模型元数据与实体目录（需 admin/editor + 产线 operate）。production 阶段模型拒绝直接删除须先退役；被 Channel/训练计划等引用时拒绝。需 confirm:true。',
      inputSchema: obj({
        id: s('模型 id'),
        confirm: b('确认删除该模型(必须传 true)'),
      }, ['id', 'confirm']),
    }), '删除 AML 模型'),

    // ===================== 建模计划与 AML 环境/目录只读 =====================
    rest('GET', '/api/workshop/aml/training-plans', {
      name: 'aw_aml_training_plans',
      group: AML_GROUP,
      risk: 'read',
      description: '列出 AML 建模任务（training-plans，按产线可见性过滤），返回 { plans }。',
      inputSchema: obj({}),
      query: [],
    }),

    rest('POST', '/api/workshop/aml/training-plans', {
      name: 'aw_aml_training_plan_create',
      group: AML_GROUP,
      risk: 'write',
      description: '创建 AML 建模任务（需 admin/editor + 产线 operate）。必填 name/lineId/productId/recipeId/datasetSpec（datasetSpec 字段须满足数据集规格 schema）；strategy=auto/manual。',
      inputSchema: obj({
        name: s('建模任务名称(1~120 字)', { minLength: 1, maxLength: 120 }),
        lineId: s('产线 id(必填)'),
        productId: s('产品 id(必填)'),
        recipeId: s('配方 id(必填)'),
        datasetSpec: rec('数据集规格对象(须含 lineId/productId/recipeId/nodes/beatMs/window/split/purpose，服务端 parseDatasetSpec 校验)'),
        sceneId: s('关联场景 id(可选)'),
        sceneVersion: s('场景版本(可选)'),
        objectiveId: s('优化目标 id(可选)'),
        purpose: en('建模用途(mpc_surrogate/quality_predict)', ['mpc_surrogate', 'quality_predict']),
        strategy: en('训练策略：auto=新批次自动修正训练(需已固化 trainingSpec)；manual=仅手动触发', ['auto', 'manual']),
        trainingSpec: rec('物理训练规格 PhysicsSpec(可选)'),
        modelNamePrefix: s('产出模型名前缀(≤80 字)'),
        params: rec('训练参数键值(可选)'),
        seed: i('随机种子(整数，可选)'),
        minIntervalSec: i('自动训练最小间隔秒数(≥60)', { minimum: 60 }),
      }, ['name', 'lineId', 'productId', 'recipeId', 'datasetSpec']),
      body: ['name', 'lineId', 'productId', 'recipeId', 'datasetSpec', 'sceneId', 'sceneVersion', 'objectiveId', 'purpose', 'strategy', 'trainingSpec', 'modelNamePrefix', 'params', 'seed', 'minIntervalSec'],
    }),

    rest('POST', '/api/workshop/aml/training-plans/:id/train', {
      name: 'aw_aml_training_plan_train',
      group: AML_GROUP,
      risk: 'write',
      timeoutMs: 120_000,
      description: '立即触发一次建模任务修正训练（需 admin/editor + 产线 operate；无需 body）。构建新数据集并提交训练作业，返回 { jobId, datasetId, rowCount, ... }。',
      inputSchema: obj({ id: s('建模任务(training-plan) id') }, ['id']),
      bodyOf: () => ({}),
    }),

    rest('GET', '/api/workshop/aml', {
      name: 'aw_aml_overview',
      group: AML_GROUP,
      risk: 'read',
      description: '获取 AML 平台概览：运行时状态、Python/uv/venv 环境自检与磁盘预检、数据集/模型/production 计数及近期记录。登录即可读。',
      inputSchema: obj({}),
      query: [],
    }),

    rest('GET', '/api/workshop/aml/twin/providers', {
      name: 'aw_aml_twin_providers',
      group: AML_GROUP,
      risk: 'read',
      description: '只读查询物理/混合孪生 Provider 目录（twin-provider.v1）及场景包、求解器适配器；传 providerId 时附健康检查。query: providerId/version/includeDraining/includeRetired。',
      inputSchema: obj({
        providerId: s('指定 Provider id 查询详情与健康(可选)'),
        version: s('指定 Provider 版本(可选)'),
        includeDraining: b('是否包含 draining 状态 Provider(可选)'),
        includeRetired: b('是否包含 retired 状态 Provider(可选)'),
      }, []),
      query: ['providerId', 'version', 'includeDraining', 'includeRetired'],
    }),

    rest('GET', '/api/workshop/aml/experiments', {
      name: 'aw_aml_experiments',
      group: AML_GROUP,
      risk: 'read',
      description: '查询指定数据集下的 AML 实验排行榜（query datasetId 源码必填，缺省报 422；需产线 readonly）。返回 { experiments }（含谱系、metrics、gates，最多 100 条）。',
      inputSchema: obj({
        datasetId: s('数据集 id(必填 query)'),
      }, ['datasetId']),
      query: ['datasetId'],
    }),

    rest('GET', '/api/workshop/aml/entities', {
      name: 'aw_aml_entities',
      group: AML_GROUP,
      risk: 'read',
      description: '只读对账 AML 元数据与磁盘实体目录（返回两侧计数与差异清单：entity_missing/orphan_dir/contract_missing 等），用于排查"列表在但打不开"。',
      inputSchema: obj({}),
      query: [],
    }),

    // ===================== 3D 场景设备资产孪生(group: twins) =====================
    rest('GET', '/api/workshop/device-twins', {
      name: 'aw_scene_twin_list',
      group: TWINS_GROUP,
      risk: 'read',
      description: `${SCENE_TWIN_PREFIX}查询设备资产孪生列表（按可见工作区过滤，返回 { twins }）；query workspaceId 可选，可先用 aw_workspaces_list 查工作区。`,
      inputSchema: obj({
        workspaceId: s('按工作区 id 过滤(可选)'),
      }, []),
      query: ['workspaceId'],
    }),

    rest('POST', '/api/workshop/device-twins', {
      name: 'aw_scene_twin_create',
      group: TWINS_GROUP,
      risk: 'write',
      description: `${SCENE_TWIN_PREFIX}创建场景设备资产(name 必填)，可带 modelRef/workspaceId/kind/controls/telemetry 与 3D 落点 posX/posZ/rotationY/scale；需资产管理权限。`,
      inputSchema: obj({
        name: s('设备资产名称(必填非空)'),
        modelRef: s('3D 模型引用标识(可选)'),
        workspaceId: s('所属工作区 id(可选，空为默认工作区)'),
        kind: en('资产类别(device 默认/environment/asset/daq)', ['device', 'environment', 'asset', 'daq']),
        controls: arr('声明支持的操控指令名列表', s('指令名')),
        telemetry: rec(telemetryValuesDesc + '(可选，缺省 {})'),
        posX: n('场景 X 坐标(可选)'),
        posZ: n('场景 Z 坐标(可选)'),
        rotationY: n('绕 Y 旋转角(可选)'),
        scale: n('缩放系数(正数，可选)', { exclusiveMinimum: 0 }),
      }, ['name']),
      body: ['name', 'modelRef', 'workspaceId', 'kind', 'controls', 'telemetry', 'posX', 'posZ', 'rotationY', 'scale'],
    }),

    rest('PATCH', '/api/workshop/device-twins/:id', {
      name: 'aw_scene_twin_update',
      group: TWINS_GROUP,
      risk: 'write',
      description: `${SCENE_TWIN_PREFIX}更新名称/模型引用或 3D 落点 transform(posX/posZ/rotationY/scale)；源码 PATCH 仅支持这 6 个字段，需资产管理权限。`,
      inputSchema: obj({
        id: s('设备资产孪生 id'),
        name: s('新名称'),
        modelRef: s('新模型引用'),
        posX: n('场景 X 坐标'),
        posZ: n('场景 Z 坐标'),
        rotationY: n('绕 Y 旋转角'),
        scale: n('缩放系数(>0)', { exclusiveMinimum: 0 }),
      }, ['id']),
      body: ['name', 'modelRef', 'posX', 'posZ', 'rotationY', 'scale'],
    }),

    confirmed(rest('DELETE', '/api/workshop/device-twins/:id', {
      name: 'aw_scene_twin_delete',
      group: TWINS_GROUP,
      description: `${SCENE_TWIN_PREFIX}删除该设备资产并级联解绑其关联的 DAQ/DCW 节点绑定(不删除节点本身)；需资产管理权限与 confirm:true。`,
      inputSchema: obj({
        id: s('设备资产孪生 id'),
        confirm: b('确认删除该设备资产(必须传 true)'),
      }, ['id', 'confirm']),
    }), '删除 3D 场景设备资产'),

    rest('POST', '/api/workshop/device-twins/:id/control', {
      name: 'aw_scene_twin_control',
      group: TWINS_GROUP,
      risk: 'write',
      description: `${SCENE_TWIN_PREFIX}向该资产下发模拟域指令(body: command 必填 1~128 字，args 可选对象)；作用于资产孪生状态，非物理 PLC 写控；需资产管理权限。`,
      inputSchema: obj({
        id: s('设备资产孪生 id'),
        command: s('指令名(必填，1~128 字符)', { minLength: 1, maxLength: 128 }),
        args: rec('指令参数对象(可选，必须为对象不能是数组)'),
      }, ['id', 'command']),
      body: ['command', 'args'],
    }),

    rest('POST', '/api/workshop/device-twins/:id/telemetry', {
      name: 'aw_scene_twin_telemetry',
      group: TWINS_GROUP,
      risk: 'write',
      description: `${SCENE_TWIN_PREFIX}推送设备资产遥测值并返回派生 state(body: telemetry 必填扁平对象)；值仅支持有限 number/string≤512/boolean，≤64 键。`,
      inputSchema: obj({
        id: s('设备资产孪生 id'),
        telemetry: rec(telemetryValuesDesc + '(必填)'),
      }, ['id', 'telemetry']),
      body: ['telemetry'],
    }),

    // ===================== 本体写生命周期(group: ontology) =====================
    rest('GET', '/api/workshop/ontology', {
      name: 'aw_ontology_list',
      group: ONTOLOGY_GROUP,
      risk: 'read',
      description: '查询本体清单与当前用户可见的草稿概览。query 可选 lineId(给定时校验产线 readonly)、productId、ontologyId(过滤草稿)。返回 { ontologies, drafts }。',
      inputSchema: obj({
        lineId: s('按产线 id 过滤本体(可选；给定时需该线 readonly)'),
        productId: s('按产品 id 过滤本体(可选)'),
        ontologyId: s('按本体 id 过滤草稿概览(可选)'),
      }, []),
      query: ['lineId', 'productId', 'ontologyId'],
    }),

    rest('POST', '/api/workshop/ontology', {
      name: 'aw_ontology_draft_create',
      group: ONTOLOGY_GROUP,
      risk: 'write',
      description: '创建本体草稿（需 admin/editor 角色 + 产线 operate 权限）。必填 ontologyId(形如 ont-pva-line01)、lineId；cloneFromVersion 为布尔值(true=从已发布版克隆)；单活跃草稿冲突返回 409。',
      inputSchema: obj({
        ontologyId: s('本体 id(必填，形如 ont-pva-line01)'),
        lineId: s('所属产线 id(必填，需 operate 权限)'),
        productId: s('关联产品 id(可选，缺省空串)'),
        name: s('草稿名称(可选)'),
        cloneFromVersion: b('是否从当前已发布版本克隆(true=克隆，false/缺省新建空白草稿)'),
      }, ['ontologyId', 'lineId']),
      body: ['ontologyId', 'lineId', 'productId', 'name', 'cloneFromVersion'],
    }),

    rest('GET', '/api/workshop/ontology/drafts/:draftId', {
      name: 'aw_ontology_draft_get',
      group: ONTOLOGY_GROUP,
      risk: 'read',
      description: '读取本体草稿详情（返回 draft 含乐观锁 rev、完整 doc、validation 与 bindings 报告）。修改草稿前先调本工具取 rev 与 doc。',
      inputSchema: obj({ draftId: s('草稿 id(路径参数 draftId)') }, ['draftId']),
      query: [],
    }),

    rest('PATCH', '/api/workshop/ontology/drafts/:draftId', {
      name: 'aw_ontology_draft_update',
      group: ONTOLOGY_GROUP,
      risk: 'write',
      description: '保存整份本体草稿文档（需 admin/editor）。body.expectedRev 必填整数(取 GET 的 draft.rev)，doc 必填完整草稿文档(先 GET 取 doc 改后整体回传)；strictBindings 默认 true。',
      inputSchema: obj({
        draftId: s('草稿 id(路径参数 draftId)'),
        expectedRev: i('期望版本号 rev(乐观锁整数，取 GET 返回的 draft.rev)'),
        doc: rec('完整本体草稿文档对象(整份替换保存，非局部 patch)'),
        strictBindings: b('是否强制语义绑定校验通过(默认 true；false 时仅记录 bindings 失败)'),
      }, ['draftId', 'expectedRev', 'doc']),
      body: ['expectedRev', 'doc', 'strictBindings'],
    }),

    confirmed(rest('DELETE', '/api/workshop/ontology/drafts/:draftId', {
      name: 'aw_ontology_draft_delete',
      group: ONTOLOGY_GROUP,
      description: '删除本体草稿（drafts/[draftId].ts 原生支持 DELETE；需 admin/editor 角色与草稿写权限）。不影响已发布不可变版本。需 confirm:true。',
      inputSchema: obj({
        draftId: s('草稿 id(路径参数 draftId)'),
        confirm: b('确认删除该本体草稿(必须传 true)'),
      }, ['draftId', 'confirm']),
    }), '删除本体草稿'),

    rest('POST', '/api/workshop/ontology/drafts/:draftId/validate', {
      name: 'aw_ontology_draft_validate',
      group: ONTOLOGY_GROUP,
      risk: 'read',
      description: '对本体草稿执行全量校验（结构 + 活体绑定校验，源码为 POST 且不读 body，需 admin/editor）。只返回校验报告，不修改草稿内容。',
      inputSchema: obj({ draftId: s('草稿 id') }, ['draftId']),
      bodyOf: () => ({}),
      timeoutMs: 60_000,
    }),

    rest('POST', '/api/workshop/ontology/drafts/:draftId/compile', {
      name: 'aw_ontology_draft_compile',
      group: ONTOLOGY_GROUP,
      risk: 'read',
      description: '编译预览本体草稿（POST；输出四类编译产物、counts、Rule Trace 与 contentHash，不落库；需 admin/editor）。approvedOnly=true 模拟发布路径(未获批硬约束被拒)；currentBounds 可选强制只收紧。',
      inputSchema: obj({
        draftId: s('草稿 id'),
        approvedOnly: b('是否仅编译已批准规则(模拟发布路径；true 时未获批硬约束会被拒)'),
        currentBounds: rec('现行权威界(可选，形如 { mv: { nodeId: {min,max,maxStep} }, cv: {...} }；提供时强制只收紧)'),
      }, ['draftId']),
      body: ['approvedOnly', 'currentBounds'],
      timeoutMs: 60_000,
    }),

    rest('POST', '/api/workshop/ontology/drafts/:draftId/publish', {
      name: 'aw_ontology_draft_publish',
      group: ONTOLOGY_GROUP,
      risk: 'admin',
      description: '发布本体草稿为不可变版本（POST，仅 admin）。发布受本体治理审批链严格约束：未获批规则报 ONTOLOGY_NOT_APPROVED、校验失败报 422、并发冲突报 409，绝不绕过规则批准门。',
      inputSchema: obj({
        draftId: s('草稿 id'),
        currentBounds: rec('现行权威界(可选，提供时发布编译强制只收紧，结构同 compile)'),
        allowEmpty: b('是否允许空规则集发布(默认 false；force=true 等价开启，谨慎使用)'),
        force: b('是否强制允许空规则集(与 allowEmpty 等效，默认 false)'),
      }, ['draftId']),
      body: ['currentBounds', 'allowEmpty', 'force'],
      timeoutMs: 60_000,
    }),

    rest('GET', '/api/workshop/ontology/versions/:ontologyId', {
      name: 'aw_ontology_versions',
      group: ONTOLOGY_GROUP,
      risk: 'read',
      description: '查询指定本体的已发布版本史（versions/[ontologyId].ts 的 GET 分支，无需 query；按产线可见性过滤）。返回 { ontologyId, versions }。',
      inputSchema: obj({ ontologyId: s('本体 id(路径参数 ontologyId)') }, ['ontologyId']),
      query: [],
    }),
  ]
  return list.filter(t => !ONTOLOGY_STATE_WRITE_TOOLS.has(t.name))
}
