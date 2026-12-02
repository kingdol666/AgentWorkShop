/**
 * SessionMemberRepo —— 会话人工成员与邀请（session_members）。
 *
 * 与 agent clone 成员区分：clone 由 channel_sessions.member_map_json 表达，
 * 这里只存**真实用户**的会话成员关系。会话共享语义：
 *  - role=owner：会话创建者；
 *  - status=invited：已邀请、待接受（未接受不可读）；
 *  - status=active：可读可发言；
 *  - declined/left：保留历史，不再可见。
 */
import type { DatabaseSync } from 'node:sqlite'

export type SessionMemberRole = 'owner' | 'member'
export type SessionMemberStatus = 'invited' | 'active' | 'declined' | 'left'

export interface SessionMemberRow {
  sessionId: string
  userId: string
  role: SessionMemberRole
  status: SessionMemberStatus
  invitedBy: string | null
  createdAt: string
  joinedAt: string | null
}

export interface SessionInviteRow {
  sessionId: string
  channelId: string
  channelName: string
  sessionTitle: string
  visibility: 'private' | 'channel'
  invitedBy: string | null
  createdAt: string
}

const COLS = 'session_id AS sessionId, user_id AS userId, role, status, invited_by AS invitedBy, created_at AS createdAt, joined_at AS joinedAt'

export function createSessionMemberRepo(db: DatabaseSync) {
  const selectOne = db.prepare('SELECT ' + COLS + ' FROM session_members WHERE session_id = ? AND user_id = ?')
  const selectBySession = db.prepare('SELECT ' + COLS + ' FROM session_members WHERE session_id = ? ORDER BY CASE status WHEN \'active\' THEN 0 WHEN \'invited\' THEN 1 ELSE 2 END, created_at ASC')
  const selectActive = db.prepare('SELECT ' + COLS + ' FROM session_members WHERE session_id = ? AND status = \'active\' ORDER BY CASE role WHEN \'owner\' THEN 0 ELSE 1 END, joined_at ASC')
  const countActive = db.prepare('SELECT COUNT(*) AS n FROM session_members WHERE session_id = ? AND status = \'active\'')
  const setStatusStmt = db.prepare('UPDATE session_members SET status = ?, joined_at = ? WHERE session_id = ? AND user_id = ?')
  const removeStmt = db.prepare('DELETE FROM session_members WHERE session_id = ? AND user_id = ?')
  const ownerInsert = db.prepare('INSERT OR IGNORE INTO session_members (session_id, user_id, role, status, invited_by, created_at, joined_at) VALUES (?, ?, \'owner\', \'active\', NULL, ?, ?)')
  // 邀请：active/owner 不被降级；重复邀请只刷新邀请人与时间
  const inviteUpsert = db.prepare('INSERT INTO session_members (session_id, user_id, role, status, invited_by, created_at, joined_at) VALUES (?, ?, \'member\', \'invited\', ?, ?, NULL) ON CONFLICT(session_id, user_id) DO UPDATE SET invited_by = excluded.invited_by, created_at = excluded.created_at, status = CASE WHEN session_members.status = \'active\' THEN \'active\' ELSE \'invited\' END, role = CASE WHEN session_members.role = \'owner\' THEN \'owner\' ELSE \'member\' END')
  const inviteList = db.prepare('SELECT sm.session_id AS sessionId, s.channel_id AS channelId, c.name AS channelName, s.title AS sessionTitle, s.visibility AS visibility, sm.invited_by AS invitedBy, sm.created_at AS createdAt FROM session_members sm JOIN channel_sessions s ON s.id = sm.session_id JOIN channels c ON c.id = s.channel_id WHERE sm.user_id = ? AND sm.status = \'invited\' AND s.archived_at IS NULL ORDER BY sm.created_at DESC')

  return {
    find(sessionId: string, userId: string): SessionMemberRow | undefined {
      return selectOne.get(sessionId, userId) as unknown as SessionMemberRow | undefined
    },

    ensureOwner(sessionId: string, userId: string, at = new Date().toISOString()): void {
      ownerInsert.run(sessionId, userId, at, at)
    },

    upsertInvite(sessionId: string, userId: string, invitedBy: string | null, at = new Date().toISOString()): void {
      inviteUpsert.run(sessionId, userId, invitedBy, at)
    },

    setStatus(sessionId: string, userId: string, status: SessionMemberStatus, at = new Date().toISOString()): boolean {
      const joined = status === 'active' ? at : null
      return Number(setStatusStmt.run(status, joined, sessionId, userId).changes ?? 0) > 0
    },

    remove(sessionId: string, userId: string): boolean {
      return Number(removeStmt.run(sessionId, userId).changes ?? 0) > 0
    },

    listBySession(sessionId: string): SessionMemberRow[] {
      return selectBySession.all(sessionId) as unknown as SessionMemberRow[]
    },

    listActiveBySession(sessionId: string): SessionMemberRow[] {
      return selectActive.all(sessionId) as unknown as SessionMemberRow[]
    },

    countActive(sessionId: string): number {
      return Number((countActive.get(sessionId) as { n: number } | undefined)?.n ?? 0)
    },

    listInvitedForUser(userId: string): SessionInviteRow[] {
      return inviteList.all(userId) as unknown as SessionInviteRow[]
    },
  }
}

export type SessionMemberRepo = ReturnType<typeof createSessionMemberRepo>
