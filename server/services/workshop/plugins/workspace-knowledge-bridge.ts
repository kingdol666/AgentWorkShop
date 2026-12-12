/**
 * 工作区知识库桥(R33 B5)—— 平台路由 ↔ rag-bridge 插件 的最小函数注册表。
 *
 * 形态选择(契约允许插件在 setup 时把函数登记到平台注册表):插件**不能 import 平台模块**
 * (插件经动态 import 装载,Nitro 别名不生效),因此插件直接写 `globalThis.__workspaceKnowledgeBridge`,
 * 平台侧只经本模块读取;授权(ownership 校验)留在平台路由,HTTP 调用(库状态/建库)留在插件。
 * 插件停用/卸载时经 ctx.onDispose 摘除自己的登记,避免悬挂引用。
 *
 * 状态必须诚实:插件不可用 / 上游不可达 / 库不存在 一律 ready=false + error,绝不伪造 ready。
 */

/** 工作区知识库状态(B1 路由 knowledgeLibrary 的 ready/documentCount/error 部分)。 */
export interface WorkspaceKnowledgeLibraryStatus {
  ready: boolean
  documentCount: number | null
  error: string | null
}

interface WorkspaceKnowledgeBridgeEntry {
  owner: string
  status(input: { workspaceId: string, name: string }): Promise<WorkspaceKnowledgeLibraryStatus>
  ensure(input: { workspaceId: string, name: string }): Promise<WorkspaceKnowledgeLibraryStatus>
}

const g = globalThis as typeof globalThis & { __workspaceKnowledgeBridge?: WorkspaceKnowledgeBridgeEntry }

function bridge(): WorkspaceKnowledgeBridgeEntry | null {
  const entry = g.__workspaceKnowledgeBridge
  return entry && typeof entry.status === 'function' && typeof entry.ensure === 'function' ? entry : null
}

/** 插件不可用(未启用/未登记)时的诚实降级。 */
const unavailable = (error: string): WorkspaceKnowledgeLibraryStatus => ({ ready: false, documentCount: null, error })

/** 查询工作区知识库状态(目录探测;不建库)。 */
export async function workspaceKnowledgeLibraryStatus(input: { workspaceId: string, name: string }): Promise<WorkspaceKnowledgeLibraryStatus> {
  const entry = bridge()
  if (!entry) return unavailable('知识库插件(rag-bridge)未启用或尚未登记工作区知识桥')
  try {
    return await entry.status(input)
  }
  catch (err) {
    return unavailable(`工作区知识库状态查询失败: ${err instanceof Error ? err.message : String(err)}`)
  }
}

/** 立即创建/收编工作区知识库(幂等;返回真实结果或真实错误)。 */
export async function ensureWorkspaceKnowledgeLibrary(input: { workspaceId: string, name: string }): Promise<WorkspaceKnowledgeLibraryStatus> {
  const entry = bridge()
  if (!entry) return unavailable('知识库插件(rag-bridge)未启用或尚未登记工作区知识桥')
  try {
    return await entry.ensure(input)
  }
  catch (err) {
    return unavailable(`工作区知识库创建失败: ${err instanceof Error ? err.message : String(err)}`)
  }
}
