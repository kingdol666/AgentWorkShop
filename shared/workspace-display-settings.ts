/** Owner-only display preferences. These do not participate in agent or session runtime. */
export const WORKSPACE_OVERVIEW_CHANNEL_ORDERS = ['mount', 'name'] as const
export type WorkspaceOverviewChannelOrder = typeof WORKSPACE_OVERVIEW_CHANNEL_ORDERS[number]
export const DEFAULT_WORKSPACE_OVERVIEW_CHANNEL_ORDER: WorkspaceOverviewChannelOrder = 'mount'

export interface WorkspaceDisplaySettings {
  overviewChannelOrder: WorkspaceOverviewChannelOrder
}
