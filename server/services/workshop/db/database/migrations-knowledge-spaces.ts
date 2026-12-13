/**
 * 资料空间（Knowledge Spaces）加法迁移（2026-12-13）。
 *
 * 纪律与 migrations-memory-policy / migrations-ontology-product 相同：
 * **只建新表/索引/触发器，不改 SCHEMA_SQL 与契约版本**；open.ts 每次启动幂等调用。
 * 既有库启动后这些表为空，旧行为逐字节不变（资料空间默认关闭、无绑定）。
 *
 * 隔离口径（三重键）：所有空间/文档/块行都冗余 owner_user_id + workspace_id，
 * 仓储层每条 SQL 强制携带 owner_user_id = ? AND workspace_id = ? AND deleted_at IS NULL。
 * 会话绑定只存"覆盖"（include/exclude），不存快照 —— 之后新建的空间自动进入默认集。
 *
 * 说明：本文件只有静态 DDL 常量（无外部输入、无 shell），逐条经 node:sqlite prepare 执行。
 */
import type { DatabaseSync } from 'node:sqlite'

const STATEMENTS: string[] = [
  `CREATE TABLE IF NOT EXISTS spaces (
  id             TEXT PRIMARY KEY,
  owner_user_id  TEXT NOT NULL,
  workspace_id   TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  name           TEXT NOT NULL,
  description    TEXT NOT NULL DEFAULT '',
  visibility     TEXT NOT NULL DEFAULT 'private' CHECK (visibility IN ('private','workspace')),
  is_default     INTEGER NOT NULL DEFAULT 0,
  created_at     TEXT NOT NULL,
  updated_at     TEXT NOT NULL,
  deleted_at     TEXT
)`,
  `CREATE UNIQUE INDEX IF NOT EXISTS uq_spaces_owner_ws_name
  ON spaces(owner_user_id, workspace_id, name) WHERE deleted_at IS NULL`,
  `CREATE INDEX IF NOT EXISTS idx_spaces_owner_ws
  ON spaces(owner_user_id, workspace_id, deleted_at)`,
  `CREATE UNIQUE INDEX IF NOT EXISTS uq_spaces_owner_default
  ON spaces(owner_user_id) WHERE is_default = 1 AND deleted_at IS NULL`,
  `CREATE TABLE IF NOT EXISTS space_documents (
  id             TEXT PRIMARY KEY,
  space_id       TEXT NOT NULL REFERENCES spaces(id) ON DELETE CASCADE,
  owner_user_id  TEXT NOT NULL,
  workspace_id   TEXT NOT NULL,
  name           TEXT NOT NULL,
  mime           TEXT NOT NULL DEFAULT '',
  ext            TEXT NOT NULL DEFAULT '',
  size_bytes     INTEGER NOT NULL DEFAULT 0,
  content_sha256 TEXT NOT NULL,
  version        INTEGER NOT NULL DEFAULT 1,
  status         TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','parsing','ready','failed')),
  source         TEXT NOT NULL DEFAULT 'upload' CHECK (source IN ('upload','ima','agent')),
  external_ref   TEXT,
  blob_path      TEXT NOT NULL DEFAULT '',
  error_code     TEXT,
  error_detail   TEXT,
  chunk_count    INTEGER NOT NULL DEFAULT 0,
  char_count     INTEGER NOT NULL DEFAULT 0,
  page_count     INTEGER NOT NULL DEFAULT 0,
  purge_after    TEXT,
  created_at     TEXT NOT NULL,
  updated_at     TEXT NOT NULL,
  deleted_at     TEXT
)`,
  `CREATE UNIQUE INDEX IF NOT EXISTS uq_space_documents_hash
  ON space_documents(space_id, content_sha256) WHERE deleted_at IS NULL`,
  `CREATE INDEX IF NOT EXISTS idx_space_documents_space
  ON space_documents(space_id, deleted_at, created_at DESC)`,
  `CREATE INDEX IF NOT EXISTS idx_space_documents_status
  ON space_documents(status)`,
  `CREATE TABLE IF NOT EXISTS space_document_versions (
  id             TEXT PRIMARY KEY,
  document_id    TEXT NOT NULL REFERENCES space_documents(id) ON DELETE CASCADE,
  version        INTEGER NOT NULL,
  content_sha256 TEXT NOT NULL,
  parser         TEXT NOT NULL DEFAULT '',
  parser_version TEXT NOT NULL DEFAULT '',
  char_count     INTEGER NOT NULL DEFAULT 0,
  page_count     INTEGER NOT NULL DEFAULT 0,
  status         TEXT NOT NULL DEFAULT 'ready',
  error_code     TEXT,
  created_at     TEXT NOT NULL
)`,
  `CREATE UNIQUE INDEX IF NOT EXISTS uq_space_doc_version
  ON space_document_versions(document_id, version)`,
  `CREATE TABLE IF NOT EXISTS space_chunks (
  id             TEXT PRIMARY KEY,
  version_id     TEXT NOT NULL REFERENCES space_document_versions(id) ON DELETE CASCADE,
  document_id    TEXT NOT NULL,
  space_id       TEXT NOT NULL,
  owner_user_id  TEXT NOT NULL,
  workspace_id   TEXT NOT NULL,
  chunk_index    INTEGER NOT NULL,
  heading_path   TEXT NOT NULL DEFAULT '',
  page_from      INTEGER,
  page_to        INTEGER,
  char_start     INTEGER NOT NULL DEFAULT 0,
  char_end       INTEGER NOT NULL DEFAULT 0,
  token_count    INTEGER NOT NULL DEFAULT 0,
  title          TEXT NOT NULL DEFAULT '',
  title_fts      TEXT NOT NULL DEFAULT '',
  content        TEXT NOT NULL,
  content_fts    TEXT NOT NULL DEFAULT '',
  content_sha256 TEXT NOT NULL
)`,
  `CREATE INDEX IF NOT EXISTS idx_space_chunks_doc
  ON space_chunks(space_id, document_id, chunk_index)`,
  `CREATE INDEX IF NOT EXISTS idx_space_chunks_owner
  ON space_chunks(owner_user_id, workspace_id)`,
  `CREATE VIRTUAL TABLE IF NOT EXISTS space_chunks_fts USING fts5(
  title,
  content,
  space_id UNINDEXED,
  chunk_rowid UNINDEXED
)`,
  `CREATE TRIGGER IF NOT EXISTS space_chunks_fts_ai AFTER INSERT ON space_chunks BEGIN
  INSERT INTO space_chunks_fts(title, content, space_id, chunk_rowid)
  VALUES (new.title_fts, new.content_fts, new.space_id, new.rowid);
END`,
  `CREATE TRIGGER IF NOT EXISTS space_chunks_fts_ad AFTER DELETE ON space_chunks BEGIN
  DELETE FROM space_chunks_fts WHERE chunk_rowid = old.rowid;
END`,
  `CREATE TRIGGER IF NOT EXISTS space_chunks_fts_au AFTER UPDATE OF title_fts, content_fts, space_id ON space_chunks BEGIN
  DELETE FROM space_chunks_fts WHERE chunk_rowid = old.rowid;
  INSERT INTO space_chunks_fts(title, content, space_id, chunk_rowid)
  VALUES (new.title_fts, new.content_fts, new.space_id, new.rowid);
END`,
  `CREATE TABLE IF NOT EXISTS parse_jobs (
  id            TEXT PRIMARY KEY,
  document_id   TEXT NOT NULL REFERENCES space_documents(id) ON DELETE CASCADE,
  space_id      TEXT NOT NULL,
  owner_user_id TEXT NOT NULL,
  workspace_id  TEXT NOT NULL,
  status        TEXT NOT NULL DEFAULT 'queued' CHECK (status IN ('queued','running','done','failed')),
  attempts      INTEGER NOT NULL DEFAULT 0,
  error_code    TEXT,
  error_detail  TEXT,
  claimed_at    TEXT,
  finished_at   TEXT,
  created_at    TEXT NOT NULL
)`,
  `CREATE INDEX IF NOT EXISTS idx_parse_jobs_status
  ON parse_jobs(status, created_at)`,
  `CREATE INDEX IF NOT EXISTS idx_parse_jobs_document
  ON parse_jobs(document_id)`,
  `CREATE TABLE IF NOT EXISTS session_space_overrides (
  session_id TEXT NOT NULL REFERENCES channel_sessions(id) ON DELETE CASCADE,
  space_id   TEXT NOT NULL,
  state      TEXT NOT NULL CHECK (state IN ('include','exclude')),
  created_by TEXT,
  created_at TEXT NOT NULL,
  PRIMARY KEY (session_id, space_id)
)`,
]

export function migrateKnowledgeSpaces(db: DatabaseSync): void {
  for (const statement of STATEMENTS) db.prepare(statement).run()
}
