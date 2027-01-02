/**
 * Runtime catalog for packaged and user-installed SKILL.md files. Unlike import, this
 * reads only the entry point. No asset tree, scripts, body or caller-supplied path is cached.
 */
import { createHash } from 'node:crypto'
import { lstatSync, readdirSync, readFileSync, realpathSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, join, relative, sep } from 'node:path'
import { buildNativeSkillRoots, DEFAULT_SKILL_LIMITS, validatedSkillRoot } from './discovery'
import { parseSkillMarkdown } from './frontmatter'
import type { ResolvedAgentRuntime } from '../agent-prefabs/runtime'
import type { ParsedSkill, SkillRoot } from './types'

export interface NativeSkill {
  id: string
  name: string
  disableModelInvocation?: boolean
  source: 'builtin' | 'global'
  origin: string
  description: string
  contentHash: string
  /** Internal only. Web catalogs must not return this field. */
  sourcePath: string
}

interface NativeOptions {
  homeDir?: string
  env?: NodeJS.ProcessEnv
  packageRoot?: string
  refresh?: boolean
}

export function isLocalDesktop(env: NodeJS.ProcessEnv): boolean {
  const loopback = (host: string | undefined) => host === '127.0.0.1' || host === '::1'
  return env.AW_MODE === 'home' && /^[a-f0-9]{64}$/.test(env.AW_DESKTOP_INSTANCE ?? '')
    && loopback(env.NITRO_HOST || env.HOST) && (!env.HOST || loopback(env.HOST)) && !env.NITRO_UNIX_SOCKET
}

function runtimeRoots(opts: NativeOptions): SkillRoot[] {
  const env = opts.env ?? process.env
  const pkg = opts.packageRoot ?? env.AW_PACKAGE_ROOT ?? process.cwd()
  const roots: SkillRoot[] = [{ id: 'builtin', source: 'builtin', path: join(pkg, 'skills'), boundary: pkg, managed: false }]
  const enabled = env.AW_ENABLE_GLOBAL_SKILLS === undefined ? isLocalDesktop(env) : env.AW_ENABLE_GLOBAL_SKILLS === '1'
  if (enabled) roots.push(...buildNativeSkillRoots(opts.homeDir ?? homedir(), env))
  return roots
}

const MAX_TOTAL = 4096
const MAX_PER_ROOT = 1024
const TTL_MS = 5_000

// One bounded snapshot. Changing the environment or desktop gate invalidates it immediately.
interface Entry extends NativeSkill { stamp: string }
let snapshot: { key: string, expires: number, entries: Map<string, Entry> } | undefined

function inspectEntry(path: string) {
  const stat = lstatSync(path)
  if (!stat.isFile() || stat.isSymbolicLink() || stat.size > DEFAULT_SKILL_LIMITS.maxFileBytes) return
  // Includes every parent, e.g. .codex/skills/.system and package/skills below a root.
  if (relative(path, realpathSync.native(path)) !== '') return
  return `${stat.dev}:${stat.ino}:${stat.size}:${stat.mtimeMs}:${stat.ctimeMs}`
}

function parseEntry(path: string): ParsedSkill {
  return parseSkillMarkdown(readFileSync(path, 'utf8'), basename(dirname(path)), { strictDirectory: false, truncateDescription: true })
}

function catalog(roots: SkillRoot[], refresh = false): Map<string, Entry> {
  const key = JSON.stringify(roots)
  const previous = snapshot?.key === key ? snapshot : undefined
  if (!refresh && previous && previous.expires > Date.now()) return previous.entries
  const entries = new Map<string, Entry>()
  const seenPaths = new Set<string>()
  for (const root of roots) {
    const base = validatedSkillRoot(root)
    if (!base) continue
    let budget = MAX_PER_ROOT
    const scan = (directory: string) => {
      let children
      try {
        if (relative(directory, realpathSync.native(directory)) !== '') return
        children = readdirSync(directory, { withFileTypes: true })
      }
      catch { return }
      for (const child of children) {
        if (!child.isDirectory() || child.isSymbolicLink()) continue
        if (--budget < 0 || entries.size >= MAX_TOTAL) break
        const folder = join(directory, child.name)
        const sourcePath = join(folder, 'SKILL.md')
        if (seenPaths.has(sourcePath)) continue
        try {
          const stamp = inspectEntry(sourcePath)
          if (!stamp) continue
          seenPaths.add(sourcePath)
          // Bind the source and relative installation, not an absolute home path or a mutable name.
          const location = relative(base, folder).split(sep).join('/')
          // An underscore is not legal in a managed skill's name alias.
          const id = 'native_' + createHash('sha256').update(`${root.id}:${location}`).digest('hex').slice(0, 24)
          const old = previous?.entries.get(id)
          if (old?.stamp === stamp && old.sourcePath === sourcePath) {
            entries.set(id, old)
            continue
          }
          const { name, description, contentHash, disableModelInvocation } = parseEntry(sourcePath)
          entries.set(id, {
            id, name, source: root.source === 'builtin' ? 'builtin' : 'global', origin: root.id,
            description, contentHash, disableModelInvocation, sourcePath, stamp,
          })
        }
        catch (err) {
          // Support native collections without traversing arbitrary assets under a Skill.
          if (directory !== base || root.source !== 'global' || (err as NodeJS.ErrnoException).code !== 'ENOENT') continue
          if (root.id === 'native-codex' && child.name === '.system') scan(folder)
          else scan(join(folder, 'skills'))
        }
      }
    }
    scan(base)
  }
  snapshot = { key, entries, expires: Date.now() + TTL_MS }
  return entries
}

export function listNativeSkills(opts: NativeOptions = {}): NativeSkill[] {
  return Array.from(catalog(runtimeRoots(opts), opts.refresh).values(), ({ stamp: _stamp, ...skill }) => skill)
}

/** Shared by slash commands and aw-pi. Never promote a newly discovered revision over a policy pin. */
export function runtimeSkillOptions(runtime: ResolvedAgentRuntime | null) {
  const resolution = runtime?.member.enabled && runtime.resolution.toolIds.includes('activate_skill') ? runtime.resolution : undefined
  const explicit = new Set(runtime?.draft?.capabilities.filter(ref => ref.kind === 'skill').map(ref => ref.id))
  const allowed = new Set(resolution?.skillIds)
  const nativeSkillVersions = new Map<string, string>()
  const preferredSkillIds = new Set<string>()
  const managedSkillIds: string[] = []
  for (const item of resolution?.active ?? []) {
    if (item.kind !== 'skill' || !item.version || !allowed.has(item.id)) continue
    if (item.origin === 'managed') managedSkillIds.push(item.id)
    else nativeSkillVersions.set(item.id, item.version)
    if (explicit.has(item.id) || (item.origin === 'managed' && item.label && explicit.has(item.label))) preferredSkillIds.add(item.id)
  }
  return { managedSkillIds, nativeSkillVersions, preferredSkillIds }
}

/** Reload by catalog id and expected hash. Never treat caller input as a path. */
export function readNativeSkill(id: string, contentHash: string, opts: NativeOptions = {}): { skill: ParsedSkill, path: string } | undefined {
  const roots = runtimeRoots(opts)
  const entry = catalog(roots, opts.refresh).get(id)
  if (!entry || entry.contentHash !== contentHash) return
  const root = roots.find(r => r.id === entry.origin)
  const base = root && validatedSkillRoot(root)
  if (!base || !entry.sourcePath.startsWith(base + sep)) return
  try {
    if (!inspectEntry(entry.sourcePath)) return
    const skill = parseEntry(entry.sourcePath)
    if (skill.contentHash === contentHash && skill.name === entry.name) return { skill, path: entry.sourcePath }
  }
  catch { /* deletion, parse failure, relocation or a broken link revokes the read */ }
}
