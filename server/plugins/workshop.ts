/**
 * Workshop 启动插件(设计文档 §8)。
 * Nitro 启动时:创建 data/ 目录 → openWorkshopDb(data/workshop.sqlite)→ 装配 5 个 repo
 * + createAgentImpl 工厂 → createAgentChannelManager → restore() 恢复运行时
 * → 为有 lead 的 channel 启动 SchedulerLoop → 挂 globalThis.__workshopManager。
 *
 * 导出:
 *  - getWorkshopManager():读取进程级 manager 单例(先检查已设置;未初始化抛 503)
 *  - ensureLeadSchedulerLoop():为 channel 装配并启动 lead 的 SchedulerLoop(幂等)
 *
 * 注意:不静态 import 'nitropack/runtime/plugin'——defineNitroPlugin 是恒等函数,
 * 插件 default 直接导出普通函数即可,避免把 nitropack 依赖引入可被 tsx 直跑测试
 * 导入的模块图(顶层 node_modules 无 nitropack 符号链接)。
 */
import { mkdirSync } from 'node:fs'
import { resolve } from 'node:path'
import { ensureDataDir } from '@/shared/config/home.mjs'
import { openWorkshopDb, initWorkshopDb } from '../services/workshop/db/database'
import { backupRegistry } from '../services/workshop/db/backup-registry'
import { createChannelRepo } from '../services/workshop/db/channel.repo'
import { createAgentRepo } from '../services/workshop/db/agent.repo'
import { createChannelAgentRepo } from '../services/workshop/db/channel-agent.repo'
import { createTeamRepo } from '../services/workshop/db/team.repo'
import { createTeamMemberRepo } from '../services/workshop/db/team-member.repo'
import { createChannelTemplateRepo } from '../services/workshop/db/channel-template.repo'
import { createTaskRepo } from '../services/workshop/db/task.repo'
import { createMessageRepo } from '../services/workshop/db/message.repo'
import { createSubscriptionRepo } from '../services/workshop/db/subscription.repo'
import { createMemoryRepo } from '../services/workshop/db/memory.repo'
import { createUserRepo } from '../services/workshop/db/user.repo'
import { createChannelEventRepo } from '../services/workshop/db/channel-event.repo'
import { createScheduledTaskRepo } from '../services/workshop/db/scheduled-task.repo'
import { createChannelMemberRepo } from '../services/workshop/db/channel-member.repo'
import { createChatMessageRepo } from '../services/workshop/db/chat-message.repo'
import { createNotificationRepo } from '../services/workshop/db/notification.repo'
import { createOutboxRepo } from '../services/workshop/db/outbox.repo'
import { createHitlRequestRepo } from '../services/workshop/db/hitl-request.repo'
import { createImprovementRepo } from '../services/workshop/db/improvement.repo'
import { initProjectService } from '../services/workshop/projects/service'
import { startProjectReconciler } from '../services/workshop/projects/reconciler'
import { initProjectKernel } from '../services/workshop/projects/kernel'
import { createProjectKernelRepo } from '../services/workshop/db/project-kernel.repo'

import { userRepository } from '@/server/repositories/user.repository'
import { createApprovalHistoryRepo, createAlarmEventRepo, createAuditRepo, createApprovalRequestRepo } from '../services/workshop/db/ops.repo'
import { bindOpsRepos } from '../services/workshop/ops/ops'
import { configureHitlResolver } from '../services/workshop/agents/hitl-registry'
import { reconcileHitlOnStartup } from '../services/workshop/agents/hitl-decision'
import { configureAgentBadgeResolver } from '../services/workshop/agents/agent-badge'
import { ensureAllEventRecorders, ensureStream } from '../api/workshop/ws'
import { ensureHubBound } from '../api/workshop/ws/hub'
import { closeAllStreams } from '../api/workshop/ws/streams'
import { createAgentImpl } from '../services/workshop/agents/factory'
import {
  createAgentChannelManager,
  type AgentChannelManager,
  type AllRepos,
  type ManagerDeps,
} from '../services/workshop/runtime/manager'
import { AppError } from '../utils/errors'
import { workshopSettings } from '../services/workshop/settings'
import { configureAmlRuntime } from '../services/workshop/aml/runtime'
import { recoverInterruptedJobs, shutdownOrchestrator } from '../services/workshop/aml/job-orchestrator'
import { envStatus, startCreateVenv } from '../services/workshop/aml/env-manager'
import { attachOmpPluginBridge } from '../services/workshop/agents/plugin-tools'
import { initToolRegistrySync } from '../services/workshop/tools/registry'
import { initToolRegistryDb } from '../services/workshop/db/tool-registry.repo'
import { initChannelPluginsDb } from '../services/workshop/db/channel-plugins.repo'
import { startAmlRetentionTimer, stopAmlRetentionTimer } from '../services/workshop/aml/retention'
import { startInterventionAssessmentScheduler } from '../services/workshop/aml/intervention-scheduler'
import { configureMesDatasets, defaultDatasetsDir } from '../services/workshop/mes/mes-datasets'
import { configureAnalysisRepo } from '../services/workshop/analysis/analysis.repo'
import { configureMesHooks } from '../services/workshop/mes/mes-hook'
import { reconcileDispatchCards } from '../services/workshop/optimization/dispatch.service'
import { reconcilePendingTuning } from '../services/workshop/dcw/tuning-history/store'
import { reconcileOpenWriteAttempts } from '../services/workshop/dcw/write-attempt-ledger'

declare global {

  var __workshopManager: AgentChannelManager | undefined
}

/** 读取进程级 manager 单例(先检查已设置;未初始化抛 503) */
export function getWorkshopManager(): AgentChannelManager {
  const manager = globalThis.__workshopManager
  if (!manager) {
    throw new AppError(503, 'WORKSHOP_NOT_READY', 'workshop 尚未初始化(plugin 未执行)')
  }
  return manager
}

/**
 * 为 channel 装配并启动 lead 的 SchedulerLoop(幂等)。
 * 委托 manager.ensureChannelActive(懒加载:装配 lead + 调度循环)。
 */
export function ensureLeadSchedulerLoop(
  manager: AgentChannelManager,
  channelId: string,
  options?: { tickMs?: number, stallMs?: number },
): void {
  manager.ensureChannelActive(channelId, options)
}

/**
 * Nitro 启动插件(默认导出普通函数;defineNitroPlugin 为恒等包装)。
 * 注意:runNitroPlugins 同步调用 plugin,不 await 返回值;manager.restore() 方法体全同步
 * (无 await 语句),直接调用即同步完成恢复,故此处不 await。
 * 幂等:globalThis.__workshopManager 已设置(如测试预置)则跳过初始化。
 */
export default function workshopPlugin(nitroApp: {
  hooks: { hook(name: string, fn: (...args: unknown[]) => void | Promise<void>): void }
}): void {
  // 进程级未处理拒绝兜底(Node ≥23 默认对 unhandledRejection 抛错可击穿整个服务)。
  // 环境型连接复位(休眠/断网后陈旧 socket read ECONNRESET、omp 子进程管道抖动等)
  // 不应让服务崩溃;记录上下文后继续运行(正常业务错误仍走各自显式处理路径)。
  process.on('unhandledRejection', (reason) => {
    console.error('[workshop] 未处理 Promise rejection(已兜底,不影响服务):', reason)
  })

  // 先检查已设置:避免重复装配覆盖既有单例
  if (globalThis.__workshopManager) return

  const bootStartedAt = performance.now()
  const phase = (label: string, at: number) => {
    const ms = Math.round(performance.now() - at)
    if (ms >= 50) console.log(`[workshop] 启动阶段 ${label}: ${ms}ms`)
  }

  // 数据目录经配置根解析（repo: <repo>/.AgentWorkShop/data;home: ~/.AgentWorkShop/data;
  // ensureDataDir 自动迁移旧 cwd/data 位置,目录不存在则创建）
  const dataDir = ensureDataDir()
  mkdirSync(dataDir, { recursive: true })

  // 打开(或创建)数据库 → 初始化(建表 + PRAGMA;openWorkshopDb 已内置,显式再调一次保持幂等)
  const dbStartedAt = performance.now()
  const db = openWorkshopDb(resolve(dataDir, 'workshop.sqlite'))
  initWorkshopDb(db)
  phase('db-open', dbStartedAt)
  // 让自持第二连接的两个仓储复用主连接:同文件双连接会争写锁(busy_timeout 仅 4s),
  // 备份/批量 channel_events 持锁窗口里保存工具策略或插件开关会 SQLITE_BUSY。
  initToolRegistryDb(db)
  initChannelPluginsDb(db)
  // 登记主连接(备份插件 serialize 跑在主连接上,杜绝第二连接失效语句的事故)
  backupRegistry.register(resolve(dataDir, 'workshop.sqlite'), db)

  // 装配 repos + Agent impl 工厂
  const repos: AllRepos = {
    users: createUserRepo(db),
    channelEvents: createChannelEventRepo(db),
    channels: createChannelRepo(db),
    agents: createAgentRepo(db),
    teams: createTeamRepo(db),
    teamMembers: createTeamMemberRepo(db),
    channelTemplates: createChannelTemplateRepo(db),
    channelAgents: createChannelAgentRepo(db),
    messages: createMessageRepo(db),
    subscriptions: createSubscriptionRepo(db),
    tasks: createTaskRepo(db),
    memories: createMemoryRepo(db),
    // v16 定时任务(scheduled_tasks / scheduled_task_runs)
    schedules: createScheduledTaskRepo(db),
    // v17 群聊层:成员 / 群聊事实表 / 用户通知 / outbox / HITL 持久化
    channelMembers: createChannelMemberRepo(db),
    chatMessages: createChatMessageRepo(db),
    notifications: createNotificationRepo(db),
    outbox: createOutboxRepo(db),
    hitlRequests: createHitlRequestRepo(db),
    // RSI 改进提案(WP-D2;学习环与写治理的唯一交接面)
    improvements: createImprovementRepo(db),
  }
  // S4/S5/R1/R3:合规三表仓储接线(审批历史/报警事件/审计日志/高危复核)
  bindOpsRepos({
    approvalHistory: createApprovalHistoryRepo(db),
    alarmEvents: createAlarmEventRepo(db),
    audit: createAuditRepo(db),
    approvalRequests: createApprovalRequestRepo(db),
  })
  const deps: ManagerDeps = { repos, implFactory: createAgentImpl, db, dataDir }

  // AML 自动建模平台:装配仓储 + 中断作业恢复 + GC 定时器(见 services/workshop/aml)
  configureAmlRuntime(db, dataDir)
  // R70 启动对账：不触碰控制器、不自动重发；写尝试与调控投影各自独立收口。
  try {
    const writeReport = reconcileOpenWriteAttempts(db)
    if (writeReport.notSent.length || writeReport.unknown.length) {
      console.warn(`[workshop] R70 写尝试启动对账:not_sent=${writeReport.notSent.length} unknown=${writeReport.unknown.length}(不自动重发)`)
    }
  }
  catch (err) {
    console.warn('[workshop] R70 写尝试启动对账失败(不阻断启动):', err instanceof Error ? err.message : err)
  }
  try {
    const tuningReport = reconcilePendingTuning(db)
    if (tuningReport.notSent.length || tuningReport.unknown.length) {
      console.warn(`[workshop] R70 调控历史启动对账:not_sent=${tuningReport.notSent.length} unknown=${tuningReport.unknown.length}(不自动重发)`)
    }
  }
  catch (err) {
    console.warn('[workshop] R70 调控历史启动对账失败(不阻断启动):', err instanceof Error ? err.message : err)
  }
  // R70：重启后即使无人打开页面，也启动只读漂移巡检（30s 首轮；不写设备）。
  void import('../services/workshop/dcw/dcw-controller')
    .then(({ getDcwController }) => getDcwController().ensureDriftMonitor())
    .catch((err) => { console.warn('[workshop] R70 漂移巡检启动失败(不阻断启动):', err instanceof Error ? err.message : err) })
  recoverInterruptedJobs()
  startAmlRetentionTimer()
  // AW-02:RSI 干预到期自动判定调度器(AML_SCHEDULER_INTERVAL_MS>0 开启;默认关闭)
  startInterventionAssessmentScheduler()
  // 内置训练器/问题模板真实注册(G1.4):配置驱动训练与求解都在启动即可解析
  void import('@/server/services/workshop/process-model/trainers')
    .then(({ registerBuiltinOptimizerAdapters }) => registerBuiltinOptimizerAdapters())
    .catch((err) => { console.warn('[workshop] 内置优化器 Adapter 注册失败:', err instanceof Error ? err.message : err) })
  // 环境重建前停止 Solver Worker 池(Windows venv 目录占用)
  void import('@/server/services/workshop/optimization/worker-client')
    .then(({ shutdownSolverWorkers }) => {
      ;(globalThis as { __optimizerShutdownWorkers?: () => void }).__optimizerShutdownWorkers = shutdownSolverWorkers
    })
    .catch(() => { /* 模块不可用不阻断启动 */ })

  // MES 数据集服务(新表由 SCHEMA_SQL 启动建出;CSV 落 <configRoot>/datasets/<id>.csv)
  configureMesDatasets(db, defaultDatasetsDir(dataDir))
  // MES 数据下沉 hook 运行时(产物落 <configRoot>/data/mes-artifacts/<nodeId>/)
  configureMesHooks(dataDir)

  // 数据分析系统:分析报告台账(v26 新表由 SCHEMA_SQL 启动建出)
  configureAnalysisRepo(db)

  // 插件 omp 工具注册桥:启动即接管 pending 队列(此前首次 spawn omp agent 才挂桥,
  // 全新实例未 spawn 前 kb_agent/diag_run 等插件工具会一直"未知工具")
  attachOmpPluginBridge()

  // 工具目录:把内置 + 插件工具投影到 tool_registry(启动一次,之后订阅插件注册变更)
  initToolRegistrySync()

  // AML 训练环境启动预热(用户规约:启动时检测 uv,有则在运行时目录 <configRoot>/aml/.venv
  // 直接创建训练环境;异步执行不阻塞启动;失败只记日志,可在「运行环境」面板重试)。
  // 延迟到服务完成首轮监听/探活后再探测:uv/Python 子进程与目录统计不得挤占启动关键路径。
  const amlWarmupDelay = Math.max(0, Number(process.env.AW_AML_WARMUP_DELAY_MS ?? 5_000))
  const amlWarmupTimer = setTimeout(() => {
    void (async () => {
      try {
        const st = await envStatus()
        // A fresh/moved home with no uv/Python must also warm up: the one-click
        // bootstrap downloads the pinned uv + managed Python + wheels. This is
        // intentional; tests can opt out with AW_AML_WARMUP=0 when they need a
        // cold environment to inspect discovery state.
        if (!st.venv.ready && process.env.AW_AML_WARMUP !== '0') {
          console.info(`[aml] 启动预热:${st.uv.ok ? `检测到 uv ${st.uv.version}(来源=${st.uv.source})` : st.python.ok ? '检测到系统 Python（回退 venv）' : '未检测到 uv/Python，将自动下载官方 uv、托管 Python 与依赖'}，后台准备训练环境(${st.dirs.venv})...`)
          startCreateVenv()
        }
      }
      catch (err) {
        console.warn('[aml] 启动预热失败(不阻塞启动):', err instanceof Error ? err.message : err)
      }
    })()
  }, amlWarmupDelay)
  amlWarmupTimer.unref?.()

  // 创建 manager → 挂全局单例(后续 REST/A2A/WS 经 getWorkshopManager() 读取)
  const managerStartedAt = performance.now()
  const manager = createAgentChannelManager(deps)
  globalThis.__workshopManager = manager
  phase('manager-create', managerStartedAt)
  // 全时事件录制的前置(必须**先于** restore 重放 chat outbox):
  // ① 绑定 WS hub(幂等,同步):publish 的 400ms 延迟刷盘与 3s rebind sweep 以
  //    hub.boundManager 为前提;
  // ② 为全部存量 channel 建立常驻录制流(函数体无 await,同步完成)。
  // 顺序错误会让 restore 回放阶段发布的事件在流建立前落地 → channel_events 启动空洞。
  try {
    ensureHubBound(manager)
  }
  catch (err) {
    console.warn('[workshop] hub 绑定失败(不阻断启动):', err instanceof Error ? err.message : err)
  }
  // 新频道(含 MCP/Project/模板路径)创建即建录制流,不等首个 WS 订阅
  manager.channelCreatedSink = (channelId) => {
    ensureStream(manager, channelId)
  }
  // 同步预热:失败只记日志,不阻断启动
  try {
    ensureAllEventRecorders(manager)
  }
  catch (err) {
    console.error('[workshop] 事件录制器初始化失败(不阻断启动):', err)
  }
  // 启动对账:上次进程在会话关闭级联中途退出 → closing 会话在此补完 clone 停用与终态。
  // 在开始处理请求前同步收敛;失败不阻断启动(下一次启动会再对账)。
  try {
    manager.reconcileInterruptedSessions()
  }
  catch (err) {
    console.warn('[workshop] 会话关闭对账失败(不阻断启动):', err instanceof Error ? err.message : err)
  }
  // Project 层 V1：项目办公室/生命周期/成员绑定（独立 service，项目状态唯一写者）
  // C11 line grant：人类 actor 的成果读取/操作按产线授权过滤（admin/agent 直通；service 内裁决）。
  const projectStartedAt = performance.now()
  const projectService = initProjectService(manager, db, {
    lineAccessOf: (userId) => {
      const grants = userRepository.lineAccessMap(userId)
      return new Set(grants.keys())
    },
  })
  // Router v3 P0：tasks 状态机 → 项目回调（durable outbox + 立即收敛；tick/30s 兜底）。
  manager.setProjectTaskChangeSink(e => projectService.onTaskStateChange(e.taskId, e.state))
  // H0 开工栅栏：project 来源任务进入 WORKING 前复核项目/工作项/attempt 仍有效。
  manager.setProjectTaskRunnableGuard((projectId, taskId) => projectService.isProjectTaskRunnable(projectId, taskId))
  const projectReconciler = startProjectReconciler(projectService)
  // PR17 M4 调度内核：事件分级消费 + effects outbox + watchdog（10s tick，watchdog 每 3 tick）。
  const projectKernel = initProjectKernel(
    {
      db,
      service: projectService,
      kernelRepo: createProjectKernelRepo(db),
      sendMailbox: async (projectId, text) => {
        const p = db.prepare('SELECT owner_user_id AS ownerUserId, office_channel_id AS officeChannelId, lead_agent_id AS leadAgentId FROM projects WHERE id = ?').get(projectId) as { ownerUserId: string, officeChannelId: string | null, leadAgentId: string | null } | undefined
        if (!p?.officeChannelId || !p.leadAgentId) return
        // P1-7：投递失败不再静默——await + HealthBoard 心跳降级（/projects/:id/health 可观测）
        try {
          await manager.sendImmediateMessage({
            channelId: p.officeChannelId,
            toAgentId: p.leadAgentId,
            parts: [{ text }],
            requireReply: true,
            fromLabel: '项目内核',
          })
        }
        catch (err) {
          const message = err instanceof Error ? err.message : String(err)
          try {
            createProjectKernelRepo(db).health.heartbeat(projectId, 'mailbox', false, message)
          }
          catch { /* 心跳失败不掩盖投递失败 */ }
          console.error(`[project-kernel] mailbox 投递失败(${projectId.slice(0, 8)}): ${message}`)
        }
      },
      notifyOwner: (projectId, title, body, eventId) => {
        const p = db.prepare('SELECT owner_user_id AS ownerUserId, office_channel_id AS officeChannelId FROM projects WHERE id = ?').get(projectId) as { ownerUserId: string, officeChannelId: string | null } | undefined
        if (!p) return
        createNotificationRepo(db).create({
          recipientUserId: p.ownerUserId,
          channelId: p.officeChannelId ?? undefined,
          eventId,
          type: 'project',
          title,
          body,
        })
      },
    },
  )
  projectKernel.start()
  phase('project-init', projectStartedAt)

  // HITL 全局待办:agentId → channelId/agentName 解析器(避免 registry 反向依赖 manager)
  configureHitlResolver((agentId) => {
    const row = repos.channelAgents.findById(agentId)
    return row ? { channelId: row.channelId, agentName: row.name } : null
  })

  // 运维日志徽标:agentId → 「Channel名/成员名」(Agent 下发/判定/回退入册的操作者展示)
  configureAgentBadgeResolver((agentId) => {
    const row = repos.channelAgents.findById(agentId)
    if (!row) return null
    const ch = repos.channels.findById(row.channelId)
    return { name: row.name, channelName: ch?.name ?? row.channelId.slice(0, 8) }
  })

  // 懒加载恢复:仅激活有待办任务的 channel(装配 lead + 调度循环);其余纯持久化
  // restore 内部已分段让出事件循环,避免启动后台恢复阻塞 /api/health;异常仍必须 catch
  // (裸 reject 会被 dev-stability-guard 判 fatal 退出 → 启动崩溃循环)。
  const restoreStartedAt = performance.now()
  void manager.restore()
    .then(() => {
      phase('manager-restore', restoreStartedAt)
      // 恢复完成后启动 30s 会话恢复对账（dead assign/卡住回合有界自动恢复）
      try {
        manager.startSessionRecovery()
      }
      catch (err) {
        console.warn('[workshop] 会话恢复对账启动失败(不阻断):', err instanceof Error ? err.message : String(err))
      }
    })
    .catch(err => console.error('[workshop] restore 失败(不阻断启动):', err))

  // DAQ 采集恢复(时序竞态补挂):daq 插件按 nitro 装配序先于本插件执行,其 boot
  // startAll 时节点运行时多半尚未从 repo 重建(空集,startAll 空转);本插件此处节点
  // 已就绪,补一次 startAll(幂等:已在采的节点 rearm,停用节点不受影响)。dev 下
  // 30s 自动重连循环会掩盖该竞态,生产单次启动必须依赖此处。plugin 为同步函数,
  // 动态 import 落到 microtask,不阻塞其余启动步骤。
  // 端口装配必须先于 resumeAll(2026-10-04 实测事故):bindDaqHostPorts 此前只在
  // daq REST 路由处理时绑定 —— 冷启动无人访问 DAQ 页面时 sweep() 因
  // getDaqHostPorts()=null 永久空转,开机补挂形同虚设(实测 8min 零采样死窗,
  // 首次 API 探测才"顺手救活")。启动即装配端口(幂等),把绑定从"有人访问"收窄为"进程存在"。
  void (async () => {
    try {
      const [{ getDaqController }, { bindDaqHost }] = await Promise.all([
        import('../services/workshop/daq/daq-controller'),
        import('../services/workshop/daq/host-bindings'),
      ])
      const { broadcastSceneEvent } = await import('../services/workshop/scene-events')
      bindDaqHost(broadcastSceneEvent)
      // S10 启动屏障:等 daq 插件把后端装配完(成功或明确降级),再决定是否开采。
      // 此前直接 resumeAll 会让采样先写进占位 SQLite/进程内队列,切库后不迁移。
      const g = globalThis as unknown as {
        __daqInfraReady?: Promise<void>
        __daqInfraStatus?: () => { degraded: boolean, warning?: string }
      }
      if (g.__daqInfraReady) await g.__daqInfraReady
      const infra = g.__daqInfraStatus?.()
      if (infra?.degraded) {
        console.warn(`[workshop] DAQ 基础设施降级,跳过 resumeAll:${infra.warning ?? '后端不可用'}`)
        return
      }
      const st = getDaqController().resumeAll()
      console.log(`[workshop] DAQ 采集补挂完成(running=${st.running},宿主端口已装配)`)
    }
    catch (err) {
      console.error('[workshop] DAQ 采集补挂失败(30s 自动重连可恢复):', err instanceof Error ? err.message : err)
    }
  })()

  // v17 HITL 重启对账(§13.4):把**本进程启动前**的非终态 HITL 条目收敛为 failed,
  // 绝不自动批准。决策服务首次触碰时也会幂等执行,这里显式调一次让语义更早确定
  // (重启后立刻查 pending 就能看到确定状态,而不是等下一个人操作才收敛)。
  // 静态 import:产物是 ESM,运行时没有 require(用 require 会在 .output 下抛 undefined)。
  try {
    const { failed } = reconcileHitlOnStartup()
    if (failed > 0) console.log(`[workshop] HITL 重启对账:${failed} 条非终态待办已标记 failed(不自动批准)`)
  }
  catch (err) {
    console.error('[workshop] HITL 重启对账失败(不影响启动):', err)
  }

  // v16 定时任务运行时:唯一周期 timer,到期触发 → submitChannelTask 下发
  manager.startScheduleRuntime()

  // SW5/D14 启动对账:committed 且无 execute 审计的下发卡 → 判定 unknown/failed(禁自动重放)
  try {
    const reconciled = reconcileDispatchCards()
    if (reconciled.unknown > 0) console.warn('[workshop] optimizer dispatch 对账:unknown/failed =', reconciled.unknown)
  }
  catch (err) {
    console.warn('[workshop] optimizer dispatch 对账失败(不影响启动):', err instanceof Error ? err.message : err)
  }

  // idle sweeper:空闲 agent 超时自动卸载(释放 omp 子进程与内存)。
  // busy 成员有三重守卫(state!==idle / 信箱 pending / lead 活跃任务)不会被卸载,
  // "作业期间进程不断开"由守卫保证;空闲宽限可经 workshop.idle_grace_ms 调整 ——
  // 需要进程更长常驻(免冷启动 30~90s)时调大(env WORKSHOP_IDLE_GRACE_MS 兼容)。
  const idleSweepMs = workshopSettings().idle_sweep_ms
  const idleGraceMs = workshopSettings().idle_grace_ms
  const stopSweeper = manager.startIdleSweeper({ intervalMs: idleSweepMs, graceMs: idleGraceMs })
  phase('sync-startup-total', bootStartedAt)

  // 关机:完整关闭 manager(sweeper + 调度循环 + agent 运行时),关闭数据库
  nitroApp.hooks.hook('close', async () => {
    stopAmlRetentionTimer()
    shutdownOrchestrator()
    stopSweeper()
    manager.stopSessionRecovery()
    projectReconciler.stop()
    projectKernel.stop()
    // shutdown 失败也必须继续刷流并关库:否则最后 400ms 的缓冲事件与 SQLite 句柄一起泄漏。
    try {
      await manager.shutdown()
    }
    catch (err) {
      console.warn('[workshop] manager 停机失败(继续关停):', err instanceof Error ? err.message : err)
    }
    // db.close 之前刷净并退订全部录制流:关停尾部事件(agent.status/task.status)
    // 只在内存缓冲里,先关库会让它们永久丢失(streams 现在生命期 = 进程)。
    try {
      closeAllStreams(manager)
    }
    catch (err) {
      console.warn('[workshop] 事件流关停刷盘失败(继续关闭):', err instanceof Error ? err.message : err)
    }
    db.close()
  })
}
