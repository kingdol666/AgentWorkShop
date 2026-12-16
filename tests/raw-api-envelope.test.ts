import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { register } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createApp, createRouter, createError, setResponseHeader, toWebHandler } from 'h3'
import { AppError } from '../server/utils/errors'
import { defineRawApiHandler } from '../server/utils/response'

const app = createApp()
const router = createRouter()

router.get('/raw-ok', defineRawApiHandler(async (event) => {
  setResponseHeader(event, 'content-type', 'text/plain')
  return 'ok-text'
}))
router.get('/raw-app-error', defineRawApiHandler(async () => {
  throw new AppError(403, 'SCOPE_VIOLATION', '无权限访问该资源')
}))
router.get('/raw-h3-error', defineRawApiHandler(async () => {
  throw createError({ statusCode: 404, statusMessage: 'file not found' })
}))

app.use(router)
const web = toWebHandler(app)

test('defineRawApiHandler keeps non-JSON success response untouched', async () => {
  const res = await web(new Request('http://localhost/raw-ok'))
  assert.equal(res.status, 200)
  assert.equal(res.headers.get('content-type'), 'text/plain')
  assert.equal(await res.text(), 'ok-text')
})

test('defineRawApiHandler normalizes AppError into the standard envelope', async () => {
  const res = await web(new Request('http://localhost/raw-app-error'))
  assert.equal(res.status, 403)
  assert.deepEqual(await res.json(), { code: 'SCOPE_VIOLATION', message: '无权限访问该资源', data: null })
})

test('defineRawApiHandler normalizes H3Error into the standard envelope', async () => {
  const res = await web(new Request('http://localhost/raw-h3-error'))
  assert.equal(res.status, 404)
  const body = await res.json() as { code: string, message: string, data: unknown }
  assert.equal(body.code, 'REQUEST_ERROR')
  assert.equal(body.message, 'file not found')
  assert.equal(body.data, null)
})

test('unauthenticated binary download route returns 401 envelope, not generic HTTPError body', async () => {
  register(new URL('../scripts/_audit/ts-resolve-hook.mjs', import.meta.url))
  process.env.AGENTWORKSHOP_TEST = '1'
  process.env.AW_MODE = 'home'
  process.env.AW_HOME = mkdtempSync(join(tmpdir(), 'aw-raw-api-envelope-'))
  const { default: exportFile } = await import('../server/api/workshop/daq/export-file.get')
  const rawApp = createApp()
  const rawRouter = createRouter()
  rawRouter.get('/api/workshop/daq/export-file', exportFile as never)
  rawApp.use(rawRouter)
  const res = await toWebHandler(rawApp)(new Request('http://localhost/api/workshop/daq/export-file?job=x&path=manifest.json'))
  assert.equal(res.status, 401)
  const body = await res.json() as { code: string, message: string, data: unknown }
  assert.equal(body.code, 'USER_UNAUTHORIZED')
  assert.match(body.message, /需要有效的用户会话或 Bearer token/)
  assert.equal(body.data, null)
})
