import { defineEventHandler, H3Error, setResponseStatus, type H3Event } from 'h3'
import { captureServerError } from '@/server/services/workshop/ops/error-ledger'
import { AppError } from './errors'

/** 统一响应信封 */
export interface ApiEnvelope<T = unknown> {
  code: number | string
  message: string
  data: T | null
}

/** 成功响应 */
export function createSuccess<T>(data: T, message = 'ok'): ApiEnvelope<T> {
  return { code: 0, message, data }
}

/**
 * 沿 cause 链还原被 h3 包装的 AppError。
 *
 * h3 v2 的校验入口(`readValidatedBody`/`getValidatedQuery`)会把校验器抛出的异常交给
 * `createValidationError`:非 HTTPError 会被包成新的 HTTPError,原始错误挂在
 * `error.cause`(HTTPError 构造器把整个 details 对象赋给 cause,details.cause 才是原错误)。
 * 实测 `error.data` 与 `error.cause` 都不是 AppError,单层检查拿不到业务码。
 * 中间层可能不是 Error(是 details 字面量),所以按对象链遍历而非只认 Error;
 * 有限深度 + 自引用短路,避免环形 cause 造成死循环。
 */
function findAppError(error: unknown, maxDepth = 6): AppError | null {
  let cur: unknown = error
  for (let i = 0; i < maxDepth; i++) {
    if (cur == null || typeof cur !== 'object') return null
    const next = (cur as { cause?: unknown }).cause
    if (next === cur) return null
    if (next instanceof AppError) return next
    cur = next
  }
  return null
}

function describeRequestPath(event: H3Event): string {
  // 只取路径,不带 query,避免把查询串里的凭据/令牌写进日志
  const path = String(event.path ?? '').split('?')[0]
  return `${String(event.method ?? '').toUpperCase()} ${path}`.trim()
}

/**
 * 统一异常 → HTTP 状态 + 业务信封。
 * 导出给二进制/SSE 等不能走 JSON 成功信封的裸路由复用,保证异常面仍然一致。
 * 任何 5xx(含显式 AppError 5xx)都必须写入错误台账,不能因包装器吞错绕过 Nitro error 钩子。
 */
export function apiErrorEnvelope(event: H3Event, error: unknown): ApiEnvelope<null> {
  if (error instanceof AppError) {
    setResponseStatus(event, error.status)
    if (error.status >= 500) {
      console.error('[api] app error 5xx:', describeRequestPath(event), error)
      captureServerError(event, error)
    }
    return { code: error.code, message: error.message, data: null }
  }
  // 历史约定(裸 Error 自带数字 status)已全部迁移到 AppError(2026-10-30 P2-8):
  // 该分支会把任意库错误的 message(可能含内部路径/SQL)直通前端,故删除。
  // 现在只有 AppError 显式声明可对外消息;其余一律落到下面的 500 笼统文案。
  if (error instanceof H3Error) {
    // zValidator 抛出的 AppError 会被 h3 包装为 H3Error（data 或 cause 链）,此处还原精确信息
    const inner = error.data instanceof AppError ? error.data : findAppError(error)
    const status = error.statusCode ?? 500
    setResponseStatus(event, status)
    if (status >= 500 && !inner) {
      // 5xx H3Error 的 message 可能是框架/库内部细节;只对外给笼统文案,细节写日志与错误台账。
      console.error('[api] h3 error:', describeRequestPath(event), error)
      captureServerError(event, error)
      return { code: 'INTERNAL_ERROR', message: '服务器内部错误', data: null }
    }
    return {
      code: inner?.code ?? 'REQUEST_ERROR',
      message: inner?.message || error.statusMessage || error.message || '请求失败',
      data: null,
    }
  }
  console.error('[api] unhandled error:', describeRequestPath(event), error)
  // 包装器自己吞掉异常并返回 500 信封,Nitro 'error' 钩子不会触发;
  // 这里显式入错误台账,保证 /logs 能看到全部包装路由的未捕获异常。
  captureServerError(event, error)
  setResponseStatus(event, 500)
  return { code: 'INTERNAL_ERROR', message: '服务器内部错误', data: null }
}

/**
 * API 路由统一包装器
 * - 业务成功 -> { code: 0, message: 'ok', data }
 * - AppError  -> 对应 HTTP 状态 + 业务错误码(5xx 入错误台账)
 * - H3Error（含校验失败）-> 对应 HTTP 状态(5xx 脱敏入错误台账)
 * - 未捕获异常 -> 500 + INTERNAL_ERROR（并记录日志与错误台账）
 */
export function defineApiHandler<T>(handler: (event: H3Event) => Promise<T> | T) {
  return defineEventHandler(async (event): Promise<ApiEnvelope<T>> => {
    try {
      return createSuccess(await handler(event))
    }
    catch (error) {
      return apiErrorEnvelope(event, error) as ApiEnvelope<T>
    }
  })
}

/**
 * 裸成功响应路由(二进制流/纯文本/SSE 等)的统一异常包装:
 * 成功响应原样返回(不套 JSON 信封,避免 Buffer 被序列化),异常仍统一为
 * AppError/H3Error 业务信封 + 错误台账,修复裸路由抛 AppError 时前端收到 "HTTPError" 的问题。
 */
export function defineRawApiHandler<T>(handler: (event: H3Event) => Promise<T> | T) {
  return defineEventHandler(async (event): Promise<T | ApiEnvelope<null>> => {
    try {
      return await handler(event)
    }
    catch (error) {
      return apiErrorEnvelope(event, error)
    }
  })
}
