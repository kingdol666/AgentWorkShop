/**
 * AwPiAgentImplPermission —— 原生工具权限门。
 *
 * v1 的安全姿态（spec §5.14，builder-check 后定稿）：
 *  - AW host tool 不在此门重复判定（治理在 dispatchHostTool 内部）；
 *  - 写/执行类原生工具一律阻断（尚未开放，未来开放时在此接审批）；
 *  - 只读原生工具限定在工作区根内（技能目录作为只读根在 Task 9 追加）；
 *  - 阻断以抛错形式交给模型（pi 会把工具错误作为工具结果回传），不是静默忽略。
 */
import { AwPiAgentImplTools, isPathInside, isWriteOrExecTool } from './tools'
import type { PiKernelToolCall } from './types'

const PATH_KEYS = ['path', 'file', 'filePath', 'directory', 'dir'] as const

function pathOf(input: Record<string, unknown>): string | null {
  for (const key of PATH_KEYS) {
    const value = input[key]
    if (typeof value === 'string' && value) return value
  }
  return null
}

export abstract class AwPiAgentImplPermission extends AwPiAgentImplTools {
  protected override async authorizeToolCall(call: PiKernelToolCall): Promise<{ block: true, reason: string } | undefined> {
    const name = call.toolName

    // AW host tool：由 dispatchHostTool 的角色/授权/HITL 体系负责
    if (this.safeHostToolDefs().some(def => def.name === name)) return undefined

    if (isWriteOrExecTool(name)) {
      return {
        block: true,
        reason: `aw-pi 未开放原生写/执行工具(${name})：平台工具请走 host tool；如需文件写入请由管理员在后续版本显式开启。`,
      }
    }

    const target = pathOf(call.input ?? {})
    if (target) {
      const roots = this.workspaceRoots()
      if (roots.length === 0) {
        return { block: true, reason: `aw-pi 未配置工作区，拒绝文件访问(${name})。` }
      }
      if (!isPathInside(roots, target)) {
        return { block: true, reason: `拒绝访问工作区之外的路径: ${target}` }
      }
    }
    return undefined
  }

  /** 原生审批通道：v1 未开放需要审批的原生工具（capabilities.hitl=false） */
  override async respondHitl(kind: string, _id: string, _outcome: {
    confirmed?: boolean
    cancelled?: boolean
    value?: string
    response?: string
    comment?: string
  }): Promise<void> {
    throw new Error(`aw-pi 无原生审批通道(${kind})`)
  }
}
