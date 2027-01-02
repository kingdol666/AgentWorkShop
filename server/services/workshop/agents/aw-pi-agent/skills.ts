/**
 * aw-pi 技能解析：把平台技能目录装配成 pi 原生 Skill 列表。
 *
 * 受管、内置与本机安装的 Skill 统一使用成员有效授权，适用于有/无预制体的成员。
 * 全局来源还需要本地桌面或 AW_ENABLE_GLOBAL_SKILLS=1；管理面导入目录不会下发。
 * 解析失败不阻断回合；任何来源都只提供只读文件根（由权限门另判写禁）。
 */
import { dirname } from 'node:path'
import { resolveRunMode } from '@/shared/config/home.mjs'
import { parseSkillMarkdown } from '../../skills/frontmatter'
import { listNativeSkills, readNativeSkill, runtimeSkillOptions } from '../../skills/native'
import { createSkillService } from '../../skills/service'
import { readKnownRevisionResource } from '../../skills/store'
import type { PiKernelSkill } from './types'

export interface AwPiSkillResolveOptions {
  configRoot?: string
  homeDir?: string
  packageRoot?: string
  env?: NodeJS.ProcessEnv
  managedSkillIds?: readonly string[]
  /** 生产入口传入生效的原生技能 id + 完整哈希。空集合表示全部关闭。 */
  nativeSkillVersions?: ReadonlyMap<string, string>
  preferredSkillIds?: ReadonlySet<string>
}

export interface AwPiSkillResolution {
  skills: PiKernelSkill[]
  /** 仅允许只读访问的技能根（baseDir） */
  roots: string[]
}

/** 纯组装入口（可注入路径做单测；生产由 resolveAwPiSkillsForAgent 调用） */
export async function resolveAwPiSkills(opts: AwPiSkillResolveOptions = {}): Promise<AwPiSkillResolution> {
  const env = opts.env ?? process.env
  const configRoot = opts.configRoot ?? resolveRunMode({ env }).configRoot
  const pinned: PiKernelSkill[] = []
  const inherited: PiKernelSkill[] = []
  const addSkill = (id: string, skill: PiKernelSkill): void => {
    if (opts.preferredSkillIds?.has(id)) pinned.push(skill)
    else inherited.push(skill)
  }

  // 1) 受管 revision（与 session 技能优先级一致，压过内置/全局）
  const managedIds = new Set(opts.managedSkillIds ?? [])
  if (managedIds.size > 0) {
    try {
      const service = createSkillService({ ...opts, configRoot, env })
      for (const revision of service.listManaged().filter(r => r.enabled && !r.disableModelInvocation && managedIds.has(r.id)).reverse()) {
        try {
          const file = readKnownRevisionResource(configRoot, revision, 'SKILL.md')
          const parsed = parseSkillMarkdown(file.text, revision.name)
          if (parsed.disableModelInvocation || parsed.contentHash !== revision.contentHash) continue
          addSkill(revision.id, {
            name: revision.name,
            description: parsed.description,
            filePath: file.path,
            baseDir: dirname(file.path),
            source: 'managed',
            contentHash: revision.contentHash,
          })
        }
        catch {
          // 单个 revision 损坏/被移除：跳过，不阻断其余技能
        }
      }
    }
    catch {
      // 受管目录不可读：按无受管技能继续
    }
  }

  // 2) 名称去重前先按来源 ID 和哈希过滤，避免同名副本挤掉显式选中的版本。
  for (const record of listNativeSkills(opts)) {
    if (record.disableModelInvocation) continue
    if (opts.nativeSkillVersions && opts.nativeSkillVersions.get(record.id) !== record.contentHash) continue
    addSkill(record.id, {
      name: record.name,
      description: record.description,
      filePath: record.sourcePath,
      baseDir: dirname(record.sourcePath),
      source: record.source,
      contentHash: record.contentHash,
    })
  }

  const byName = new Map<string, PiKernelSkill>()
  for (const skill of [...pinned, ...inherited]) {
    if (!byName.has(skill.name)) byName.set(skill.name, skill)
  }
  const skills = [...byName.values()]
  return { skills, roots: [...new Set(skills.map(skill => skill.baseDir))] }
}

/** 成员未解析或运行时不可用时，不能回退到不受限的本机目录。 */
export async function resolveAwPiSkillsForAgent(agentId: string): Promise<AwPiSkillResolution> {
  try {
    const { resolveRuntimeForAgentGlobal } = await import('../../agent-prefabs/runtime')
    const runtime = resolveRuntimeForAgentGlobal(agentId)
    if (runtime) return await resolveAwPiSkills(runtimeSkillOptions(runtime))
  }
  catch { /* manager has not started or could not resolve the member */ }
  return { skills: [], roots: [] }
}

/** Recheck the live grant and entry point before exposing a non-workspace read root. */
export async function revalidateAwPiSkillForAgent(agentId: string, skill: PiKernelSkill): Promise<boolean> {
  if (!skill.contentHash || skill.baseDir !== dirname(skill.filePath)) return false
  const current = await resolveAwPiSkillsForAgent(agentId)
  if (!current.skills.some(item => item.filePath === skill.filePath && item.name === skill.name
    && item.contentHash === skill.contentHash && item.source === skill.source)) return false
  // Managed entry points have already been re-read, confined and hashed by resolveAwPiSkills.
  if (skill.source === 'managed') return true
  const entry = listNativeSkills().find(item => item.sourcePath === skill.filePath)
  return !!entry && readNativeSkill(entry.id, skill.contentHash)?.path === skill.filePath
}
