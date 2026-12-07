/**
 * dev 构建的导入约定(2026-12-08 发布验收实测的回归):
 *  server 代码对 shared/ 下的 .mjs 模块的**值导入**必须走 `@/` 别名。
 *  dev 构建把这些 .mjs 外置成 `file://` URL(`.ts` 则内联),相对路径的
 *  值导入会被重定位到错误的基准目录 —— `.nuxt/dev/index.mjs` 里解析到盘根下的 shared/…,
 *  dev 实例对任何请求都返回 500。生产构建完全正常,所以单测、生产冒烟、安装版 e2e
 *  全绿也发现不了。shared/ 下 `.ts` 的相对导入会被内联,不受本约定约束。
 *
 *  真启动的 dev 冒烟见 scripts/ci-dev-smoke.mjs;这里是秒级反馈的静态守卫。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'

const REPO = join(import.meta.dirname, '..')
const SOURCE_EXT = /\.(?:ts|mts|js|mjs|vue)$/
/** 说明符 = 若干 `../` 段 + 根目录 `shared/` + 以 .mjs 结尾(逃出 server/ 的才算) */
const RELATIVE_SHARED_MJS = `((?:\\.\\./)+shared/[^'"]+\\.mjs)['"]`
/** `import { x } from '../../shared/config/home.mjs'`:import 后面不是 `type`,说明是运行期值导入 */
const STATIC_VALUE_IMPORT = new RegExp(`^\\s*import\\s+(?!type\\b)[^'"\`;]*?\\bfrom\\s+['"]${RELATIVE_SHARED_MJS}`, 'm')
/** `await import('../../shared/config/home.mjs')` 同样是运行期导入 */
const DYNAMIC_IMPORT = new RegExp(`\\bimport\\(\\s*['"]${RELATIVE_SHARED_MJS}`)

function sources(rel: string): string[] {
  return readdirSync(join(REPO, rel)).flatMap((name) => {
    const child = join(rel, name)
    return statSync(join(REPO, child)).isDirectory() ? sources(child) : SOURCE_EXT.test(child) ? [child] : []
  })
}

test('server 代码对 shared/**/*.mjs 的值导入一律走 @/ 别名(相对路径导入会让 dev 实例 500)', () => {
  const offenders: string[] = []
  for (const file of sources('server')) {
    const text = readFileSync(join(REPO, file), 'utf8')
    if (STATIC_VALUE_IMPORT.test(text) || DYNAMIC_IMPORT.test(text)) offenders.push(file)
  }
  assert.deepEqual(offenders, [], `以下文件用相对路径值导入了 shared/ 下的 .mjs,请改为 '@/shared/…':\n${offenders.join('\n')}`)
})

test('正负样本:只拦 shared .mjs 的相对值导入(静态与动态),不误伤类型导入/.ts/别名/注释', () => {
  const bad = [
    `import { canonicalPath } from '../../shared/config/home.mjs'`,
    `import { a, b } from '../../../../../shared/config/engine.mjs'`,
    `  import foo from "../../../../shared/local-time.mjs"`,
    `const mod = await import('../../shared/config/home.mjs')`,
  ]
  const good = [
    `import type { AepHitlItem } from '../../../../shared/workshop-protocol'`,
    `import { canonicalJson } from '../../../../shared/workshop-protocol'`,
    `import { canonicalPath } from '@/shared/config/home.mjs'`,
    `const homeMod = await import('@/shared/config/home.mjs')`,
    `import { defineEventHandler } from 'h3'`,
    `import { x } from '../services/workshop/aml/shared/index'`,
    `// import { x } from '../../shared/config/home.mjs'`,
  ]
  for (const line of bad) {
    assert.ok(STATIC_VALUE_IMPORT.test(line) || DYNAMIC_IMPORT.test(line), `应判为违规:${line}`)
  }
  for (const line of good) {
    assert.ok(!STATIC_VALUE_IMPORT.test(line) && !DYNAMIC_IMPORT.test(line), `不应误伤:${line}`)
  }
})
