/**
 * aw doctor 工具链发现回归:只把真实可执行普通文件当作编译器(PATH 带引号目录/目录同名文件/无执行权限文件)。
 */
import assert from 'node:assert/strict'
import { chmodSync, mkdtempSync, mkdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

const { resolveOnPath, discoverToolchains } = await import('../cli/core/toolchains.mjs')

test('resolveOnPath strips quoted PATH entries and resolves PATHEXT files', () => {
  const dir = mkdtempSync(join(tmpdir(), 'aw-doctor-path-'))
  const tool = join(dir, 'tool.CMD')
  writeFileSync(tool, '@echo off\r\n')
  assert.equal(
    resolveOnPath('tool', { platform: 'win32', path: `"${dir}"`, pathext: '.CMD', delimiter: ';' }),
    tool,
  )
})

test('resolveOnPath rejects directories even when named like an executable', () => {
  const dir = mkdtempSync(join(tmpdir(), 'aw-doctor-dir-'))
  mkdirSync(join(dir, 'fake.exe'))
  assert.equal(resolveOnPath('fake', { platform: 'win32', path: dir, pathext: '.EXE', delimiter: ';' }), null)
})

test('resolveOnPath requires POSIX execute permission', () => {
  if (process.platform === 'win32') return
  const dir = mkdtempSync(join(tmpdir(), 'aw-doctor-posix-'))
  const plain = join(dir, 'plain')
  writeFileSync(plain, '#!/bin/sh\n')
  chmodSync(plain, 0o644)
  assert.equal(resolveOnPath('plain', { platform: 'linux', path: dir, delimiter: ':' }), null)
  const runme = join(dir, 'runme')
  writeFileSync(runme, '#!/bin/sh\n')
  chmodSync(runme, 0o755)
  assert.equal(resolveOnPath('runme', { platform: 'linux', path: dir, delimiter: ':' }), runme)
})

test('discoverToolchains finds project-local compiler and ignores absent PATH', () => {
  const root = mkdtempSync(join(tmpdir(), 'aw-doctor-project-'))
  const localDir = join(root, 'node_modules', '.bin')
  mkdirSync(localDir, { recursive: true })
  const localTsc = join(localDir, 'tsc.cmd')
  writeFileSync(localTsc, '@echo off\r\n')
  const found = discoverToolchains(root, {
    platform: 'win32', path: '', pathext: '.CMD', delimiter: ';', includeSystem: false,
  })
  assert.ok(found.some(t => t.label === 'TypeScript' && t.source === 'project-local' && t.path === localTsc))
  assert.ok(found.some(t => t.label === 'Node.js'))
  assert.equal(found.some(t => t.source === 'PATH'), false)
})
