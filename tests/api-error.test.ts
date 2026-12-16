import { test } from 'node:test'
import assert from 'node:assert/strict'
import { apiErrorCode, apiErrorMessage } from '../app/utils/api-error'

test('apiErrorMessage/apiErrorCode read ApiError server messages and business codes', () => {
  const apiErr = Object.assign(new Error('写入过于频繁(保持窗内)'), {
    name: 'ApiError',
    code: 'WRITE_FREQUENT',
    status: 409,
  })
  assert.equal(apiErrorMessage(apiErr), '写入过于频繁(保持窗内)')
  assert.equal(apiErrorCode(apiErr), 'WRITE_FREQUENT')
})

test('apiErrorMessage reads ofetch and axios envelopes before generic status text', () => {
  const ofetchErr = {
    data: { code: 'NOT_FOUND', message: '目标不存在或已被删除' },
    statusCode: 404,
    message: '[GET] "/api/x": 404 Not Found',
  }
  assert.equal(apiErrorMessage(ofetchErr), '目标不存在或已被删除')
  assert.equal(apiErrorCode(ofetchErr), 'NOT_FOUND')

  const axiosErr = {
    response: { status: 403, data: { code: 'ADMIN_REQUIRED', message: '该操作需要管理员权限' } },
    message: 'Request failed with status code 403',
  }
  assert.equal(apiErrorMessage(axiosErr), '该操作需要管理员权限')
  assert.equal(apiErrorCode(axiosErr), 'ADMIN_REQUIRED')
})

test('apiErrorMessage maps browser network failures and keeps readable fallbacks', () => {
  assert.equal(apiErrorMessage({ message: 'Failed to fetch' }), '无法连接服务器,请检查网络与服务状态')
  assert.equal(apiErrorMessage({ message: 'Load failed' }), '无法连接服务器,请检查网络与服务状态')
  assert.equal(apiErrorMessage({ message: 'fetch failed' }), '无法连接服务器,请检查网络与服务状态')
  assert.equal(apiErrorMessage(new Error('boom')), 'boom')
  assert.equal(apiErrorMessage({}, '自定义兜底'), '自定义兜底')
  assert.equal(apiErrorCode({ code: 'ERR_BAD_REQUEST' }), '', 'Axios ERR_* codes are not business codes')
})
