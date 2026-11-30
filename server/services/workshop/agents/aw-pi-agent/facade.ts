/** aw-pi 适配器门面：继承链终点（后续任务在中间插层，这里始终只做 re-export 语义） */
import { AwPiAgentImplSupervise } from './supervise'
import { liveAwPiAgents } from './tools'
import type { AgentInterface } from '../agent-interface'
import type { AwPiAgentDeps } from './types'

export class AwPiAgentImpl extends AwPiAgentImplSupervise implements AgentInterface {
  constructor(config: Record<string, unknown> = {}, deps: AwPiAgentDeps = {}) {
    super(config, deps)
    this.refreshIdentity()
    liveAwPiAgents().add(this)
  }

  override async dispose(): Promise<void> {
    liveAwPiAgents().delete(this)
    await super.dispose()
  }
}
