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
  assert.match(dashboard, /releaseDaqFeed = daq\.ensureWsFeed\(\)/)
  assert.match(dashboard, /releaseDaqFeed\?\.\(\)/)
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
