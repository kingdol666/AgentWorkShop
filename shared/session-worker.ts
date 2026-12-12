import { z } from 'zod'

const id = z.string().trim().min(1).max(200)

export const addSessionAgentSchema = z.union([
  z.object({ baseAgentId: id }).strict(),
  z.object({
    create: z.object({
      name: z.string().trim().min(1).max(100),
      harness: z.string().trim().min(1).max(50).optional(),
    }).strict(),
  }).strict(),
  z.object({ templateId: id, source: z.object({ channelId: id, workerId: id }).strict().optional() }).strict(),
])

export type AddSessionAgentInput = z.infer<typeof addSessionAgentSchema>

interface WorkerSummary {
  id: string
  name: string
  harness: string
}

export interface SessionWorkerSources {
  currentWorkers: WorkerSummary[]
  templates: WorkerSummary[]
  channelWorkers: Array<{
    channelId: string
    channelName: string
    workerId: string
    workerName: string
    template: WorkerSummary
  }>
}
