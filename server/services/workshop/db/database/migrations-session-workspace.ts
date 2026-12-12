/**
 * R33 工作区会话绑定(B2):channel_sessions.workspace_id。
 *
 * 可空 TEXT 列;NULL = 未绑定(legacy 口径,行为不变)。绑定由服务端校验后单向写入
 * (workspace 存在、owner 匹配、频道已挂载;tool 参数/请求头永不作为绑定来源)。
 * 加列式迁移:既有库安全,历史行 NULL;channel_sessions 无 legacy 重建,位置不受 rebuild 影响。
 */
import type { DatabaseSync } from 'node:sqlite'
import { migrateAddColumn } from './migrations'

export function migrateSessionWorkspaceColumn(db: DatabaseSync): void {
  migrateAddColumn(db, 'channel_sessions', 'workspace_id', 'TEXT')
}
