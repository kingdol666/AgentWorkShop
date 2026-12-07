import test from 'node:test'
import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = join(fileURLToPath(new URL('..', import.meta.url)))
const read = (rel: string) => readFileSync(join(ROOT, rel), 'utf8')

test('SSR theme emits the same dark class that the client plugin toggles', () => {
  const app = read('app/app.vue')
  assert.match(app, /htmlAttrs:[\s\S]*class:/, 'SSR htmlAttrs must include a theme class')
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

test('CI runs every required static and responsive quality gate', () => {
  const ci = read('.github/workflows/ci.yml')
  for (const command of ['i18n:check', 'check:cssvars', 'frontend-lifecycle-contract', 'test:boot-smoke', 'test:dev-smoke']) {
    assert.match(ci, new RegExp(`pnpm run ${command}`), `${command} must be a CI gate`)
  }
})
