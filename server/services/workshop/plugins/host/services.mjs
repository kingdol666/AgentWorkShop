/**
 * 插件运行时服务种子(ctx.* 懒绑定)
 * (由 server/services/workshop/plugins/host.mjs 按职责拆出;内容逐行原文搬运)
 */
import { g } from './config.mjs'
import { pluginManifest } from './api.mjs'

export const servicesExt = (g.__awPluginServices ??= {
  registry: new Map(),
  /** 核心服务注册(name → 惰性 getter);宿主启动期 seed */
  register(name, get) {
    this.registry.set(String(name), get)
  },
  /** 插件供服务(自动加 `<plugin>.` 前缀;同前缀同名覆盖;owner 归属供重载清理) */
  provide(plugin, name, get) {
    this.registry.set(`${plugin}.${String(name)}`, get)
    this.owners.set(`${plugin}.${String(name)}`, String(plugin))
  },
  names() {
    return [...this.registry.keys()]
  },
  /**
   * P1(2026-11-14):按 owner 清理插件供服务 —— 重载/停用后旧插件的
   * services 条目必须消失,否则其他插件仍可经 ctx.services.get 拿到旧资源。
   * 只清理 provide(带 owner)条目;宿主 register 的核心服务不受影响。
   */
  unregisterOwner(plugin) {
    this.owners ??= new Map()
    const prefix = `${String(plugin)}.`
    for (const key of [...this.registry.keys()]) {
      if (key.startsWith(prefix) && this.owners.get(key) === String(plugin)) {
        this.registry.delete(key)
        this.owners.delete(key)
      }
    }
  },
  owners: new Map(),
  /** 取运行时服务对象(惰性求值并缓存;失败抛错由调用方兜底) */
  async get(name) {
    const get = this.registry.get(String(name))
    if (!get) throw new Error(`未知运行时服务: ${name}(可用: ${this.names().join(', ')})`)
    get._cache ??= get()
    return await get._cache
  },
})

/** 插件可获取的后端运行时对象(只读取数面;懒加载避免循环导入,失败即抛由插件兜底) */
export async function seedRuntimeServices() {
  // 2026-11-14 PR-G:插件代码不能直接 `import('@/server/...')`(插件经动态 import
  // 装载,Nitro 别名不生效 —— 实测 live 下 RSI adapter 注册整段失败)。研究/证据
  // 工厂与审计入口经宿主服务注入,与 context.runtime 同族。
  servicesExt.register('research.kit', async () => {
    const [{ LocalResearchOrchestrator }, { CandidateEvidenceStore }] = await Promise.all([
      import('@/server/services/workshop/research/orchestrator'),
      import('@/server/services/workshop/evidence/candidate-store'),
    ])
    return { LocalResearchOrchestrator, CandidateEvidenceStore }
  })
  servicesExt.register('ops.record', async () => {
    const { recordOps } = await import('@/server/services/workshop/ops/ops')
    return recordOps
  })
  if (servicesExt.registry.has('daq')) {
    if (!servicesExt.registry.has('context.runtime')) {
      servicesExt.register('context.runtime', async () => {
        const host = g.__awPluginHost
        if (host?.contextRuntime) return host.contextRuntime
        const { createContextRuntimeService } = await import('@/server/services/workshop/context/runtime')
        const manager = await import('@/server/plugins/workshop')
        const runtime = createContextRuntimeService({ repos: manager.getWorkshopManager().deps.repos })
        if (host) host.contextRuntime = runtime
        return runtime
      })
      servicesExt.register('context.adapterRegistry', async () => (await servicesExt.get('context.runtime')).registry)
    }
    return
  }
  servicesExt.register('context.runtime', async () => {
    const host = g.__awPluginHost
    if (host?.contextRuntime) return host.contextRuntime
    const { createContextRuntimeService } = await import('@/server/services/workshop/context/runtime')
    const manager = await import('@/server/plugins/workshop')
    const runtime = createContextRuntimeService({ repos: manager.getWorkshopManager().deps.repos })
    if (host) host.contextRuntime = runtime
    return runtime
  })
  servicesExt.register('context.adapterRegistry', async () => (await servicesExt.get('context.runtime')).registry)
  servicesExt.register('daq', async () => {
    const storage = await import('@/server/services/workshop/daq/storage/index')
    const nodes = await import('@/server/services/workshop/daq/daq-node.repo')
    return {
      query: q => storage.getTsdb().queryTagged(q),
      nodes: () => nodes.getDaqNodeRepo().snapshot(),
    }
  })
  servicesExt.register('lines', async () => {
    const m = await import('@/server/services/workshop/dcw/dcw-line.repo')
    const repo = m.getDcwLineRepo()
    return { list: () => repo.all(), byId: id => repo.byId(id) }
  })
  servicesExt.register('channels', async () => {
    const m = await import('@/server/plugins/workshop')
    const mgr = m.getWorkshopManager()
    return {
      list: () => mgr.deps.repos.channels.list(),
      agents: channelId => mgr.deps.repos.channelAgents.listByChannel(channelId),
    }
  })
  // 平台通告面(插件 → Agent 异步结果回执):deliver 投递并唤醒,claim 轮询方认领。
  // 未接线/测试脚手架下 manager 方法返回 false,插件侧降级为仅日志(行为同旧版)。
  servicesExt.register('notify', async () => {
    const m = await import('@/server/plugins/workshop')
    const mgr = m.getWorkshopManager()
    return {
      deliver: notice => mgr.deliverPlatformNotice(notice),
      claim: (tool, jobId) => mgr.claimPlatformNotice(tool, jobId),
    }
  })
  // Agent 可读面(插件侧授权判定):绑定节点 ∪ 频道绑线产线。
  // diag-bridge 等插件在读取产线数据前必须按调用者身份校验,不能拿全局只读面直读任意产线。
  servicesExt.register('agentScope', async () => {
    const m = await import('@/server/services/workshop/agents/industrial/tool-verify')
    return {
      productionEnabled: agentId => g.__workshopManager?.channelModeForAgent?.(agentId) === 'production_line_integrated',
      readableLines: agentId => g.__workshopManager?.channelModeForAgent?.(agentId) === 'production_line_integrated' ? [...m.resolveRefFaces(agentId).readableLines] : [],
      boundNodes: agentId => g.__workshopManager?.channelModeForAgent?.(agentId) === 'production_line_integrated' ? [...m.resolveRefFaces(agentId).boundNodes] : [],
    }
  })
  servicesExt.register('plugins', async () => pluginManifest())
  // R33 工作区知识作用域(rag-bridge 消费):服务端会话绑定 → 工作区库/模式。
  // 插件经 ctx.services.get('workspace.knowledge') 取本服务;查询失败必须向上抛出,不能视为 legacy。
  servicesExt.register('workspace.knowledge', async () => {
    const m = await import('@/server/plugins/workshop')
    const mgr = m.getWorkshopManager()
    const { workspaceKnowledgeScopeFor } = await import('@/server/services/workshop/db/workspace-settings.repo')
    return {
      /** scopeFor(channelId, sessionId) → { workspaceId, mode, libraryName } | null(无会话/未绑定/knowledge 关闭) */
      scopeFor(channelId, sessionId) {
        return workspaceKnowledgeScopeFor(mgr.deps.db, channelId, sessionId)
      },
    }
  })
  // IN-02 报告上下文 2.0:DCW 控制回路设定值/规格限界(供 diag-bridge 快照 sidecar)。
  // 只读聚合面;取不到时由调用方在 sidecar 里记 status/reason,不编造数值。
  servicesExt.register('dcw.context', async () => {
    const { getDcwRecipeRepo } = await import('@/server/services/workshop/dcw/dcw-recipe.repo')
    const { getDcwNodeRepo } = await import('@/server/services/workshop/dcw/dcw-node.repo')
    const { getActiveLineRun } = await import('@/server/services/workshop/dcw/line-run')
    const { limitsBreakdownOf } = await import('@/server/services/workshop/dcw/param-limits')
    const recipeRepo = getDcwRecipeRepo()
    const nodeRepo = getDcwNodeRepo()
    return {
      /** 按 holdObserve.daqId 反向定位绑定的 DCW 控制节点;未绑定返回 null */
      matchDcwByDaq(daqId) {
        return nodeRepo.all().find(n => n.holdObserve?.daqId === daqId) ?? null
      },
      /** 按控制节点 id 取节点(配方参数回指控制节点) */
      nodeById(id) {
        return nodeRepo.byId(id) ?? null
      },
      /** 产线活动批次 → 当前配方;无活动批次返回 null */
      activeRecipe(lineId) {
        const run = getActiveLineRun(lineId)
        if (!run) return { run: null, recipe: null }
        return { run, recipe: recipeRepo.byId(run.recipeId) ?? null }
      },
      /** 某控制节点当前生效的规格限界(分层交集 + 各层剖面) */
      specLimitsFor(node) {
        const breakdown = limitsBreakdownOf(node)
        return { effective: breakdown.effective, layers: breakdown.layers }
      },
    }
  })
  // IN-02 报告上下文 2.0:当前已发布本体引用(版本/实体与规则摘要/产线关联)。
  servicesExt.register('ontology.context', async () => {
    const { resolveActiveOntology } = await import('@/server/services/workshop/ontology/ontology.service')
    const { getOntologyRepo } = await import('@/server/services/workshop/ontology/repo')
    const repo = getOntologyRepo()
    return {
      /** 产线当前生效本体摘要;无已发布本体返回 null */
      active(lineId, productId = '') {
        const active = resolveActiveOntology(lineId, productId)
        if (!active) return null
        const entities = repo.listEntities(active.version.id, active.version.version)
        const rules = repo.listRules(active.version.id, active.version.version)
        return {
          ontology_id: active.version.id,
          version: active.version.version,
          name: active.version.name,
          status: active.version.status,
          line_id: active.version.lineId,
          product_id: active.version.productId,
          pack_hash: active.packHash,
          resolved_by: active.resolvedBy ?? '',
          entity_count: entities.length,
          rule_count: rules.length,
        }
      },
    }
  })
}

// ---- 启停状态(单一事实源:<home>/plugins-state.json;CLI/Web/宿主三方读写) ----
//  入参 homeDir 由 modePaths().homeDir 给出($AW_HOME 优先),**不是配置根**。
