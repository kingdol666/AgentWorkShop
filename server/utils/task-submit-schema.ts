/**
 * 人类提交任务（POST /workshop/channels/:id/tasks）的请求 schema。
 *
 * 从路由文件拆出以便单测“budget_minutes 不会被 zod strip”：
 * 2026-11-29 实机复现——forge-channel 已传 budget_minutes，但路由 schema 没有该键，
 * z.object 默认 strip，导致 90 分钟种子任务仍按 15 分钟默认预算执行并被 ROOT_TIMEOUT。
 */
import { z } from 'zod'
import { handoverSchema } from '../services/workshop/verify/industrial-handover'
import { deliveryFilesSchema } from '../services/workshop/verify/file-delivery'
import type { Part } from '../services/workshop/types/a2a'
import { workspaceMentionsInputSchema } from '../services/workshop/sessions/workspace-context'
import { requiredWorkerIdsSchema, stagesSchema } from '../services/workshop/runtime/execution-mode'

/** A2A 消息片段(Part):四种变体(text/data/url/raw) */
export const partSchema = z.union([
  z.object({
    text: z.string(),
    mediaType: z.string().optional(),
    metadata: z.record(z.string(), z.unknown()).optional(),
  }),
  z.object({
    data: z.unknown(),
    mediaType: z.string().optional(),
    metadata: z.record(z.string(), z.unknown()).optional(),
  }),
  z.object({
    url: z.string(),
    mediaType: z.string().optional(),
    filename: z.string().optional(),
    metadata: z.record(z.string(), z.unknown()).optional(),
  }),
  z.object({
    raw: z.string(),
    mediaType: z.string().optional(),
    filename: z.string().optional(),
    metadata: z.record(z.string(), z.unknown()).optional(),
  }),
]) as z.ZodType<Part>

export const submitTaskSchema = z.object({
  title: z.string().min(1, 'title 必填'),
  description: z.string().optional(),
  parts: z.array(partSchema).optional(),
  mode: z.enum(['goal', 'loop', 'pipeline']).optional(),
  modeConfig: z.object({
    deliveryFiles: deliveryFilesSchema.optional(),
    industrialHandover: handoverSchema.optional(),
    intervalMs: z.number().int().min(100).max(86_400_000).optional(),
    maxIterations: z.number().int().min(1).max(10_000).optional(),
    maxDurationMs: z.number().int().min(1_000).max(86_400_000).optional(),
    goalCriteria: z.string().optional(),
    /** goal:显式声明无交付目标(缺省 default=收口必须有真实交付物) */
    completionPolicy: z.enum(['default', 'no-deliverable']).optional(),
    requiredWorkerIds: requiredWorkerIdsSchema.optional(),
    requireHandoffAck: z.boolean().optional(),
    stages: stagesSchema.optional(),
  }).optional(),
  /** HITL 直发目标(缺省自动路由 lead);@ 某成员下发任务 */
  assigneeId: z.string().optional(),
  /** 人类发送者显示名(时间线"用户章"归属;缺省取登录用户名) */
  fromLabel: z.string().optional(),
  /**
   * 根任务执行预算（分钟；1–360，缺省沿用 workshop.root_timeout_ms）。
   * 长链路（多阶段巡检/产线调优/HITL 等待）必须能显式给足；上限 6h 在 manager 处统一夹紧。
   */
  budget_minutes: z.number().int().min(1).max(360).optional(),
  /** Composer @ 选中的工作区文件/文件夹（相对路径） */
  workspaceMentions: workspaceMentionsInputSchema.optional(),
  /** R34-09 客户端幂等键:同频道+同会话+同键重复提交返回既有任务 */
  clientTaskId: z.string().min(1).max(128).optional(),
})
