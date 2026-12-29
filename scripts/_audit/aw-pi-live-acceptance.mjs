/**
 * aw-pi 实机验收：隔离 home 启动生产构建，新建频道里的 aw-pi 成员用 ustc/deepseek-flash
 * 真实作业（群聊 @ 点名 → peer 回合 → 模型调用平台工具 → 回复落群聊）。
 *
 * 运行：node scripts/_audit/aw-pi-live-acceptance.mjs
 * 前置：仓库根已存在 .output（pnpm build）；本机 ~/.omp/agent/models.yml 里有 ustc apiKey。
 * 输出不包含任何密钥/全量 token。
 */
import { spawn } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'

const PORT = Number(process.env.AW_PI_ACCEPT_PORT ?? 3417)
const BASE = `http://127.0.0.1:${PORT}`
const TAG = Date.now().toString(36)

let passed = 0
let failed = 0
const check = (name, ok, detail = '') => {
  console.log(`  ${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`)
  ok ? passed++ : failed++
}
const sleep = ms => new Promise(r => setTimeout(r, ms))

function ustcKey() {
  try {
    const cfg = readFileSync(join(homedir(), '.omp', 'agent', 'models.yml'), 'utf8')
    const lines = cfg.split('\n')
    let inUstc = false
    for (const raw of lines) {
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
  }
  catch { /* none */ }
  return null
}

async function api(method, path, { body, token } = {}) {
  const headers = { 'content-type': 'application/json' }
  if (token) headers.authorization = `Bearer ${token}`
  const res = await fetch(`${BASE}${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) })
  const json = await res.json().catch(() => ({}))
  return { status: res.status, ...json }
}

async function waitFor(cond, timeoutMs, label) {
  const deadline = Date.now() + timeoutMs
  let last = null
  while (Date.now() < deadline) {
    try {
      last = await cond()
      if (last) return last
    }
    catch (err) {
      last = err
    }
    await sleep(500)
  }
  throw new Error(`timeout: ${label} last=${String(last).slice(0, 200)}`)
}

async function main() {
  const key = ustcKey()
  if (!key) {
    console.error('SKIP: 本机 ~/.omp/agent/models.yml 无 ustc apiKey')
    process.exit(2)
  }

  const home = mkdtempSync(join(tmpdir(), 'aw-pi-accept-'))
  mkdirSync(join(home, 'harness', 'aw-pi'), { recursive: true })
  writeFileSync(join(home, 'harness', 'aw-pi', 'models.json'), JSON.stringify({
    providers: {
      ustc: {
        name: 'USTC',
        baseUrl: 'https://api.llm.ustc.edu.cn',
        api: 'openai-completions',
        models: [{
          type: 'chat',
          id: 'deepseek-flash',
          name: 'deepseek-flash',
          reasoning: true,
          input: ['text'],
          cost: { input: 3, output: 15, cacheRead: 0.3, cacheWrite: 3.75 },
          contextWindow: 1000000,
          maxTokens: 32000,
        }],
      },
    },
  }, null, 2))

  const logFile = join(home, 'server.log')
  const server = spawn(process.execPath, ['.output/server/index.mjs'], {
    cwd: process.cwd(),
    env: {
      ...process.env,
      AW_MODE: 'home',
      AW_HOME: home,
      AW_DATA_DIR: join(home, 'data'),
      NUXT_SESSION_PASSWORD: 'aw-pi-acceptance-session-password-0123456789',
      BACKUP_DISABLED: '1',
      PORT: String(PORT),
      HOST: '127.0.0.1',
      NITRO_PORT: String(PORT),
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  const log = []
  server.stdout.on('data', d => log.push(String(d)))
  server.stderr.on('data', d => log.push(String(d)))
  writeFileSync(logFile, '')

  try {
    console.log(`目标: ${BASE} (AW_HOME=${home})`)
    await waitFor(async () => (await api('GET', '/api/health')).status === 200, 90_000, 'health')
    check('生产构建启动并通过健康检查', true)

    const reg = await api('POST', '/api/workshop/users/register', { body: { name: `awpi-${TAG}` } })
    const token = reg?.data?.token
    check('注册用户', Boolean(token))
    if (!token) throw new Error('no token')

    const ch = await api('POST', '/api/workshop/channels', {
      body: { name: `awpi-live-${TAG}`, description: 'aw-pi live acceptance', leadAgent: { name: 'accept-lead', harness: 'mock', config: { delayMs: 60 } } },
      token,
    })
    const channelId = ch?.data?.channelId
    check('创建频道（mock lead）', Boolean(channelId), `status=${ch.status}`)
    if (!channelId) throw new Error(`channel create failed: ${JSON.stringify(ch).slice(0, 300)}`)

    // 开群聊（若默认关闭）
    await api('PATCH', `/api/workshop/channels/${channelId}`, { body: { chatEnabled: 1 }, token })

    const member = await api('POST', `/api/workshop/channels/${channelId}/agents`, {
      body: { name: 'awpi-worker', harness: 'aw-pi', role: 'worker', config: { provider: 'ustc', model: 'deepseek-flash', apiKey: key } },
      token,
    })
    const memberId = member?.data?.id
    check('添加 aw-pi 成员（harness 校验通过）', Boolean(memberId), `status=${member.status} err=${member?.error?.code ?? ''}`)
    if (!memberId) throw new Error(`member add failed: ${JSON.stringify(member).slice(0, 400)}`)

    const members = await api('GET', `/api/workshop/channels/${channelId}/agents`, { token })
    const m = (members.data ?? []).find(a => a.id === memberId)
    check('成员列表显示 harness=aw-pi', m?.harness === 'aw-pi')

    const sent = await api('POST', `/api/workshop/channels/${channelId}/chat/messages`, {
      body: {
        text: '@awpi-worker 请调用 list_team_agents 工具，然后用一句话告诉我本频道有哪些成员。',
        mentions: [{ type: 'agent', id: memberId, label: 'awpi-worker' }],
        clientMessageId: `awpi-${TAG}`,
      },
      token,
    })
    const deliveries = sent?.data?.deliveries ?? []
    // 会话使用频道成员的独立实例。投递、工具与回复都必须来自同一个实例。
    const sessionId = sent?.data?.sessionId
    if (!sessionId) throw new Error(`群聊未返回会话 ID (HTTP ${sent.status})`)
    const detail = await api('GET', `/api/workshop/channels/${channelId}/sessions/${sessionId}`, { token })
    const instanceId = detail.data?.memberMap?.[memberId]
    if (!instanceId) throw new Error('当前会话未装配 aw-pi 成员')
    check('群聊 @ 点名投递', Array.isArray(deliveries) && deliveries.some(d => d.agentId === instanceId), `deliveries=${deliveries.length}`)

    const deadline = Date.now() + 120_000
    let reply = null
    let sawTool = false
    while (Date.now() < deadline) {
      const msgs = await api('GET', `/api/workshop/channels/${channelId}/chat/messages?limit=50`, { token })
      for (const msg of msgs?.data?.messages ?? []) {
        const sender = msg.senderAgentId ?? msg.senderId
        if (sender === instanceId && msg.senderType === 'agent' && String(msg.text ?? '').trim()) {
          reply = String(msg.text)
        }
      }
      // 用户消息本身也含有工具名。只接受对应会话中执行成功的工具事件。
      const events = await api('GET', `/api/workshop/channels/${channelId}/events?sessionId=${sessionId}&agentId=${instanceId}&limit=200`, { token })
      sawTool ||= (events.data?.items ?? []).some((event) => {
        const block = event.payload?.block
        return event.type === 'agent.block' && event.sessionId === sessionId && event.agentId === instanceId
          && block?.kind === 'agent.tool' && block.harness === 'aw-pi'
          && block.tool === 'list_team_agents' && block.phase === 'end' && block.status === 'ok'
      })
      if (reply && sawTool) break
      await sleep(1000)
    }
    check('aw-pi 成员产生真实回复（USTC deepseek-flash）', Boolean(reply), reply ? reply.slice(0, 80) : 'no reply in 120s')
    check('回复内容包含成员信息线索', Boolean(reply && (reply.includes('accept-lead') || reply.includes('awpi-worker') || reply.includes('成员'))))
    check('aw-pi 在当前会话成功调用 list_team_agents', sawTool)

    const after = await api('GET', `/api/health`)
    check('服务在作业后仍健康', after.status === 200)
  }
  catch (err) {
    failed++
    console.log(`  FAIL  异常: ${err instanceof Error ? err.message : String(err)}`)
    console.log(log.slice(-25).join(''))
  }
  finally {
    try { server.kill() } catch { /* ignore */ }
    await sleep(500)
    writeFileSync(logFile, log.join(''))
    if (failed === 0) rmSync(home, { recursive: true, force: true })
    else console.log(`  INFO  失败现场保留: ${home}`)
  }

  console.log(`\nRESULT ${failed === 0 ? 'PASS' : 'FAIL'} ${passed}/${passed + failed}`)
  process.exit(failed === 0 ? 0 : 1)
}

await main()
