/**
 * Task 1 契约测试：pi 内核只能经 aw-pi-agent/kernel/load.ts 加载，
 * 且加载面必须包含适配器依赖的函数。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { loadPi, PI_NOT_INSTALLED } from '../server/services/workshop/agents/aw-pi-agent/kernel/load'

const AGENTS_DIR = join(process.cwd(), 'server/services/workshop/agents')

function listTs(dir: string): string[] {
  const out: string[] = []
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry)
    const st = statSync(full)
    if (st.isDirectory()) {
      if (entry === 'aw-pi-agent') continue
      out.push(...listTs(full))
      continue
    }
    if (entry.endsWith('.ts')) out.push(full)
  }
  return out
}

test('loadPi 返回带 createAgentSession / SessionManager / SettingsManager 的模块', async () => {
  const pi = await loadPi()
  assert.equal(typeof pi.createAgentSession, 'function')
  assert.equal(typeof pi.SessionManager?.inMemory, 'function')
  assert.equal(typeof pi.SettingsManager?.inMemory, 'function')
  assert.equal(typeof pi.ModelRuntime?.create, 'function')
  assert.equal(typeof pi.createExtensionRuntime, 'function')
})

test('PI_NOT_INSTALLED 常量为稳定错误码', () => {
  assert.equal(PI_NOT_INSTALLED, 'PI_NOT_INSTALLED')
})

test('除 aw-pi-agent/kernel 外，agents 目录下没有文件直接 import pi', () => {
  const offenders = listTs(AGENTS_DIR)
    .filter(file => readFileSync(file, 'utf8').includes('@earendil-works/pi'))
    .map(file => file.replace(process.cwd(), ''))
  assert.deepEqual(offenders, [], `pi 只能从 aw-pi-agent/kernel 加载: ${offenders.join(', ')}`)
})
