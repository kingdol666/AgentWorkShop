export const SCHEDULE_HITL_POLICY = 'schedule_owner_only'
export const SCHEDULE_HITL_TITLES = /** @type {const} */ ({
  create: '定时任务创建审批',
  update: '定时任务修改审批',
  delete: '定时任务删除审批',
})

/**
 * Older cards carry a server-assigned schedule title instead of the marker.
 * @param {string} kind
 * @param {...({ policy?: string, title?: string } | null | undefined)} entries
 * @returns {typeof SCHEDULE_HITL_POLICY | undefined}
 */
export function scheduleHitlPolicy(kind, ...entries) {
  if (kind === 'dcw-approval' && entries.some(entry => entry && (
    entry.policy === SCHEDULE_HITL_POLICY || Object.values(SCHEDULE_HITL_TITLES).some(title => title === entry.title)
  ))) return SCHEDULE_HITL_POLICY
  return undefined
}

/**
 * Channel audit/replay projection for schedule approvals.
 *
 * The channel stream is shared by all members and is durably replayed, so it
 * must never carry the executable schedule definition. The owner-targeted
 * user delivery and owner REST surfaces continue to use the original object.
 * @param {string} kind
 * @param {unknown} payload
 * @returns {unknown}
 */
export function redactScheduleHitlPayload(kind, payload) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return payload
  if (!scheduleHitlPolicy(kind, payload)) return payload
  const item = /** @type {Record<string, unknown>} */ (payload)
  const fields = ['kind', 'id', 'channelId', 'agentId', 'agentName', 'title', 'createdAt', 'expiresAt', 'lineId', 'requestType', 'platformSessionId', 'status']
  return { ...Object.fromEntries(fields.filter(key => Object.hasOwn(item, key)).map(key => [key, item[key]])), policy: SCHEDULE_HITL_POLICY }
}
