/**
 * save_memory 参数契约(纯函数,不依赖数据库/运行时)。
 * HTTP 桥与 host-tool 实现共用,避免“参数错误被 200 + isError 吞掉”。
 */
export function validateSaveMemoryArgs(args: Record<string, unknown>): string | null {
  const title = typeof args.title === 'string' ? args.title.trim() : ''
  if (!title) return 'save_memory 参数校验失败:title 必填,且必须是非空字符串。'
  const content = typeof args.content === 'string' ? args.content.trim() : ''
  if (!content) return 'save_memory 参数校验失败:content 必填,且必须是非空字符串。'
  return null
}
