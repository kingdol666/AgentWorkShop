/**
 * 整包方案工具(recipe_propose)—— 产线 Co-Pilot P2「诊断工程师」的结构化下发面(计划 §5.4)。
 *
 * 语义:Agent 提交 1~3 套候选参数包 → 服务端逐参数预检(镜像 recipe 真实执行限界)→
 * 一张结构化审批单(kind='dcw',nodeId=`recipe-propose:<recipeId>`,payload.schemaVersion=1)
 * → 人类在产线页审批卡**选定一套**批准(choice)→ 走既有 applyRecipe(overrides,trial) 管线
 * 整批下发 → 回执逐参数映射并固定携带 runId(供后续轮次效果回访)。
 *
 * 铁律落点:
 *  - recipe 级整包无论绑定 mode 永远挂审批单(本工具不查 binding mode,任何模式都审批);
 *  - AML 优化循环活动期间硬禁下发(时间互斥,自动降级建议报告);
 *  - 预检先于审批:越界参数在审批单生成前剔除,「批准必被拒包」不可达;
 *  - 无依据(basis)与经验引用(exp_ref)的参数不得入包;
 *  - 多方案批准未携带有效 choice 一律按拒绝收敛(fail-closed,见 tool-approvals.normalizeRecipeProposeDecision)。
 */
import type { ChannelSessionExecutionScope } from '../host-tool-bridge/types'
import { agentBadgeLabel } from '../agent-badge'
import { executionModeOfAgent } from '../execution-mode'
import { getToolApprovals } from '../tool-approvals'
import { getAgentNodeBindingRepo } from '../node-bindings.repo'
import { securityRecipeDispatchTimeoutMs } from '../../settings'
import { assertRecipeOperation } from './recipe-gate'
import { getDcwController } from '../../dcw/dcw-controller'
import { settlingEnabled } from '../../dcw/settling-gate'
import { batchReceipt, verifiedWrite } from './recipe-ack'
import { assertRecipeOpInterval } from '../../dcw/recipe-op-anchor'
import { getDcwLineRepo } from '../../dcw/dcw-line.repo'
import { recordOps } from '../../ops/ops'
import { evaluateRecipeParamLimits, type RecipeReadback, settlingApprovalError } from '../../dcw/dcw-controller/write'
import { evaluateOntologyGuardsForNodes } from '../../ontology/ontology.service'
import { GOVERNED_DISPATCH_HINT, RECOVERY_RETRY_HINT, RECOVERY_TRACE_HINT, RECOVERY_VERIFY_HINT } from './fallback-hints'
import { amlActivityForLine } from './aml-activity'
import { agentOpsScope, recipeStepLimitViolation, resolveRecipeHistoryRefs, revalidateApprovedAction, sessionRecipeError, trustedTuningAttribution } from './ops-tools'
import { recipeEvidenceText } from '../../dcw/recipe-evidence'
import { currentExecutionScope } from '../execution-scope'

/** 候选包上限(防审批卡被刷屏;1~3 套) */
const MAX_PACKAGES = 3

/** 入参:单参数声明。兼容旧 from/unit 字段，审批展示以独立读数和节点单位为准。 */
export interface RecipeProposeParamInput {
  node_id?: string
  from?: number | string
  to?: number | string
  unit?: string
  basis?: string
  exp_ref?: string
}

/** 入参:单套候选包 */
export interface RecipeProposePackageInput {
  name?: string
  rationale?: string
  params?: RecipeProposeParamInput[]
}

/** 审批单 payload 内的参数行(契约:schemaVersion=1;前端审批卡按此渲染) */
export interface RecipeProposePayloadParam {
  nodeId: string
  paramName: string
  from: number | null
  to: number
  unit: string
  basis: string
  exp_ref: string
  preflight: { ok: boolean, reason?: string }
}

/** R39 I-06: 预检被剔参数（结构化回传，便于 Agent/审批卡识别被过滤项与分步合规路径） */
export interface RecipeProposeRejectedParam {
  package: string
  nodeId: string
  paramName: string
  from: number | null
  to: number
  reason: string
}

/** 审批单 payload(结构化审批卡与回执映射的共同事实源) */
export interface RecipeProposePayload {
  schemaVersion: 1
  recipeId: string
  lineId: string
  recipeVersion: number
  recipeParams: Array<{ nodeId: string, value: number }>
  packages: Array<{ name: string, rationale: string, params: RecipeProposePayloadParam[] }>
  rejected?: RecipeProposeRejectedParam[]
}

/** 参数行的单行渲染(审批单 detail 文本降级 + 预检明细共用) */
function paramLine(p: RecipeProposePayloadParam, nodeLabel: string): string {
  const range = p.from != null ? `${p.from}→${p.to}` : `→${p.to}`
  const pf = p.preflight.ok ? '预检通过' : `预检失败:${p.preflight.reason ?? '未知原因'}`
  return `· ${nodeLabel} ${range}${p.unit}${p.preflight.ok ? '' : `【${pf},已从下发集剔除】`}`
}

/** 工具:recipe_propose —— 提交整包候选方案,挂一张结构化审批单等待人工裁决。 */
export async function toolRecipePropose(agentId: string, args: {
  recipe_id?: string
  packages?: RecipeProposePackageInput[]
  emergency?: boolean | string
  history_lookup_id?: string
  history_record_ids?: string[] | string
}, sessionScope?: ChannelSessionExecutionScope, historySessionId = sessionScope?.sessionId): Promise<{ text: string, isError?: boolean }> {
  // ---------- ① 参数校验(packages 1..3;每参数 node_id/to/basis/exp_ref 必填) ----------
  const recipeId = String(args.recipe_id ?? '').trim()
  if (!recipeId) return { text: 'recipe_id 必填(line_context 可看到当前配方 id)。', isError: true }
  const rawPackages = Array.isArray(args.packages) ? args.packages.filter(p => p && typeof p === 'object') : []
  if (rawPackages.length === 0) return { text: 'packages 必填:至少 1 套候选方案(每套 { name, rationale, params: [{ node_id, to, basis, exp_ref }] });整包审批的意义就是多方案一次裁决。', isError: true }
  if (rawPackages.length > MAX_PACKAGES) return { text: `packages 最多 ${MAX_PACKAGES} 套候选方案(收到 ${rawPackages.length} 套);更多方案请分批提交。`, isError: true }

  const problems: string[] = []
  const packages: Array<{ name: string, rationale: string, params: RecipeProposePayloadParam[] }> = []
  rawPackages.forEach((pkg, pi) => {
    const name = String(pkg.name ?? '').trim()
    if (!name) {
      problems.push(`方案 ${pi + 1}:缺 name(为方案起名,供审批卡展示)`)
      return
    }
    const rationale = String(pkg.rationale ?? '').trim()
    const rawParams = Array.isArray(pkg.params) ? pkg.params.filter(p => p && typeof p === 'object') : []
    if (rawParams.length === 0) {
      problems.push(`方案「${name}」:params 为空(至少 1 条参数)`)
      return
    }
    const params: RecipeProposePayloadParam[] = []
    rawParams.forEach((p, x) => {
      const nodeId = String(p.node_id ?? '').trim()
      const to = Number(p.to)
      const basis = String(p.basis ?? '').trim()
      const expRef = String(p.exp_ref ?? '').trim()
      const where = `方案「${name}」第 ${x + 1} 条参数`
      if (!nodeId) problems.push(`${where}:缺 node_id`)
      if (!Number.isFinite(to)) problems.push(`${where}:to 必须为数字(收到 ${String(p.to)})`)
      if (p.from !== undefined && p.from !== null && String(p.from).trim() !== '' && !Number.isFinite(Number(p.from))) problems.push(`${where}:from 需为数字或缺省(缺省=服务端自取当前值)`)
      if (!basis) problems.push(`${where}:缺 basis(为什么这样调;无依据的参数不得入包)`)
      if (!expRef) problems.push(`${where}:缺 exp_ref(经验/证据引用;无引用的参数不得入包)`)
      if (!nodeId || !Number.isFinite(to) || !basis || !expRef) return
      params.push({
        nodeId,
        paramName: nodeId,
        from: null,
        to,
        unit: '',
        basis,
        exp_ref: expRef,
        preflight: { ok: true },
      })
    })
    if (params.length > 0) packages.push({ name, rationale, params })
    else problems.push(`方案「${name}」:全部 ${rawParams.length} 条参数均未通过必填校验(见上),该方案未入审`)
  })
  if (packages.length === 0) {
    return { text: `参数校验失败,未提交审批:\n${problems.map(p => `- ${p}`).join('\n')}\n请补齐后重新提交(每参数必须带 basis 与 exp_ref)。`, isError: true }
  }
  for (const pkg of packages) {
    const duplicateNodeIds = [...new Set(pkg.params.map(p => p.nodeId).filter((id, i, arr) => arr.indexOf(id) !== i))]
    if (duplicateNodeIds.length > 0) {
      return { text: `方案「${pkg.name}」参数节点重复: ${duplicateNodeIds.join(', ')}(同一方案每个节点只能提供一个目标值);未提交审批、产线无任何变更。`, isError: true }
    }
  }

  // ---------- ② 配方存在性与产线归属(权限 mirror toolRecipeApply:节点授权线 ∪ 频道绑线 + 配方内至少一个授权节点) ----------
  const recipe = getDcwController().listRecipes().find(r => r.id === recipeId)
  if (!recipe) return { text: `配方 ${recipeId} 不存在。`, isError: true }
  // Session 冻结边界优先于绑定面:克隆实例可能保留其他产线的历史绑定,
  // 但 integrated Session 只能对本 Session 固定的产品/产线/配方快照提请下发。
  const sessionBoundary = sessionRecipeError(sessionScope, recipe)
  if (sessionBoundary) return sessionBoundary
  // 权限模型 v2:绑定 → 二级认证 → 运行门(整包审批本身即 HITL,门只做准入)。
  // 授权判定必须按**本次提案实际覆盖的节点集**，不能用配方全参数：否则只绑了
  // 部分 dcw 节点的 Agent 连「只改 1 个已绑节点」的局部提案都会被“其余 44 个
  // 节点未绑定”误拒(2026-12-04 BOPET 多工况验收复现)。
  const proposedNodeIds = [...new Set(packages.flatMap(pkg => pkg.params.map(p => p.nodeId)))]
  const gate = assertRecipeOperation(agentId, recipe, 'dispatch', proposedNodeIds)
  if (!gate.ok) return { text: gate.text, isError: true }
  const scope = agentOpsScope(agentId)
  const readableLineIds = scope ? [...new Set([...scope.lineIds, ...scope.boundLineIds])] : []
  if (!scope || !recipe.lineId || !readableLineIds.includes(recipe.lineId)) {
    return { text: `无权提交配方 ${recipeId} 的整包方案(该配方不在你负责的产线上)。`, isError: true }
  }
  // 权限模型 v2:持有该配方绑定(kind=recipe)即算"配方内授权";兼容历史 dcw 节点绑定
  const bindings = getAgentNodeBindingRepo().byAgent(agentId)
  const boundInRecipe = bindings.some(b => b.kind === 'recipe' && b.nodeId === recipeId)
    || bindings.some(b => b.kind === 'line-recipe' && b.nodeId === recipe.lineId)
    || bindings.some(b => b.kind === 'dcw' && recipe.params.some(p => p.nodeId === b.nodeId))
  if (!boundInRecipe) {
    return { text: `无权提交配方 ${recipeId} 的整包方案(需持有该配方的绑定或其产线的配方管理权;找 lead 授予)。`, isError: true }
  }
  const line = getDcwLineRepo().byId(recipe.lineId)

  // ---------- ③ AML 活动硬闸(时间互斥:活动期间禁止整包下发,降级为建议报告) ----------
  const activity = amlActivityForLine(recipe.lineId)
  if (activity.active) {
    return {
      text: [
        'AML 优化循环活动期间禁止整包下发,已降级为建议 —— 本次方案未提交审批、产线无任何变更。',
        ...activity.reasons.map(r => `- ${r}`),
        '请把候选方案改写为建议报告沉淀入知识库(标签:建议、产线),并提醒人类:AML 循环结束(aml_activity 不活动)后再重新提交 recipe_propose。时间互斥是防「双写者」的铁律。',
      ].join('\n'),
      isError: true,
    }
  }

  // ---------- ④ 在飞去重(同一配方的 pending 单存在 → 软提示;拒绝/超时后自然解除) ----------
  // 不分 agent(防跨成员对同一配方各挂一张单、双双获批造成重复下发);本工具只会创建
  // 精确 nodeId = recipe-propose:<recipeId> 的单,等值判定即前缀语义。
  const inflight = getToolApprovals().listPending().filter(a => a.nodeId === `recipe-propose:${recipeId}`)
  if (inflight.length > 0) {
    return {
      text: `已有在飞方案审批单(${inflight.map(a => a.id).join(', ')}),等待人类裁决;同一配方同时只保留一张在飞单。拒绝/超时后该单收敛,即可吸收意见修订重提;请勿重复提交,可先在汇报中提醒人类尽快处置。`,
    }
  }

  // ---------- ④b Recipe 级下发间隔卡控(提案早拒):距上次已批准下发不足 opIntervalMs 即拒,不建卡 ----------
  try {
    assertRecipeOpInterval(recipe, { emergency: args.emergency === true || args.emergency === 'true' })
  }
  catch (err) {
    return { text: err instanceof Error ? err.message : String(err), isError: true }
  }

  // 试验节拍预检:propose 下发走 trial 语义,注定被节拍拒绝的提案不创建审批卡。
  const trialCadenceError = getDcwController().trialCadenceError(recipe.lineId)
  if (trialCadenceError) return { text: trialCadenceError, isError: true }

  // 仅对即将入审的已授权配方节点取值。只读建议分支在上方直接返回。
  const targets = recipe.params.filter((p) => {
    const node = getDcwController().byId(p.nodeId)
    return proposedNodeIds.includes(p.nodeId) && node?.enabled && node.lineId === recipe.lineId
  })
  const definition = JSON.stringify(recipe)
  let approvedReadbacks: ReadonlyMap<string, RecipeReadback>
  try {
    approvedReadbacks = await getDcwController().readRecipeTargets(recipe.lineId, targets)
  }
  catch (err) {
    return { text: `方案前值校验失败，未挂卡或下发：${err instanceof Error ? err.message : String(err)}`, isError: true }
  }
  if (JSON.stringify(recipe) !== definition)
    return { text: '回读期间配方已变更，请重新提交 recipe_propose。', isError: true }
  if (getToolApprovals().listPending().some(a => a.nodeId === `recipe-propose:${recipeId}`))
    return { text: '已有在飞方案审批单，等待人类裁决。' }

  // ---------- ⑤ 预检(量程∩参数∩产品∩**当前活动配方窗口**∩单步上限) ----------
  // 配方窗口是当前批次的安全工艺窗:提案不能借 recipe 下发路径绕过它(否则 48 上限可被写到 49)。
  // Agent 配方下发在 write() 咽喉点按 source='agent' 执行单步上限,预检必须镜像同一判定。
  // 若需要放宽窗口,先由人通过 recipe_update 修改配方 min/max,再提交新提案。
  const preflightNotes: string[] = []
  const rejectedParams: RecipeProposeRejectedParam[] = []
  for (const pkg of packages) {
    pkg.params = pkg.params.filter((p) => {
      const node = getDcwController().byId(p.nodeId)
      const label = node?.name ?? p.nodeId
      const fail = (reason: string): boolean => {
        p.preflight = { ok: false, reason }
        p.paramName = label
        preflightNotes.push(`方案「${pkg.name}」${label}:${reason}(已剔除)`)
        rejectedParams.push({ package: pkg.name, nodeId: p.nodeId, paramName: label, from: p.from ?? null, to: p.to, reason })
        return false
      }
      if (!node) return fail('节点已删除,参数不可下发')
      if (node.lineId !== recipe.lineId) return fail('节点已不在配方所在产线(解绑/改挂),参数不可下发')
      if (!node.enabled) return fail('节点已停用,参数不可下发')
      if (!recipe.params.some(rp => rp.nodeId === p.nodeId)) return fail('参数不在配方内(整包下发只能覆盖配方已有参数;新增参数请先走 recipe_update)')
      p.paramName = node.name
      const readback = approvedReadbacks.get(p.nodeId)
      if (!readback) return fail('缺少本次设定前值，参数不可下发')
      if (readback.value === p.to && settlingEnabled(recipe.lineId)) return fail('候选值与设备实读相同，请移除持平项')
      p.from = readback.value
      p.unit = node.unit ?? ''
      // 提案预检必须含当前活动配方窗口;执行仍走 recipe 批量路径,但不得把越窗值带入审批。
      const pf = evaluateRecipeParamLimits(node, p.to, { skipRecipe: false })
      if (!pf.ok) return fail(pf.violations[0] ?? '写入限界校验失败')
      const stepViolation = recipeStepLimitViolation(node, p.to, p.from)
      if (stepViolation) return fail(stepViolation)
      try {
        const ontGuard = evaluateOntologyGuardsForNodes(
          recipe.lineId,
          [{ nodeId: p.nodeId, from: p.from, to: p.to }],
          { productId: recipe.productId, recipeId: recipe.id },
        )
        if (ontGuard.blocked) {
          const v = ontGuard.violations[0]!
          return fail(`本体运行时守卫阻断:${v.message}(规则 ${v.ruleId};本体包 ${ontGuard.packHash.slice(0, 12)})`)
        }
      }
      catch (err) {
        if ((err as { code?: string })?.code !== 'AML_NOT_READY') return fail(`本体运行时守卫求值失败:${err instanceof Error ? err.message : String(err)}`)
      }
      return true
    })
  }
  // 整包全失败 → 丢该包;全部包失效 → isError 附明细
  const alivePackages = packages.filter(pkg => pkg.params.some(p => p.preflight.ok))
  if (alivePackages.length === 0) {
    return {
      text: [
        '预检失败:全部候选方案无一参数通过限界校验,未提交审批、产线无任何变更。「批准必被拒包」的方案不得入审:',
        ...problems.map(p => `- 校验:${p}`),
        ...preflightNotes.map(p => `- ${p}`),
        '请按各条失败原因修订(越界值改到「节点量程∩参数基准∩产品限界」交集内;失效参数剔除或先恢复节点),再重新提交。',
      ].join('\n'),
      isError: true,
    }
  }

  // ---------- ⑥ 提交结构化审批单(kind='dcw',nodeId=recipe-propose:<id>,payload.schemaVersion=1) ----------
  if (settlingEnabled(recipe.lineId)) {
    const settlingError = await settlingApprovalError(recipe.lineId, recipeId)
    if (settlingError) return settlingError
  }
  // 稳态取数可能异步等待，挂卡前重验快照及在飞去重。
  if (JSON.stringify(recipe) !== definition)
    return { text: '稳态检查期间配方已变更，请重新提交 recipe_propose。', isError: true }
  if (getToolApprovals().listPending().some(a => a.nodeId === `recipe-propose:${recipeId}`))
    return { text: '已有在飞方案审批单，等待人类裁决。' }
  const payload: RecipeProposePayload = {
    schemaVersion: 1,
    recipeId,
    lineId: recipe.lineId,
    recipeVersion: recipe.version ?? 1,
    recipeParams: recipe.params.map(p => ({ nodeId: p.nodeId, value: p.value })),
    packages: alivePackages.map(pkg => ({ ...pkg, params: pkg.params.filter(p => p.preflight.ok) })),
    ...(rejectedParams.length > 0 ? { rejected: rejectedParams } : {}),
  }
  const detail = [
    `整包方案审批:配方「${recipe.name}」v${recipe.version ?? 1}(产线 ${line?.name ?? recipe.lineId}),${alivePackages.length} 套候选方案。请在产线页结构化审批卡选择方案批准(或拒绝并附指导);未携带方案序号的批准按拒绝收敛。`,
    ...alivePackages.map((pkg) => {
      const rows = pkg.params.map((p) => {
        const node = getDcwController().byId(p.nodeId)
        return `  ${paramLine(p, node?.name ?? p.nodeId)} | 依据:${p.basis} | 引用:${p.exp_ref}`
      })
      return `方案「${pkg.name}」${pkg.rationale ? `:${pkg.rationale}` : ''}\n${rows.join('\n')}`
    }),
    ...(preflightNotes.length > 0 ? [`预检剔除(不入下发集):`, ...preflightNotes.map(p => `  - ${p}`), '分步合规路径：被剔除参数不得绕过限界；请按节点单步上限拆成多个小步（每步步幅 ≤ stepLimit，温度≤2°C/速度≤5 m/min/张力≤5 N），分步提交 recipe_propose / recipe_trial 并逐小步等待 HITL 审批与回读。'] : []),
  ].join('\n')

  const approvalId = `recipe-propose:${recipeId}`
  let decision
  try {
    // 挂起前先入审计(方案提交留痕;裁决与下发另录)
    try {
      recordOps({
        actor: agentId, actorName: agentBadgeLabel(agentId), actorKind: 'agent',
        action: 'recipe.propose', kind: 'recipe', targetKind: 'recipe', targetId: recipeId, recipeId, lineId: recipe.lineId, productId: recipe.productId,
        summary: `提交整包方案审批(${alivePackages.length} 套/${alivePackages.reduce((n, p) => n + p.params.length, 0)} 参数,单 ${approvalId}):${alivePackages.map(p => p.name).join('、')}`,
      })
    }
    catch { /* 审计失败不影响提交 */ }
    decision = await getToolApprovals().request(agentId, approvalId, 'dcw', detail, {
      title: `整包方案审批:${recipe.name}`,
      timeoutMs: securityRecipeDispatchTimeoutMs(),
      payload,
      ...(currentExecutionScope() ? { executionScope: currentExecutionScope() } : {}),
    })
  }
  catch (err) {
    return { text: `提交整包方案审批失败:${err instanceof Error ? err.message : String(err)}`, isError: true }
  }

  // ---------- ⑦a 拒绝/超时:软拒绝,comment 逐字回流,指引修订后重提(mirror recipe 下发拒绝口径) ----------
  if (!decision.approved) {
    return {
      text: [
        `方案未获批准(超时未批或人工拒绝),未做任何下发。人工意见:${decision.comment || '(无附言,仅不同意候选)'}`,
        '请逐字吸收人工意见修订方案(每参数仍须带 basis 与 exp_ref;人类拒绝过的方案不得原样重提),然后重新提交 recipe_propose。',
      ].join('\n'),
    }
  }

  // 批准不等于授权仍有效:复核绑定/认证/运行门/产线 grant(审批期间可能被撤销)
  const currentRecipe = getDcwController().listRecipes().find(r => r.id === recipeId)
  const snapshotMatches = currentRecipe
    && (currentRecipe.version ?? 1) === payload.recipeVersion
    && JSON.stringify(currentRecipe.params.map(p => ({ nodeId: p.nodeId, value: p.value }))) === JSON.stringify(payload.recipeParams)
  if (!snapshotMatches) return { text: '配方在审批期间已变更,与审批展示快照不一致,本次未执行。请按当前定义重新提交 recipe_propose。', isError: true }
  const chosenIdx = decision.choice
  const chosen = chosenIdx === undefined ? undefined : payload.packages[chosenIdx]
  if (!chosen?.params.length) return { text: '审批没有有效的候选方案，本次未下发。', isError: true }
  const overrides = chosen.params.map(p => ({ nodeId: p.nodeId, value: p.to }))
  const stale = await revalidateApprovedAction(agentId, currentRecipe, 'dispatch', 'recipe_propose', {
    recipe_id: recipeId,
    params: overrides.map(p => ({ node_id: p.nodeId })),
  }, gate.activeContext)
  if (stale) return stale

  const latestRecipe = getDcwController().listRecipes().find(r => r.id === recipeId)
  if (!latestRecipe || (latestRecipe.version ?? 1) !== payload.recipeVersion
    || JSON.stringify(latestRecipe.params.map(p => ({ nodeId: p.nodeId, value: p.value }))) !== JSON.stringify(payload.recipeParams)) {
    return { text: '配方在授权复核期间已变更,本次未执行。请重新提交 recipe_propose。', isError: true }
  }
  const latestSessionBoundary = sessionRecipeError(sessionScope, latestRecipe)
  if (latestSessionBoundary) return latestSessionBoundary
  if (amlActivityForLine(gate.activeContext.lineId).active) {
    return { text: '审批期间 AML 优化循环已开始，本次未下发。', isError: true }
  }
  try {
    currentExecutionScope()?.assertActive()
  }
  catch (err) {
    return { text: `执行租约失效,方案未下发:${err instanceof Error ? err.message : String(err)}`, isError: true }
  }

  // ---------- ⑦b 仅下发审批选定包中的节点 ----------
  const historyRefs = resolveRecipeHistoryRefs(agentId, args, recipe, sessionScope, historySessionId)
  let run
  try {
    // mirror toolRecipeApply 实际下发路径:trial 语义(整批候选、不写配方版本),overrides 限配方内节点;
    // Agent 下发族标记 + 审批单 id 透传(recipe 级下发间隔执行兜底与成功计锚);
    // 身份元数据与 recipe_trial 对齐(写账归因 + Agent 互斥/回退冷却方向性)。
    run = await getDcwController().applyRecipe(recipeId, {
      overrides,
      approvedReadbacks,
      trial: true,
      agentDispatch: true,
      agentApprovalId: decision.id,
      emergency: args.emergency === true || args.emergency === 'true',
      ...(currentExecutionScope() ? { executionScope: currentExecutionScope() } : {}),
      tuningMeta: {
        hypothesis: chosen.name,
        rationale: chosen.rationale,
        historyRefs: historyRefs.refs,
        origin: 'proposal',
      },
      agentTrialMeta: {
        actor: agentId,
        actorName: agentBadgeLabel(agentId),
        hypothesis: chosen.name,
        ...trustedTuningAttribution(agentId, historySessionId),
        executionMode: executionModeOfAgent(agentId),
      },
    })
  }
  catch (err) {
    // 响亮失败(典型:同线试验节拍未放行):方案已批准但产线未动 —— 指引稍后重试/直发,口径同 recipe_rollback
    return {
      text: [
        `方案「${chosen.name}」已获批准,但整批下发启动失败:${err instanceof Error ? err.message : String(err)}`,
        `产线状态可能已变化,请核查执行记录与设备实际状态后再决定是否重试 —— ${GOVERNED_DISPATCH_HINT}。`,
      ].join('\n'),
      isError: true,
    }
  }
  try {
    currentExecutionScope()?.assertActive()
  }
  catch {
    return { text: `方案批次 ${run.id} 执行后租约失效,设备可能已变化,请核实批次结果与设备状态。${run.results.map(r => `${r.nodeId ?? r.templateRef}:${r.message}`).join(';')}`, isError: true }
  }
  // ---------- ⑦c ACK 鉴定回执(2026-10-08):三段口径 + 未证实/失败一律 isError ----------
  // 「ok」只是命令受理;回执按 设备证实(verified)/未证实(unverified)/失败(failed) 三段计,
  // 只要有 unverified 或 failed 就 isError —— Agent 必须如实知道哪个参数未获设备确认。
  const { acks, complete, simulationNote } = batchReceipt(run)
  const okN = run.results.filter(r => r.ok).length
  // 批准下发留痕(mirror toolRecipeApply 的 recipe.apply 审计;附审批单与选定包溯源)
  try {
    recordOps({
      actor: agentId, actorName: agentBadgeLabel(agentId), actorKind: 'agent',
      action: 'recipe.apply', kind: 'recipe', targetKind: 'recipe', targetId: recipeId, recipeId, lineId: recipe.lineId, productId: recipe.productId,
      level: acks.failed > 0 ? 'error' : complete ? 'info' : 'warn',
      summary: `整包方案审批后下发(证实 ${acks.verified}/${acks.total},未证实 ${acks.unverified},失败 ${acks.failed},批次 ${run.id.slice(0, 8)},单 ${decision.id},选定方案「${chosen.name}」#${chosenIdx})`,
      detail: { approvalId: decision.id, choice: chosenIdx, runId: run.id, ackSummary: acks },
    })
  }
  catch { /* 审计失败不影响下发结果 */ }

  // 逐参数回执:选定包参数对照 from→to;配方内其余参数随批下发(值未改动)
  const chosenByNode = new Map(chosen.params.map(p => [p.nodeId, p]))
  const ackTagOf = (r: typeof run.results[number]): string => {
    if (!r.ok) return ''
    if (verifiedWrite(r)) return ' [设备证实✓]'
    return ' [未证实⚠ 仅链路受理]'
  }
  const rows = run.results.map((r) => {
    const node = r.nodeId ? getDcwController().byId(r.nodeId) : undefined
    const label = node?.name ?? r.templateRef ?? r.nodeId ?? '?'
    const spec = r.nodeId ? chosenByNode.get(r.nodeId) : undefined
    const change = spec ? `${spec.from ?? '?'}→${spec.to}` : `${r.value}(随批整发,本方案未改动)`
    return `- ${label} ${change}${node?.unit ?? ''}${ackTagOf(r)}${r.ok ? '' : r.verify?.verdict === 'unverified' ? ` 状态不确定:${String(r.message).slice(0, 80)}` : ` 被拒:${String(r.message).slice(0, 80)}`}`
  })
  const feedback = decision.comment ? `\n[人工反馈] ${decision.comment}` : ''
  const rejectedNote = rejectedParams.length > 0
    ? `\n[预检剔除 ${rejectedParams.length} 项，未下发] ${rejectedParams.map(r => `${r.paramName}:${r.reason}`).join('；')}。请勿绕行限界：按节点单步上限拆成多个小步（≤ stepLimit），分步提交 recipe_propose / recipe_trial 并逐次审批与回读。`
    : ''
  // RSI WP-D1:回执附证据链(批次成效由 verdict 聚合,取代"自行回访"的提示词纪律)
  const evidenceBlock = recipeEvidenceText(recipeId, { limit: 3 })
  const runIdNote = evidenceBlock
    ? `runId:${run.id}(后续轮次按此回访效果并回写经验)\n\n${evidenceBlock}`
    : `runId:${run.id}(后续轮次按此回访效果并回写经验)`
  // 全失败:响亮失败(isError;统一回退指引,口径 mirror recipe_trial/recipe_rollback)
  if (run.results.length > 0 && okN === 0 && acks.unverified === 0) {
    return {
      text: [
        `整包下发失败:方案「${chosen.name}」已获批准,但整批下发 0/${run.results.length} 参数成功(典型:节点写入保持窗/节流未放行)。${runIdNote}${feedback}${rejectedNote}`,
        `产线仍在运行原参数 —— 请${RECOVERY_RETRY_HINT},或用 recipe_rollback(recipe_id, to_last_good=true) 统一回退到已知良好版本;并把失败原因写入汇报提醒人类。`,
      ].join('\n'),
      isError: true,
    }
  }
  // 部分未证实/失败(2026-10-08 ACK 鉴定铁律):一律 isError 如实上报,不得报成成功
  if (!complete) {
    return {
      text: [
        ...(run.results.length ? [] : ['无参数回执，请先核对批次和实际状态，避免重复下发。']),
        `整批下发 ACK 鉴定未全绿:方案「${chosen.name}」已获批并下发,但设备证实 ${acks.verified}/${acks.total},未证实 ${acks.unverified}(仅链路受理),失败 ${acks.failed}。${runIdNote}${feedback}`,
        ...rows,
        `「未证实」=命令已发到链路但设备侧未确认生效(mqtt/http 等无回读驱动或回读超时);「失败」=写入被拒。请:①${RECOVERY_VERIFY_HINT};②${RECOVERY_TRACE_HINT};③把未证实/失败清单写入汇报提醒人类,劣化风险下用 recipe_rollback(recipe_id, dispatch=true) 统一回退。${rejectedNote}`,
      ].join('\n'),
      isError: true,
    }
  }
  return {
    text: [
      `${simulationNote}方案「${chosen.name}」已获批准并整批下发,全部参数设备证实(${acks.verified}/${acks.total},批次 ${run.id.slice(0, 8)})。${runIdNote}${feedback}${historyRefs.warning}`,
      ...rows,
      '请等待工艺惯性后 daq_query 复测判读:有进步 → 效果回访时回写经验到知识库;劣化 → 立即 recipe_rollback(recipe_id, dispatch=true) 统一回退并通报。',
      rejectedNote,
    ].filter(Boolean).join('\n'),
  }
}
