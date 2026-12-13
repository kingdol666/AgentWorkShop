/**
 * 外部知识库适配接口（R34 预留，V1 不直连）。
 *
 * ima（ima.copilot）可行性结论（2026-12-13 核实）：
 *  - 腾讯官方发布 ima-skills 1.1.10（2026-09），含 /openapi/wiki/v1 文档：
 *    create_media → COS 上传 → add_knowledge；search_knowledge（snippet）；
 *    get_media_info / get_knowledge_list / import_urls。凭据由用户在
 *    https://ima.qq.com/agent-interface 申请（ima-openapi-clientid/apikey）。
 *  - 限制：用户自备 key；无删除/移动；检索只回高亮片段；部分媒体不给原文 URL。
 * 因此 V1 以本地资料空间（SQLite+FTS/向量）为主存储；本接口只定义"外部源"边界，
 * V1.1 再接 ima：检索结果统一映射成 SpaceSearchHit 的 ref 前缀（external:<id>）。
 */

export interface ExternalSpaceSource {
  /** 源标识（当前仅 'ima'） */
  readonly id: 'ima'
  /** 是否已配置（凭据由用户提供；缺省 false → UI 显示"未连接"） */
  configured(): boolean
  /** 只读检索（无删除/移动；返回值由调用方标注 external ref） */
  search(input: { externalRef: string, query: string, topK: number }): Promise<Array<{
    title: string
    snippet: string
    externalRef: string
  }>>
}

/** V1 占位：未实现时不注册源，资料空间完全本地化（诚实降级）。 */
export function listExternalSpaceSources(): ExternalSpaceSource[] {
  return []
}
