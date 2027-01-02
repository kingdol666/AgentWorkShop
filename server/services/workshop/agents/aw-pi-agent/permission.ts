/**
 * AwPiAgentImplPermission —— 原生工具权限门。
 *
 * 安全姿态：
 *  - AW host tool 不在此门重复判定（治理在 dispatchHostTool 内部）；
 *  - 无工作区时拒绝全部原生工具（fail-closed）；
 *  - 写/编辑工具只允许工作区根内的路径（真实路径校验拦符号链接逃逸）；
 *  - bash/powershell 只能在配置的工作区内运行（spawnHook 重新钉 cwd + 净化密钥）；
 *  - 只读工具允许工作区根与技能只读根（技能目录不可写）；
 *  - 未知原生工具一律拒绝；
 *  - 阻断以抛错形式交给模型（pi 会把工具错误作为工具结果回传），不是静默忽略。
 */
import { resolve } from 'node:path'
import { AwPiAgentImplTools, isNativeTool, isPathInside, isPathInsideReal, isWriteOrExecTool } from './tools'
import type { PiKernelSkill, PiKernelToolCall } from './types'

const PATH_KEYS = ['path', 'file', 'filePath', 'directory', 'dir'] as const

function pathOf(input: Record<string, unknown>): string | null {
  for (const key of PATH_KEYS) {
    const value = input[key]
    if (typeof value === 'string' && value) return value
  }
  return null
}

export abstract class AwPiAgentImplPermission extends AwPiAgentImplTools {
  private async stillMounted(skill: PiKernelSkill): Promise<boolean> {
    if (!this.kernelSkillRoots.includes(skill.baseDir)) return false
    if (this.deps.skillResolver) {
      const current = await this.resolveSkills()
      return current.roots.includes(skill.baseDir) && current.skills.some(s =>
        s.filePath === skill.filePath && s.baseDir === skill.baseDir && s.contentHash === skill.contentHash)
    }
    const { revalidateAwPiSkillForAgent } = await import('./skills')
    return revalidateAwPiSkillForAgent(this.selfAgentId, skill)
  }

  protected override async authorizeToolCall(call: PiKernelToolCall): Promise<{ block: true, reason: string } | undefined> {
    const name = call.toolName

    // AW host tool：由 dispatchHostTool 的角色/授权/HITL 体系负责
    if (this.safeHostToolDefs().some(def => def.name === name)) return undefined

    if (!isNativeTool(name)) {
      return { block: true, reason: `aw-pi 拒绝未知原生工具(${name})。` }
    }

    const workspaceRoots = this.workspaceRoots()
    if (workspaceRoots.length === 0) {
      return { block: true, reason: `aw-pi 未配置工作区，拒绝原生工具访问(${name})。` }
    }

    if (isWriteOrExecTool(name)) {
      if (name === 'bash' || name === 'powershell') {
        // 命令执行不能在词法层安全限定任意 shell 语法；由内核 spawnHook 钉住 cwd=工作区并净化环境，
        // 权限门在此只强制“必须存在工作区根”。（未经沙箱的进程边界见文档说明）
        return undefined
      }
      const target = pathOf(call.input ?? {})
      if (!target) {
        return { block: true, reason: `aw-pi 拒绝 ${name}：缺少目标路径。` }
      }
      if (!isPathInsideReal(workspaceRoots, target)) {
        return { block: true, reason: `拒绝写入工作区之外的路径: ${target}` }
      }
      return undefined
    }

    const target = pathOf(call.input ?? {})
    if (target && !isPathInsideReal(workspaceRoots, target)) {
      // 原生 read 等不经过 activate_skill。只在访问已装配的技能目录时重新核对，
      // 防止同回合停用技能、替换正文或撤销权限后继续借旧根目录读取。
      const absolute = resolve(workspaceRoots[0]!, target)
      for (const skill of this.kernelSkills) {
        if (isPathInside([skill.baseDir], absolute) && await this.stillMounted(skill)
          && isPathInsideReal([skill.baseDir], absolute)) return undefined
      }
      return { block: true, reason: `拒绝访问允许范围之外的路径: ${target}` }
    }
    return undefined
  }

  /** 原生审批通道：当前版本没有需要审批的原生工具（capabilities.hitl=false） */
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
