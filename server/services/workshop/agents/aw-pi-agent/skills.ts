/**
 * aw-pi 技能解析：把平台技能目录装配成 pi 原生 Skill 列表。
 *
 * 来源与门控与平台会话技能（skills/invocation.ts）保持一致：
 *  - 受管 revision：仅当 AgentPrefab 绑定且 enabled（按 id 命中）；
 *  - 内置技能：随包 skills/ 目录，恒可用；
 *  - 全局技能：沿用 isLocalDesktop / AW_ENABLE_GLOBAL_SKILLS=1 门控（buildNativeSkillRoots）；
 *  - 配置导入根（AW_SKILL_ROOTS）保持仅管理面，不下发给模型。
 * 解析失败不阻断回合；任何来源都只提供只读文件根（由权限门另判写禁）。
 */
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { resolveRunMode } from '@/shared/config/home.mjs'
import { buildNativeSkillRoots, DEFAULT_SKILL_LIMITS, discoverSkills } from '../../skills/discovery'
import { parseSkillMarkdown } from '../../skills/frontmatter'
import { isLocalDesktop } from '../../skills/invocation'
import { createSkillService } from '../../skills/service'
import { readManagedRevisionResource } from '../../skills/store'
import type { SkillRecord, SkillRoot } from '../../skills/types'
import type { PiKernelSkill } from './types'

const AWPI_SKILL_SCAN_LIMITS = { ...DEFAULT_SKILL_LIMITS, maxSkills: 600, maxSkillsPerRoot: 300 }
const MAX_SKILLS = 200

export interface AwPiSkillResolveOptions {
  configRoot?: string
  homeDir?: string
  packageRoot?: string
  env?: NodeJS.ProcessEnv
  /** AgentPrefab 生效的受管技能 revision id（与 sessionSkillResolver 同源） */
  managedSkillIds?: readonly string[]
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
  const home = opts.homeDir ?? homedir()
  const packageRoot = opts.packageRoot ?? env.AW_PACKAGE_ROOT ?? process.cwd()
  const skills: PiKernelSkill[] = []
  const roots: string[] = []
  const seenNames = new Set<string>()
  const seenRoots = new Set<string>()

  const addSkill = (skill: PiKernelSkill): void => {
    if (!skill.name || seenNames.has(skill.name) || skills.length >= MAX_SKILLS) return
    seenNames.add(skill.name)
    skills.push(skill)
    if (!seenRoots.has(skill.baseDir)) {
      seenRoots.add(skill.baseDir)
      roots.push(skill.baseDir)
    }
  }

  // 1) 受管 revision（仅 AgentPrefab 绑定且 enabled；与 session 技能优先级一致，压过内置/全局）
  const managedIds = new Set(opts.managedSkillIds ?? [])
  if (managedIds.size > 0) {
    try {
      const service = createSkillService({ configRoot, homeDir: home, packageRoot, env })
      for (const revision of service.listManaged().filter(r => r.enabled && managedIds.has(r.id)).reverse()) {
        try {
          const file = readManagedRevisionResource(configRoot, revision.id, 'SKILL.md')
          const parsed = parseSkillMarkdown(file.text, revision.name)
          if (parsed.contentHash !== revision.contentHash) continue
          addSkill({
            name: revision.name,
            description: parsed.description,
            filePath: file.path,
            baseDir: dirname(file.path),
            source: 'managed',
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

  // 2) 内置 + 受控全局目录（门控与会话技能一致）
  const scanRoots: SkillRoot[] = [
    { id: 'builtin', path: join(packageRoot, 'skills'), source: 'builtin', managed: false },
  ]
  const globalEnabled = env.AW_ENABLE_GLOBAL_SKILLS === undefined
    ? isLocalDesktop(env)
    : env.AW_ENABLE_GLOBAL_SKILLS === '1'
  if (globalEnabled) {
    scanRoots.push(...buildNativeSkillRoots(home, env))
  }
  try {
    const records: SkillRecord[] = await discoverSkills(scanRoots, AWPI_SKILL_SCAN_LIMITS)
    for (const record of records) {
      if (record.diagnostics.some(d => d.level === 'error')) continue
      const baseDir = dirname(record.sourcePath)
      addSkill({
        name: record.name,
        description: record.description,
        filePath: record.sourcePath,
        baseDir,
        source: record.source,
      })
    }
  }
  catch {
    // 发现失败：保留受管技能结果
  }

  return { skills, roots }
}

/** 生产入口：解析 AgentPrefab 绑定技能（DB 未就绪时安全降级为无受管技能） */
export async function resolveAwPiSkillsForAgent(agentId: string): Promise<AwPiSkillResolution> {
  let managedSkillIds: string[] = []
  try {
    const { resolveRuntimeForAgentGlobal } = await import('../../agent-prefabs/runtime')
    const runtime = resolveRuntimeForAgentGlobal(agentId)
    if (runtime?.resolution.mode === 'prefab') {
      managedSkillIds = runtime.resolution.skillIds ?? []
    }
  }
  catch {
    // 单测/启动早期：AgentPrefab 运行时未装配
  }
  return resolveAwPiSkills({ managedSkillIds })
}
