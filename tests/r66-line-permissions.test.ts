import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

process.env.AGENTWORKSHOP_TEST = '1'
process.env.AW_MODE = 'home'
process.env.AW_HOME = mkdtempSync(join(tmpdir(), 'aw-r66-line-perm-'))
process.env.AW_DATA_DIR = join(process.env.AW_HOME, 'data')

const { userRepository } = await import('../server/repositories/user.repository')
const { isLineManager, isPrivilegedRole, lineGrantOf, lineMode, requireLineMode, visibleLineIds } = await import('../server/services/workshop/permissions')

test('R66 产线权限: 超级管理员拥有全部产线查看/操作/管理权且不受 grant 约束', () => {
  const admin = userRepository.create({ name: '超级管理员', email: 'super@test.local', role: 'admin', status: 'active', password: 'x' })
  assert.equal(isPrivilegedRole(admin), true)
  assert.equal(lineMode(admin, 'ln-any'), 'operate')
  assert.equal(lineMode(admin, null), 'operate')
  assert.equal(isLineManager(admin, 'ln-any'), true)
  assert.equal(visibleLineIds(admin), null)
  assert.equal(requireLineMode(admin, 'ln-any', 'operate'), 'operate')
  assert.equal(lineGrantOf(admin, 'ln-any'), 'manager')
})

test('R66 产线权限: 用户默认无权; readonly/operate/manager 三档生效且 manager 可管理产线', () => {
  const u = userRepository.create({ name: '产线用户', email: 'line-user@test.local', role: 'user', status: 'active', password: 'x' })
  assert.equal(lineMode(u, 'ln-1'), 'none')
  assert.deepEqual([...(visibleLineIds(u) ?? [])], [])
  assert.equal(isLineManager(u, 'ln-1'), false)
  assert.throws(() => requireLineMode(u, 'ln-1', 'readonly'), /无该产线权限/)

  userRepository.setGrant(u.id, 'ln-1', 'readonly', 'admin')
  assert.equal(lineMode(u, 'ln-1'), 'readonly')
  assert.equal(isLineManager(u, 'ln-1'), false)
  assert.equal(visibleLineIds(u)?.has('ln-1'), true)
  assert.throws(() => requireLineMode(u, 'ln-1', 'operate'), /仅查看/)
  assert.equal(requireLineMode(u, 'ln-1', 'readonly'), 'readonly')

  userRepository.setGrant(u.id, 'ln-1', 'operate', 'admin')
  assert.equal(requireLineMode(u, 'ln-1', 'operate'), 'operate')
  assert.equal(isLineManager(u, 'ln-1'), false)

  userRepository.setGrant(u.id, 'ln-1', 'manager', 'admin')
  assert.equal(lineGrantOf(u, 'ln-1'), 'manager')
  assert.equal(lineMode(u, 'ln-1'), 'operate')
  assert.equal(isLineManager(u, 'ln-1'), true)
  assert.equal(isLineManager(u, 'ln-1', u.id), true)

  userRepository.setGrant(u.id, 'ln-1', null, 'admin')
  assert.equal(lineMode(u, 'ln-1'), 'none')
  assert.equal(isLineManager(u, 'ln-1'), false)
})

test('R66 产线权限: 产线创建者（owner）默认视为产线管理者；manager 可被委托给其他用户', () => {
  const owner = userRepository.create({ name: '创建者', email: 'owner@test.local', role: 'user', status: 'active', password: 'x' })
  const delegate = userRepository.create({ name: '被委托管理者', email: 'mgr@test.local', role: 'user', status: 'active', password: 'x' })
  assert.equal(isLineManager(owner, 'ln-owned', owner.id), true)
  assert.equal(isLineManager(delegate, 'ln-owned', owner.id), false)
  userRepository.setGrant(delegate.id, 'ln-owned', 'manager', owner.id)
  assert.equal(isLineManager(delegate, 'ln-owned', owner.id), true)
  assert.equal(lineMode(delegate, 'ln-owned'), 'operate')
  assert.equal(userRepository.usersOfLine('ln-owned').some(x => x.userId === delegate.id && x.mode === 'manager'), true)
})
