import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import { AppError } from '../../../utils/errors'
import { isWorkspaceFilePath, workspaceDeliveryRevision } from '../sessions/work-directory'
import type { WorkspaceTask } from '../types/task'
import type { A2AArtifact } from '../types/a2a'

// Synchronous completion shares the server event loop. Never walk a workspace or hash an unbounded tree.
const FILE_LIMIT = 1024 * 1024
const TOTAL_LIMIT = 8 * FILE_LIMIT
export const deliveryFilesSchema = z.array(z.string().min(1).max(240).refine(isWorkspaceFilePath))
  .min(1).max(24).refine(paths => new Set(paths).size === paths.length, '交付文件不能重复')

export function fileDeliveryArtifact(root: string | undefined, paths: string[]): A2AArtifact {
  if (!root) throw new AppError(409, 'DELIVERY_WORKSPACE_REQUIRED', '文件交付需要有效的会话工作目录。')
  let remaining = TOTAL_LIMIT
  const files = deliveryFilesSchema.parse(paths).map((path) => {
    try {
      const file = workspaceDeliveryRevision(root, path, Math.min(remaining, FILE_LIMIT))
      remaining -= file.bytes
      return file
    }
    catch {
      throw new AppError(409, 'DELIVERY_FILE_INVALID',
        `请核对交付文件 ${path}：必须为非空、可稳定读取的普通文件，JSON 须可解析。单个文件最多 1 MiB，合计最多 8 MiB。`)
    }
  })
  return {
    artifactId: randomUUID(),
    name: 'file-delivery',
    metadata: { files },
    parts: [{ text: ['交付文件 · SHA-256', ...files.map(file => `${file.path} · ${file.bytes} B · ${file.sha256}`)].join('\n') }],
  }
}

/** Compare against the original completion record. Never refresh it from the live workspace. */
export function verifyDelivery(root: string, task: WorkspaceTask, expected: string[]) {
  const recorded = task.artifacts.filter(a => a.name === 'file-delivery')
  const files = z.array(z.object({
    path: z.string().max(240).refine(isWorkspaceFilePath),
    sha256: z.string().regex(/^[0-9a-f]{64}$/),
    bytes: z.number().int().positive().max(FILE_LIMIT),
  })).min(1).max(24).safeParse(recorded[0]?.metadata?.files)
  if (task.state !== 'COMPLETED' || task.closeReason === 'HUMAN_COMPLETE' || recorded.length !== 1 || !files.success
    || files.data.length !== expected.length || files.data.some((file, i) => file.path !== expected[i])
    || files.data.reduce((n, file) => n + file.bytes, 0) > TOTAL_LIMIT) {
    throw new AppError(409, 'DELIVERY_NOT_RECORDED', '没有可复核的结案文件记录。')
  }
  const changed: string[] = []
  for (const file of files.data) {
    try {
      const current = workspaceDeliveryRevision(root, file.path, file.bytes)
      if (current.bytes === file.bytes && current.sha256 === file.sha256) continue
    }
    catch { /* Missing, unreadable and replaced files must never be considered a match. */ }
    changed.push(file.path)
  }
  return { matches: changed.length === 0, changed, count: files.data.length }
}
