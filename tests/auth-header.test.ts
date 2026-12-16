import { test } from 'node:test'
import assert from 'node:assert/strict'
import axios from 'axios'
import { authorizationHeaderToken } from '../app/utils/auth-header'

test('authorizationHeaderToken extracts bare bearer token from AxiosHeaders and plain objects', () => {
  const axiosHeaders = new axios.AxiosHeaders()
  axiosHeaders.Authorization = 'Bearer abc123'
  assert.equal(authorizationHeaderToken(axiosHeaders), 'abc123')
  assert.equal(authorizationHeaderToken(axiosHeaders), 'abc123', 'repeated reads stay stable')

  assert.equal(authorizationHeaderToken({ Authorization: 'Bearer xyz' }), 'xyz')
  assert.equal(authorizationHeaderToken({ authorization: 'bearer lower' }), 'lower')
  assert.equal(authorizationHeaderToken({ Authorization: 'raw-token' }), 'raw-token')
  assert.equal(authorizationHeaderToken({ get: (name: string) => name === 'Authorization' ? 'Bearer from-get' : undefined }), 'from-get')
  assert.equal(authorizationHeaderToken({}), '')
  assert.equal(authorizationHeaderToken(null), '')
  assert.equal(authorizationHeaderToken(undefined), '')
})
