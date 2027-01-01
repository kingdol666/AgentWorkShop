/**
 * 通信面(send_message_to_agent / send_cross_channel_message / list_other_teams /
 * search_other_teams_memory / poll_messages / read_channel_mail / broadcast_message)
 * ——原 dispatchHostTool 对应 case 的函数体按行搬运,闭包捕获的变量改为显式参数。
 */
import type { AgentWorkspace } from '../../agent-interface'
import type { HostToolBridgeContext, HostToolResult, HostToolSessionState } from '../types'
import { partsToText } from '../session'
import { isHumanReplyRequest } from '../../../types/a2a'

export async function handleSendMessageToAgent(
  args: Record<string, unknown>,
  state: HostToolSessionState,
  ws: AgentWorkspace,
): Promise<HostToolResult> {
  const toAgentId = typeof args.to_agent_id === 'string' ? args.to_agent_id.trim() : ''
  const message = args.message as string
  // 2026-10-30 修复:参数完全来自 LLM,缺省/空 message 会把 parts 序列化成 [{}] 静默
  // 送达空消息(白烧对端一个回合,发送方还收到「已发送」)。fail-closed 校验。
  if (!toAgentId || typeof message !== 'string' || !message.trim()) {
    return { text: '缺少 to_agent_id,或 message 为空 —— 空消息不会投递,请给出实际内容', isError: true }
  }
  // 回执自动实时:回复(in_reply_to)默认提升为 immediate——
  // 接收方正等待该结果,realtime 路由会把回复直接注入其运行中的会话
  let priority = args.priority === 'immediate' ? 'immediate' : 'task'
  const metadata: Record<string, unknown> = {}
  if (args.require_reply === true) metadata['x-aw-require-reply'] = 'true'
  let inReplyTo = typeof args.in_reply_to === 'string' ? args.in_reply_to.trim() : ''
  // 自动关联兜底:LLM 省略 in_reply_to 时,按待回执上下文盖章。
  // 2026-10-30 修复:replyContext 是「发送成功」才消费的票据 —— 原实现先清后发,
  // 发送失败即永久丢失线程关联与 immediate 提升;现在成功才清,失败保留供重试盖章。
  const replyCtx = state.replyContext
  if (!inReplyTo && replyCtx && replyCtx.fromId === toAgentId) {
    inReplyTo = replyCtx.messageId
  }
  if (inReplyTo) {
    metadata['x-aw-in-reply-to'] = inReplyTo
    if (priority === 'task') priority = 'immediate'
  }
  // 线程根(2026-10-05 最小版,近似):x-aw-thread-root = 被回复消息 id(直接父)。
  // 不做跨消息闭包查询(工具层无消息寻址 API);poll 侧对批次内链做闭包折叠,
  // 链式深层回复在折叠视图中仍归入其首层线程。存储走 metadata_json(零迁移)。
  if (inReplyTo) {
    metadata['x-aw-thread-root'] = inReplyTo
  }
  metadata['x-aw-msg-priority'] = priority
  // 会话戳:接收端 message.ts 用 metadata 的 x-aw-session-id 解析会话上下文
  // (会话 brief / 记忆召回作用域 / 落库 messages.session_id)。manager 侧投递路径
  // 本来就盖章,唯独 LLM 工具桥的点对点消息漏了 —— peer 协作第二跳会丢会话。
  if (state.sessionId) metadata['x-aw-session-id'] = state.sessionId
  try {
    const sent = await ws.sendMessage({ toAgentId, parts: [{ text: message }], metadata })
    if (inReplyTo === replyCtx?.messageId) state.replyContext = null
    if (sent.metadata?.['x-aw-team-archived'] === 'true') {
      return { text: `消息 ${sent.messageId} 已归档。未触发对方执行或确认已读。若需返工，请由负责人重新派发正式任务。` }
    }
    const triggerNote = inReplyTo
      ? `(回复 ${inReplyTo.slice(0, 8)}…,已投递至对方信箱)`
      : metadata['x-aw-require-reply'] === 'true' ? '(已要求对方回复)' : ''
    return { text: `消息 ${sent.messageId} 已发送给 ${toAgentId}(priority=${priority})${triggerNote}` }
  }
  catch (err) {
    // 发送失败:保留待回执票据,重试仍可自动盖 in_reply_to
    state.replyContext = replyCtx
    throw err
  }
}

export async function handleSendCrossChannelMessage(args: Record<string, unknown>, ws: AgentWorkspace): Promise<HostToolResult> {
  const toChannelId = typeof args.to_channel_id === 'string' ? args.to_channel_id.trim() : ''
  const message = args.message as string
  if (!toChannelId || typeof message !== 'string' || !message.trim()) return { text: '缺少 to_channel_id 或 message', isError: true }
  try {
    const r = await ws.sendCrossChannelMessage({
      toChannelId,
      parts: [{ text: message }],
      requireReply: args.require_reply === true,
      inReplyTo: typeof args.in_reply_to === 'string' ? args.in_reply_to.trim() : undefined,
    })
    const note = args.require_reply === true ? '(已要求对方 Leader 回复)' : ''
    return { text: `跨 Channel 消息 ${r.messageId} 已投递至 channel「${r.toChannelName}」的 Leader 信箱(${r.toLeadAgentId.slice(0, 8)}…)${note}。若对方回复，将通过信箱送达。` }
  }
  catch (err) {
    return { text: `跨 Channel 发送失败: ${err instanceof Error ? err.message : String(err)}(仅 Leader 可跨 Channel 通信)`, isError: true }
  }
}

export async function handleListOtherTeams(ws: AgentWorkspace): Promise<HostToolResult> {
  const teams = await ws.listOtherTeams()
  if (teams.length === 0) return { text: '当前没有其他团队(或均未启用)。' }
  const text = teams.map((t) => {
    const active = t.activeTasks.length > 0
      ? t.activeTasks.map(x => `「${x.title}」(${x.state})`).join('、')
      : '无进行中任务'
    const done = t.recentCompleted.length > 0
      ? t.recentCompleted.map(x => `「${x.title}」`).join('、')
      : '无'
    const mem = t.sharedMemories > 0 ? `共享记忆 ${t.sharedMemories} 条(可检索)` : '暂无共享记忆'
    return `- ${t.name}${t.description ? `(${t.description})` : ''} · lead=${t.leadName ?? '?'} · ${mem}\n  进行中: ${active}\n  近期完成: ${done}\n  channel_id: ${t.channelId}`
  }).join('\n')
  return { text: `其他团队概览:\n${text}\n(需要协作时用 send_cross_channel_message 向对应团队 Leader 发信;查具体知识用 search_other_teams_memory)` }
}

export async function handleSearchOtherTeamsMemory(args: Record<string, unknown>, ws: AgentWorkspace): Promise<HostToolResult> {
  const query = (args.query as string | undefined) ?? ''
  if (!query) return { text: '缺少 query', isError: true }
  const rows = await ws.searchOtherTeamsMemory({ query, limit: Number(args.limit ?? 5) })
  if (rows.length === 0) return { text: `其他团队的共享记忆中没有命中「${query}」的内容。` }
  const text = rows.map((r) => {
    // §7.4:来源 Channel + root/task + 时间 + 可见性必须一起呈现,便于 Lead 判断可信来源
    const provenance = [
      `[${r.channelName}]`,
      r.createdAt.slice(0, 10),
      r.visibility ?? 'cross-channel',
      r.taskId ? `task=${r.taskId.slice(0, 8)}` : '',
      r.rootId ? `root=${r.rootId.slice(0, 8)}` : '',
    ].filter(Boolean).join(' · ')
    return `- ${provenance} 「${r.title}」: ${r.content}`
  }).join('\n')
  return { text: `其他团队共享记忆命中 ${rows.length} 条:\n${text}` }
}

export async function handlePollMessages(
  args: Record<string, unknown>,
  state: HostToolSessionState,
  ws: AgentWorkspace,
): Promise<HostToolResult> {
  const limit = Math.max(1, Math.trunc(Number(args.limit) || 10))
  const waitSec = Math.min(180, Math.max(0, Number(args.wait_seconds ?? 0) || 0))
  // 双保险:运行时 waitPending 已排除人类需回执消息(群聊投递/会话 require-reply);
  // 此处再滤一次,防止旧元数据/回退路径把需要 platformReply 回写的消息读走。
  const snapshot = await ws.waitMailbox(limit, waitSec * 1000)
  // 运行时同步复验原回合并认领普通消息。到 replyContext 更新为止不再让出执行权。
  const msgs = (snapshot.claimForTurn?.() ?? snapshot)
    .filter(m => !isHumanReplyRequest(m) && (!m.metadata?.['x-aw-task-kind']
      || (snapshot.claimForTurn && m.metadata['x-aw-task-kind'] === 'child-completed')))
  if (msgs.length === 0) {
    return {
      text: waitSec > 0
        ? `等待 ${waitSec}s 后收件箱仍为空。若此前已有"[实时消息 from X]"注入你的会话,那就是回复本身(无需再轮询);否则可继续处理其他工作,对方回复会以新回合送达。`
        : '收件箱为空(无未消费消息)。等待回复请用 wait_seconds 参数阻塞等待,不要反复空轮询。',
    }
  }
  // 只确认普通协作消息。子任务仅提示一次，原始交付仍由调度器正式处理。
  const ackIds = msgs
    .filter(m => !m.metadata?.['x-aw-task-kind'])
    .map(m => m.messageId)
  if (!snapshot.claimForTurn && ackIds.length > 0) await ws.ackMailbox(ackIds)
  const trigger = msgs.find(m =>
    m.metadata?.['x-aw-require-reply'] === 'true'
    && m.metadata?.['x-aw-cross-channel'] !== 'true'
    && typeof m.metadata?.['x-aw-from-agent'] === 'string')
  if (trigger) {
    state.replyContext = {
      fromId: String(trigger.metadata!['x-aw-from-agent']),
      messageId: trigger.messageId,
    }
  }
  const text = (() => {
    // 线程折叠(2026-10-05 最小版):批次内按 x-aw-thread-root 闭包分组,
    // 同线程 ≥2 条折叠为首条+计数(收件箱可读性;assign 投递不参与折叠)。
    type Fold = { idx: number, from: string, needReply: string, reply: string, body: string }
    const rootOf = (m: (typeof msgs)[number]): string => {
      const root = m.metadata?.['x-aw-thread-root']
      return typeof root === 'string' && msgs.some(x => x.messageId === root) ? root : m.messageId
    }
    const groups = new Map<string, Fold[]>()
    msgs.forEach((m, i) => {
      const fromChannel = m.metadata?.['x-aw-cross-channel'] === 'true' && m.metadata['x-aw-from-channel']
      const sender = String(m.metadata?.['x-aw-from-agent'] ?? '?')
      const from = fromChannel ? `${sender} (channel=${fromChannel})` : sender
      const needReply = m.metadata?.['x-aw-require-reply'] === 'true'
        ? fromChannel
          ? ` [需回复:用 send_cross_channel_message to_channel_id=${fromChannel},in_reply_to=${m.messageId}]`
          : ` [需回复:用 send_message_to_agent 回 ${from},in_reply_to=${m.messageId}]`
        : ''
      const reply = m.metadata?.['x-aw-in-reply-to']
        ? ` (回复 ${String(m.metadata['x-aw-in-reply-to']).slice(0, 8)}…)`
        : ''
      const body = m.metadata?.['x-aw-task-kind'] === 'child-completed'
        ? `子任务 ${m.metadata['x-aw-child-task-id']} 已交付。可用 get_task_details 验收。正式通知已保留，无需重复轮询。`
        : m.parts.map(p => 'text' in p ? p.text : '').join(' ')
      const fold: Fold = { idx: i + 1, from, needReply, reply, body }
      const key = rootOf(m)
      const arr = groups.get(key) ?? []
      arr.push(fold)
      groups.set(key, arr)
    })
    const rendered: string[] = []
    let seq = 0
    for (const [, folds] of groups) {
      seq += 1
      const first = folds[0]!
      if (folds.length >= 2) {
        const heads = folds.map(f => `[${f.idx}] ${f.from}: ${f.body.slice(0, 200)}${f.needReply}`).join('\n        ')
        rendered.push(`  [线程 ${seq} · ${folds.length} 条]\n        ${heads}`)
      }
      else {
        rendered.push(`  [${first.idx}/${msgs.length}] [from ${first.from}]${first.needReply}${first.reply} ${first.body.slice(0, 2000)}`)
      }
    }
    return rendered.join('\n')
  })()
  return {
    text:
      (ackIds.length === msgs.length ? `未消费消息(${msgs.length},已读即取):\n` : `新消息(${msgs.length}，协作消息已确认，任务通知保留):\n`) + text
      + (msgs.length > 1
        ? '\n(收到多条:请按编号逐条处理并逐条回复,不要只回应最后一条或合并敷衍)'
        : ''),
  }
}

export async function handleReadChannelMail(args: Record<string, unknown>, ws: AgentWorkspace): Promise<HostToolResult> {
  const limit = (args.limit as number | undefined) ?? 50
  const agentId = args.agent_id as string | undefined
  const mails = await ws.listMail({ limit, agentId })
  if (mails.length === 0) return { text: 'Channel 无邮件记录(或该成员无往来)' }
  const replied = new Set(mails.map(m => m.metadata?.['x-aw-in-reply-to']).filter(id => typeof id === 'string'))
  const text = mails.map((m) => {
    const from = m.fromAgentId ?? '(系统)'
    const to = m.toAgentId ?? '(广播)'
    const body = partsToText(m.parts).trim().slice(0, 2000)
    const reply = m.metadata?.['x-aw-in-reply-to']
      ? ` [回复 ${String(m.metadata['x-aw-in-reply-to']).slice(0, 8)}…]`
      : ''
    const label = m.metadata?.['x-aw-task-kind'] === 'assign'
      ? '[任务指派]'
      : m.metadata?.['x-aw-msg-priority'] === 'immediate' ? '[实时]' : '[协作]'
    const state = m.metadata?.['x-aw-team-archived'] === 'true'
      ? '仅归档，未执行'
      : { pending: '待消费', consuming: '处理中', consumed: '已消费', dead: '投递失败' }[m.state]
    const receipt = m.metadata?.['x-aw-require-reply'] === 'true'
      ? replied.has(m.messageId) ? '，已回复' : '，本页未见回复'
      : ''
    return `  ${m.createdAt.slice(11, 19)} ${label} ${from} → ${to} (${state}${receipt})${reply}: ${body || '(空)'}`
  }).join('\n')
  return { text: `Channel 邮件(${mails.length},倒序;可传 agent_id 查看指定成员信箱):\n${text}` }
}

export async function handleBroadcastMessage(
  args: Record<string, unknown>,
  identity: HostToolBridgeContext['identity'],
  state: HostToolSessionState,
  ws: AgentWorkspace,
): Promise<HostToolResult> {
  const message = args.message as string
  // 2026-10-30 修复:与 send_message_to_agent 同口径,空广播不再静默送达全员。
  if (typeof message !== 'string' || !message.trim()) {
    return { text: 'message 为空 —— 广播内容不能为空串', isError: true }
  }
  const priority = args.priority === 'immediate' ? 'immediate' : 'task'
  // manager 按会话最终实例收窄，不能同时投给基础成员和它的 clone。
  const agents = ws.listBroadcastTargets
    ? await ws.listBroadcastTargets(identity.agentId)
    : await ws.listAgents()
  const others = agents.filter(a => a.id !== identity.agentId)
  // 2026-10-30 修复:广播是无幂等键的扇出写 —— 原实现中途失败直接抛错,前面成员已
  // 收到而 LLM 见错重试 → 重复投递。改为逐个收集结果,如实回报送达/失败名单,
  // 失败者建议单点补发而非全量重试。
  const delivered: string[] = []
  const archived: string[] = []
  const failed: string[] = []
  for (const agent of others) {
    try {
      const sent = await ws.sendMessage({
        toAgentId: agent.id,
        parts: [{ text: message }],
        metadata: {
          'x-aw-msg-priority': priority,
          ...(state.sessionId ? { 'x-aw-session-id': state.sessionId } : {}),
        },
      })
      if (sent.metadata?.['x-aw-team-archived'] === 'true') archived.push(agent.id)
      else delivered.push(agent.id)
    }
    catch {
      failed.push(agent.id)
    }
  }
  const parts = [`广播完成:送达 ${delivered.length}/${others.length} 个 agent(priority=${priority})`]
  if (archived.length) parts.push(`仅归档、未触发执行 ${archived.length} 个：${archived.map(id => id.slice(0, 8)).join('、')}`)
  if (failed.length) {
    parts.push(`失败 ${failed.length} 个:${failed.map(id => id.slice(0, 8)).join('、')} —— 请用 send_message_to_agent 对失败者单点补发,不要重复全量广播`)
  }
  return { text: parts.join('\n'), isError: delivered.length === 0 && failed.length > 0 }
}
