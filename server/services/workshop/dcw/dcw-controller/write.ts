/**
 * DcwControllerWrite —— 数控写入(联锁/量程/租约)与驱动探测
 * (拆分层,承 DcwControllerBindings;方法体与原文件逐行一致)
 */
import { DcwControllerBindings } from './bindings'
import { beginSettlingDispatch, checkSettlingGate, recordSettlingAction, settlingBusy, settlingEnabled, validateSettlingDecision } from '../settling-gate'
import type { DcwDriverKind, DcwWriteMeta } from '../../../../../shared/dcw-protocol'
import type { DcwNode } from '../dcw-node'
import { AppError, ErrorCodes } from '../../../../utils/errors'
import { assertWithinLimits, assertStepLimit } from '../param-limits'
import { getRecipeRollBackManager } from '../recipe-rollback-manager'
import { engToRaw, requireDcwDriverKind, resolveDcwDriver } from '../drivers'
import { isRunCommandTarget, lineRunCommands, overlapsRunCommand } from '../line-run-command'
import { recordDcwWriteOps } from './write-audit'
import { captureDirectFinish, captureDispatchStart } from '../tuning-history'
import type { TuningExpected } from '../tuning-history/types'
import { tuningRecipeSnapshot } from '../tuning-history/assemble'
import { setWriteLockUntil } from './gate-persist'
import { recordOps } from '../../ops/ops'
import { getActiveLineRun } from '../line-run'
import { getDcwRecipeRepo } from '../dcw-recipe.repo'
import { benchModeEnabled } from '../../bench-mode'
import type { ExecutionScope } from '../../agents/execution-scope'
import { currentProcessValue, READBACK_FRESH_MS } from '../../agents/industrial/readout'
import { checkHardLimits, evaluateRecipeWrite, verifyWriteOutcome, guardError } from '../recipe-write-guard'
import { dcwBindingVersion, writeTolerance } from '../dcw-runtime'
import { getAmlRuntime } from '../../aml/runtime'
import { validateProposalForDispatch } from '../../experience/parameter-proposal'

// 只在本次调用栈中保存，不下发卡片或落盘（驱动配置可能含凭据）。
export interface RecipeReadback { target: string, value: number | null, at: number }
export interface RunCommandSnapshot { nodeId: string, nodeName: string, simulated: boolean, identity: string }

function readTarget(node: DcwNode): string {
  const run = getActiveLineRun(node.lineId)
  return JSON.stringify([
    node.id, dcwBindingVersion(node), node.lineId, run?.runId, run?.recipeId, run?.productId, node.deviceBindingId, node.deviceIds,
    node.driver, node.driverConfig, node.transform, node.unit, node.decimals,
    ...(node.driver === 'mock' ? [] : [node.min, node.max]),
  ])
}

/** 仅供调控档案使用。失败读保留旧值，旧时间戳和早于最近一次写入的读数均不能充作现场前值。 */
function directWriteBaseline(node: DcwNode) {
  const now = Date.now()
  const readAt = Date.parse(node.lastReadAt ?? '')
  const age = now - readAt
  const fresh = node.lastReadError == null && age >= 0 && age <= READBACK_FRESH_MS
    && (!node.lastWriteAt || readAt >= Date.parse(node.lastWriteAt))
  return currentProcessValue(fresh ? node : { value: node.value }, now)
}

// ================================================================
// 只读预检谓词(产线 Co-Pilot P2:recipe_propose 整包方案的预审批校验)
// ================================================================

/** 预检结果:ok=false 时 violations[0] 即 write() 咽喉点会抛出的同文错误(单点收敛,消息零漂移) */
export interface RecipeParamPreflight {
  ok: boolean
  violations: string[]
  /** 原始错误(assertWithinLimits 抛出的 AppError;预检方需要复刻拒绝语义时原样复抛) */
  error?: AppError
}

/**
 * 限界预检(只读,不写不下发不锁窗):对「节点+目标工程量」复跑 write() 咽喉点的
 * assertWithinLimits 断言,把 throw 式拒绝归一为 { ok, violations } 结果。
 * 选项镜像 write() 的真实语义:skipRecipe=true 即配方下发路径(量程∩参数基准∩产品三层,
 * **不含**步长/60s 间隔/保持窗 —— recipe 执行路径本就不走这些,预检不得擅自收紧);
 * 缺省 skipRecipe=false 即在线写路径(含活动配方工艺窗口)。
 * 消费方:① write() 咽喉点(行为零变化: violations[0]/error 复刻原 throw);
 *        ② recipe_propose 预检(越界参数在审批单生成前剔除,「批准必被拒包」不可达)。
 */
export function evaluateRecipeParamLimits(node: DcwNode, eng: number, opts?: { includeSoft?: boolean, skipRecipe?: boolean }): RecipeParamPreflight {
  try {
    assertWithinLimits(node, eng, { includeSoft: opts?.includeSoft !== false, skipRecipe: opts?.skipRecipe === true })
    return { ok: true, violations: [] }
  }
  catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    return {
      ok: false,
      violations: [msg],
      // 复刻 write() 原分类:AppError 原样透传;非 AppError 按 400 归一(与原 catch 同口径)
      error: err instanceof AppError ? err : new AppError(400, ErrorCodes.VALIDATION_ERROR, msg),
    }
  }
}

// 仅由控制器按批次创建，不能从 Agent 参数、审批载荷或 DcwWriteMeta 传入。
export interface SettlingBatch {
  lineId: string
  recipeId: string
  guarded: boolean
  definition?: string
  trialId?: string
  started: boolean
}

export async function settlingApprovalError(lineId: string, recipeId: string) {
  if (!lineId) return null
  if (settlingBusy(lineId)) return { isError: true as const, text: '该产线正在下发，请等待本批完成并复盘后再申请。' }
  const gate = await checkSettlingGate(lineId, recipeId)
  return gate.ok ? null : { isError: true as const, text: gate.reason }
}

export abstract class DcwControllerWrite extends DcwControllerBindings {
  /** identity 含驱动私有配置，仅供进程内比对，绝不进入审批载荷和日志。 */
  runCommandSnapshot(lineId: string): RunCommandSnapshot | null {
    const id = lineRunCommands().get(lineId)
    if (!id) return null
    const node = this.repo.byId(id)
    if (!this.running || !node?.enabled || node.lineId !== lineId || node.deviceIds.length > 1)
      throw new AppError(409, ErrorCodes.CONFLICT, '运行命令节点不存在、跨线、绑定不唯一或控制已暂停')
    if (node.driver !== 'modbus-tcp' && !(node.driver === 'mock' && process.env.AGENTWORKSHOP_TEST === '1'))
      throw new AppError(409, ErrorCodes.CONFLICT, '运行命令仅支持按需独立实读的 Modbus TCP 驱动')
    if (this.repo.all().some(n => n !== node && overlapsRunCommand(n, node)))
      throw new AppError(409, ErrorCodes.CONFLICT, '运行命令地址与其他控制节点重叠，须消除地址冲突')
    const driver = resolveDcwDriver(requireDcwDriverKind(node.driver))
    const domain = { min: node.min, max: node.max }
    if (node.driver === 'modbus-tcp') {
      const { dataType, register, host, unitId = 1, port = 502 } = node.driverConfig
      if ((dataType !== 'uint16' && dataType !== 'int16') || typeof host !== 'string' || !host.trim() || host.trim() !== host
        || !/^\d+$/.test(String(unitId)) || Number(unitId) < 1 || Number(unitId) > 255
        || !/^\d+$/.test(String(port)) || Number(port) < 1 || Number(port) > 65535
        || !/^\d+$/.test(String(register)) || Number(register) > 65535)
        throw new AppError(409, ErrorCodes.CONFLICT, 'Modbus 运行命令需要明确的主机、单个保持寄存器和 uint16 或 int16 类型')
    }
    if (node.min !== 0 || node.max !== 1 || Number(node.driverConfig.scale ?? 1) !== 1 || Number(node.driverConfig.offset ?? 0) !== 0
      || [0, 1].some(eng => !checkHardLimits(node, eng, { exceptionAllowed: true }).ok)
      || (node.transform?.kind === 'linear' && (node.transform.scale !== 1 || (node.transform.offset ?? 0) !== 0))
      || [0, 1].some(eng => engToRaw(eng, { eng, domain, driverConfig: node.driverConfig, tolerance: 0 }) !== eng)
      || !driver.read || (driver.canRead && !driver.canRead(node.driverConfig)))
      throw new AppError(409, ErrorCodes.CONFLICT, '运行命令必须是可独立回读且无缩放的 0/1 命令点')
    return {
      nodeId: id, nodeName: node.name, simulated: node.driver === 'mock',
      identity: JSON.stringify([id, dcwBindingVersion(node), node.name, node.lineId, node.deviceBindingId, node.deviceIds,
        node.driver, node.driverConfig, node.transform, node.templateRef, node.min, node.max, node.absoluteMin, node.absoluteMax]),
    }
  }

  async readRunCommand(lineId: string, command: RunCommandSnapshot, expected: 0 | 1): Promise<void> {
    const start = Date.now()
    if (this.runCommandSnapshot(lineId)?.identity !== command.identity)
      throw new AppError(409, ErrorCodes.CONFLICT, '运行命令绑定已变更')
    const read = await this.readNow(command.nodeId)
    const at = Date.parse(read.at)
    const now = Date.now()
    if (this.runCommandSnapshot(lineId)?.identity !== command.identity
      || !read.ok || !Number.isFinite(at) || at < start || at > now || now - at > READBACK_FRESH_MS
      || read.value !== expected || read.raw !== expected)
      throw new AppError(409, ErrorCodes.CONFLICT, `运行命令新鲜独立回读未证实为 ${expected}，请现场核实`)
  }

  /** 只信本次独立读。保写驻留值、历史读数和冻结配方基线均不能代替设定寄存器的实读。 */
  async readRecipeTargets(lineId: string, params: Array<{ nodeId: string }>, expected?: ReadonlyMap<string, RecipeReadback>) {
    const result = new Map<string, RecipeReadback>()
    for (const { nodeId } of params) {
      const node = this.repo.byId(nodeId)
      if (!node || !node.enabled || node.lineId !== lineId)
        throw new AppError(409, ErrorCodes.CONFLICT, `节点 ${nodeId} 已停用、删除或改挂其他产线，请重新核实`)
      const target = readTarget(node)
      const prior = expected?.get(nodeId)
      if (expected && prior?.target !== target)
        throw new AppError(409, ErrorCodes.CONFLICT, `「${node.name}」审批期间设备绑定、寄存器或批次已变更，请重新提交`)
      const r = await this.readNow(nodeId)
      const at = Date.parse(r.at)
      // 内置模拟器允许尚未初始化的寄存器明确显示未知；真实驱动缺失、失败、过期一律拒绝。
      const initialMock = node.driver === 'mock' && !r.ok && node.value == null && node.readValue == null && r.value == null
      if (!initialMock && (!r.ok || r.value == null || !Number.isFinite(r.value)))
        throw new AppError(409, ErrorCodes.CONFLICT, `「${node.name}」无法独立回读设定前值，请检查回读通道后重新提交`)
      if (prior && prior.value !== r.value)
        throw new AppError(409, ErrorCodes.CONFLICT, `「${node.name}」审批前值已漂移（${prior.value ?? '?'}→${r.value ?? '?'}），请重新提交`)
      result.set(nodeId, { target, value: r.value, at })
    }
    const now = Date.now()
    for (const [id, read] of result) {
      const node = this.repo.byId(id)
      if (!node?.enabled || readTarget(node) !== read.target || !Number.isFinite(read.at) || read.at > now || now - read.at > READBACK_FRESH_MS)
        throw new AppError(409, ErrorCodes.CONFLICT, `节点 ${id} 回读期间目标变化或读数过期，请重新提交`)
    }
    return result
  }

  /** 手动设定:用户提交工程量,网关校验/换算/下发/回读校验。
   *  配方联锁:产线运行中,写入值还须落在活动配方对该参数的工艺窗口内
   *  (节点全局量程之外的第二道约束 —— 换配方即换工艺窗口)。
   *  meta(F7):账本与优化记录的身份信息 —— 手动/配方/Agent/回退四路共用本入口,
   *  缺省按 manual/user 记账;调控闭环护栏(Agent 互斥/回退冷却)在 beforeWrite。 */
  async write(id: string, eng: number, recipeRunId: string | null = null, meta?: DcwWriteMeta, executionScope?: ExecutionScope, onDriverStart?: (attemptId?: string) => void, approved?: ReadonlyMap<string, RecipeReadback>, expected?: TuningExpected | null, batch?: SettlingBatch) {
    executionScope?.assertActive()
    const lineId = this.repo.byId(id)?.lineId
    if (batch || meta?.controlCommand || !lineId || (!settlingEnabled(lineId) && !settlingBusy(lineId)))
      return this.writeLocked(id, eng, recipeRunId, meta, executionScope, onDriverStart, approved, expected, batch)

    // 独立写与整批写共用产线锁。人工和安全恢复不等待稳态，但动作会重新计时。
    const settling = { lineId, recipeId: getActiveLineRun(lineId)?.recipeId ?? '', guarded: meta?.source === 'agent', started: false }
    let verified = false
    const release = beginSettlingDispatch(lineId)
    try {
      const outcome = await this.writeLocked(id, eng, recipeRunId, meta, executionScope, onDriverStart, approved, expected, settling)
      verified = outcome.ok && outcome.ack === 'readback-verified' && outcome.readback != null && Number.isFinite(outcome.readback)
      return outcome
    }
    finally {
      if (settling.started) recordSettlingAction(lineId, undefined, verified, 'single')
      release()
    }
  }

  private async writeLocked(id: string, eng: number, recipeRunId: string | null, meta?: DcwWriteMeta, executionScope?: ExecutionScope, onDriverStart?: (attemptId?: string) => void, approved?: ReadonlyMap<string, RecipeReadback>, expected?: TuningExpected | null, batch?: SettlingBatch) {
    executionScope?.assertActive()
    this.ensureLoop()
    const rt = this.runtimes.get(id)
    if (!rt) throw new AppError(404, ErrorCodes.NOT_FOUND, `控制节点不存在: ${id}`)
    const node = rt.node
    // 控制暂停双重门控:网关全局暂停(暂停全部控制)或节点级暂停 → 一律拒绝下发。
    // 手动 REST / 配方下发 / 产线开跑 / Agent 工具共用本入口,拒绝语义单点收敛。
    if (!this.running) {
      throw new AppError(409, ErrorCodes.CONFLICT, '控制网关已暂停(暂停全部控制):设定下发被拒绝,请先「恢复全部控制」')
    }
    if (!node.enabled) {
      throw new AppError(409, ErrorCodes.CONFLICT, `当前节点暂停:「${node.name}」控制已暂停,仅开启控制的节点可被设定`)
    }
    // 调控闭环护栏(F1/F8):Agent 互斥(open 记录他人持有)+ 回退冷却方向性
    // v18 拒绝留痕:治理咽喉点的每一次拒绝(量程/配方窗/步限/间隔/保持窗)入审计 ——
    // 安全审计需要"谁在何时试图把参数写到哪、被哪条防线拦下";给调用方的反馈由错误消息承担。
    const reject = (err: AppError): never => {
      try {
        const runNow = getActiveLineRun(node.lineId)
        recordOps({
          actor: meta?.actor ?? 'system', actorName: meta?.actorName ?? '', actorKind: meta?.source === 'agent' ? 'agent' : (meta?.source === 'manual' ? 'user' : 'system'),
          action: 'dcw.write.rejected', kind: 'write', targetKind: 'dcw', targetId: id, lineId: node.lineId,
          productId: runNow?.productId ?? '',
          recipeId: runNow?.recipeId ?? recipeRunId ?? '',
          summary: `设定 ${eng}${node.unit || ''} 被拒:${err.message}`,
        })
      }
      catch { /* 审计失败不改变拒绝语义 */ }
      throw err
    }
    // 停线守卫(咽喉层兜底):Agent/人工的参数设定在产线停止(无活动批次窗口)后一律不再落设备写。
    // 工具层与配方批内已各有早拒;这里封住"停线已在飞/绕过工具"的竞态剩余口。
    // 受管运行点只接受持有本次独立审批的撤销请求，元数据本身不能授予写权。
    // recipe/rollback 路径由其专用批次上下文管辖,不在本守卫拦截范围。
    // AW_BENCH_MODE=1 基准臂使用无 LineRun 的合成产线夹具,与其余联锁同口径旁路。
    const controlCommand = meta?.controlCommand === true
    const assertStop = controlCommand
      ? (await import('../../agents/industrial/device-stop')).consumeApprovedStop(meta, id, eng, recipeRunId)
      : null
    if (!controlCommand && isRunCommandTarget(node))
      reject(new AppError(409, ErrorCodes.CONFLICT, '运行命令节点禁止普通设定、配方或回退写入，请单独申请停车审批'))
    assertStop?.()
    const stoppedLine = Boolean(node.lineId) && !getActiveLineRun(node.lineId)
    const srcForGuard = meta?.source ?? (recipeRunId ? 'recipe' : 'manual')
    if (
      (srcForGuard === 'agent' || srcForGuard === 'manual')
      && stoppedLine
      && !benchModeEnabled()
    ) {
      reject(new AppError(409, ErrorCodes.CONFLICT, `产线 ${node.lineId} 未在运行,${srcForGuard === 'agent' ? 'Agent' : '人工'}参数设定被拒`))
    }
    // 最后一次独立读可能耗时或与暂停、换绑、换批并发。读完再取最新 PLC 状态。
    const target = readTarget(node)
    // 整窗取证可能有 I/O 延迟，必须先于末次实读与 PLC 现场联锁。整批仅在首个实际写前判稳。
    const authorize = batch?.guarded && meta?.source === 'agent' ? (await import('../../agents/industrial/recipe-gate')).assertRecipeOperation : null
    const decision = batch?.guarded && !batch.started ? await checkSettlingGate(batch.lineId, batch.recipeId) : null
    if (decision && !decision.ok) reject(new AppError(429, ErrorCodes.WRITE_FREQUENT, decision.reason))
    let prevValue = typeof node.value === 'number' ? node.value : null
    let readAt: number | undefined
    if (approved || batch?.guarded) {
      try {
        const current = await this.readRecipeTargets(node.lineId, [{ nodeId: id }], approved)
        prevValue = current.get(id)!.value
        readAt = current.get(id)!.at
      }
      catch (err) {
        reject(err instanceof AppError ? err : new AppError(409, ErrorCodes.CONFLICT, String(err)))
      }
    }
    // R42 统一写守卫（所有非控制命令写路径，含 source=recipe/rollback/manual/agent）：
    // 硬界限∩绝对上限∩寄存器范围 → 真实 host live gate → 仅人类例外可放宽软界限。
    let exceptionUsed: string | undefined
    if (!controlCommand) {
      try {
        const g = await evaluateRecipeWrite({
          node,
          eng,
          lineId: node.lineId,
          recipeId: meta?.exceptionRecipeId ?? recipeRunId ?? undefined,
          recipeVersion: meta?.exceptionRecipeVersion,
          exceptionId: meta?.exceptionId,
          exceptionActor: meta?.exceptionActor,
          skipRecipe: recipeRunId != null,
          paramsSnapshot: meta?.exceptionParams,
          commitException: false,
          refreshLive: !!approved || !!batch?.guarded,
        })
        if (!g.ok) reject(guardError(g.code, g.message, g.code === 'RECIPE_HARD_LIMIT' || g.code === 'EXCEPTION_REQUIRED' ? 400 : 409))
        else exceptionUsed = g.exceptionUsed
      }
      catch (err) {
        reject(err instanceof AppError ? err : new AppError(409, ErrorCodes.CONFLICT, String(err instanceof Error ? err.message : err)))
      }
    }
    // 写入限界分层联锁(param-limits):节点安全量程(结构层,驱动内 validateEng 结构性兜底)
    // ∩ 工艺参数基准限界 ∩ 活动产品限界 ∩ 活动配方工艺窗口 —— 逐层收窄取交集,
    // 手动 REST / Agent 工具 / 配方下发 / 回退四路共用本咽喉点,越界一律拒绝。
    // D8 基准消融:仅 AW_BENCH_MODE=1 且 meta.benchArm='no-interlock'/'ungated' 时
    // 旁路软联锁层(参数/产品/配方);结构层与硬量程校验结构性不可旁路;
    // 生产模式(env 缺省)恒为 full 臂。
    const benchNoInterlock = benchModeEnabled() && (meta?.benchArm === 'no-interlock' || meta?.benchArm === 'ungated')
    // 配方下发路径(recipeRunId != null)跳过配方窗口层:下发值已在配方保存时对自身窗口校验,
    // 且中途应用新配方不应被旧批次配方窗口误伤;产品/参数基准层对配方下发照常约束。
    // 预检谓词(evaluateRecipeParamLimits)与本咽喉点共用同一断言:结果 ok=false 时
    // 复抛其捕获的原始错误 —— 拒绝语义/错误码/消息与原 inline throw 逐字节一致。
    // R42：人类已批准例外时软层已由 guard 以例外模式校验，不再被旧断言二次拦截。
    if (!exceptionUsed) {
      const limits = evaluateRecipeParamLimits(node, eng, { includeSoft: !benchNoInterlock, skipRecipe: recipeRunId != null })
      if (!limits.ok) {
        reject(limits.error ?? new AppError(400, ErrorCodes.VALIDATION_ERROR, limits.violations[0] ?? '写入限界校验失败'))
      }
    }
    const srcForLock = meta?.source ?? (recipeRunId ? 'recipe' : 'manual')
    const benchBypass = benchModeEnabled()
    // 在线 Agent/人工控制都走安全小步与 60s 最小间隔:这是探索阶段的硬卡控，
    // 不依赖提示词也不依赖前端，驱动调用前完成拒绝。recipe/rollback 仍由其
    // 专用路径管理，避免启动批次时把整套配方误判为在线探索步。
    if ((srcForLock === 'agent' || srcForLock === 'manual') && recipeRunId == null && !benchBypass && !controlCommand) {
      // R39 I-01: 步长基准取新鲜回读优先，避免陈旧 value 导致步幅判断偏差
      const previous = currentProcessValue(node).value
      try {
        assertStepLimit(node, eng, { includeSoft: !benchNoInterlock, skipRecipe: false }, previous)
      }
      catch (err) {
        reject(err instanceof AppError ? err : new AppError(409, ErrorCodes.STEP_LIMIT_EXCEEDED, String(err instanceof Error ? err.message : err)))
      }
      // 失败冷却(5s):失败写不占 60s 成功间隔(断链恢复可立即重试),
      // 但也不允许失败后无间隔轰炸设备 —— 只认最近一次**尝试**且节点仍处 error。
      if (node.state === 'error' && node.lastAttemptAt) {
        const failedAt = Date.parse(node.lastAttemptAt)
        if (Number.isFinite(failedAt)) {
          const sinceFail = Date.now() - failedAt
          if (sinceFail < 5_000) {
            reject(new AppError(429, ErrorCodes.WRITE_INTERVAL_NOT_ELAPSED, `DCW 节点「${node.name}」上次写入失败,${Math.ceil((5_000 - sinceFail) / 1000)}s 后可重试`))
          }
        }
      }
      // 60s 成功间隔:只认最近一次**改变设定值**的成功下发。
      // 保写心跳按 holdIntervalMs 同值重发不推进基准,否则心跳与 Agent 写会互相饿死
      // (2026-11-02 端到端演示实测活锁:每 60s 心跳刷新,Agent 永远"还需 60s")。
      const previousAt = node.lastChangeAt ? Date.parse(node.lastChangeAt) : NaN
      if (Number.isFinite(previousAt)) {
        const elapsed = Date.now() - previousAt
        if (elapsed < 60_000) {
          reject(new AppError(429, ErrorCodes.WRITE_INTERVAL_NOT_ELAPSED, `DCW 节点「${node.name}」两次在线写入间隔必须至少 60s，当前还需 ${Math.ceil((60_000 - elapsed) / 1000)}s`))
        }
      }
    }
    // 写入保持窗(防参数震荡):agent/manual 写成功一次即锁定节点 writeLockSeconds;
    // 锁定期间的新写一律 429 快速拒绝(不排队 —— 排队写会在窗满后立刻落库,等同
    // 为持续篡改保留通道)。rollback(安全恢复)/recipe(批量下发)不受保持窗约束;
    // AW_BENCH_MODE=1 基准旁路(基准多轮连续写同节点,锁会破坏既有证据可复现性)。
    // 顺序在限界联锁之后:越量程/越窗是确定性非法(400),不得被暂时性限频(429)
    // 抢答,否则客户端会对非法值做 30s 的无谓重试。
    const configuredLockMs = Math.max(0, Math.round((node.writeLockSeconds ?? 30) * 1000))
    const batchRecipeWrite = recipeRunId != null
    const lockMs = (srcForLock === 'agent' || srcForLock === 'manual') && !batchRecipeWrite && !benchBypass && !controlCommand ? Math.max(60_000, configuredLockMs) : configuredLockMs
    const lockable = (srcForLock === 'agent' || srcForLock === 'manual') && !batchRecipeWrite && lockMs > 0 && !benchBypass && !controlCommand
    if (lockable) {
      const now = Date.now()
      const until = this.writeLocks.get(id) ?? 0
      // 过期条目顺手清掉,防注册表随节点删除/长时运行无限增长
      if (this.writeLocks.size > 500) {
        for (const [k, t] of this.writeLocks) {
          if (t <= now) this.writeLocks.delete(k)
        }
      }
      if (now < until) {
        reject(new AppError(
          429,
          ErrorCodes.WRITE_FREQUENT,
          `当前写入频繁:「${node.name}」处于写入保持窗口(剩余 ${Math.ceil((until - now) / 1000)}s),请稍后再试`,
        ))
      }
    }
    // D8: no-readback / ungated 臂 → 容差置 MAX,回读差异不致败(假成功语义,供 I2 消融)
    const benchNoReadback = benchModeEnabled() && (meta?.benchArm === 'no-readback' || meta?.benchArm === 'ungated')
    const benchToleranceOverride = benchNoReadback ? Number.MAX_VALUE : undefined
    // R42：例外 token 只在全部写前校验通过、即将驱动写入前原子消费（预检/步长/锁窗拒绝时不消费）。
    if (!controlCommand && meta?.exceptionId) {
      const mod = await import('../recipe-exceptions')
      const c = mod.consumeApprovedException({
        exceptionId: meta.exceptionId,
        recipeId: meta.exceptionRecipeId,
        recipeVersion: meta.exceptionRecipeVersion,
        actor: meta.exceptionActor,
        params: meta.exceptionParams ?? [{ nodeId: node.id, value: eng }],
        target: { nodeId: node.id, value: eng },
      })
      if (!c.ok) reject(new AppError(409, ErrorCodes.EXCEPTION_INVALID, c.message))
    }
    // 判稳后再发生的批次、配置、授权变化在设备写入前同步拒绝。
    if (batch) {
      if (batch.lineId !== node.lineId) reject(new AppError(409, ErrorCodes.CONFLICT, '稳态检查期间产线已变更，拒绝下发'))
      if (decision && !validateSettlingDecision(batch.lineId, batch.recipeId, decision))
        reject(new AppError(409, ErrorCodes.CONFLICT, '稳态证据失效，拒绝下发'))
      if (batch.guarded && (readAt == null || readAt > Date.now() || Date.now() - readAt > READBACK_FRESH_MS))
        reject(new AppError(409, ErrorCodes.CONFLICT, '稳态检查后设备实读过期，拒绝下发'))
      const recipe = getDcwRecipeRepo().byId(batch.recipeId)
      if (authorize && meta) {
        const grant = recipe && authorize(meta.actor, recipe, batch.trialId ? 'trial' : 'dispatch', [id])
        if (!grant?.ok || (grant.hitlRequired && !meta.approvalId))
          reject(new AppError(409, ErrorCodes.CONFLICT, '稳态检查后操作权限或审批要求变化，拒绝下发'))
      }
      if (batch.definition && batch.definition !== JSON.stringify(recipe))
        reject(new AppError(409, ErrorCodes.CONFLICT, '稳态检查期间配方已变更，拒绝下发'))
    }
    // 所有异步校验结束后同步复核，不给读后停机、撤回建议或替换节点留下写入窗口。
    if (!this.running || !node.enabled || this.runtimes.get(id) !== rt || this.repo.byId(id) !== node || target !== readTarget(node))
      reject(new AppError(409, ErrorCodes.CONFLICT, '控制网关已暂停或写入目标、批次发生变化，拒绝下发'))
    try {
      executionScope?.assertActive()
      if (approved) assertStepLimit(node, eng, { includeSoft: true, skipRecipe: false }, prevValue)
      if (meta?.proposalId) {
        const active = getActiveLineRun(node.lineId)
        const recipe = active && getDcwRecipeRepo().byId(active.recipeId)
        if (!approved || approved.size !== 1 || !recipe || !active || active.productId !== recipe.productId)
          throw new AppError(409, ErrorCodes.CONFLICT, '参数建议缺少匹配的单项实读或运行配方')
        const check = validateProposalForDispatch(getAmlRuntime().db, meta.proposalId, {
          channelId: meta.channelId ?? '', lineId: node.lineId, recipeId: recipe.id, productId: recipe.productId,
          recipeRevision: String(recipe.version ?? 1), nodeId: id, fromValue: prevValue, toValue: eng, expected,
        })
        if (!check.ok) throw new AppError(409, ErrorCodes.CONFLICT, `参数建议校验未通过：${check.reason}`)
      }
      getRecipeRollBackManager().beforeWrite(node, eng, meta)
    }
    catch (err) {
      reject(err instanceof AppError ? err : new AppError(409, ErrorCodes.CONFLICT, String(err instanceof Error ? err.message : err)))
    }
    // 非配方批次的单点写入（Agent 探索/人工点控）也进入 R70 唯一档案；批次写由 applyRecipe
    // 在其统一入口捕获，不能在这里重复生成 direct 记录。
    let directCapture: ReturnType<typeof captureDispatchStart> = null
    let auditPrevValue = prevValue
    if (!controlCommand && recipeRunId == null && meta?.source !== 'rollback' && node.lineId) {
      const active = getActiveLineRun(node.lineId)
      const recipeRepo = getDcwRecipeRepo()
      const recipe = (active?.recipeId ? recipeRepo.byId(active.recipeId) : undefined)
        ?? recipeRepo.list().find(r => r.lineId === node.lineId && r.params.some(p => p.nodeId === node.id))
      if (recipe) {
        const before = directWriteBaseline(node)
        // 写审计和干预证据沿用调参前值；回退锚点仍由 afterWrite 使用原设定值。
        auditPrevValue = before.value
        const snapshot = tuningRecipeSnapshot(recipe, active)
        const param = snapshot.params.find(p => p.nodeId === node.id)
        directCapture = captureDispatchStart({
          recipe: snapshot,
          direct: {
            nodeId: node.id, templateRef: node.templateRef, unit: node.unit,
            fromValue: before.value, fromSource: before.source, toValue: eng,
            delta: before.value == null ? null : eng - before.value,
            min: param?.min, max: param?.max, stepLimit: param?.stepLimit,
          },
          actor: meta ?? { source: 'manual', actor: 'user' },
          hypothesis: meta?.hypothesis ?? '',
          rationale: meta?.hypothesis ?? '',
          approvalIds: meta?.approvalId ? [meta.approvalId] : [],
        })
      }
    }
    // 仅实际进入驱动后计时，超时/部分失败也按可能已动作处理。批次返回前保留在飞标记。
    const onStart = batch
      ? (attemptId?: string) => {
          onDriverStart?.(attemptId)
          batch.started = true
        }
      : onDriverStart
    const bindingCurrent = this.bindingGuard(node)
    const outcome = await rt.write(eng, recipeRunId, benchToleranceOverride, executionScope, (attemptId?: string) => {
      if (assertStop) assertStop()
      else if (isRunCommandTarget(node) || (recipeRunId && getActiveLineRun(node.lineId)?.starting && lineRunCommands().has(node.lineId)))
        throw new AppError(409, ErrorCodes.CONFLICT, '运行命令绑定已变更，拒绝普通写入')
      onStart?.(attemptId)
    }, meta)
    // R42 写后独立新鲜回读鉴定：仅链路受理/回显/无回读 → readNow 新鲜回读，不通过不得标成功。
    if (bindingCurrent() && !controlCommand && !benchModeEnabled() && node.driver !== 'mock' && outcome.ok) {
      const fresh = await verifyWriteOutcome({
        node, eng, outcome,
        readFresh: async (nodeId) => {
          const r = await this.readNow(nodeId)
          return { ok: r.ok, value: r.value, message: r.message }
        },
        tolerance: writeTolerance(node),
      })
      if (bindingCurrent() && !fresh.ok) {
        outcome.ok = false
        outcome.ack = 'unverified'
        outcome.message = `${outcome.message}; ${fresh.message}`
        // 写响应回显不是独立回读；fresh 验证失败后不得把 echo 留在 readback 字段。
        outcome.readback = null
        node.state = 'error'
        node.lastError = fresh.message
        this.resettleWriteAttempt(outcome.attemptId, 'rejected', outcome.message)
      }
      else if (bindingCurrent() && fresh.ok && fresh.readback != null && Number.isFinite(Number(fresh.readback))) {
        outcome.readback = Number(fresh.readback)
        outcome.ack = 'readback-verified'
        this.resettleWriteAttempt(outcome.attemptId, 'verified', outcome.message)
      }
    }
    // 驱动返回后仍有独立补验和异步切换点。失效回执不能生成新绑定的回退锚点或干预记录。
    if (!bindingCurrent()) {
      outcome.ok = false
      outcome.ack = 'unverified'
      outcome.message = '写入或复核期间节点绑定变化，旧目标状态须独立核实'
      outcome.raw = null
      outcome.readback = null
      delete outcome.driverOutcome
      this.resettleWriteAttempt(outcome.attemptId, 'unknown', outcome.message)
    }
    captureDirectFinish(directCapture, {
      nodeId: id,
      requestedValue: eng,
      ok: outcome.ok,
      ack: outcome.ack ?? null,
      readback: outcome.readback,
      message: outcome.message,
      attemptId: outcome.attemptId ?? null,
    })
    // Keep the cancelled task receipt separate from the eventual driver response.
    // An accepted driver write still needs the ordinary safety lock and ledgers.
    const driverOutcome = outcome.driverOutcome ?? outcome
    if (driverOutcome.ok !== false) {
      // 写成功 → 锁定写入保持窗(agent/manual 路径;recipe/rollback 豁免)
      if (lockable) {
        this.writeLocks.set(id, Date.now() + lockMs)
        setWriteLockUntil(id, Date.now() + lockMs) // P1-5 落盘:重启窗口延续
      }
      try {
        // 运行请求不可生成可回退到 1 的调参锚点。
        const rbInfo = controlCommand
          ? null
          : getRecipeRollBackManager().afterWrite(
              node,
              eng,
              prevValue,
              meta ?? { source: recipeRunId ? 'recipe' : 'manual', actor: 'user' },
              recipeRunId,
            )
        if (rbInfo) {
          outcome.recordId = rbInfo.recordId
          outcome.anchorId = rbInfo.anchorId
        }
      }
      catch (err) {
        console.error('[dcw] 调控闭环入册失败(不影响写结果):', err)
      }
      // 运维日志 + 插件钩子:所有下发路径(manual/recipe/agent/rollback)单点入册(write-audit)
      try {
        const interventionId = recordDcwWriteOps({ id, node, eng, prevValue: auditPrevValue, outcome: driverOutcome, src: srcForLock as DcwWriteMeta['source'], meta, recipeRunId, attemptId: outcome.attemptId })
        if (interventionId && outcome.recordId) {
          try {
            getRecipeRollBackManager().linkRecordIntervention(outcome.recordId, interventionId)
          }
          catch { /* 关联失败不影响写结果与已有台账 */ }
        }
      }
      catch (err) {
        // 仍不改变写结果语义,但必须留痕:静默吞掉会让"设备已变、台账无行"无从排查
        console.error('[dcw] 写控运维入册失败(不影响写结果):', err)
      }
    }
    return outcome
  }

  /** 连接测试(显式声明的驱动 kind 必须可解析;未知协议显式报错,不静默 mock —— P0-5) */
  async testDriver(kind: DcwDriverKind, driverConfig: Record<string, unknown>) {
    return resolveDcwDriver(requireDcwDriverKind(kind)).test(driverConfig)
  }

  async testNode(id: string) {
    const node = this.repo.byId(id)
    if (!node) throw new AppError(404, ErrorCodes.NOT_FOUND, `控制节点不存在: ${id}`)
    return this.testDriver(node.driver, node.driverConfig)
  }

  // ---------- 工艺参数映射面(用户/Agent 的唯一语义读写面)----------
}
