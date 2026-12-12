/**
 * 通知 webhook 外送(R33 Stream D3 可选推送通道)。
 *
 * - 载荷 = 平文本 JSON,顶层带 `text` 字段(与 daq/alarm-notify 同一口径,天然可被
 *   钉钉/企微/飞书自定义机器人解析;不在本层伪装任何一家专有信封)。
 * - 结果**如实**:网络失败/非 2xx → `{ ok:false, error }`,绝不谎报已送达;
 *   最多 3 次尝试(1s/2s 退避),单次 5s 超时;调用方决定是否 fire-and-forget。
 * - SSRF 护栏与报警 webhook 同源(net/ssrf):协议白名单 + 解析后私网/环回拒绝,
 *   仅 AW_ALLOW_PRIVATE_OUTBOUND=1 显式放行内网目标。
 * - 不跟随重定向(与 MCP/egress 出站同一约定):护栏只校验初始 URL,3xx 的目标未经校验;
 *   3xx 按失败如实返回且不重试(重定向是配置错误,不是瞬时故障)。
 */
import { allowPrivateOutbound, assertSafeHttpUrl } from '../net/ssrf'

export interface WebhookPushResult {
  ok: boolean
  /** HTTP 状态码(仅在拿到响应时存在) */
  status?: number
  /** 失败原因(ok=false 时;可能为 SSRF 拒绝 / 网络异常 / 非 2xx) */
  error?: string
}

export interface WebhookPushPayload {
  /** 事件种类(如 'schedule');随载荷顶层透出 */
  kind: string
  /** 人类可读正文(顶层 text 字段;机器人客户端直接展示) */
  text: string
  /** 结构化补充字段(平铺进载荷顶层) */
  meta?: Record<string, unknown>
}

const RETRIES = 3

/** 单次 POST(成功 = 2xx)。retry=false 表示再试也不会变(成功或重定向),不再占用重试 */
async function postOnce(url: string, body: string): Promise<{ result: WebhookPushResult, retry: boolean }> {
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body,
      signal: AbortSignal.timeout(5000),
      redirect: 'manual',
    })
    if (res.ok) return { result: { ok: true, status: res.status }, retry: false }
    if (res.status >= 300 && res.status < 400) {
      return {
        result: { ok: false, status: res.status, error: `webhook 返回重定向(HTTP ${res.status}),已拒绝跟随:请填写机器人的最终地址` },
        retry: false,
      }
    }
    return { result: { ok: false, status: res.status, error: `webhook 返回非 2xx 状态 ${res.status}` }, retry: true }
  }
  catch (err) {
    return { result: { ok: false, error: err instanceof Error ? err.message : String(err) }, retry: true }
  }
}

/**
 * 外送一条通知 webhook 载荷(含 SSRF 预检 + ≤3 次退避重试)。
 * 返回真实结果;调用方必须把失败记录为 failed,不覆盖为已送达。
 */
export async function pushWebhookPayload(payload: WebhookPushPayload, url: string): Promise<WebhookPushResult> {
  let target: URL
  try {
    target = await assertSafeHttpUrl(url, { label: '通知 webhook', allowPrivateHost: allowPrivateOutbound() ? 'true' : 'false' })
  }
  catch (err) {
    return { ok: false, error: `webhook 地址被出站安全防护拒绝:${err instanceof Error ? err.message : String(err)}` }
  }
  const body = JSON.stringify({ kind: payload.kind, text: payload.text, ...(payload.meta ?? {}) })
  let last: WebhookPushResult = { ok: false, error: '未尝试' }
  for (let attempt = 1; attempt <= RETRIES; attempt++) {
    const { result, retry } = await postOnce(target.toString(), body)
    last = result
    if (!retry) return last
    if (attempt < RETRIES) await new Promise(r => setTimeout(r, 2 ** (attempt - 1) * 1000))
  }
  return last
}

/** 生成定时任务结果的可读正文(应用内通知与 webhook 共用同一文案口径) */
export function scheduleRunText(input: { scheduleName: string, state: 'COMPLETED' | 'FAILED', error?: string, channelName?: string }): string {
  const head = input.state === 'COMPLETED'
    ? `定时任务「${input.scheduleName}」已完成`
    : `定时任务「${input.scheduleName}」执行失败`
  const where = input.channelName ? `(频道 ${input.channelName})` : ''
  const tail = input.state === 'FAILED' && input.error ? `:${input.error}` : ''
  return `${head}${where}${tail}`
}
