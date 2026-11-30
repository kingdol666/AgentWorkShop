/**
 * 内核会话目录指针与清理。
 *
 * 指针文件 `<sessionDir>/current` 记录最近一次内核会话文件；恢复时若文件丢失/损坏，
 * 调用方（lifecycle）删除指针并以新会话重试。清理只针对单个 agent 实例目录。
 */
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { awPiSessionDirFor } from './paths'

function pointerPath(agentId: string): string {
  return join(awPiSessionDirFor(agentId), 'current')
}

export function currentSessionFileOf(agentId: string): string | undefined {
  try {
    const file = readFileSync(pointerPath(agentId), 'utf8').trim()
    return file && existsSync(file) ? file : undefined
  }
  catch {
    return undefined
  }
}

export function recordCurrentSessionFile(agentId: string, file: string): void {
  try {
    const dir = awPiSessionDirFor(agentId)
    mkdirSync(dir, { recursive: true })
    writeFileSync(pointerPath(agentId), file, 'utf8')
  }
  catch {
    /* 指针写入失败不影响回合；下一回合退化为新会话 */
  }
}

export function clearCurrentSessionFile(agentId: string): void {
  try {
    rmSync(pointerPath(agentId), { force: true })
  }
  catch { /* ignore */ }
}

/** 删除指定成员实例的内核会话目录（成员删除/会话永久清理时调用） */
export function removeAwPiKernelSessions(agentIds: string[]): number {
  let removed = 0
  for (const agentId of agentIds) {
    if (!agentId) continue
    const dir = awPiSessionDirFor(agentId)
    if (!existsSync(dir)) continue
    try {
      rmSync(dir, { recursive: true, force: true })
      removed += 1
    }
    catch { /* 句柄占用等：留给后续清理，不阻断删除 */ }
  }
  return removed
}
