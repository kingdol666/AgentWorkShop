/**
 * 插件对象(settings / routes / tools / hooks)
 * (由 server/plugins-builtin/diag-bridge/index.mjs 按职责拆出;内容逐行原文搬运)
 */
import { AUTO_COOLDOWN_MS, DEFAULT_BASE, MIN } from './constants.mjs'
import { absoluteUrl, authHeadersOf, authHint, autoEnabledOf, autoRulesOf, baseOf, diagTokenOf, harnessOf, jget, jpatch, jpost, kvRuns, mapResultsError, parseAutoRules, probeResults, resultsAllowAnnotateOf, resultsAllowWorkerOf, resultsDefaultLimitOf, resultsEnabledOf, resultsMdMaxOf, runKey } from './helpers.mjs'
import { awaitingMaxMinutesOf, contractModeOf, mapV1Error, normalizeResult, v1Chat, v1Result, v1Stop, v1Task } from './external-v1.mjs'
import { isTerminal } from './receipt.mjs'
import { depositRunToRag } from './deposit.mjs'
import { snapshotCore } from './snapshot.mjs'
import { startDiagnosis } from './diagnosis.mjs'
import { uploadExportDataset } from './exports.mjs'
import { sweepOnce } from './sweep.mjs'
import { intentLabel } from './intents.mjs'

function registerDiagnosticTool(ctx, tool) {
  const handler = tool.handler
  ctx.omp.registerTool({
    ...tool,
    handler: async (args, agent) => {
      // WS-4 S3:所有返回路径(含拒绝/异常)都计数,否则 health 的 err 会系统性少报
      const bump = (ok) => {
        try {
          const key = `usage.${tool.name}.${ok ? 'ok' : 'err'}`
          ctx.kv.set(key, Number(ctx.kv.get(key) ?? 0) + 1)
        }
        catch { /* 计数失败不影响调用 */ }
      }
      try {
        let scope
        try {
          scope = await ctx.services.get('agentScope')
        }
        catch {
          bump(false)
          return { text: '无法确认频道模式，拒绝产线诊断工具。', isError: true }
        }
        if (!agent?.agentId || !scope.productionEnabled?.(agent.agentId)) {
          bump(false)
          return { text: '通用频道不开放产线诊断工具。', isError: true }
        }
        const out = await handler(args, agent)
        bump(!out?.isError)
        return out
      }
      catch (err) {
        bump(false)
        throw err
      }
    },
  })
}

export default {
  name: 'diag-bridge',
  version: '2.4.0',
  description: '深度诊断桥接 v2.4:external v1 主契约(capabilities 定轨/legacy 回退)+ 全 7 意图透传 + 异步任务式分析 + daq-export 数据集多文件分析 + 同步等待/异步回执 + diag_chat 续聊 / diag_stop 停止 + 结果库检索。报告完成后可 diag_deposit 一键入库知识库。',
  auth: 'user',
  client: './client.mjs', // 前端面板(插件页注入;i18n 见 i18n.json)
  // 插件配置分组(声明式):连接 / 执行 / 自动化 三个独立分区
  configGroups: [
    { id: 'default', labelKey: 'plugin.diag-bridge.group.conn', label: '诊断服务连接', description: '后端地址与鉴权 Token', order: 420 },
    { id: 'run', labelKey: 'plugin.diag-bridge.group.run', label: '诊断执行参数', description: 'diag_run 的引擎与预算', order: 430 },
    { id: 'auto', labelKey: 'plugin.diag-bridge.group.auto', label: '自动诊断', description: '越限自动发起诊断(DAQ 采样事件驱动)', order: 440, collapsed: true },
    { id: 'results', labelKey: 'plugin.diag-bridge.group.results', label: '分析结果库', description: '对 IDD 结果库的检索/详情/元数据编辑(默认关闭;结果可见面 = Token 属主可见面)', order: 450, collapsed: true },
  ],
  // 插件设置声明(key 编址 plugins.diag-bridge.<key>;labelKey 解析 i18n.json)
  settings: [
    { key: 'base_url', type: 'string', default: DEFAULT_BASE, group: 'default', labelKey: 'plugin.diag-bridge.settings.base_url', label: '诊断服务地址', description: 'industrial-deep-diagnostic 后端(http/https,host 限 127.0.0.1/localhost);保存即热生效' },
    { key: 'token', type: 'string', default: '', group: 'default', labelKey: 'plugin.diag-bridge.settings.token', label: '诊断 API Token', description: '诊断服务开启鉴权时(v4 起默认强制)的 API Token(Authorization: Bearer);空=匿名;保存即热生效' },
    { key: 'harness', type: 'string', default: '', group: 'run', labelKey: 'plugin.diag-bridge.settings.harness', label: '诊断引擎', description: 'diag_run 用的引擎 id(omp/claude/mock 等;空=取 kv/omp);无 Anthropic key 的机器请用 omp' },
    { key: 'contract', type: 'string', default: 'auto', group: 'default', labelKey: 'plugin.diag-bridge.settings.contract', label: 'IDD 契约', description: 'auto=提交前探测 /capabilities 定轨(推荐);v1=强制 external v1;legacy=强制旧 /api/diagnosis 路径(回归保障)' },
    { key: 'awaiting_max_minutes', type: 'number', default: 30, min: 1, max: 1440, group: 'run', labelKey: 'plugin.diag-bridge.settings.awaiting_max_minutes', label: '等待人工介入上限(分钟)', description: 'run 处于 awaiting_input 时保持产线单飞锁;超过该时长转 expired 并发送提示性回执' },
    { key: 'max_turns', type: 'number', default: 0, min: 0, max: 2000, group: 'run', labelKey: 'plugin.diag-bridge.settings.max_turns', label: '诊断最大轮数', description: 'diagnosis/start 的 maxTurns(0=取 kv/内置默认 220)' },
    { key: 'max_minutes', type: 'number', default: 0, min: 0, max: 720, group: 'run', labelKey: 'plugin.diag-bridge.settings.max_minutes', label: '诊断超时(分钟)', description: 'diagnosis/start 的 timeoutMinutes(0=取 kv/内置默认 40)' },
    { key: 'upload_folder', type: 'string', default: '', group: 'run', labelKey: 'plugin.diag-bridge.settings.upload_folder', label: '快照上传文件夹', description: 'line 模式快照(CSV + report_context sidecar)上传到 IDD 的数据文件夹名(空=aw-snapshots);该文件夹需属于诊断 Token 属主(IDD 数据目录按用户隔离,上传前可在 IDD 数据页新建同名文件夹)' },
    { key: 'line_map', type: 'string', default: '', group: 'run', labelKey: 'plugin.diag-bridge.settings.line_map', label: 'IDD 产线映射', description: 'AWS 产线 id → IDD 产线 UUID 的 JSON 映射,如 {"ln-xxxx":"06e8ee95-…"};映射后 diag_run 会带 lineId 提交,诊断运行归属到对应 IDD 产线(需该 Token 属主是 IDD 产线成员);空=不归属' },
    { key: 'auto_enabled', type: 'boolean', default: false, group: 'auto', labelKey: 'plugin.diag-bridge.settings.auto_enabled', label: '自动诊断', description: 'daq:sample 越限命中规则时自动发起深度诊断(每产线冷却 30 分钟)' },
    { key: 'results_enabled', type: 'boolean', default: false, group: 'results', labelKey: 'plugin.diag-bridge.settings.results_enabled', label: '结果库总开关', description: '开启后提供 diag_results / diag_result_get / diag_result_annotate 三工具与结果面板;结果可见面 = 诊断 API Token 属主的可见面(平台级,不按产线隔离)' },
    { key: 'results_allow_annotate', type: 'boolean', default: false, group: 'results', labelKey: 'plugin.diag-bridge.settings.results_allow_annotate', label: '允许元数据编辑', description: '允许 lead 角色编辑结果的 description/tags/title(PATCH;最终属主校验在 IDD 侧);只改元数据,不触产线' },
    { key: 'results_allow_worker', type: 'boolean', default: false, group: 'results', labelKey: 'plugin.diag-bridge.settings.results_allow_worker', label: 'worker 可读', description: '允许 worker 角色使用读工具(默认仅 lead);编辑工具始终仅 lead' },
    { key: 'results_default_limit', type: 'number', default: 20, min: 1, max: 200, group: 'results', labelKey: 'plugin.diag-bridge.settings.results_default_limit', label: '索引页大小', description: 'diag_results 缺省返回条数(1-200)' },
    { key: 'results_md_max_chars', type: 'number', default: 4000, min: 500, max: 50000, group: 'results', labelKey: 'plugin.diag-bridge.settings.results_md_max_chars', label: '报告截断上限', description: 'diag_result_get include_md=true 时 report.md 最大字符数(超出截断并给完整 URL)' },
  ],
  setup(ctx) {
    // 运行时追加分区与字段(ctx.config.defineGroup / defineField):
    // 字段 key 与声明式完全等价(plugins.diag-bridge.auto_rules),已保存的值不丢;
    // 这里演示「插件在 setup 里按条件调用平台 API 扩展自己的配置面」。
    ctx.config.defineGroup({
      id: 'rules',
      labelKey: 'plugin.diag-bridge.group.rules',
      label: '自动诊断规则',
      description: 'JSON 规则;命中即触发自动诊断(仅 auto_enabled=true 时生效)',
      order: 450,
    })
    ctx.config.defineField({
      key: 'auto_rules',
      type: 'string',
      default: '',
      group: 'rules',
      labelKey: 'plugin.diag-bridge.settings.auto_rules',
      label: '自动诊断规则',
      description: 'JSON: {"节点id":{"op":"gt|lt","value":数值}};命中即触发自动诊断(空=无规则)',
    })
    // 轮询器(15s)+ setup 重水化:恢复对 kv 中 running run 的跟踪(热重载安全)
    const sweep = () => sweepOnce(ctx).catch(err => ctx.logger.warn(`诊断轮询异常(继续): ${err?.message ?? err}`))
    ctx.timer.setInterval(sweep, 15000)
    sweep()

    // 自动诊断(默认关):daq:sample 命中规则 → 冷却 30min → 同管线发起(source:'auto')
    ctx.hooks.on('daq:sample', (s) => {
      try {
        if (!autoEnabledOf(ctx)) return
        if (!s || typeof s.value !== 'number' || !s.nodeId || !s.lineId) return
        const rule = parseAutoRules(autoRulesOf(ctx))[s.nodeId]
        if (!rule || typeof rule?.value !== 'number' || !['gt', 'lt'].includes(rule.op)) return
        const hit = rule.op === 'lt' ? s.value < rule.value : s.value > rule.value
        if (!hit) return
        const line = s.lineId
        const last = Number(ctx.kv.get(`cooldown:${line}`)) || 0
        if (Date.now() - last < AUTO_COOLDOWN_MS) return
        const now = Date.now()
        ctx.kv.set(`cooldown:${line}`, now) // 先占冷却,防同窗连发
        // 首拍竞态:开线后首个越限样本即刻触发,快照查询早于 tsdb 首次刷盘(TSDB_FLUSH_MS=500ms)
        // → 时窗查空失败。空窗失败定向重试(≤3 次、间隔 5s,总窗 ≤20s);冷却不回滚,仍只此一次派发。
        const question = `${line} 产线该时窗数据深度根因诊断(自动触发:节点 ${s.nodeId} 采样值 ${s.value} ${rule.op === 'lt' ? '<' : '>'} ${rule.value})`
        const attempt = (n) => {
          startDiagnosis(ctx, {
            line,
            fromMs: now - 60 * MIN,
            toMs: now,
            question,
            scene: `${line}_auto`,
            source: 'auto',
          }).then((r) => {
            if (r.ok) ctx.logger.warn(`自动诊断已发起:产线 ${line} runId=${r.runId}(节点 ${s.nodeId}=${s.value} 越限)`)
            else if (n < 3 && String(r.error ?? '').includes('无数采样本')) setTimeout(() => attempt(n + 1), 5000)
            else ctx.logger.warn(`自动诊断发起失败(产线 ${line}): ${r.error}`)
          }).catch(() => {})
        }
        attempt(0)
      }
      catch { /* 钩子内绝不抛 */ }
    })

    // 工具 ×2
    registerDiagnosticTool(ctx, {
      name: 'diag_run',
      label: '发起分析',
      description: '发起 IDD 后台分析任务(提交即返 task_id;完成后平台自动回执,也可 diag_status 查询)。analysis_intent 选分析模式,由 IDD 对应 skill 执行(全 7 意图:深度诊断/稳定报告/快筛/DOE/经验挖掘/优化战役/改善建议)。数据来源三选一:① line+时间窗(平台 DAQ 快照);② data_path(诊断服务内文件);③ export_id(推荐,daq_export 数据集)。契约 auto=提交前 capabilities 定轨(v1 优先,老后端回退 legacy)。',
      parameters: {
        type: 'object',
        properties: {
          line: { type: 'string', description: '产线 id(与 data_path/export_id 三选一;export/data_path 模式可填 any)。IDD 产线归属由插件设置 plugins.diag-bridge.line_map 的映射决定(AWS 线 id → IDD 产线 UUID,不接受工具参数直接指定任意 IDD 产线,避免越权)' },
          export_id: { type: 'string', description: 'daq_export 返回的数据集 id(daqexp-…):上传 manifest+全部节点全量时序 CSV 做多文件分析' },
          data_path: { type: 'string', description: '可选:诊断服务内数据文件相对路径(如 data/aw-snapshots/x.csv;跳过快照导出,适合离线数据分析)' },
          from_ms: { type: 'number', description: '窗口起点(epoch 毫秒;仅 line 模式;缺省 now-60min)' },
          to_ms: { type: 'number', description: '窗口终点(epoch 毫秒;仅 line 模式;缺省 now)' },
          question: { type: 'string', description: '分析问题(缺省按意图自动生成情景化提示词;业务要求特殊时才覆写)' },
          analysis_intent: {
            type: 'string',
            enum: ['deep-diagnosis', 'stability-report', 'quick-screen', 'doe-analysis', 'experience-mining', 'optimizer-campaign', 'improvement-advisory'],
            description: '分析模式(缺省 deep-diagnosis)。根因→deep-diagnosis;健康度评分→stability-report;异常清单→quick-screen;多因子试验→doe-analysis;调参经验→experience-mining;寻优推荐工况→optimizer-campaign;改善建议(A/B/C 分级+验证/回滚)→improvement-advisory',
          },
          scene: { type: 'string', description: '场景名(缺省 <line>_diag);场景为自由标签,分析管线按数据特征自适应' },
          mode: { type: 'string', enum: ['async', 'sync'], description: 'async(缺省)=提交即返后台跑;sync=同步等待完成(最长 sync_timeout_s,超时自动转后台继续)。建议改用 wait/wait_seconds(语义更直白)' },
          sync_timeout_s: { type: 'number', description: 'sync 模式等待上限秒(缺省 240,上限 540)' },
          wait: { type: 'boolean', description: '是否等待结果(推荐):true=本次调用挂起直到任务终态——成功/失败都返回完整结果,任务未完不返回;false=提交即返 task_id 后台跑(等价 mode=async)' },
          wait_seconds: { type: 'number', description: 'wait=true 的等待上限秒(缺省 600,上限 1800);窗口内未完则如实返回 running 态与 task_id,任务转后台继续并仍会自动回执' },
          harness: { type: 'string', description: '分析引擎按次覆盖(omp/claude/mock;缺省用插件设置,推荐 omp)' },
          model: { type: 'string', description: '可选:引擎模型按次覆盖(合法性由 IDD 校验;external v1 无此字段时忽略)' },
          permission_mode: { type: 'string', description: '可选:引擎权限模式按次覆盖(external v1 无此字段时忽略)' },
          ontology_mode: { type: 'string', enum: ['auto', 'full', 'reuse', 'extend'], description: '本体策略(仅 deep-diagnosis/stability-report/quick-screen/doe-analysis;其它意图传了会被 IDD 拒绝)' },
          ontology_scene: { type: 'string', description: '本体场景名(可选,配合 ontology_mode)' },
          ontology_source: { type: 'string', description: '本体来源(可选,配合 ontology_mode;如已有本体文件)' },
          preprocessing_mode: { type: 'string', enum: ['single_primary', 'integrate_merge'], description: '预处理模式(仅 stability-report:single_primary=单主数据源/integrate_merge=多源合并)' },
          report_language: { type: 'string', enum: ['zh', 'en'], description: '报告语言(缺省 zh)' },
        },
        required: [],
      },
      roles: ['lead', 'worker'],
      handler: async (args, agent) => {
        try {
          const line = String(args.line ?? '').trim()
          const dataPathDirect = String(args.data_path ?? '').trim()
          const exportId = String(args.export_id ?? '').trim()
          if (!line && !dataPathDirect && !exportId) return { text: 'line / data_path / export_id 至少给一个。', isError: true }
          // 产线模式按调用者可读面授权(插件工具不走工业工具 grant/verify 两道闸;
          // 此前任意 Agent 可对任意产线导出快照做诊断,构成跨线数据读取)。
          if (line && agent?.agentId) {
            try {
              const scope = await ctx.services.get('agentScope')
              const readable = scope.readableLines(agent.agentId)
              if (!readable.includes(line)) {
                return {
                  text: `产线「${line}」不在你的可读范围。你的可读产线:${readable.length ? readable.join(', ') : '(无)'}。如需诊断该产线,请让用户绑定该产线节点/把频道绑定到该产线,或改用上述产线重试。`,
                  isError: true,
                }
              }
            }
            catch (err) {
              // fail-closed:无法确认授权时不读取产线数据
              return { text: `产线授权校验不可用,已拒绝本次分析:${err?.message ?? err}。请联系管理员检查插件运行时服务。`, isError: true }
            }
          }
          const toMs = Number(args.to_ms) > 0 ? Number(args.to_ms) : Date.now()
          const fromMs = Number(args.from_ms) > 0 ? Number(args.from_ms) : toMs - 60 * MIN
          if (fromMs >= toMs) return { text: 'from_ms 必须小于 to_ms。', isError: true }

          // 数据集模式:上传 manifest + 全部节点 CSV(manifest 首位,IDD multi 模式)
          let dataPaths
          let via = ''
          let manifest = null
          // 数据集所属产线(manifest.lines[0]):export 模式若未显式传 line,用它做产线锁与归因,
          // 避免所有离线数据集都挤在 'offline-data' 单锁上,也让 diag_stop/diag_chat 的产线授权可判定。
          let datasetLine = ''
          if (exportId) {
            const up = await uploadExportDataset(ctx, exportId)
            if (!up.ok) return { text: up.error, isError: true }
            dataPaths = up.dataPaths
            manifest = up.manifest
            datasetLine = String((Array.isArray(manifest?.lines) ? manifest.lines[0]?.lineId : '') ?? '').trim()
            const nodeCount = Array.isArray(manifest?.nodes) ? manifest.nodes.length : dataPaths.length - 1
            const win = manifest?.window ? `窗口 ${String(manifest.window.from ?? '').slice(0, 16)} ~ ${String(manifest.window.to ?? '').slice(0, 16)}` : ''
            via = `数据集 ${up.folder}(${nodeCount} 节点全量时序 + manifest,${win})`
          }

          // 问题缺省:export 数据集模式自动组题(带节点数与场景备注);其余模式留空,
          // 由 startDiagnosis 按 analysis_intent 生成对应模板(否则稳定性/快筛等意图
          // 的 objective 会被"深度根因诊断"文案污染 —— 实测 v2.4 前一直如此)。
          let question = args.question ? String(args.question) : ''
          if (!question && manifest) {
            const lineNames = (Array.isArray(manifest.lines) ? manifest.lines : []).map(l => l?.lineName || l?.lineId).filter(Boolean).join('、') || line || 'offline'
            const note = manifest.note ? `;场景备注:${String(manifest.note).slice(0, 200)}` : ''
            question = `${lineNames} 产线数据集分析(${via})${note}`
          }
          const r = await startDiagnosis(ctx, {
            line: line || datasetLine || 'offline-data',
            // 授权作用域:显式 line 才纳入产线可读面;纯离线数据集(lineScope='')不按产线拒,
            // 其读取面已由 daq_export/数据集归属约束。stop/chat 用 lineScope 判定。
            lineScope: line,
            fromMs, toMs,
            question,
            scene: args.scene ? String(args.scene) : '',
            source: 'agent',
            dataPath: dataPathDirect || undefined,
            dataPaths,
            harness: args.harness ? String(args.harness) : undefined,
            analysisIntent: args.analysis_intent ? String(args.analysis_intent) : undefined,
            model: args.model ? String(args.model) : undefined,
            permissionMode: args.permission_mode ? String(args.permission_mode) : undefined,
            ontologyMode: args.ontology_mode ? String(args.ontology_mode) : undefined,
            ontologyScene: args.ontology_scene ? String(args.ontology_scene) : undefined,
            ontologySource: args.ontology_source ? String(args.ontology_source) : undefined,
            preprocessingMode: args.preprocessing_mode ? String(args.preprocessing_mode) : undefined,
            reportLanguage: args.report_language ? String(args.report_language) : undefined,
            // 归因(分发层注入的调用方上下文):诊断完成后平台据此把结果回执给发起 Agent
            agentId: agent?.agentId ?? '',
            channelId: agent?.channelId ?? '',
            // 会话戳:回执落库时用于绑定会话并校验会话仍 active(与 HITL 回执同口径)
            sessionId: agent?.sessionId ?? '',
          })
          if (!r.ok) return { text: r.error, isError: true }
          if (!via) via = dataPathDirect ? `离线数据 ${r.csvPath}` : `产线 ${line} 窗口 ${new Date(fromMs).toISOString()} ~ ${new Date(toMs).toISOString()} 快照 ${r.rows} 行 × ${r.nodes} 节点`
          const contractTag = `contract=${r.contract}`
          const notes = Array.isArray(r.notes) && r.notes.length ? `\n注意:${r.notes.join(';')}` : ''
          const base = baseOf(ctx)

          /** 按 run 契约轮询一次远端状态(等待循环与 sweep 同源语义) */
          const pollOnce = async () => {
            if (r.contract === 'v1') {
              const q = await v1Task(ctx, r.taskId || r.runId, 8000)
              if (!q.ok) {
                const e = new Error(mapV1Error(q, { base: base ?? '' }))
                e.status = q.status
                throw e
              }
              return q.body?.data ?? {}
            }
            return (await jget(ctx, `${base}/api/diagnosis/tasks/${encodeURIComponent(r.runId)}`, 8000)).data ?? {}
          }

          // 等待语义:wait=true 显式挂起到终态(成功/失败都给完整结果);兼容旧 mode=sync。
          // 挂起期间 Agent 的回合被本工具调用占住——结构上保证"任务未完不能标记完成"。
          const wantWait = args.wait === true || (args.wait === undefined && args.wait_seconds === undefined && String(args.mode ?? '').toLowerCase() === 'sync')
          if (wantWait && base) {
            const timeoutS = args.wait === true
              ? Math.min(Math.max(Number(args.wait_seconds) || 600, 10), 1800)
              : Math.min(Math.max(Number(args.sync_timeout_s) || 240, 10), 540)
            const deadline = Date.now() + timeoutS * 1000
            let lastPollError = ''
            while (Date.now() < deadline) {
              await new Promise(resolve => setTimeout(resolve, 5000))
              let st = null
              try {
                st = await pollOnce()
                lastPollError = ''
              }
              catch (err) {
                lastPollError = String(err?.message ?? err)
                // 鉴权失败/任务不存在:继续等只会空耗到超时,直接如实返回
                if ([401, 403, 404].includes(Number(err?.status ?? 0)) || /HTTP (401|403|404)/.test(lastPollError)) {
                  return { text: `同步等待中止 task_id=${r.runId}:${lastPollError}\n任务可能仍在后台运行;修复后用 diag_status(run_id=${r.runId}) 查询,完成后平台仍会回执。(${contractTag})`, isError: true }
                }
              }
              const status = String(st?.status ?? r.status ?? 'running')
              const norm = normalizeResult(st)
              if (status === 'awaiting_input') {
                // 不自称完成:如实返回需要人工介入,任务继续占锁(老化上限见插件设置)
                return { text: `⏸ 分析任务 ${r.runId}(${via},${contractTag})进入 awaiting_input:等待人工介入(例如引擎权限确认)。本工具不再挂起;请在 IDD 控制台处理后用 diag_status(run_id=${r.runId}) 查结果(超过 ${awaitingMaxMinutesOf(ctx)} 分钟未处理将转 expired 并回执),或 diag_stop 停止。` }
              }
              if (status === 'completed') {
                // 已同步拿到结果,认领回执防 sweep 补送重复
                try {
                  const notify = await ctx.services.get('notify')
                  await notify?.claim?.('diag_run', r.runId)
                }
                catch { /* 未接线时忽略 */ }
                const rep = norm.reportPath ?? '-'
                return {
                  text: `✅ 同步诊断完成 task_id=${r.runId}(${via},${contractTag})\n评分=${norm.score ?? '-'} 结论=${norm.verdict ?? '-'}\nreport_md_path=${rep}${norm.reportUrl ? `\nreport_url=${norm.reportUrl}` : ''}\n总结:${String(norm.summary ?? '').slice(0, 800)}\n结果已存分析结果台账(diag_results / diag_result_get 可随时复查)。${notes}\n\n入库知识库:调用 diag_deposit(run_id=${r.runId})(一键入 aw-docs 文档库并检索自查);若要沉淀结构化经验,再用 kb_agent(action=ingest, 目标 aw-industrial)。`,
                }
              }
              if (['failed', 'stopped', 'interrupted', 'expired'].includes(status)) {
                return { text: `分析任务 ${r.runId} 以 ${status} 结束:${norm.error ?? '详见 diag_status'}(${contractTag})`, isError: true }
              }
            }
            return { text: `已发起${intentLabel(r.intent)}任务 task_id=${r.runId}(${via},${contractTag})。等待 ${timeoutS}s 窗口内未完(仍在后台运行${lastPollError ? `(最近一次轮询失败:${lastPollError})` : ''})——任务结果会存入分析结果台账;完成后平台会自动把结果回执到你的信箱并唤醒你;也可 diag_status(run_id=${r.runId}) 主动查询。注入的分析问题:${r.question}${notes}` }
          }
          return {
            text: `已发起「${intentLabel(r.intent)}」异步分析任务 task_id=${r.runId}(${via},${contractTag})。IDD 在后台以对应 skill 协议执行,Channel 无需等待——可继续其他任务;完成后平台会自动把结果回执到你的信箱并唤醒你(空闲时也可用 diag_status(run_id=${r.runId}) 主动查询;完成后按指引把报告入库知识库)。注入的分析问题:${r.question}${notes}`,
          }
        }
        catch (err) {
          return { text: `diag_run 异常: ${err?.message ?? err}`, isError: true }
        }
      },
    })

    registerDiagnosticTool(ctx, {
      name: 'diag_status',
      label: '分析任务状态',
      description: '查询后台分析任务进度:传 run_id 看单条实时状态(完成时含评分/结论/总结/报告路径与在线 URL;awaiting_input 会提示需人工介入),不传看最近 5 条概要。适用全部 7 意图(深度诊断/稳定报告/快筛/DOE/经验挖掘/优化战役/改善建议)。',
      parameters: {
        type: 'object',
        properties: {
          run_id: { type: 'string', description: '诊断 runId(缺省列最近 5 条概要)' },
        },
      },
      roles: ['lead', 'worker'],
      handler: async (args, agent) => {
        try {
          const id = String(args.run_id ?? '').trim()
          // 产线可读面:台账里的 run 带 lineScope/line;无授权时不得列/查(防跨线读取状态与报告 URL),
          // 也不得在他人 run 上 claim 回执(会吞掉原发起者的结果通知)。
          const allowRun = async (meta) => {
            const line = String(meta?.lineScope ?? meta?.line ?? '').trim()
            if (!line || !agent?.agentId) return true
            try {
              const scope = await ctx.services.get('agentScope')
              const readable = scope.readableLines(agent.agentId)
              return Array.isArray(readable) && readable.includes(line)
            }
            catch {
              return false // fail-closed:无法确认授权时不读取
            }
          }
          if (!id) {
            const all = kvRuns(ctx).sort((a, b) => (b.meta?.createdAt ?? 0) - (a.meta?.createdAt ?? 0))
            const visible = []
            for (const r of all) {
              if (await allowRun(r.meta)) visible.push(r)
              if (visible.length >= 5) break
            }
            if (!visible.length) return { text: '暂无诊断记录。用 diag_run 发起一次深度诊断。' }
            const lines = visible.map(({ id: rid, meta }) =>
              `- ${rid} | ${meta.line} | [${intentLabel(meta.intent ?? 'deep-diagnosis')}] ${meta.status}${meta.stored ? '(已入库)' : ''} | ${meta.source ?? 'agent'} | ${meta.createdAt ? new Date(meta.createdAt).toISOString() : '?'} | ${meta.question ?? ''}`)
            return { text: `最近 ${visible.length} 条诊断:\n${lines.join('\n')}` }
          }
          const meta = ctx.kv.get(runKey(id))
          if (agent?.agentId && (!meta || !(await allowRun(meta)))) {
            return { text: `run ${id} 不在你的可读范围(或不在本插件台账):只能查询本频道产线发起的分析。`, isError: true }
          }
          const base = baseOf(ctx)
          const contract = String(meta?.contract ?? contractModeOf(ctx))
          let st = null
          let remoteError = ''
          if (base) {
            try {
              if (contract === 'v1') {
                // v1:任务条目自带 result/files(refreshTask 已聚合完成结果)
                const q = await v1Task(ctx, meta?.taskId || id, 8000)
                if (!q.ok) {
                  const e = new Error(mapV1Error(q, { base }))
                  e.status = q.status
                  throw e
                }
                st = q.body?.data ?? null
              }
              else {
                // legacy:v2.1 走任务管理面 /tasks/:id(result.report_md_path 为绝对路径)
                st = (await jget(ctx, `${base}/api/diagnosis/tasks/${encodeURIComponent(id)}`, 8000)).data ?? null
              }
            }
            catch (err) {
              // 保留原始错误(404=任务不存在 / 401=token / 网络不可达),不再一律吞成"不可达"
              remoteError = String(err?.message ?? err)
            }
          }
          if (!st && !meta) {
            return { text: `诊断 ${id} 不存在或诊断服务不可达${remoteError ? `(${remoteError})` : ''}。`, isError: true }
          }
          const status = String(st?.status ?? st?.engineStatus ?? meta?.status ?? 'unknown')
          const norm = st
            ? normalizeResult(st)
            : normalizeResult({
                result: { score: meta?.score, verdict: meta?.verdict, summary: meta?.summary, error: meta?.error },
                files: { report_md_path: meta?.reportPath ?? null, report_md_url: meta?.reportUrl ?? null },
              })
          // 终态经轮询面亲自看到 → 认领结果所有权,取消平台的事后补送(先到先得)
          if (isTerminal(status)) {
            const notify = await ctx.services.get('notify').catch(() => null)
            notify?.claim?.('diag_run', id)
          }
          const parts = [
            `run_id=${id}`,
            `contract=${contract}`,
            `name=${st?.name ?? meta?.name ?? '?'}`,
            `产线=${meta?.line ?? st?.scene_name ?? st?.scene ?? '?'}`,
            `意图=${meta?.intent ?? 'deep-diagnosis'}(${intentLabel(meta?.intent ?? 'deep-diagnosis')})`,
            `状态=${status}`,
            `来源=${meta?.source ?? '?'}`,
          ]
          if (meta?.lineId) parts.push(`IDD lineId=${meta.lineId}`)
          else if (meta?.lineScope || meta?.line) parts.push('IDD lineId=(未映射:插件设置 line_map 未覆盖该产线)')
          if (meta?.fromMs && meta?.toMs) parts.push(`窗口=${new Date(meta.fromMs).toISOString()} ~ ${new Date(meta.toMs).toISOString()}`)
          if (meta?.question) parts.push(`问题=${meta.question}`)
          if (status === 'completed') {
            parts.push(`评分=${norm.score ?? meta?.score ?? '-'}`)
            parts.push(`结论=${norm.verdict ?? meta?.verdict ?? '-'}`)
            if (norm.summary) parts.push(`总结=${String(norm.summary).slice(0, 600)}`)
            parts.push(`report_md_path=${norm.reportPath ?? meta?.reportPath ?? '-'}`)
            if (norm.reportUrl || meta?.reportUrl) parts.push(`report_url=${norm.reportUrl ?? meta?.reportUrl}`)
            parts.push('')
            parts.push('✅ 分析完成,报告已就绪。入库 RAG 文档库(缺省 aw-docs)请调用 diag_deposit 工具:')
            parts.push(`  diag_deposit(run_id=${id}) → 返回 doc_path 与检索自查命中;同 run 重试幂等。`)
            parts.push('需要结构化经验沉淀时再用 kb_agent(action=ingest,模式 async,目标 aw-industrial)。')
          }
          if (status === 'awaiting_input') {
            const sinceMs = Number(meta?.awaitingSince ?? 0)
            const waitedMin = sinceMs ? Math.round((Date.now() - sinceMs) / 60000) : 0
            parts.push(`⏸ 等待人工介入(awaiting_input):${waitedMin ? `已等待 ${waitedMin} 分钟;` : ''}产线单飞锁保持;超过 ${awaitingMaxMinutesOf(ctx)} 分钟未处理将转 expired 并回执。`)
            parts.push('处理方式:到 IDD 控制台完成人工确认后继续;或 diag_stop(run_id=…) 停止。')
          }
          if (['failed', 'stopped', 'interrupted', 'expired'].includes(status)) parts.push(`错误=${norm.error ?? meta?.error ?? '-'}`)
          if (!st) {
            parts.push(`(远端查询失败:${remoteError || '诊断服务不可达'};以上为本地记录)`)
            if ((remoteError.includes('HTTP 404') || remoteError.includes('不存在')) && ['queued', 'running', 'awaiting_input'].includes(String(meta?.status))) {
              parts.push(`远端任务已不存在(可能被 IDD 清理或服务重启);sweep 将在连续 3 轮确认后把本地状态收敛为 ${contract === 'v1' ? 'expired' : 'failed'} 并回执,不会永久占用产线单飞锁。`)
            }
          }
          return { text: parts.join('\n') }
        }
        catch (err) {
          return { text: `diag_status 异常: ${err?.message ?? err}`, isError: true }
        }
      },
    })

    // ── 工具 ×2:续聊 / 停止(WS-2 I7/I8;run 归属 + 产线可读面收敛) ──────────
    const runMetaOrDeny = async (id, agent) => {
      const meta = ctx.kv.get(runKey(id))
      if (!meta) {
        return { denied: { text: `run ${id} 不在本插件台账:只能对平台发起过的分析续聊/停止(用 diag_status 查 run_id)。`, isError: true } }
      }
      const line = String(meta.lineScope ?? meta.line ?? '').trim()
      if (line && agent?.agentId) {
        try {
          const scope = await ctx.services.get('agentScope')
          const readable = scope.readableLines(agent.agentId)
          if (!readable.includes(line)) {
            return { denied: { text: `产线「${line}」不在你的可读范围。你的可读产线:${readable.length ? readable.join(', ') : '(无)'}。`, isError: true } }
          }
        }
        catch (err) {
          return { denied: { text: `产线授权校验不可用,已拒绝本次操作:${err?.message ?? err}。`, isError: true } }
        }
      }
      return { meta }
    }

    registerDiagnosticTool(ctx, {
      name: 'diag_chat',
      label: '分析任务续聊',
      description: '向一条诊断 run 发追问(claude/omp/goose/mock 走原生会话续聊,其它引擎受控重建)。run_id 来自 diag_run/diag_status。运行中的 run 会被 IDD 拒绝(RUN_NOT_IDLE:先 diag_stop 或等终态)。只读追问,不改产线。',
      parameters: {
        type: 'object',
        properties: {
          run_id: { type: 'string', description: '诊断 run_id(平台发起过的 run)' },
          message: { type: 'string', description: '追问内容(如"把第 3 条告警的证据链展开")' },
        },
        required: ['run_id', 'message'],
      },
      roles: ['lead', 'worker'],
      riskClass: 'read',
      noRefs: true,
      handler: async (args, agent) => {
        try {
          const id = String(args.run_id ?? '').trim()
          const message = String(args.message ?? '').trim()
          if (!id || !message) return { text: 'run_id 与 message 都必填。', isError: true }
          const guard = await runMetaOrDeny(id, agent)
          if (guard.denied) return guard.denied
          const meta = guard.meta
          const contract = String(meta.contract ?? contractModeOf(ctx))
          if (contract !== 'v1') {
            return { text: `续聊依赖 external v1 契约,该 run 为 legacy(contract=${contract})。请把插件设置 contract 设为 auto/v1 后重新 diag_run,再续聊。`, isError: true }
          }
          const r = await v1Chat(ctx, meta.runId || id, message)
          if (!r.ok) return { text: `续聊失败:${mapV1Error(r, { base: baseOf(ctx) ?? '' })}`, isError: true }
          const d = r.body?.data ?? {}
          const resumed = d.resumed === true
          return { text: `status=ok run_id=${id} delivered=${d.delivered} mode=${d.mode ?? '?'} resumed=${resumed}\n追问已投递${resumed ? '(原生会话续聊)' : '(受控重建:该引擎无原生 resume,IDD 会重放上下文)'}。` }
        }
        catch (err) {
          return { text: `diag_chat 异常:${err?.message ?? err}`, isError: true }
        }
      },
    })

    registerDiagnosticTool(ctx, {
      name: 'diag_stop',
      label: '停止分析任务',
      description: '停止一条运行中的诊断 run(契约自动路由 v1/legacy)。已终态时返回可读说明(无需再停)。写类操作:会记录操作者与 run 到平台审计,便于归因。停止后 sweep 仍会收敛状态并回执。',
      parameters: {
        type: 'object',
        properties: {
          run_id: { type: 'string', description: '诊断 run_id(平台发起过的 run)' },
        },
        required: ['run_id'],
      },
      roles: ['lead', 'worker'],
      riskClass: 'write',
      noRefs: true,
      handler: async (args, agent) => {
        try {
          const id = String(args.run_id ?? '').trim()
          if (!id) return { text: 'run_id 必填。', isError: true }
          const guard = await runMetaOrDeny(id, agent)
          if (guard.denied) return guard.denied
          const meta = guard.meta
          if (isTerminal(meta.status)) {
            return { text: `run ${id} 已是终态(${meta.status}),无需停止。详情用 diag_status(run_id=${id})。` }
          }
          const contract = String(meta.contract ?? contractModeOf(ctx))
          let r
          if (contract === 'v1') {
            r = await v1Stop(ctx, meta.runId || id)
            if (!r.ok) {
              const msg = mapV1Error(r, { base: baseOf(ctx) ?? '' })
              return { text: `停止失败:${msg}`, isError: true }
            }
          }
          else {
            const base = baseOf(ctx)
            if (!base) return { text: 'diag.base_url 非法。', isError: true }
            try {
              await jpost(ctx, `${base}/api/diagnosis/stop/${encodeURIComponent(id)}`, {}, 15000)
            }
            catch (err) {
              return { text: `停止失败:${String(err?.message ?? err)}`, isError: true }
            }
          }
          ctx.kv.set(runKey(id), { ...meta, status: 'stopped', completedAt: Date.now(), deliverPending: Boolean(meta.agentId) })
          await recordLineAudit({
            actor: agent?.agentId ?? 'unknown', actorName: agent?.name ?? '', actorKind: 'agent',
            action: 'diag.run.stop', kind: 'write', scope: 'system',
            targetKind: 'run', targetId: id,
            summary: `停止诊断 run(${meta.line ?? 'offline'},contract=${contract})`,
            detail: { runId: meta.runId || id, taskId: meta.taskId ?? null, channelId: agent?.channelId ?? '', role: agent?.role ?? '' },
          })
          return { text: `status=stopped run_id=${id} contract=${contract}\n已停止该分析;状态收敛与回执由巡检完成(也可 diag_status 查询)。` }
        }
        catch (err) {
          return { text: `diag_stop 异常:${err?.message ?? err}`, isError: true }
        }
      },
    })

    // ── 工具 ×1:诊断报告入库(WS-3;C1 闭环) ────────────────────────────────
    registerDiagnosticTool(ctx, {
      name: 'diag_deposit',
      label: '诊断报告入库',
      description: '把一条已完成的诊断报告一键入库 RAG 文档库(缺省 aw-docs)并做检索自查:返回 doc_path 与命中数。run_id 来自 diag_run/diag_status。写类:同 run 重试幂等(同名不重复建);报告为空可读失败、不落半截文档。经验沉淀仍用 kb_agent。',
      parameters: {
        type: 'object',
        properties: {
          run_id: { type: 'string', description: '已完成的诊断 run_id' },
          kb: { type: 'string', description: '目标知识库名(缺省取 rag-bridge docs_kb=aw-docs)' },
          title: { type: 'string', description: '文档标题(缺省 <line>_<intent>_<runId>;同名视为已入库)' },
        },
        required: ['run_id'],
      },
      roles: ['lead', 'worker'],
      riskClass: 'write',
      noRefs: true,
      handler: async (args, agent) => {
        try {
          const id = String(args.run_id ?? '').trim()
          if (!id) return { text: 'run_id 必填(已完成诊断的 run_id)。', isError: true }
          const guard = await runMetaOrDeny(id, agent)
          if (guard.denied) return guard.denied
          const meta = guard.meta
          const r = await depositRunToRag(ctx, {
            runId: id,
            meta,
            kb: args.kb ? String(args.kb) : '',
            title: args.title ? String(args.title) : '',
          })
          if (!r.ok) return { text: `诊断报告入库失败:${r.error}`, isError: true }
          await recordLineAudit({
            actor: agent?.agentId ?? 'unknown', actorName: agent?.name ?? '', actorKind: 'agent',
            action: 'diag.report.deposit', kind: 'write', scope: 'system',
            targetKind: 'run', targetId: id,
            summary: `诊断报告入库 ${r.kbName}:${r.docPath}(${r.reportChars} 字符,检索命中=${r.verified})`,
            detail: { runId: id, docPath: r.docPath, kbId: r.kbId, channelId: agent?.channelId ?? '', role: agent?.role ?? '' },
          })
          return {
            text: [
              `status=ok doc_path=${r.docPath} kb=${r.kbName} run_id=${id} chars=${r.reportChars} index=${r.indexState} tags=${r.tagsState} search=${r.verified ? 'hit' : 'miss'} hits=${r.hits} mode=${r.searchMode}`,
              `✅ 报告已入库 ${r.kbName}(评分=${r.score ?? '-'} 结论=${r.verdict ?? '-'})。`,
              r.verified
                ? `检索自查通过:${r.searchMode} 命中 doc_path(共 ${r.hits} 条候选)。`
                : `检索自查未命中(索引可见性窗口);可稍后用 rag-bridge 的 kb_doc_search(query=标题) 复核,文档已落盘:${r.docPath}`,
              '下一步:kb_doc_read(doc_path) 核对正文;需要结构化经验沉淀时用 kb_agent(action=ingest 入 aw-industrial)。',
            ].join('\n'),
          }
        }
        catch (err) {
          return { text: `diag_deposit 异常:${err?.message ?? err}`, isError: true }
        }
      },
    })

    // ── 工具 ×3:分析结果库(§16;默认关闭,results_enabled 开启) ────────────
    // 可见性注意:结果库按 IDD Token 属主聚合,平台内不按产线隔离 —— 所以
    // 读面默认只给 lead(worker 可在 handler 内按设置热放开)、写面双闸门(设置 + lead + IDD 属主校验)。
    // roles 必须在注册期就包含 worker:注册后 roles 固化,设置热改不会重注册工具;
    // 因此 worker 的开关判断放在 handler 内(每次调用实时读设置)。
    const denyWorkerIfDisabled = agent => agent?.role === 'worker' && !resultsAllowWorkerOf(ctx)

    registerDiagnosticTool(ctx, {
      name: 'diag_results',
      label: '检索分析结果',
      description: '检索 IDD 分析结果库的摘要索引(全量历史分析,不限本平台发起):按关键词/意图/标签/场景/分数过滤,返回 result_id、标题、意图、评分与结论、时间与标签。先用本工具拿到 result_id,再用 diag_result_get 看完整详情。brief 模式(缺省)单卡很省 token。',
      parameters: {
        type: 'object',
        properties: {
          q: { type: 'string', description: '关键词(匹配 title/description/summary/scene/tags,大小写不敏感)' },
          intent: { type: 'string', enum: ['deep-diagnosis', 'stability-report', 'quick-screen', 'doe-analysis', 'experience-mining', 'optimizer-campaign', 'improvement-advisory'], description: '按分析模式过滤' },
          category_id: { type: 'string', description: '按结果分类 id 过滤(见 /results/categories)' },
          tag: { type: 'string', description: '按标签精确匹配' },
          scene: { type: 'string', description: '按场景名精确匹配' },
          harness: { type: 'string', description: '按执行引擎过滤(如 omp/claude/mock)' },
          min_score: { type: 'number', description: 'score >= min_score(稳定性报告 0-100;深度诊断为 Judge 分)' },
          sort: { type: 'string', enum: ['created_desc', 'created_asc', 'score_desc'], description: '排序(缺省 created_desc)' },
          limit: { type: 'number', description: '每页条数(1-200,缺省取插件设置)' },
          offset: { type: 'number', description: '分页偏移(缺省 0)' },
          brief: { type: 'boolean', description: '省 token 模式(缺省 true:无 key_numbers,display_text 截 160 字符)' },
        },
      },
      roles: ['lead', 'worker'],
      handler: async (args, agent) => {
        try {
          if (denyWorkerIfDisabled(agent)) {
            return { text: 'diag_results 当前仅对 lead 角色开放(管理员可在插件设置打开「worker 可读」)。', isError: true }
          }
          if (!resultsEnabledOf(ctx)) {
            return { text: '分析结果库未启用:请在 系统设置→运行配置→插件→diag-bridge 打开「结果库总开关」。', isError: true }
          }
          const probe = await probeResults(ctx)
          if (!probe.ok) return { text: probe.reason, isError: true }
          const base = baseOf(ctx)
          const params = new URLSearchParams()
          for (const [key, value] of Object.entries({
            q: args.q, intent: args.intent, category_id: args.category_id, tag: args.tag,
            scene: args.scene, harness: args.harness,
            min_score: args.min_score, sort: args.sort,
            limit: args.limit ?? resultsDefaultLimitOf(ctx), offset: args.offset,
            brief: args.brief === undefined ? true : args.brief,
          })) {
            if (value !== undefined && value !== null && String(value) !== '') params.set(key, String(value))
          }
          const body = await jget(ctx, `${base}/api/external/v1/results?${params.toString()}`)
          const d = body.data ?? {}
          const cards = d.results ?? []
          if (!cards.length) return { text: `无匹配结果(total=${d.total ?? 0})。放宽过滤或用 q 换个关键词。` }
          const showKn = briefOf(args) === false
          const lines = cards.map(c =>
            `- ${c.result_id} | ${c.intent} | ${c.score ?? '-'}分 ${c.verdict ?? ''} | ${c.created_at ?? '?'} | ${c.title}${(c.tags ?? []).length ? ` [${c.tags.join(',')}]` : ''}`
            + `\n  ${String(c.display_text ?? '').slice(0, showKn ? 400 : 160)}`
            + (showKn && c.key_numbers ? `\n  key_numbers=${JSON.stringify(c.key_numbers)}` : ''))
          return { text: [`分析结果 total=${d.total} limit=${d.limit} offset=${d.offset} 本页 ${cards.length} 条(brief=${briefOf(args)}):`, ...lines, '', '按 id 取完整详情 → diag_result_get(result_id)。'].join('\n') }
        }
        catch (err) {
          return { text: `diag_results 失败: ${mapResultsError(err, baseOf(ctx))}`, isError: true }
        }
      },
    })

    registerDiagnosticTool(ctx, {
      name: 'diag_result_get',
      label: '分析结果详情',
      description: '按 result_id 取一条分析结果的完整详情:结论摘要、关键数字(可溯源到工件字段)、产物清单(报告/HTML 的 API URL)、运行状态。缺省不带 report.md 全文(只给 URL);include_md=true 时携带全文但按插件设置截断保护上下文。',
      parameters: {
        type: 'object',
        properties: {
          result_id: { type: 'string', description: '结果 id(diag_results 返回的 result_id = run_id)' },
          include_md: { type: 'boolean', description: '携带 report.md 全文(缺省 false 只给 URL)' },
          md_max_chars: { type: 'number', description: '本次调用的 md 截断上限(覆盖插件设置;500-50000)' },
        },
      },
      required: ['result_id'],
      roles: ['lead', 'worker'],
      handler: async (args, agent) => {
        try {
          if (denyWorkerIfDisabled(agent)) {
            return { text: 'diag_result_get 当前仅对 lead 角色开放(管理员可在插件设置打开「worker 可读」)。', isError: true }
          }
          if (!resultsEnabledOf(ctx)) {
            return { text: '分析结果库未启用:请在 系统设置→运行配置→插件→diag-bridge 打开「结果库总开关」。', isError: true }
          }
          const probe = await probeResults(ctx)
          if (!probe.ok) return { text: probe.reason, isError: true }
          const id = String(args.result_id ?? '').trim()
          if (!id) return { text: 'result_id 必填(先用 diag_results 检索)。', isError: true }
          const base = baseOf(ctx)
          const wantMd = args.include_md === true
          const cap = Math.min(50000, Math.max(500, Math.round(Number(args.md_max_chars) || resultsMdMaxOf(ctx))))
          const body = await jget(ctx, `${base}/api/external/v1/results/${encodeURIComponent(id)}?include_md=${wantMd ? 'true' : 'false'}`)
          const d = body.data ?? {}
          const sj = d.summary_json ?? {}
          const meta = d.metadata ?? {}
          const parts = [
            `result_id=${d.result_id ?? id}`,
            `标题=${d.title ?? '-'} 意图=${d.intent ?? '-'} 评分=${d.score ?? '-'} 结论=${d.verdict ?? '-'}`,
            `摘要=${String(d.summary ?? '').slice(0, 800)}`,
          ]
          const kn = sj.key_numbers
          if (kn && Object.keys(kn).length) parts.push(`关键数字=${JSON.stringify(kn)}`)
          if (sj.sources) parts.push(`数字溯源=summary_json.sources(每个数字钉到 工件路径#字段)`)
          const artifacts = meta.artifacts ?? []
          if (artifacts.length) parts.push(`工件 ${artifacts.length} 项:${artifacts.slice(0, 12).map(a => a.path ?? a).join(', ')}${artifacts.length > 12 ? ' …' : ''}`)
          const htmls = d.files?.html ?? []
          if (htmls.length) parts.push(`HTML 报告 ${htmls.length} 份(在线查看需带 ?token=<诊断API Token>):${htmls.slice(0, 4).map(h => absoluteUrl(base, h.url)).join(', ')}`)
          parts.push(`报告=${absoluteUrl(base, d.report_md_url)}`)
          if (d.run) parts.push(`run=${d.run.run_id} ${d.run.status}${d.run.session_resumable ? '(可续聊)' : ''}`)
          if (d.derived) parts.push('(本条为按需派生记录:行缺失时详情接口即时生成并标注 derived=true)')
          if (wantMd && typeof d.report_md === 'string' && d.report_md.length) {
            const md = d.report_md
            if (md.length > cap) parts.push(`\nreport.md(截断 ${cap}/${md.length} 字符,全文用上面的报告 URL):\n${md.slice(0, cap)}\n…[已截断]`)
            else parts.push(`\nreport.md:\n${md}`)
          }
          const edited = d.description
          if (edited) parts.push(`\n用户描述=${String(edited).slice(0, 400)}`)
          if ((d.tags ?? []).length) parts.push(`标签=[${d.tags.join(',')}]`)
          parts.push('\n补充描述/标签 → diag_result_annotate(result_id, description, tags)。')
          return { text: parts.filter(Boolean).join('\n') }
        }
        catch (err) {
          return { text: `diag_result_get 失败: ${mapResultsError(err, baseOf(ctx))}`, isError: true }
        }
      },
    })

    registerDiagnosticTool(ctx, {
      name: 'diag_result_annotate',
      label: '编辑结果元数据',
      description: '编辑一条分析结果的元数据(description ≤2000 / tags ≤16×≤40 / title ≤200),用于沉淀"这条结果代表什么、何时复用"。只改元数据、不触产线;需插件设置「允许元数据编辑」且调用者是 lead;属主校验最终在 IDD 侧(非属主 403 如实回执)。',
      parameters: {
        type: 'object',
        properties: {
          result_id: { type: 'string', description: '结果 id(diag_results 返回)' },
          description: { type: ['string', 'null'], description: '结果描述(≤2000 字符;null=清除回落自动摘要)' },
          tags: { type: 'array', items: { type: 'string' }, description: '标签数组(≤16 项,单项 ≤40 字符)' },
          title: { type: 'string', description: '标题(≤200 字符)' },
        },
      },
      required: ['result_id'],
      roles: ['lead'],
      // 写类(PATCH 结果元数据):纳入插件写族 fail-closed 判定
      riskClass: 'write',
      noRefs: true,
      handler: async (args) => {
        try {
          if (!resultsEnabledOf(ctx)) {
            return { text: '分析结果库未启用:请在 系统设置→运行配置→插件→diag-bridge 打开「结果库总开关」。', isError: true }
          }
          if (!resultsAllowAnnotateOf(ctx)) {
            return { text: '元数据编辑未开放:请管理员在插件设置打开「允许元数据编辑」(results_allow_annotate)。', isError: true }
          }
          const probe = await probeResults(ctx)
          if (!probe.ok) return { text: probe.reason, isError: true }
          const id = String(args.result_id ?? '').trim()
          if (!id) return { text: 'result_id 必填。', isError: true }
          const patch = {}
          let touched = 0
          if (args.description !== undefined) {
            patch.description = args.description
            touched += 1
          }
          if (args.tags !== undefined) {
            patch.tags = args.tags
            touched += 1
          }
          if (args.title !== undefined) {
            patch.title = args.title
            touched += 1
          }
          if (!touched) return { text: '至少给 description / tags / title 之一。', isError: true }
          const base = baseOf(ctx)
          await jpatch(ctx, `${base}/api/external/v1/results/${encodeURIComponent(id)}`, patch)
          // 回读校验:PATCH 响应不含 display_text,重新 GET 详情确认落库;
          // IDD 详情接口不返回 display_text,按索引口径本地拼(description || summary)
          const detail = (await jget(ctx, `${base}/api/external/v1/results/${encodeURIComponent(id)}?include_md=false`)).data ?? {}
          ctx.kv.set('diag.results.lastWrite', JSON.stringify({ at: Date.now(), resultId: id, fields: Object.keys(patch) }))
          const displayText = String(detail.description || detail.summary || '').slice(0, 160)
          return { text: `已更新 result_id=${id}:title=${detail.title ?? '-'}\ndescription=${String(detail.description ?? '(未改/为空)').slice(0, 200)}\ntags=[${(detail.tags ?? []).join(',')}]\n(display_text 现为:${displayText || '(空)'}…)。` }
        }
        catch (err) {
          return { text: `diag_result_annotate 失败: ${mapResultsError(err, baseOf(ctx))}`, isError: true }
        }
      },
    })

    function briefOf(args) {
      return args.brief === undefined ? true : Boolean(args.brief)
    }

    // 路由 ×3(挂 /api/plugins/diag-bridge/*)
    ctx.route('GET', '/health', async () => {
      const runs = kvRuns(ctx)
      const byStatus = {}
      for (const { meta } of runs) byStatus[meta?.status ?? 'unknown'] = (byStatus[meta?.status ?? 'unknown'] ?? 0) + 1
      // WS-4 S3:工具调用计数(ok/err 分账;与 rag-bridge health 同口径)
      const toolCounters = {}
      for (const [k, v] of Object.entries(ctx.kv.all())) {
        const m = /^usage\.(.+)\.(ok|err)$/.exec(k)
        if (!m) continue
        toolCounters[m[1]] ??= { ok: 0, err: 0 }
        toolCounters[m[1]][m[2]] = Number(v) || 0
      }
      const base = baseOf(ctx)
      let remote
      let tokenState = { configured: Boolean(diagTokenOf(ctx)), accepted: null }
      if (base) {
        try {
          // 连通性:/api/health 是公开端点(无鉴权),只回答「服务在不在」。
          const res = await ctx.http.get(`${base}/api/health`, { timeoutMs: 5000 })
          const body = await res.json().catch(() => null)
          remote = res.ok && body
            ? { status: body.status ?? 'ok', activeRuns: body.checks?.activeRuns ?? null }
            : { status: `HTTP ${res.status}`, activeRuns: null }
          // Token 有效性:/api/health 不校验鉴权,必须另打一个受保护端点,
          // 否则 token 配错时健康面依旧 ok —— 配置错误完全不可见(实测踩过)。
          if (tokenState.configured) {
            try {
              const auth = await ctx.http.get(`${base}/api/files/workspace`, {
                timeoutMs: 5000,
                headers: authHeadersOf(ctx),
              })
              if (auth.status === 401 || auth.status === 403) {
                tokenState = { configured: true, accepted: false, hint: authHint(auth.status, 'Token 被上游拒绝') }
                remote = { ...remote, auth: `HTTP ${auth.status}(鉴权被拒)`, hint: tokenState.hint }
              }
              else if (auth.ok) {
                tokenState = { configured: true, accepted: true }
                remote = { ...remote, auth: 'ok' }
              }
              else {
                remote = { ...remote, auth: `HTTP ${auth.status}` }
              }
            }
            catch (err) {
              remote = { ...remote, auth: 'unreachable', authError: String(err?.message ?? err) }
            }
          }
          else {
            tokenState = { configured: false, accepted: null }
          }
        }
        catch (err) {
          remote = { status: 'unreachable', error: String(err?.message ?? err) }
        }
      }
      else {
        remote = { status: 'bad_base_url' }
      }
      return {
        plugin: ctx.name,
        base: base ?? String(ctx.kv.get('diag.base_url') || DEFAULT_BASE),
        contract: contractModeOf(ctx),
        harness: harnessOf(ctx),
        auth: diagTokenOf(ctx) ? 'bearer' : 'anonymous',
        /** Token 配置态 + 实测是否被上游接受(401/403 → false;网络不通 → null) */
        token: tokenState,
        remote,
        runs: { total: runs.length, byStatus },
        toolCounters,
      }
    })

    /**
     * 审计接入(2026-11-14):插件经动态 import 装载,Nitro 的 `@/server` 别名在
     * live 宿主不生效(与 RSI 插件同因,实测 adapter 注册整段失败)。宿主注入的
     * ops.record 优先;回退分支只服务测试/未 seed 的嵌入场景。
     */
    async function recordLineAudit(entry) {
      try {
        const recordOps = await ctx?.services?.get?.('ops.record')
        if (typeof recordOps === 'function') {
          recordOps(entry)
          return
        }
      }
      catch { /* 宿主服务缺失:走回退 */ }
      try {
        const { recordOps } = await import('@/server/services/workshop/ops/ops')
        recordOps(entry)
      }
      catch { /* 审计不可用不改变授权语义 */ }
    }

    // P1 安全收敛(2026-11-14):快照读取产线 DAQ 时序并上传外部诊断服务,
    // 必须按用户×产线授权收敛 —— readonly 及以上才可访问;授予/拒绝均留审计痕。
    async function lineGate(event, line, action) {
      const user = event?.awUser
      if (!user?.id) return { ok: false, error: 'FORBIDDEN_LINE: 无法解析请求用户(需要用户 token)' }
      const mode = typeof ctx.permissions?.lineMode === 'function'
        ? ctx.permissions.lineMode(user, line)
        : 'none'
      if (mode === 'none') {
        await recordLineAudit({
          actor: user.id, actorName: user.name ?? '', actorKind: 'user',
          action: `${action}.denied`, kind: 'read', scope: 'system',
          targetKind: 'line', targetId: line,
          summary: `诊断访问被拒(无产线权限):${line}`,
        })
        return { ok: false, error: `FORBIDDEN_LINE: 无产线 ${line} 权限(需只读及以上,请联系管理员授权)` }
      }
      await recordLineAudit({
        actor: user.id, actorName: user.name ?? '', actorKind: 'user',
        action, kind: 'read', scope: 'system',
        targetKind: 'line', targetId: line,
        summary: `诊断产线数据访问(${mode}):${line}`,
      })
      return { ok: true, mode }
    }

    ctx.route('POST', '/snapshot', async (event) => {
      try {
        const b = event?.awBody ?? {}
        const line = String(b.line ?? '').trim()
        if (!line) return { success: false, error: 'line 必填(产线 id)' }
        const gate = await lineGate(event, line, 'diag.snapshot.access')
        if (!gate.ok) return { success: false, error: gate.error }
        const toMs = Number(b.to_ms) > 0 ? Number(b.to_ms) : Date.now()
        const fromMs = Number(b.from_ms) > 0 ? Number(b.from_ms) : toMs - 60 * MIN
        if (fromMs >= toMs) return { success: false, error: 'from_ms 必须小于 to_ms' }
        const snap = await snapshotCore(ctx, line, fromMs, toMs)
        if (!snap.ok) return { success: false, error: snap.error }
        return { success: true, csvPath: snap.csvPath, rows: snap.rows, nodes: snap.nodes, fromMs: snap.fromMs, toMs: snap.toMs }
      }
      catch (err) {
        return { success: false, error: String(err?.message ?? err) }
      }
    })

    // 运行列表:按用户产线可见面收敛(无产线归属的历史 run 仅管理员可见)
    ctx.route('GET', '/runs', async (event) => {
      const user = event?.awUser
      if (!user?.id) return { success: false, error: 'FORBIDDEN_LINE: 无法解析请求用户(需要用户 token)' }
      const visible = typeof ctx.permissions?.visibleLineIds === 'function'
        ? ctx.permissions.visibleLineIds(user)
        : null // null = 不限(仅 admin;editor 也走 grant 面)
      if (user.role !== 'admin' && visible == null) {
        return { success: false, error: 'FORBIDDEN_LINE: 无法解析产线授权面,请重新登录' }
      }
      const rows = kvRuns(ctx)
        .sort((a, b) => (b.meta?.createdAt ?? 0) - (a.meta?.createdAt ?? 0))
        .filter(({ meta }) => {
          const line = String(meta?.line ?? '').trim()
          if (!line) return user.role === 'admin'
          return visible == null ? true : visible.has(line)
        })
        .map(({ id, meta }) => ({ runId: id, ...meta }))
      return { success: true, runs: rows }
    })

    // 报告查看(面板/前端):run_id → 诊断任务 → workspace run 目录 → report md 内容
    ctx.route('GET', '/report', async (event) => {
      try {
        const u = new URL(String(event?.path ?? event?.node?.req?.url ?? ''), 'http://local')
        const runId = String(u.searchParams.get('run_id') ?? '').trim()
        if (!runId) return { success: false, error: 'run_id 必填' }
        // P1:报告按 run 归属产线收敛(无产线归属的历史 run 仅管理员可读)
        const meta = ctx.kv.get(runKey(runId)) ?? {}
        const runLine = String(meta?.line ?? '').trim()
        const user = event?.awUser
        if (!user?.id) return { success: false, error: 'FORBIDDEN_LINE: 无法解析请求用户(需要用户 token)' }
        if (user.role !== 'admin') {
          const visible = typeof ctx.permissions?.visibleLineIds === 'function'
            ? ctx.permissions.visibleLineIds(user)
            : new Set()
          if (!runLine || (visible != null && !visible.has(runLine))) {
            return { success: false, error: `FORBIDDEN_LINE: 无权查看诊断 ${runId} 的报告(产线归属不满足)` }
          }
        }
        const base = baseOf(ctx)
        if (!base) return { success: false, error: 'diag.base_url 非法' }
        const contract = String(meta?.contract ?? contractModeOf(ctx))
        if (contract === 'v1') {
          // v1:终态结果稳定可读(report_md 内联 + files.report_md_url);运行中 409
          const q = await v1Result(ctx, meta?.taskId || runId, 15000)
          if (!q.ok) {
            if (q.status === 409) return { success: false, error: `诊断 ${runId} 尚未到终态(EXTERNAL_TASK_RUNNING),报告未就绪` }
            return { success: false, error: mapV1Error(q, { base }) }
          }
          const d = q.body?.data ?? {}
          if (String(d.status ?? '') !== 'completed') {
            return { success: false, error: `诊断 ${runId} 状态 ${d.status ?? 'unknown'},报告未就绪` }
          }
          const norm = normalizeResult(d)
          return {
            success: true,
            run_id: runId,
            run_name: d.name ?? meta?.name ?? '',
            report: {
              content: norm.reportMd || '(报告正文未内联到结果信封;请用 url 打开完整报告)',
              url: norm.reportUrl ? absoluteUrl(base, norm.reportUrl) : '',
            },
          }
        }
        const st = (await jget(ctx, `${base}/api/diagnosis/tasks/${encodeURIComponent(runId)}`, 8000)).data ?? {}
        if (String(st.status ?? '') !== 'completed') {
          return { success: false, error: `诊断 ${runId} 状态 ${st.status ?? 'unknown'},报告未就绪` }
        }
        const ws = (await jget(ctx, `${base}/api/files/workspace`, 8000)).data ?? []
        const names = (Array.isArray(ws) ? ws : [])
        // 目录命名不统一(<ts>_<scene> 或 <ts>_<scene>_<runId>):runId → scene → 最新 逐级兜底
        const hit = names.find(e => String(e?.name ?? '').includes(runId))
          ?? names.find(e => meta?.scene && String(e?.name ?? '').toLowerCase().includes(String(meta.scene).toLowerCase()))
          ?? (names.length ? names.slice().sort((a, b) => Number(b?.created ?? 0) - Number(a?.created ?? 0))[0] : null)
        if (!hit) return { success: false, error: `诊断服务 workspace 未找到 ${runId} 的运行目录` }
        const rep = (await jget(ctx, `${base}/api/files/workspace/report/${encodeURIComponent(hit.name)}`, 15000)).data
        return { success: true, run_id: runId, run_name: hit.name, report: rep ?? null }
      }
      catch (err) {
        return { success: false, error: String(err?.message ?? err) }
      }
    })

    // ── 路由 ×4:分析结果库(§16;UI 面板同源,读写开关与工具一致) ────────────
    ctx.route('GET', '/results', async (event) => {
      try {
        if (!resultsEnabledOf(ctx)) return { success: false, error: '结果库未启用(results_enabled)' }
        const probe = await probeResults(ctx)
        if (!probe.ok) return { success: false, error: probe.reason }
        const base = baseOf(ctx)
        const u = new URL(String(event?.path ?? event?.node?.req?.url ?? ''), 'http://local')
        const params = new URLSearchParams()
        for (const key of ['q', 'intent', 'category_id', 'tag', 'scene', 'harness', 'min_score', 'sort', 'limit', 'offset', 'brief']) {
          const v = u.searchParams.get(key)
          if (v !== null && v !== '') params.set(key, v)
        }
        if (!params.has('limit')) params.set('limit', String(resultsDefaultLimitOf(ctx)))
        if (!params.has('brief')) params.set('brief', 'true')
        const body = await jget(ctx, `${base}/api/external/v1/results?${params.toString()}`)
        return { success: true, data: body.data }
      }
      catch (err) {
        return { success: false, error: mapResultsError(err, baseOf(ctx)) }
      }
    })

    ctx.route('GET', '/results/detail', async (event) => {
      try {
        if (!resultsEnabledOf(ctx)) return { success: false, error: '结果库未启用(results_enabled)' }
        const probe = await probeResults(ctx)
        if (!probe.ok) return { success: false, error: probe.reason }
        const u = new URL(String(event?.path ?? event?.node?.req?.url ?? ''), 'http://local')
        const id = String(u.searchParams.get('id') ?? '').trim()
        if (!id) return { success: false, error: 'id 必填(result_id = run_id)' }
        const includeMd = u.searchParams.get('include_md') === 'true' ? 'true' : 'false'
        const base = baseOf(ctx)
        const body = await jget(ctx, `${base}/api/external/v1/results/${encodeURIComponent(id)}?include_md=${includeMd}`)
        const d = body.data ?? {}
        // D5 跨机语义:不向浏览器透出 IDD 主机绝对路径;报告/HTML 一律给可打开的 URL
        const safe = {
          ...d,
          metadata: d.metadata ? { ...d.metadata, workspace_path: undefined } : d.metadata,
          files: {
            ...(d.files ?? {}),
            html: (d.files?.html ?? []).map(h => ({ path: h.path, url: absoluteUrl(base, h.url) })),
            report_md_path: undefined,
          },
          report_md_url: absoluteUrl(base, d.report_md_url),
        }
        return { success: true, data: { ...safe, baseUrl: base, canAnnotate: resultsAllowAnnotateOf(ctx) && String(event?.awUser?.role ?? '') === 'admin' } }
      }
      catch (err) {
        return { success: false, error: mapResultsError(err, baseOf(ctx)) }
      }
    })

    ctx.route('PATCH', '/results/edit', async (event) => {
      try {
        if (!resultsEnabledOf(ctx)) return { success: false, error: '结果库未启用(results_enabled)' }
        if (!resultsAllowAnnotateOf(ctx)) return { success: false, error: '元数据编辑未开放(results_allow_annotate)' }
        // 写面角色闸门(文档 D3):UI 路由是用户面,要求 AW 管理员;
        // Agent 面走 diag_result_annotate 工具(lead-only + IDD 属主校验)。
        if (String(event?.awUser?.role ?? '') !== 'admin') {
          return { success: false, error: '元数据编辑需要管理员身份(当前账号角色不足)' }
        }
        const probe = await probeResults(ctx)
        if (!probe.ok) return { success: false, error: probe.reason }
        const u = new URL(String(event?.path ?? event?.node?.req?.url ?? ''), 'http://local')
        const id = String(u.searchParams.get('id') ?? '').trim()
        if (!id) return { success: false, error: 'id 必填(result_id = run_id)' }
        const b = event?.awBody ?? {}
        const patch = {}
        for (const key of ['description', 'tags', 'title']) {
          if (b[key] !== undefined) patch[key] = b[key]
        }
        if (!Object.keys(patch).length) return { success: false, error: '至少给 description/tags/title 之一' }
        const base = baseOf(ctx)
        await jpatch(ctx, `${base}/api/external/v1/results/${encodeURIComponent(id)}`, patch)
        const detail = (await jget(ctx, `${base}/api/external/v1/results/${encodeURIComponent(id)}?include_md=false`)).data ?? {}
        ctx.kv.set('diag.results.lastWrite', JSON.stringify({ at: Date.now(), resultId: id, fields: Object.keys(patch) }))
        return { success: true, data: { ...detail, baseUrl: base, canAnnotate: true } }
      }
      catch (err) {
        return { success: false, error: mapResultsError(err, baseOf(ctx)) }
      }
    })

    ctx.route('GET', '/results/categories', async () => {
      try {
        if (!resultsEnabledOf(ctx)) return { success: false, error: '结果库未启用(results_enabled)' }
        const probe = await probeResults(ctx)
        if (!probe.ok) return { success: false, error: probe.reason }
        const base = baseOf(ctx)
        const body = await jget(ctx, `${base}/api/external/v1/results/categories`)
        return { success: true, data: body.data }
      }
      catch (err) {
        return { success: false, error: mapResultsError(err, baseOf(ctx)) }
      }
    })

    ctx.logger.info('diag-bridge 就绪(v2.4):工具 diag_run/diag_status/diag_chat/diag_stop/diag_deposit/diag_results/diag_result_get/diag_result_annotate + 路由 health/runs/snapshot/report/results;external v1 定轨;轮询 15s 已启动')
  },
}
