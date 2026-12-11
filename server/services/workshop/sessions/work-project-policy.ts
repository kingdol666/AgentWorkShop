import { lstatSync, realpathSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, isAbsolute, join, parse, relative, resolve, sep } from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import { resolveRunMode } from '@/shared/config/home.mjs'
import { AppError } from '../../../utils/errors'
import type { ChannelSessionRow } from '../db/channel-session.repo'
import { createSessionWorkProjectRepo } from '../db/session-work-project.repo'
import { canonicalWorkProjectRoot, requireSessionWorkProjectRoot } from './work-directory'

const denyRoot = () => new AppError(403, 'WORK_PROJECT_PATH_FORBIDDEN', 'The server does not allow this work directory')
const unavailable = () => new AppError(503, 'SESSION_WORKSPACE_UNAVAILABLE', 'The registered work directory is unavailable')

function isLocalDesktop(env: NodeJS.ProcessEnv): boolean {
  const loopback = (host: string | undefined) => host === '127.0.0.1' || host === '::1'
  return env.AW_MODE === 'home' && /^[a-f0-9]{64}$/.test(env.AW_DESKTOP_INSTANCE ?? '')
    && loopback(env.NITRO_HOST || env.HOST) && (!env.HOST || loopback(env.HOST))
    && !env.NITRO_UNIX_SOCKET
}

function contains(parent: string, child: string): boolean {
  const rel = relative(parent, child)
  return rel === '' || (!isAbsolute(rel) && rel !== '..' && !rel.startsWith(`..${sep}`))
}

// Resolve existing ancestors too, so protected directories that have not been created yet
// cannot be exposed by registering a canonical ancestor of a configured path.
function protectedCanonicalPath(path: string): string {
  const absolute = resolve(path)
  try {
    return realpathSync.native(absolute)
  }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT' || lstatSync(absolute, { throwIfNoEntry: false })) throw denyRoot()
    const parent = dirname(absolute)
    if (parent === absolute) throw denyRoot()
    return join(protectedCanonicalPath(parent), relative(parent, absolute))
  }
}

function allowedParents(env: NodeJS.ProcessEnv): string[] {
  try {
    const value: unknown = JSON.parse(env.AW_WORK_PROJECT_ALLOWED_ROOTS ?? '[]')
    if (!Array.isArray(value)) throw denyRoot()
    return value.map((entry: unknown) => {
      if (typeof entry !== 'string' || !isAbsolute(entry)) throw denyRoot()
      return canonicalWorkProjectRoot(entry)
    })
  }
  catch {
    throw denyRoot()
  }
}

function assertAllowedRoot(root: string, parents: string[] | null, dataDir: string | undefined, env: NodeJS.ProcessEnv): void {
  if (root === parse(root).root || (parents && !parents.some(parent => contains(parent, root) && !contains(root, parent)))) {
    throw denyRoot()
  }
  const mode = resolveRunMode({ cwd: process.cwd(), packageRoot: env.AW_PACKAGE_ROOT, env })
  const protectedPaths = [dataDir, env.AW_DATA_DIR, mode.dataDir, mode.configRoot, mode.home, env.AW_DESKTOP_HOME,
    env.AW_PACKAGE_ROOT, join(homedir(), '.AgentWorkShop'), join(process.cwd(), '.AgentWorkShop'),
    ...['.ssh', '.aws', '.kube', '.docker', '.gnupg'].map(name => join(homedir(), name))]
  for (const path of protectedPaths) {
    if (!path) continue
    let canonical: string
    try {
      canonical = protectedCanonicalPath(path)
    }
    catch {
      throw denyRoot()
    }
    if (contains(canonical, root) || contains(root, canonical)) throw denyRoot()
  }
}

export function requireRegistrableWorkProjectRoot(path: string, dataDir?: string, env = process.env): string {
  const parents = isLocalDesktop(env) ? null : allowedParents(env)
  // Default deny before looking up any user-supplied host path.
  if (parents?.length === 0) throw denyRoot()
  // On Web, reject obvious out-of-policy paths before touching the filesystem;
  // authorization below also checks the resolved path against the canonical parents.
  if (parents && (!isAbsolute(path) || !parents.some(parent => contains(parent, resolve(path)) && !contains(resolve(path), parent)))) {
    throw denyRoot()
  }
  const root = canonicalWorkProjectRoot(path)
  assertAllowedRoot(root, parents, dataDir, env)
  return root
}

export function requireAllowedStoredWorkProjectRoot(storedRoot: string | undefined, dataDir?: string, env = process.env): string {
  try {
    const parents = isLocalDesktop(env) ? null : allowedParents(env)
    if (parents?.length === 0) throw denyRoot()
    const root = requireSessionWorkProjectRoot(storedRoot)
    assertAllowedRoot(root, parents, dataDir, env)
    return root
  }
  catch {
    throw unavailable()
  }
}

/** A historical creator/project-owner mismatch gives neither account access. */
export function workProjectSessionOwner(db: DatabaseSync, session: ChannelSessionRow): string | null {
  if (typeof session.workProjectId !== 'string' || !session.workProjectId || !session.createdBy) return null
  const project = createSessionWorkProjectRepo(db).findById(session.workProjectId)
  return project?.ownerId === session.createdBy ? project.ownerId : null
}

export function isWorkProjectSession(session: ChannelSessionRow): boolean {
  return session.workProjectId != null
}

export function requireBoundWorkProjectRoot(db: DatabaseSync, session: ChannelSessionRow, dataDir?: string): string {
  if (!workProjectSessionOwner(db, session)) throw unavailable()
  const project = createSessionWorkProjectRepo(db).findById(session.workProjectId!)
  return requireAllowedStoredWorkProjectRoot(project?.rootPath, dataDir)
}
