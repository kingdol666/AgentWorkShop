/**
 * Session work projects（2026-12-11）—— 用户可选的工作目录仓库。
 *
 * 与 `projects`（项目编排）无关：这里只登记本机工作目录，供新会话选择。
 * 会话行只在 `work_project_id` 非空时绑定项目根；未绑定的会话继续走
 * managed/legacy 目录策略。路径在写入时 canonicalize（realpath），
 * 读取时再次校验，避免目录被替换后静默指向别处。
 */
import { randomUUID } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'

export interface SessionWorkProjectRow {
  id: string
  ownerId: string
  name: string
  rootPath: string
  createdAt: string
  updatedAt: string
  lastUsedAt: string | null
}

const COLS = 'id, owner_id AS ownerId, name, root_path AS rootPath, created_at AS createdAt, updated_at AS updatedAt, last_used_at AS lastUsedAt'

export function createSessionWorkProjectRepo(db: DatabaseSync) {
  const byId = db.prepare(`SELECT ${COLS} FROM session_work_projects WHERE id = ?`)
  const listOwned = db.prepare(`SELECT ${COLS} FROM session_work_projects WHERE owner_id = ? ORDER BY COALESCE(last_used_at, updated_at) DESC, name ASC`)
  const byOwnerPath = db.prepare(`SELECT ${COLS} FROM session_work_projects WHERE owner_id = ? AND root_path = ?`)
  const insert = db.prepare(`INSERT INTO session_work_projects (id, owner_id, name, root_path, created_at, updated_at, last_used_at)
    VALUES (?, ?, ?, ?, ?, ?, NULL)`)
  const rename = db.prepare(`UPDATE session_work_projects SET name = ?, updated_at = ? WHERE id = ? AND owner_id = ?`)
  const touch = db.prepare(`UPDATE session_work_projects SET last_used_at = ?, updated_at = ? WHERE id = ?`)
  const remove = db.prepare(`DELETE FROM session_work_projects WHERE id = ? AND owner_id = ?`)
  const references = db.prepare(`SELECT COUNT(*) AS n FROM channel_sessions WHERE work_project_id = ?`)

  return {
    findById(id: string): SessionWorkProjectRow | undefined {
      return byId.get(id) as unknown as SessionWorkProjectRow | undefined
    },
    listOwned(ownerId: string): SessionWorkProjectRow[] {
      return listOwned.all(ownerId) as unknown as SessionWorkProjectRow[]
    },
    findByOwnerPath(ownerId: string, rootPath: string): SessionWorkProjectRow | undefined {
      return byOwnerPath.get(ownerId, rootPath) as unknown as SessionWorkProjectRow | undefined
    },
    create(input: { ownerId: string, name: string, rootPath: string }): SessionWorkProjectRow {
      const id = `wp-${randomUUID()}`
      const now = new Date().toISOString()
      insert.run(id, input.ownerId, input.name, input.rootPath, now, now)
      return byId.get(id) as unknown as SessionWorkProjectRow
    },
    rename(ownerId: string, id: string, name: string): boolean {
      return Number(rename.run(name, new Date().toISOString(), id, ownerId).changes) > 0
    },
    touch(id: string): void {
      const now = new Date().toISOString()
      touch.run(now, now, id)
    },
    remove(ownerId: string, id: string): boolean {
      return Number(remove.run(id, ownerId).changes) > 0
    },
    references(id: string): number {
      return Number((references.get(id) as { n: number } | undefined)?.n ?? 0)
    },
  }
}

export type SessionWorkProjectRepo = ReturnType<typeof createSessionWorkProjectRepo>
