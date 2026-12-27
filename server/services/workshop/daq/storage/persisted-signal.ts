/**
 * 时序库「已持久化总量」脏标记。
 *
 * SQLite 适配器把已持久化样本/帧总量缓存在进程内（写入走增量，不再每 30s 全表 COUNT）；
 * 其它连接（管理员归档 API、定时存储维护）删除行后在此置脏，适配器下一次读取重新对账一次。
 * 零依赖的小模块：避免 storage/maintenance ↔ 时序适配器之间循环引用。
 */
const g = globalThis as typeof globalThis & { __awTsdbPersistedDirty?: boolean }

export function markTsdbPersistedDirty(): void {
  g.__awTsdbPersistedDirty = true
}

export function consumeTsdbPersistedDirty(): boolean {
  const dirty = g.__awTsdbPersistedDirty === true
  g.__awTsdbPersistedDirty = false
  return dirty
}
