/**
 * locale 消息语法护栏（2026-11-29）。
 *
 * vue-i18n 的 message format 把 `@` 当作「链接消息」前缀：值里出现裸 `@`
 * （如 `'消息投给 @ 某成员'`）会让编译器在**首次 t() 时**抛 SyntaxError，
 * 表现为该组件 setup/render 直接失败、整块页面空白（实测：会话页整页不渲染，
 * 控制台只有 `SyntaxError: 10` —— 生产构建把错误码当 message）。
 *
 * 正确写法是字面量插值 `{'@'}`（仓库既有 20+ 处同款）。本测试静态扫描两份
 * locale，禁止剔除 `{'@'}` 之后仍残留的 `@`。
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'

const root = dirname(dirname(fileURLToPath(import.meta.url)))

/** 单行字符串值（单引号/双引号/反引号）；注释与键名不含引号，天然被排除 */
const STRING_VALUE = /(?:^|\s)(?:'([^']*)'|"([^"]*)"|`([^`]*)`)\s*,?\s*$/

function offenders(file: string): Array<{ line: number, text: string }> {
  const lines = readFileSync(join(root, file), 'utf8').split(/\r?\n/)
  const out: Array<{ line: number, text: string }> = []
  lines.forEach((line, index) => {
    const trimmed = line.trim()
    if (!trimmed || trimmed.startsWith('//') || trimmed.startsWith('*') || trimmed.startsWith('/*')) return
    const match = STRING_VALUE.exec(trimmed)
    if (!match) return
    const value = match[1] ?? match[2] ?? match[3] ?? ''
    // 去掉合法的字面量 @ 插值后再检查
    const remaining = value.replace(/\{'@'\}/g, '')
    if (remaining.includes('@')) out.push({ line: index + 1, text: trimmed.slice(0, 160) })
  })
  return out
}

test('locale message values escape @ as {\'@\'} (vue-i18n linked-message syntax)', () => {
  for (const file of ['i18n/locales/zh-CN.ts', 'i18n/locales/en.ts']) {
    const bad = offenders(file)
    assert.deepEqual(bad, [], `${file} 存在未转义的 @（会触发 intlify 解析错误）:\n${bad.map(b => `${b.line}: ${b.text}`).join('\n')}`)
  }
})
