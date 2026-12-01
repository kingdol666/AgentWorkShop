/**
 * DHS-1 成员换装:全部频道成员实例 → harness=aw-pi + ustc/deepseek-flash(逐成员 apiKey)。
 * 前置:forge-channel 已建成「DHS-1 供热闭环优化频道」。
 * 用法:node dhs1-awpi-swap.mjs
 */
import { readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

const BASE = process.env.AW_BASE ?? 'http://127.0.0.1:4401'
const TOKEN = process.env.AW_TOKEN ?? readFileSync('D:/tmp/aw-awpi-dhs-20261201/run/token', 'utf8').trim()
const CHANNEL_NAME = process.env.DHS_CHANNEL ?? 'DHS-1 供热闭环优化频道'

let passed = 0, failed = 0
const check = (name, ok, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`)
  ok ? passed++ : failed++
}

function ustcKey() {
  const cfg = readFileSync(join(homedir(), '.omp', 'agent', 'models.yml'), 'utf8')
  let inUstc = false
  for (const raw of cfg.split('\n')) {
    const line = raw.replace('\r', '')
    if (line === '  ustc:') {
      inUstc = true
      continue
    }
    if (!inUstc) continue
    if (line.startsWith('  ') && !line.startsWith('    ') && line.trim().endsWith(':')) return null
    const t = line.trim()
    if (t.startsWith('apiKey:')) {
      let v = t.slice('apiKey:'.length).trim()
      if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith('\'') && v.endsWith('\''))) v = v.slice(1, -1)
      return v || null
    }
  }
  return null
}

async function api(method, path, body) {
  const res = await fetch(`${BASE}${path}`, {
    method,
    headers: { 'content-type': 'application/json', 'authorization': `Bearer ${TOKEN}` },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  return res.json().catch(() => ({}))
}

const key = ustcKey()
if (!key) {
  console.error('SKIP: 无 ustc apiKey')
  process.exit(2)
}

const chs = await api('GET', '/api/workshop/channels')
const ch = (chs.data?.items ?? chs.data ?? []).find(c => c.name === CHANNEL_NAME)
check('频道在册', Boolean(ch?.id), ch?.id ?? JSON.stringify(chs).slice(0, 120))
if (!ch?.id) process.exit(1)
const channelId = ch.id

// 频道级 llm(带 version 乐观锁)
const cur = await api('GET', `/api/workshop/channels/${channelId}`)
const ver = cur.data?.version
const llmPatch = await api('PATCH', `/api/workshop/channels/${channelId}`, { version: ver, llm: { provider: 'ustc', model: 'deepseek-flash' } })
check('频道级 llm=ustc/deepseek-flash', llmPatch?.code === 0 || Boolean(llmPatch?.data?.id), llmPatch?.error?.code ?? llmPatch?.message ?? '')

const agents = await api('GET', `/api/workshop/channels/${channelId}/agents`)
const list = agents.data ?? []
check('成员清单非空', Array.isArray(list) && list.length > 0, `n=${list.length}`)
for (const a of list) {
  const r = await api('PATCH', `/api/workshop/channels/${channelId}/agents/${a.id}`, {
    harness: 'aw-pi',
    config: { provider: 'ustc', model: 'deepseek-flash', apiKey: key },
    reason: 'DHS-1 验收轮:换装自研 aw-pi 内核 + ustc 真实模型',
  })
  const okp = r?.data?.harness === 'aw-pi' || r?.agentId === a.id || r?.code === 0
  check(`成员换装 ${a.name}(role=${a.role}) → aw-pi`, okp, `status=${JSON.stringify(r).slice(0, 120)}`)
}

const after = await api('GET', `/api/workshop/channels/${channelId}/agents`)
const all = after.data ?? []
check('回读:全部成员 harness=aw-pi', all.length > 0 && all.every(x => x.harness === 'aw-pi'), all.map(x => `${x.name}:${x.harness}`).join(', ').slice(0, 200))

console.log(`\nRESULT ${failed === 0 ? 'PASS' : 'FAIL'} ${passed}/${passed + failed}`)
process.exit(failed === 0 ? 0 : 1)
