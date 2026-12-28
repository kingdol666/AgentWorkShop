/**
 * HITL 全局待办 store:omp ask 对话框 + dcw 工具审批 + 各 harness 原生提问/审批的统一待答视图。
 *
 * 数据源:
 *  - AEP hitl.request/hitl.resolved 帧(v17 起服务端按用户定向推送;频道帧与
 *    seq=0 直推帧按 kind+id 幂等去重;徽标不依赖 channel 订阅)。定时任务审批的频道
 *    请求帧只供审计/回放,待办只消费定向请求;落定帧仍从两路消费。
 *  - GET /api/workshop/hitl/pending 快照(页面挂载/重连后的基线对齐)—— **快照是权威**:
 *    替换式写入,WS 期间漂移的陈旧条目不会残留(例如他端已决策但本端漏帧)
 *
 * 应答统一走 `answer()`(REST /workshop/hitl/respond):
 *  - 409 ALREADY_RESOLVED(他端/引擎已处理)→ 重拉快照收敛,UI 提示"已被他人处理";
 *  - 403 APPROVAL_FORBIDDEN(审批策略 owner_only 或资格快照不收)→ 原样上抛策略文案。
 * 终端面板(omp)另有直连 WS 应答路径,与本 store 互不影响。
 */
import { defineStore } from 'pinia'
import { scheduleHitlPolicy, type AepEnvelope, type AepHitlItem } from '#shared/workshop-protocol'
import { useWsConnectionStore } from './connection'
import { useUserStore } from './user'
import { narrowFetch } from './narrow-fetch'
import { apiErrorMessage } from '@/app/utils/api-error'

const keyOf = (i: Pick<AepHitlItem, 'kind' | 'id'>) => `${i.kind}:${i.id}`

interface HitlPendingRes {
  code: number | string
  message?: string
  data?: { items: AepHitlItem[] }
}

interface HitlDispatchOutcome {
  approved: boolean
  comment: string
  execution?: { status?: string }
}

interface RespondRes {
  code: number | string
  message?: string
  data?: { ok: boolean, kind: string, id: string, dispatch?: HitlDispatchOutcome }
}

/**
 * 应答体(服务端 `RespondBody` 的客户端侧同构)。
 *
 * 提问型(question)必须用 `answers[]` —— 服务端把它编码成引擎原生信封
 * (`{"x-aw-hitl-answers":[{id,answer}]}`,见 hitl-registry 的 ANSWER_ENVELOPE)。
 * **不要**把多问题手拼成 JSON 字符串塞进 `value`:服务端只按 `answers` 取结构化答案,
 * 拼 JSON 会被当成"单答案文本",逐题解析结果全为空(实测:答案静默丢失但接口返回 ok)。
 */
export interface HitlAnswerPayload {
  /** approval 型:true=放行,false=拒绝(与 cancelled 互斥) */
  confirmed?: boolean
  cancelled?: boolean
  /** 引擎原生选项(opencode permission:once|always|reject;hermes/dsh 选项名) */
  response?: string
  /**
   * 结构化审批卡的方案序号(0 基)。`recipe-propose:*` 等整包审批必须携带；
   * 缺省时服务端按 fail-closed 把“批准”归一成拒绝。
   */
  choice?: number
  comment?: string
  /**
   * question 型答案(结构化;按问题 id 对齐)。
   * 单问题也可走这里(服务端 `resolveAnswers` 支持"按 id 命中或按下标回退")。
   */
  answers?: Array<{ id?: string, answer: string }>
  /** 纯文本答案(仅单问题/自由文本的兼容路径;多问题请用 answers) */
  value?: string
}

/** 应答结果:ok=false 时 code 为服务端业务码(409 ALREADY_RESOLVED / 403 APPROVAL_FORBIDDEN) */
export interface HitlAnswerOutcome {
  ok: boolean
  code: string
  /** 面向用户的文案(服务端人话优先) */
  message: string
  dispatch?: HitlDispatchOutcome
}

/** 从 FetchError/Error 中取业务码(信封 code 优先,其次 HTTP 状态映射) */
function outcomeOf(err: unknown): HitlAnswerOutcome {
  const e = (err ?? {}) as { data?: { code?: string | number }, statusCode?: number, status?: number, response?: { status?: number, data?: { code?: string | number } } }
  const raw = e.data?.code ?? e.response?.data?.code
  const status = Number(e.statusCode ?? e.status ?? e.response?.status ?? 0)
  const code = raw !== undefined && raw !== null
    ? String(raw)
    : (status === 409 ? 'ALREADY_RESOLVED' : status === 403 ? 'APPROVAL_FORBIDDEN' : status ? `HTTP_${status}` : '')
  return { ok: false, code, message: apiErrorMessage(err) }
}

// Pinia stores are per application. Do not serialize pending Promises into the page payload.
const pendingSnapshots = new WeakMap<object, Promise<void>>()

export const useHitlStore = defineStore('workshop.hitl', {
  state: () => ({
    /** 当前待人工处理条目(kind+id 幂等;v17 可选字段 method/options/questions/policy 原样透传) */
    items: [] as AepHitlItem[],
    /** 快照已加载(防重复拉取;WS 掉线重连后由 invalidate 重置) */
    snapshotLoaded: false,
    // Keep only the changes made while the latest pending-list request is in flight.
    snapshotEdits: null as Map<string, AepHitlItem | null> | null,
    // A channel replay may repeat a resolved notification. A reused id with a new creation time is valid.
    resolved: new Map<string, string>(),
    /** 正在提交的条目 `${kind}:${id}`(按钮 loading / 防重复点击) */
    answering: null as string | null,
  }),
  getters: {
    count: state => state.items.length,
    /** 按 agent 分组(徽标下拉/跳转用) */
    byAgent: (state) => {
      const map = new Map<string, AepHitlItem[]>()
      for (const i of state.items) {
        const list = map.get(i.agentId) ?? []
        list.push(i)
        map.set(i.agentId, list)
      }
      return map
    },
    /** 单条查询(页头按 kind+id 定位当前条目状态) */
    byKey: state => (kind: string, id: string): AepHitlItem | undefined =>
      state.items.find(i => i.kind === kind && i.id === id),
  },
  actions: {
    synchronized(item: AepHitlItem): boolean {
      const connection = useWsConnectionStore()
      const sync = connection.sessionSync
      if (!this.snapshotLoaded || connection.state !== 'open') return false
      if (sync && sync.channelId === item.channelId && (!item.platformSessionId || sync.sessionId === item.platformSessionId)) return false
      return this.byKey(item.kind, item.id)?.createdAt === item.createdAt
    },
    removePending(key: string): void {
      const item = this.items.find(row => keyOf(row) === key)
      if (item) {
        this.resolved.set(key, item.createdAt)
        if (this.resolved.size > 500) this.resolved.delete(this.resolved.keys().next().value!)
      }
      this.snapshotEdits?.set(key, null)
      this.items = this.items.filter(row => keyOf(row) !== key)
    },
    /** AEP 帧消费(hitl.request / hitl.resolved;幂等 upsert/remove) */
    applyEnvelope(e: AepEnvelope): void {
      if (e.type === 'hitl.request') {
        const item = e.payload as AepHitlItem
        // 定时任务审批的频道审计帧已脱敏，不应创建或覆盖权威待办。
        if (e.seq !== 0 && scheduleHitlPolicy(item.kind, item)) return
        const key = keyOf(item)
        if (this.resolved.get(key) === item.createdAt) return
        this.snapshotEdits?.set(key, item)
        const idx = this.items.findIndex(i => keyOf(i) === key)
        // 整对象替换(不 merge):服务端帧携带权威的新可选字段(questions/method/policy),
        // merge 会让旧值黏附;缺字段时以帧为准(节流快照会补齐)
        if (idx >= 0) this.items[idx] = item
        else this.items.push(item)
      }
      else if (e.type === 'hitl.resolved') {
        const r = e.payload as { kind: AepHitlItem['kind'], id: string }
        this.removePending(keyOf(r))
      }
    },
    /** 快照对齐(挂载/重连;替换式 —— 以 REST 为准收敛 WS 期间的可能漂移) */
    async loadSnapshot(): Promise<void> {
      if (typeof window === 'undefined') return
      const pending = pendingSnapshots.get(this)
      if (pending && this.snapshotEdits) return pending
      const request = this.refreshSnapshot()
      pendingSnapshots.set(this, request)
      try {
        await request
      }
      finally {
        if (pendingSnapshots.get(this) === request) pendingSnapshots.delete(this)
      }
    },
    async refreshSnapshot(): Promise<void> {
      this.snapshotEdits = new Map()
      const edits = this.snapshotEdits
      const token = useUserStore().token
      try {
        // 浏览器登录是 HttpOnly 会话(cookie)，没有 bearer token 也必须能拉快照；
        // 旧实现 `if (!token) return` 会让刷新后的待办永远消失，只剩实时 WS 帧可见。
        const res = await narrowFetch<HitlPendingRes>('/api/workshop/hitl/pending', {
          headers: token ? { authorization: `Bearer ${token}` } : {},
        })
        if (this.snapshotEdits === edits && res.code === 0 && res.data) {
          const pending = new Map(res.data.items.map(item => [keyOf(item), item]))
          for (const [key, item] of edits) {
            if (item) pending.set(key, item)
            else pending.delete(key)
          }
          this.items = [...pending.values()].filter(item => this.resolved.get(keyOf(item)) !== item.createdAt)
          this.snapshotLoaded = true
        }
      }
      catch { /* 快照失败不阻塞实时帧 */ }
      finally {
        if (this.snapshotEdits === edits) this.snapshotEdits = null
      }
    },
    /**
     * 统一应答(REST;页头 ask/审批表单与任何非终端入口共用)。
     * 409/403 不抛出:调用方按 code 渲染"已被他人处理 / 无审批权限"专用提示。
     */
    async answer(item: AepHitlItem, payload: HitlAnswerPayload): Promise<HitlAnswerOutcome> {
      const key = keyOf(item)
      if (this.answering) return { ok: false, code: 'BUSY', message: '已有应答提交中' }
      if (!this.byKey(item.kind, item.id)) return { ok: false, code: 'ALREADY_RESOLVED', message: '该请求已不在待办中' }
      if (!this.synchronized(item)) return { ok: false, code: 'STALE', message: '待办尚未同步，请刷新后复核' }
      this.answering = key
      const token = useUserStore().token
      try {
        const res = await narrowFetch<RespondRes>('/api/workshop/hitl/respond', {
          method: 'POST',
          body: { kind: item.kind, id: item.id, ...payload },
          headers: token ? { authorization: `Bearer ${token}` } : {},
        })
        if (res.code !== 0) {
          // 业务失败(非 2xx 由 ofetch 抛出):同样以快照收敛
          await this.loadSnapshot()
          return { ok: false, code: String(res.code ?? ''), message: res.message ?? '应答失败' }
        }
        // 应答成功 → 本地先行摘除,再以快照收敛(防止按钮可重复点击)
        this.removePending(key)
        await this.loadSnapshot()
        return { ok: true, code: '', message: res.message ?? 'ok', dispatch: res.data?.dispatch }
      }
      catch (err) {
        const out = outcomeOf(err)
        // 冲突/越权:以服务端事实源重拉(条目可能已被他人处理,或从待办里消失)
        if (out.code === 'ALREADY_RESOLVED' || out.code === 'APPROVAL_FORBIDDEN' || out.code === 'NOT_RESPONDABLE') {
          await this.loadSnapshot()
        }
        return out
      }
      finally {
        this.answering = null
      }
    },
    /** WS 断线重连后重新对齐 */
    invalidate(): void {
      this.snapshotEdits = null
      this.snapshotLoaded = false
    },
    clear(): void {
      this.items = []
      this.resolved.clear()
      this.snapshotEdits = null
      this.snapshotLoaded = false
      this.answering = null
    },
  },
})
