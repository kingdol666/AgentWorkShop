import test from 'node:test'
import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { load } from 'js-yaml'

const ROOT = join(fileURLToPath(new URL('..', import.meta.url)))
const read = (rel: string) => readFileSync(join(ROOT, rel), 'utf8')

test('SSR theme emits the same dark class that the client plugin toggles', () => {
  const app = read('app/app.vue')
  assert.match(app, /htmlAttrs:[\s\S]*?\bclass['"]?\s*:/, 'SSR htmlAttrs must include a theme class')
  assert.match(app, /store\.isDark \? ['"]dark['"]/, 'SSR class must derive from the cookie-backed store')
})

test('dashboard and Town release DAQ/DCW feed references on unmount', () => {
  const dashboard = read('app/pages/index.vue')
  assert.match(dashboard, /const releaseDaq = daq\.ensureWsFeed\(\)/)
  assert.match(dashboard, /const releaseDcw = dcw\.ensureWsFeed\(\)/)
  assert.match(dashboard, /onCleanup\(\(\) => \{[\s\S]*?releaseDaq\(\)[\s\S]*?releaseDcw\(\)/)
  const town = read('app/composables/workshop/town/useTownRailData.ts')
  assert.match(town, /releaseDaqFeed = daq\.ensureWsFeed\(\)/)
  assert.match(town, /releaseDcwFeed = dcw\.ensureWsFeed\(\)/)
  assert.match(town, /releaseDaqFeed\?\.\(\)[\s\S]*releaseDcwFeed\?\.\(\)/)
})

test('组件不在 setup 顶层启动定时器(dev 下会让 SSR 直接 500)', () => {
  // Nuxt dev 把 setInterval/setTimeout 换成 compat 实现:服务端渲染路径上一旦调用就抛错。
  // 2026-12-08 实测:仪表盘告警队列在 setup 顶层起 30s 定时器,`pnpm dev` 的首页 SSR 返回 500;
  // 生产构建不受影响,所以只有 dev 冒烟/本静态守卫能发现。定时器必须在 onMounted 等客户端钩子里启动。
  const offenders: string[] = []
  const visit = (dir: string) => {
    for (const entry of readdirSync(join(ROOT, dir), { withFileTypes: true })) {
      const rel = `${dir}/${entry.name}`
      if (entry.isDirectory()) {
        visit(rel)
        continue
      }
      if (!entry.name.endsWith('.vue')) continue
      read(rel).split(/\r?\n/).forEach((line, index) => {
        if (/^(?:const|let|var)\s+\w+\s*=\s*set(?:Interval|Timeout)\(|^set(?:Interval|Timeout)\(/.test(line)) {
          offenders.push(`${rel}:${index + 1} ${line.trim()}`)
        }
      })
    }
  }
  visit('app')
  assert.deepEqual(offenders, [], `以下定时器在 setup 顶层启动,请移入 onMounted:\n${offenders.join('\n')}`)
  // 回归点:仪表盘告警队列的 30s 定时器只在挂载后启动
  const alarmQueue = read('app/components/dashboard/DashboardAlarmQueue.vue')
  assert.match(alarmQueue, /onMounted\(\(\) => \{\s*\n\s*ageTimer = setInterval\(/)
})

test('CI workflow parses as YAML and runs every required quality gate', () => {
  const ci = read('.github/workflows/ci.yml')
  // 先按 YAML 解析再断言:步骤名里未加引号的「冒号+空格」会让整个工作流启动失败(一条作业都不跑),
  // 而按文本匹配照样能通过 —— 2026-12-08 发布提交上实测。
  const workflow = load(ci) as { jobs?: Record<string, { steps?: Array<{ run?: string }> }> }
  const runs = Object.values(workflow.jobs ?? {}).flatMap(job => (job.steps ?? []).map(step => step.run ?? ''))
  assert.ok(runs.length > 0, 'CI 工作流应包含至少一个 run 步骤')
  for (const command of ['i18n:check', 'check:cssvars', 'frontend-lifecycle-contract', 'test:unit', 'test:boot-smoke', 'test:dev-smoke']) {
    assert.ok(runs.some(run => run.includes(`pnpm run ${command}`)), `${command} must be a CI gate`)
  }
})

test('memory mode pane: visible failures, loading state between channels, rollback after a failed save', () => {
  const pane = read('app/components/settings/MemoryKnowledgePane.vue')
  // loadMode 有 try/catch,失败可见,且不把上一个频道的值冒充当前频道
  assert.match(pane, /async function loadMode\(\): Promise<void> \{\s*\n\s*if \(!channelId\.value\) return\s*\n\s*const seq = \+\+modeSeq/)
  assert.match(pane, /catch \(err\) \{[\s\S]*?modeError\.value = apiErrorMessage\(err\)/)
  assert.match(pane, /role="alert"\s*>\s*\{\{ modeError \}\}/)
  // 换频道的加载期与读取失败后:单选不得显示旧值(未知/加载态下无选中)
  assert.match(pane, /const modeKnown = ref\(false\)/)
  assert.match(pane, /:checked="modeKnown && !modeLoading && mode === option"/)
  assert.match(pane, /:disabled="loading \|\| saving \|\| modeLoading \|\| !channelId"/)
  // 保存失败回滚到已持久化值(含「是否已知」:读取失败后的显式选择被拒时,不得把旧值标成已知)
  assert.match(pane, /const previous = mode\.value\s*\n\s*const wasKnown = modeKnown\.value\s*\n\s*\/\/ 乐观点亮单选/)
  assert.match(pane, /catch \(err\) \{[\s\S]*?mode\.value = previous\s*\n\s*modeKnown\.value = wasKnown/)
  // 保存期间可以切频道:请求发给发起时的频道,结果只写回它所属的频道,不改写当前频道的显示;
  // 并作废保存期间发出的同频道读取(它可能读到保存前的旧值)
  assert.match(pane, /async function save\(next: typeof mode\.value\): Promise<void> \{\s*\n\s*const channel = channelId\.value/)
  assert.match(pane, /encodeURIComponent\(channel\)\}\/memory-access-mode`, \{\s*\n\s*method: 'PATCH'/)
  assert.match(pane, /await call\(`\/api\/workshop\/channels\/\$\{encodeURIComponent\(channel\)\}\/memory-access-mode`[\s\S]*?if \(channel !== channelId\.value\) return/)
  assert.match(pane, /modeSeq\+\+/)
})

test('workspace display settings fetch lazily when the popover opens, not on every card mount', () => {
  const settings = read('app/components/workshop/workbench/WorkspaceDisplaySettings.vue')
  assert.match(settings, /if \(!fetched\.value && userStore\.user\?\.id\) void load\(\)/)
  assert.match(settings, /showSettings/)
  // 不再挂载即拉取(总览页 N 张卡片 = N 次 GET 的 N+1)
  assert.doesNotMatch(settings, /onMounted\(\(\) => mounted\.value = true\)/)
  assert.doesNotMatch(settings, /onMounted[\s\S]*?void load\(\)/)
})

test('scoped chat drafts are bounded and abandoned scopes release their entries', () => {
  const drafts = read('app/composables/workshop/useScopedChatDraft.ts')
  assert.match(drafts, /CHAT_DRAFT_SCOPES_CAP = 30/)
  assert.match(drafts, /while \(drafts\.size > CHAT_DRAFT_SCOPES_CAP/)
  // 迁移即抛弃:旧作用域条目删除后写入新作用域
  assert.match(drafts, /export function moveChatDraftScope/)
  assert.match(drafts, /drafts\.delete\(from\)/)
})

test('session chat view toasts go through i18n; unused accent keys are gone', () => {
  const view = read('app/components/workshop/session-chat/SessionChatView.vue')
  assert.match(view, /t\('sessionChat\.taskTitleRequired'\)/)
  assert.match(view, /t\('sessionChat\.taskDispatched'\)/)
  assert.match(view, /result\.human \? t\('sessionChat\.sentToSession'\) : t\('sessionChat\.sentToAgent'\)/)
  for (const raw of ['任务标题不能为空', '任务已下发到当前会话', '已发送到会话', '已发送给 Agent']) {
    assert.ok(!view.includes(`'${raw}'`), `raw toast string must go through t(): ${raw}`)
  }
  for (const locale of ['i18n/locales/en.ts', 'i18n/locales/zh-CN.ts']) {
    const source = read(locale)
    assert.ok(!source.includes('accentApplied'), `${locale} must drop the unused accentApplied key`)
    assert.ok(!source.includes('accentReset:'), `${locale} must drop the unused accentReset key`)
    assert.ok(!source.includes('accentResetAction'), `${locale} must drop the unused accentResetAction key`)
    assert.match(source, /sessionChat: \{/)
  }
  assert.match(read('i18n/locales/zh-CN.ts'), /sessionChat: \{\s*\n\s*taskTitleRequired: '首行是任务标题，不能为空'/)
  assert.match(read('i18n/locales/en.ts'), /taskDispatched: 'Task dispatched to this session'/)
})
