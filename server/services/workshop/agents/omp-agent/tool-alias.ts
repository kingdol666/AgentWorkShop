/**
 * OMP 宿主工具别名（可单测）。
 *
 * 2026-11-29 实机：旧别名 `aw_<32hex nonce>_<16hex hash>_<prefix>` 共 64 字符，
 * 模型倾向用 omp 的 `write(xd://<alias>)` 动态工具协议调用，参数 JSON 稍错就报
 * `write expects a JSON args object...`。缩短到 ≤32 字符并在描述里明确“直接按工具名调用”，
 * 降低误用率。`xd://` 本身是 omp 内部协议，平台只做缓解，不改 omp。
 */
import { createHash } from 'node:crypto'

export function hostToolAlias(nonce: string, toolName: string): string {
  const digest = createHash('sha256').update(toolName).digest('hex').slice(0, 8)
  const prefix = toolName.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 11) || 'tool'
  return `aw_${String(nonce).slice(0, 8)}_${digest}_${prefix}`
}

export function hostToolDescription(toolName: string, description: string): string {
  return `Canonical tool: ${toolName}. ${description} Call this tool directly by its exact name; do not invoke it through write(xd://...).`
}
