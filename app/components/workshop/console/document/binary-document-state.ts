/**
 * 二进制文档标签的拉取决策(纯函数,便于行为单测)。
 * 关键约束:有未保存草稿时重新拉取只标记冲突,绝不替换编辑器字节/重挂载。
 */
export interface BinaryDocumentState {
  dirty: boolean
  conflict: boolean
  error: string
}

export interface BinaryFetchPlan {
  replaceBytes: boolean
  resetState: boolean
  markConflict: boolean
}

export function planBinaryFetch(
  state: Pick<BinaryDocumentState, 'dirty'> | undefined,
  hasBytes: boolean,
  resetBinary: boolean,
): BinaryFetchPlan {
  if (resetBinary) {
    return { replaceBytes: true, resetState: true, markConflict: false }
  }
  if (!state) {
    return { replaceBytes: true, resetState: true, markConflict: false }
  }
  if (state.dirty && hasBytes) {
    return { replaceBytes: false, resetState: false, markConflict: true }
  }
  if (state.dirty) {
    return { replaceBytes: true, resetState: false, markConflict: true }
  }
  return { replaceBytes: true, resetState: false, markConflict: false }
}
