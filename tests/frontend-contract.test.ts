/**
 * 前端契约守卫(2026-11-10 审计 B2/B5)。
 *
 * B2:4 个高危写在开启双人复核时返回 202 `{pending:true, requestId}`,前端旧实现
 *     把它当成功(删节点本地 splice / 读 run.results TypeError / 控制网关静默无操作)。
 * B5:apiFetch 的 401 只抛 ApiError,不像 axios 那样清登录态 + 弹登录框;
 *     65 处调用点在凭据过期时不自愈。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { dirname, join } from 'node:path'
import { setImmediate } from 'node:timers/promises'
import { createGenerator } from 'unocss'
import unoConfig from '../uno.config'
import { isPendingApproval } from '../app/utils/pending-approval'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const read = (rel: string) => readFileSync(join(ROOT, rel), 'utf-8')

test('UnoCSS ignores the Tabler selector prefix without suppressing real icons', async (t) => {
  const warn = t.mock.method(console, 'warn', () => {})
  const uno = await createGenerator(unoConfig)
  const result = await uno.generate(`
    .ant-btn > span[class*="i-tabler"] + span { margin: 0 }
    <span class="i-tabler-search"></span>
  `)

  assert.ok(result.matched.has('i-tabler-search'), 'template icon must generate CSS')
  assert.ok(result.matched.has('i-tabler-message-plus'), 'safelisted icon must generate CSS')
  assert.match(result.css, /data:image\/svg\+xml/)
  assert.deepEqual(warn.mock.calls.map(call => call.arguments), [])
})

test('the built device fallback uses public URLs without bundling duplicate models', async (t) => {
  // pnpm exposes Vite through Nuxt, not as a root dependency.
  const require = createRequire(import.meta.url)
  const nuxtRequire = createRequire(require.resolve('nuxt/package.json'))
  const { build } = await import(pathToFileURL(nuxtRequire.resolve('vite')).href)
  const { output } = await build({
    root: ROOT,
    configFile: false,
    logLevel: 'silent',
    plugins: [{
      name: 'mock-auth-session',
      resolveId: (id: string) => id === '~/utils/auth-session' ? '\0mock-auth-session' : null,
      load: (id: string) => id === '\0mock-auth-session' ? 'export const readAuthToken = () => null' : null,
    }],
    build: {
      write: false,
      copyPublicDir: false,
      rolldownOptions: {
        input: join(ROOT, 'app/composables/workshop/useCharacterAssets.ts'),
        preserveEntrySignatures: 'strict',
      },
    },
  }) as { output: { type: string, fileName: string, code?: string }[] }

  const code = output.find(item => item.type === 'chunk')?.code
  assert.ok(code)
  t.mock.method(globalThis, 'fetch', async () => new Response('unavailable', { status: 503 }))
  const { useCharacterAssets } = await import(`data:text/javascript;base64,${Buffer.from(code).toString('base64')}`)
  const store = useCharacterAssets() as { loaded: boolean, models: { id: string, file: string }[] }
  await setImmediate()
  assert.equal(store.loaded, true)
  const urls = store.models.filter(model => model.id.startsWith('dev-folder-')).map(model => model.file).sort()
  const expected = readdirSync(join(ROOT, 'public/assets/game/devices'))
    .filter(file => file.endsWith('.glb')).map(file => `/assets/game/devices/${file}`).sort()
  assert.deepEqual(urls, expected)
  assert.ok(!output.some(item => item.fileName.endsWith('.glb')), 'device models already ship in public/')
})

test('B2: isPendingApproval 只认显式 pending===true', () => {
  assert.equal(isPendingApproval({ pending: true, requestId: 'ap-1' }), true)
  assert.equal(isPendingApproval({ pending: false }), false)
  assert.equal(isPendingApproval({ pending: 'true' }), false, '字符串真值不算(防契约漂移)')
  assert.equal(isPendingApproval({ results: [] }), false)
  assert.equal(isPendingApproval(null), false)
  assert.equal(isPendingApproval(undefined), false)
  assert.equal(isPendingApproval([]), false)
})

test('B2: 四个 202 端点消费点都判 pending,不再当成功', () => {
  const stream = read('app/composables/workshop/useDcwStream.ts')
  // removeNode / startStop / rollbackOptimization 三处
  const rejectCalls = stream.match(/rejectPending\(data\)/g) ?? []
  assert.ok(rejectCalls.length >= 3, `useDcwStream 必须有 ≥3 处 pending 判定,实际 ${rejectCalls.length}`)
  assert.match(stream, /function rejectPending/, '统一判定函数缺失')
  assert.match(stream, /APPROVAL_PENDING/, '待批核必须以可读错误上抛,不能静默成功')

  const recipes = read('app/pages/dcw/composables/useDcwRecipes.ts')
  assert.match(recipes, /isPendingApproval\(run\)/, '整批下发必须先判 pending,否则读 run.results 会 TypeError')
})

test('B5: apiFetch 与 axios 共用 401 收尾，浏览器凭据由 HttpOnly session 承载', () => {
  const client = read('app/composables/workshop/apiClient.ts')
  assert.match(client, /handleAuthExpired\(requestRevision\)/, 'apiFetch 401 必须触发统一收尾')
  assert.match(client, /readAuthToken\(\)/, 'apiFetch 必须与显式 API token 读取同源')

  const http = read('app/plugins/http.ts')
  assert.match(http, /handleAuthExpired\(requestRevision\)/, 'axios 侧应复用同一收尾(避免两份实现漂移)')
  assert.match(http, /readAuthToken\(\)/, 'axios 侧应复用显式 API token 读取')
  assert.match(http, /authorizationHeaderToken\(cfg\?\.headers\)/, '401 重试比较必须取请求头 token 值,不能比较 AxiosHeaders#toString()')
  assert.ok(!/Authorization\?\.toString\(\)/.test(http), 'AxiosHeaders#toString() 返回 "Authorization: Bearer ...", 会导致死 token 被重放')

  const util = read('app/utils/auth-session.ts')
  const apiToken = read('app/utils/api-token.ts')
  assert.doesNotMatch(util, /localStorage\.getItem\(['"]aw\.token['"]\)/, '浏览器长期 Bearer 不得从 localStorage 恢复')
  assert.match(apiToken, /__awApiToken/, '显式 API token 只能驻留内存')
  assert.match(util, /requestRevision !== sessionRevision\(\)/, '旧请求不能踢掉新会话')
  assert.match(util, /if \(!user\.isLoggedIn && !readAuthToken\(\)\) return/, '匿名访问不得误报过期')
  assert.match(util, /openLogin\('expired'\)/, '401 收尾必须给登录入口')
})

test('R53: 前端接口契约与发送/超时边界修复不回退', () => {
  const modal = read('app/components/dcw/DcwRecipeEditModal.vue')
  assert.match(modal, /apiFetch<Array<\{ id: string, name: string \}>>/, 'channels 接口 data 是数组,不能按 {channels} 解包')
  assert.ok(!/chans\.channels/.test(modal), '频道下拉不得再读不存在的 channels 字段')

  const api = read('app/composables/workshop/useWorkshopApi.ts')
  assert.match(api, /listScheduleRuns:[^\n]*\{ limit \}/, 'limit 必须直接作为 axios params 传入')
  assert.match(api, /getTask:[^\n]*\n[^\n]*\{ channelId \}/, 'channelId 必须直接作为 axios params 传入')
  assert.ok(!/params: \{ (?:limit|channelId) \}/.test(api), '不得双层包裹 { params: { params: ... } }')

  const client = read('app/composables/workshop/apiClient.ts')
  assert.match(client, /timeoutMs\?: number/, 'apiFetch 必须允许调用方覆盖超时上限')
  assert.match(client, /AbortSignal\.timeout\(timeoutMs \?\?/, '单请求超时应采用调用方 timeoutMs')
  const composerTools = read('app/composables/workshop/useSessionComposerTools.ts')
  assert.match(composerTools, /timeoutMs: command === 'compact' \? COMPACT_REQUEST_TIMEOUT_MS : undefined/, 'compact 必须把 630s 超时传给 apiFetch')

  const chat = read('app/composables/workshop/useSessionChat.ts')
  assert.match(chat, /await Promise\.all\(\[loadMessages\(\), loadTasks\(\)\]\)\s*\n\s*pendingSend = null/, '刷新成功后才清幂等键,避免重试重复发消息')
  assert.match(chat, /stopPollOnAuthError/, '轮询遇到 401 必须停止,避免重复登录提示')
  assert.match(chat, /if \(!sent\.sent\) return false/, '未真正发送时不得清掉被中断回合的续跑标记(向 Agent 续跑成功时 human=false,不能用 human 判断)')
  assert.match(chat, /return \{ human: !res\.data\?\.toAgentId, sent: true \}/, 'sendMessage 必须显式区分“是否已发送”与“是否发给人类”')

  const narrow = read('app/stores/workshop/narrow-fetch.ts')
  assert.match(narrow, /httpStatusOf/, 'narrowFetch 必须复用统一 HTTP 状态提取并识别 401')
  assert.match(narrow, /handleAuthExpired\(requestRevision\)/, 'narrowFetch 遇到 401 必须走统一登录收尾')

  const proxy = read('server/api/plugins/[name]/[...path].ts')
  assert.match(proxy, /if \(err instanceof AppError\)/, '插件代理鉴权失败必须保留 AppError 的 401/403 语义')
  assert.ok(!/statusMessage: `插件路由处理失败\(\$\{name\}\): \$\{reason\}`/.test(proxy), '插件代理不得把原始异常 reason 透给调用方')
})

test('B3: 会话清单用 Summary 类型(列表只回 4 字段),详情才用完整 brief', () => {
  const api = read('app/composables/workshop/useWorkshopApi.ts')
  assert.match(api, /interface ChannelSessionSummaryDto/, '必须拆出列表行类型')
  assert.match(api, /listChannelSessions: \(id: string\) => http\.get<\{ data: ChannelSessionSummaryDto\[\] \}>/, '列表必须用 Summary 类型')
})

test('B4: /workshop/plugins 已收口信封,前端不再双形状兼容', () => {
  const srv = read('server/api/workshop/plugins/index.get.ts')
  assert.match(srv, /defineApiHandler/, '端点必须走统一信封')
  assert.ok(!/defineEventHandler/.test(srv), '不得保留裸 defineEventHandler')

  const admin = read('app/composables/workshop/usePluginAdmin.ts')
  assert.ok(!/res\?\.plugins \?\?/.test(admin), '不得再保留非信封兜底分支')
  const page = read('app/pages/plugins/index.vue')
  assert.match(page, /d\.data\?\.plugins/, '消费方必须读信封的 data')
})

test('H10/H9: agent.block 前端面与文本孪生同组可见 + 组件侧载荷防御', () => {
  const store = read('app/stores/workshop/events.ts')
  assert.match(
    store,
    /messages: \[[^\]]*'agent\.block'[^\]]*\]/,
    '「消息」过滤必须收录 agent.block(与文本孪生 agent.status.message 同组,过滤面不对称=工具帧消失)',
  )
  const tool = read('app/components/workshop/blocks/ClusterTool.vue')
  assert.match(tool, /isAgentToolBlock\(/, '结构块渲染前必须过 isAgentToolBlock(回放路径载荷原样进组件)')
  assert.match(tool, /#shared\/agent-blocks/, '防御判别必须从 shared 协议模块导入(与服务端同源)')
})

test('W1: console「新建并挂载」把 workspaceId 随创建提交,不再二次挂载', () => {
  // 服务端对缺省的 POST /api/workshop/channels 会把频道挂到 owner 的默认工作区;
  // 前端若先建再补挂,频道会同时出现在默认区与目标区(多工作区用户必现串区)。
  const modal = read('app/components/workshop/session-list/MountChannelModal.vue')
  assert.match(modal, /lineId: integrated\.value \? lineId\.value : undefined/, '通用模式不可携带上一次的产线')
  assert.match(modal, /if \(request !== requestId\) return/, '迟到的产线列表不能覆盖新工作区')
  assert.match(modal, /workspaceId: props\.wsId/, '创建请求必须携带当前 workspaceId')
  assert.ok(!/wsStore\.mountChannel\(/.test(modal), '创建后不得再发第二次挂载请求')
  const store = read('app/stores/workshop/workspaces.ts')
  assert.ok(!/async mountChannel\(/.test(store), '二次挂载入口必须移除(防止串区回归)')
  const api = read('app/composables/workshop/useWorkshopApi.ts')
  assert.match(api, /createChannel: \(body: \{[^}]*workspaceId\?: string/, 'createChannel 入参类型必须声明 workspaceId')
})
