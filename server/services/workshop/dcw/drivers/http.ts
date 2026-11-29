/**
 * HTTP/REST 写驱动(POST JSON;2xx 视为受理)
 * (由 server/services/workshop/dcw/drivers.ts 按职责拆出;内容逐行原文搬运)
 *
 * 增强(2026-10-27 加固计划 F4):
 *  - timeoutMs(1s–60s,缺省 6s)/ secretRef + authType/authHeaderName
 *  - headersJSON 值支持 {{SECRET:REF}}(未解析整头省略);SSRF 与 mes-rest 同口径
 *  - 旧配置(url/bodyKey/headersJSON)行为不变
 *
 * 2026-11-29 实机修复:
 *  - POST 响应里的数值是「写响应回显」,不是独立设备读数 → 只标 `echo-ack`;
 *    `readback-verified` 仅允许由 `read()`(readUrl 独立 GET)产生。
 *  - 支持 jsonPath/readJsonPath:此前配置 jsonPath 被静默忽略,嵌套响应永远解析不到。
 *  - 可选 readUrl/readJsonPath 提供独立回读通道;未配置时写后验证只能判 unverified。
 */
import type { DcwWriteDriver } from './shared'
import { AppError } from '../../../../utils/errors'
import { assertSafeHttpUrl } from '../../net/ssrf'
import { authHeadersOf, clampTimeoutMs, interpolateSecretHeader } from '../../net/secret-auth'

// ============================================================
// HTTP/REST 写驱动(POST JSON 设定值;2xx 视为受理)
// ============================================================

async function writeHeaders(cfg: Record<string, unknown>): Promise<Record<string, string>> {
  const headers: Record<string, string> = { 'content-type': 'application/json' }
  if (cfg.headersJSON) {
    const parsed: unknown = JSON.parse(String(cfg.headersJSON))
    if (typeof parsed === 'object' && parsed != null && !Array.isArray(parsed)) {
      for (const [k, v] of Object.entries(parsed)) {
        const interpolated = await interpolateSecretHeader(String(v))
        if (interpolated !== null) headers[k] = interpolated
      }
    }
  }
  Object.assign(headers, await authHeadersOf(cfg))
  return headers
}

/**
 * 按点路径取数值(支持数组下标;payload 本身是数字时直接返回)。
 * 不用 Number(object) 兜底 —— 那会把 {value:187} 变成 NaN 而不是 187。
 */
function pickNumber(payload: unknown, path: string): number | null {
  let target: unknown = payload
  if (typeof target !== 'number') {
    for (const key of path.split('.').filter(Boolean)) {
      if (target == null || typeof target !== 'object') return null
      target = (target as Record<string, unknown>)[key]
    }
  }
  // null/''/false/[] 会被 Number() 变成 0 —— 目标值为 0 时会造成假 readback-verified
  // (2026-11-30 评审)。只接受有限数字与非空数字串。
  if (target == null || typeof target === 'boolean' || Array.isArray(target)) return null
  if (typeof target === 'string' && target.trim() === '') return null
  const n = Number(target)
  return Number.isFinite(n) ? n : null
}

function echoPath(cfg: Record<string, unknown>): string {
  if (cfg.jsonPath != null && String(cfg.jsonPath).trim()) return String(cfg.jsonPath)
  if (cfg.bodyKey != null && String(cfg.bodyKey).trim()) return String(cfg.bodyKey)
  return 'value'
}

export const httpDcwDriver: DcwWriteDriver = {
  kind: 'http',
  async available() {
    return true
  },
  async write(input) {
    try {
      const cfg = input.driverConfig
      if (!cfg.url) throw new AppError(400, 'BAD_REQUEST', '缺少写接口地址 url')
      const url = await assertSafeHttpUrl(String(cfg.url), { allowPrivateHost: cfg.allowPrivateHost, legacyAllowPrivateWhenUnset: true, label: '写控数据源' })
      const headers = await writeHeaders(cfg)
      const body = cfg.bodyKey ? JSON.stringify({ [String(cfg.bodyKey)]: input.eng }) : JSON.stringify({ value: input.eng })
      const res = await fetch(url, { method: 'POST', headers, body, signal: AbortSignal.timeout(clampTimeoutMs(cfg.timeoutMs, 6000)) })
      if (!res.ok) return { ok: false, message: `接口返回 HTTP ${res.status},设定未受理`, raw: null, readback: null, ack: 'unverified' }
      let readback: number | null = null
      try {
        const j: unknown = await res.json()
        readback = pickNumber(j, echoPath(cfg))
      }
      catch { /* 非 JSON 响应忽略回显 */ }
      // 回显与设定不一致 = 失败(不得当成功);一致也只能算 echo-ack,不是独立回读。
      if (readback != null) {
        if (Math.abs(readback - input.eng) > input.tolerance) {
          return {
            ok: false,
            message: `POST 返回 HTTP ${res.status},但写响应回显 ${readback} 与设定 ${input.eng} 偏差超容差(${input.tolerance});设备侧未证实`,
            raw: input.eng,
            readback,
            ack: 'unverified',
          }
        }
        return {
          ok: true,
          ack: 'echo-ack',
          message: `POST 成功(HTTP ${res.status}),写响应回显 ${readback} 与设定一致;这不是独立回读,设备侧待验证`,
          raw: input.eng,
          readback,
        }
      }
      return {
        ok: true,
        ack: 'transport-ack',
        message: `POST 成功(HTTP ${res.status};接口未回传数值,设备侧待验证)`,
        raw: input.eng,
        readback: null,
      }
    }
    catch (err) {
      if (err instanceof AppError) throw err
      return { ok: false, message: `HTTP 写入失败: ${err instanceof Error ? err.message : String(err)}`, raw: null, readback: null, ack: 'unverified' }
    }
  },
  /** 独立回读(可选):配置 readUrl 后 GET 读当前值;这是 readback-verified 的唯一来源。 */
  async read(input) {
    const cfg = input.driverConfig
    if (!cfg.readUrl) {
      return { ok: false, eng: null, raw: null, message: 'HTTP 节点未配置 readUrl:无独立回读通道' }
    }
    try {
      const url = await assertSafeHttpUrl(String(cfg.readUrl), { allowPrivateHost: cfg.allowPrivateHost, legacyAllowPrivateWhenUnset: true, label: '写控回读数据源' })
      const res = await fetch(url, { method: 'GET', headers: await writeHeaders(cfg), signal: AbortSignal.timeout(clampTimeoutMs(cfg.timeoutMs, 5000)) })
      if (!res.ok) return { ok: false, eng: null, raw: null, message: `回读接口返回 HTTP ${res.status}` }
      const text = await res.text()
      let parsed: unknown = text
      try {
        parsed = JSON.parse(text)
      }
      catch { /* 纯文本响应保留字符串 */ }
      const pathRaw = cfg.readJsonPath ?? cfg.jsonPath
      const path = pathRaw != null && String(pathRaw).trim() ? String(pathRaw) : 'value'
      const n = pickNumber(parsed, path)
      if (n == null) return { ok: false, eng: null, raw: null, message: `回读响应无法提取数值(readJsonPath=${path})` }
      return { ok: true, eng: n, raw: n, message: `独立回读 ${n}` }
    }
    catch (err) {
      return { ok: false, eng: null, raw: null, message: `HTTP 回读失败: ${err instanceof Error ? err.message : String(err)}` }
    }
  },
  canRead(driverConfig) {
    return Boolean(driverConfig.readUrl)
  },
  async test(driverConfig) {
    try {
      if (!driverConfig.url) return { ok: false, message: '缺少写接口地址 url' }
      const url = await assertSafeHttpUrl(String(driverConfig.url), { allowPrivateHost: driverConfig.allowPrivateHost, legacyAllowPrivateWhenUnset: true, label: '写控数据源' })
      // 安全语义:仅探测端点可达性(GET),不执行 POST,避免误触发真实设备动作
      const res = await fetch(url, { method: 'GET', headers: await writeHeaders(driverConfig), signal: AbortSignal.timeout(clampTimeoutMs(driverConfig.timeoutMs, 5000)) })
      return { ok: true, message: `端点可达(GET → HTTP ${res.status};未执行写入测试,避免误触发真实命令)` }
    }
    catch (err) {
      if (err instanceof AppError) throw err
      return { ok: false, message: `HTTP 端点不可达: ${err instanceof Error ? err.message : String(err)}` }
    }
  },
}
