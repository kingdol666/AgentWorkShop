/**
 * ExecutionMode 编排器 — goal / loop / pipeline 三种执行模式的核心调度逻辑。
 *
 * 模式语义:
 *  - goal:     lead 接收目标 → 分解子任务给 worker → worker 完成 → lead 判断是否满足目标;
 *              不满足则继续下发新任务;满足则完成主任务。核心:lead 的满意度判断。
 *  - loop:     lead 按固定间隔(intervalMs)循环执行相同任务;每次循环:dispatch → worker 完成 →
 *              等待 interval → 重新 dispatch。核心:定时循环重放。
 *  - pipeline: lead 将任务分解为有序阶段(stages),每个阶段依赖前一阶段产出;
 *              阶段 N 完成后 lead 将产出传递给阶段 N+1。核心:顺序依赖流。
 *
 * 模式信息存储:任务 description 的结构化前缀，兼容早期阶段名称列表。
 * SchedulerLoop 每轮 tick 时,ModeOrchestrator 根据 channel 当前任务的模式调整 lead 决策 prompt。
 */
import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import { handoverSchema, type IndustrialHandover } from '../verify/industrial-handover'
import { deliveryFilesSchema } from '../verify/file-delivery'
import type { ExecutionMode } from '../agents/agent-interface'
import type { WorkspaceTask } from '../types/task'
import type { A2AArtifact } from '../types/a2a'

/** 模式配置 */
export interface ModeConfig {
  /** Session goal: workspace-relative files to verify at completion. */
  deliveryFiles?: string[]
  industrialHandover?: IndustrialHandover
  /** loop: 循环间隔 ms(默认 60000;前端秒输入 ×1000,zod 下限 100) */
  intervalMs?: number
  /** loop: 最大循环次数(必须与 maxDurationMs 至少提供一个) */
  maxIterations?: number
  /** loop: 最大运行时长(ms;与 maxIterations 至少提供一个) */
  maxDurationMs?: number
  /** pipeline: 阶段定义 */
  stages?: PipelineStage[]
  /** goal: 满意度判断提示(注入 lead prompt) */
  goalCriteria?: string
  /** goal: 必须通过子任务提交交付物的会话 worker，入库时已解析为 clone id */
  requiredWorkerIds?: string[]
  /** 指定成员交付前发送交接消息，Lead 在根任务结案前确认。 */
  requireHandoffAck?: boolean
  /** goal: 完成策略(缺省 default=必须有真实交付物;no-deliverable=显式声明无交付目标) */
  completionPolicy?: 'default' | 'no-deliverable'
}

export const requiredWorkerIdsSchema = z.array(z.string().trim().min(1)).min(1)
export const stagesSchema = z.array(z.object({
  name: z.string().trim().min(1),
  description: z.string(),
  assigneeId: z.string().trim().min(1).optional(),
}))
export type PipelineStage = z.infer<typeof stagesSchema>[number]

/** 模式元信息 */
export interface TaskModeInfo {
  mode: ExecutionMode
  config: ModeConfig
}

/** 会话根经信箱入场，频道根由调度器读取。两条路径使用相同的分工说明。 */
export function collaborationInstructions(config: ModeConfig): string {
  if (config.requiredWorkerIds?.length) {
    const handoff = config.requireHandoffAck
      ? '\n每名指定成员会主动发送交接消息。用 send_message_to_agent(to_agent_id=该成员, in_reply_to=交接消息完整ID, message=核对结果) 逐条回复后才能完成根任务。不要要求对方再次回复。'
      : ''
    return `必须用 dispatch_task 向以下每名成员分别派发该根任务的正式子任务，使用不同的任务标题。等待各自交付并验收，私信不能替代交付。成员 ID：${config.requiredWorkerIds.join('、')}${handoff}`
  }
  const stages = config.stages?.map((stage, index) =>
    `Stage ${index + 1}: ${stage.name}${stage.assigneeId ? ` (assignee_id=${stage.assigneeId})` : ''} ${stage.description}`.trim(),
  ).join('\n') ?? ''
  return stages ? `按顺序派发，每阶段必须单独创建正式子任务，标题包含该阶段名。上阶段交付后再派下一阶段。\n${stages}` : ''
}

/** 从任务 description 提取模式信息 */
export function extractTaskMode(task: Pick<WorkspaceTask, 'description'>): TaskModeInfo | null {
  const desc = task.description ?? ''
  // 约定:description 以 [mode:xxx] 开头
  const match = desc.match(/^\[mode:(goal|loop|pipeline)\]/)
  if (match) {
    const mode = match[1] as ExecutionMode
    const config = parseModeConfig(desc, mode)
    return { mode, config }
  }
  return null
}

// 保持可读的 JSON 列表。外层方括号由任务前缀提供，字段中的方括号按 JSON 转义，
// 以免阶段名称中的 "->"、"]" 或正文中的类似标签截断配置。
function encodeList(list: unknown[]): string {
  return JSON.stringify(list).slice(1, -1).replaceAll('[', '\\u005b').replaceAll(']', '\\u005d')
}

function parseList(value: string): unknown {
  try {
    return JSON.parse('[' + value + ']')
  }
  catch { return null }
}

/** 从 description 解析模式配置 */
function parseModeConfig(desc: string, mode: ExecutionMode): ModeConfig {
  const config: ModeConfig = {}
  if (mode === 'loop') {
    const intervalMatch = desc.match(/interval[:\s]+(\d+)/i)
    config.intervalMs = intervalMatch ? parseInt(intervalMatch[1]!, 10) : 60_000
    const maxMatch = desc.match(/max[:\s]+(\d+)/i)
    config.maxIterations = maxMatch ? parseInt(maxMatch[1]!, 10) : Number.POSITIVE_INFINITY
    const durationMatch = desc.match(/duration[:\s]+(\d+)/i)
    if (durationMatch) config.maxDurationMs = parseInt(durationMatch[1]!, 10)
  }
  if (mode === 'goal') {
    const required = desc.match(/^\[mode:goal\]\[required-workers:([^\]]*)\]/)
    if (required) {
      const workers = requiredWorkerIdsSchema.safeParse(parseList(required[1]!))
      if (workers.success) {
        config.requiredWorkerIds = workers.data
        if (desc.startsWith('[handoff-ack]', required[0].length)) config.requireHandoffAck = true
      }
    }
    const handover = desc.match(/^\[mode:goal\](?:\[required-workers:[^\]]*\](?:\[handoff-ack\])?)?\[handover:([^\]]*)\]/)
    if (handover) {
      try {
        // The archive itself contains a JSON array, so the flat stage-list codec is unsuitable.
        const decoded: unknown = JSON.parse(Buffer.from(handover[1]!, 'base64url').toString('utf8'))
        const result = handoverSchema.safeParse(decoded)
        if (result.success) config.industrialHandover = result.data
      }
      catch { /* Legacy free text has no authority to grant a handover. */ }
    }
    const delivery = desc.match(/^\[mode:goal\](?:\[required-workers:[^\]]*\](?:\[handoff-ack\])?)?\[delivery-files:([^\]]*)\]/)
    if (delivery) {
      const result = deliveryFilesSchema.safeParse(parseList(delivery[1]!))
      if (result.success) config.deliveryFiles = result.data
    }
    // goalCriteria 从 description 中 [criteria:...] 提取
    const criteriaMatch = desc.match(/\[criteria:([^\]]+)\]/)
    config.goalCriteria = criteriaMatch?.[1]?.trim()
    // 完成策略:[policy:no-deliverable] 显式声明无交付目标(缺省 default=必须有真实证据)
    const policyMatch = desc.match(/\[policy:(no-deliverable|default)\]/)
    config.completionPolicy = (policyMatch?.[1] as ModeConfig['completionPolicy']) ?? 'default'
  }
  if (mode === 'pipeline') {
    const structured = desc.match(/^\[mode:pipeline\]\[stages-json:([^\]]*)\]/)
    if (structured) {
      const stages = stagesSchema.safeParse(parseList(structured[1]!))
      if (stages.success) config.stages = stages.data
      return config
    }
    // 兼容历史 [stages:name1->name2] 格式
    const stagesMatch = desc.match(/\[stages:([^\]]+)\]/)
    if (stagesMatch) {
      config.stages = stagesMatch[1]!
        .split('->')
        .map(r => r.trim())
        .filter(Boolean)
        .map(name => ({ name, description: '' }))
    }
  }
  return config
}

/** 将模式信息编码到 description 前缀 */
export function encodeTaskMode(mode: ExecutionMode, config: ModeConfig, description: string): string {
  const parts: string[] = [`[mode:${mode}]`]
  if (mode === 'loop') {
    const intervalMs = Math.min(86_400_000, Math.max(100, Math.floor(config.intervalMs ?? 60_000)))
    parts.push(`[interval:${intervalMs}]`)
    if (config.maxIterations !== undefined && config.maxIterations !== Number.POSITIVE_INFINITY) {
      const maxIterations = Math.min(10_000, Math.max(1, Math.floor(config.maxIterations)))
      parts.push(`[max:${maxIterations}]`)
    }
    if (config.maxDurationMs !== undefined && Number.isFinite(config.maxDurationMs)) {
      const maxDurationMs = Math.min(86_400_000, Math.max(1_000, Math.floor(config.maxDurationMs)))
      parts.push(`[duration:${maxDurationMs}]`)
    }
  }
  if (mode === 'goal' && config.requiredWorkerIds?.length) {
    parts.push('[required-workers:' + encodeList(config.requiredWorkerIds) + ']')
    if (config.requireHandoffAck) parts.push('[handoff-ack]')
  }
  if (mode === 'goal' && config.deliveryFiles) {
    parts.push('[delivery-files:' + encodeList(deliveryFilesSchema.parse(config.deliveryFiles)) + ']')
  }
  if (mode === 'goal' && config.industrialHandover) {
    parts.push('[handover:' + Buffer.from(JSON.stringify(handoverSchema.parse(config.industrialHandover))).toString('base64url') + ']')
  }
  if (mode === 'goal' && config.goalCriteria) {
    parts.push(`[criteria:${config.goalCriteria}]`)
  }
  if (mode === 'goal' && config.completionPolicy === 'no-deliverable') {
    parts.push('[policy:no-deliverable]')
  }
  if (mode === 'pipeline' && config.stages) {
    parts.push('[stages-json:' + encodeList(config.stages) + ']')
  }
  return `${parts.join('')} ${description}`
}

/**
 * Loop 控制器:管理 loop 模式的循环重放。
 * 当主任务完成后,在 intervalMs 后重新创建相同任务。
 */
export class LoopController {
  private iterations = 0
  private timer: ReturnType<typeof setTimeout> | null = null
  private active = true

  constructor(
    private readonly channelId: string,
    private readonly taskTitle: string,
    private readonly taskDescription: string,
    private readonly intervalMs: number,
    private readonly maxIterations: number,
    private readonly maxDurationMs: number | undefined,
    private readonly onResubmit: (title: string, description: string) => void,
  ) {}

  /** 主任务完成时调用:启动下一轮倒计时 */
  onTaskCompleted(): void {
    this.iterations += 1
    if (this.iterations >= this.maxIterations || !this.active || (this.maxDurationMs !== undefined && this.iterations > 0 && this.iterations * this.intervalMs >= this.maxDurationMs)) return
    this.timer = setTimeout(() => {
      if (!this.active) return
      this.onResubmit(this.taskTitle, this.taskDescription)
    }, this.intervalMs)
  }

  /** 停止循环 */
  stop(): void {
    this.active = false
    if (this.timer) {
      clearTimeout(this.timer)
      this.timer = null
    }
  }

  /** 是否已达到最大迭代次数或已停止 */
  get exhausted(): boolean {
    return !this.active || this.iterations >= this.maxIterations
  }

  get currentIteration(): number {
    return this.iterations
  }
}

/**
 * 检查 channel 中是否有处于特定模式的活跃任务。
 * 返回第一个匹配的任务(通常 channel 同时只跑一个模式)。
 */
export function findModeTask(
  tasks: WorkspaceTask[],
  leadAgentId: string,
): { task: WorkspaceTask, mode: ExecutionMode, config: ModeConfig } | null {
  for (const task of tasks) {
    if (task.assigneeId !== leadAgentId) continue
    if (task.state === 'COMPLETED' || task.state === 'CANCELED' || task.state === 'FAILED') continue
    const modeInfo = extractTaskMode(task)
    if (modeInfo) {
      return { task, mode: modeInfo.mode, config: modeInfo.config }
    }
  }
  return null
}

/** goal-summary 完成标志判定:artifact 名称约定或正文含总结标头 */
export function isGoalSummaryArtifact(a: A2AArtifact): boolean {
  return a.name === 'goal-summary'
    || a.parts.some(p => 'text' in p && p.text.includes('【目标完成总结】'))
}

/**
 * goal 模式收口总结(「目标完成总结」结构化交付物)。
 * 单一事实源:mock lead 确定性生成 / omp lead 按 prompt 模板自写 / 平台在
 * taskEngine.complete 保底合成 —— 三路径同构,目标/判定标准/完成过程/最终成果/结论。
 */
export function synthesizeGoalSummary(
  task: WorkspaceTask,
  children: WorkspaceTask[],
  criteria: string,
): A2AArtifact {
  const results = children
    .flatMap(c => c.artifacts.flatMap(a => (a.name === 'input' ? [] : a.parts)))
    .filter((p): p is { text: string } => 'text' in p)
    .map(p => p.text.trim())
    .filter(t => t.length > 0)
    .slice(-8)
  const conclusion = [
    `【目标完成总结】`,
    `目标: ${task.title}`,
    `判定标准: ${criteria}`,
    `完成过程: ${children.length > 0 ? children.map(c => `「${c.title}」`).join(' → ') : '(单任务达成)'} 全部完成`,
    `最终成果: ${results.length > 0 ? results.join('; ') : '(交付物见任务 artifacts)'}`,
    `结论: 目标已达成,全部任务完成。`,
  ].join('\n')
  return {
    artifactId: randomUUID(),
    name: 'goal-summary',
    parts: [
      { text: conclusion },
      { text: `标准:${criteria}` },
      { text: `子任务:${children.length > 0 ? children.map(c => c.title).join(' + ') : task.title}` },
    ],
  }
}
