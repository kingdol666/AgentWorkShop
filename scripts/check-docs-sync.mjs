/**
 * check-docs-sync.mjs —— 文档一致性守卫(离线,不依赖服务器)
 * ------------------------------------------------------------
 * VitePress 的 CLI / 插件 / SDK 页面直接引用 docs/ 下的中英文指南。
 * 本脚本检查引用目标、中英结构、导航链接和已知陈旧断言。
 *
 * 用法:node scripts/check-docs-sync.mjs
 * 退出:0 全过 / 1 有失败
 */
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const ROOT = resolve(HERE, '..')

let pass = 0
let fail = 0

const ok = (msg) => {
  pass++
  console.log(`  \u2714 ${msg}`)
}
const bad = (msg) => {
  fail++
  console.log(`  \u2716 ${msg}`)
}
const section = t => console.log(`\n${t}`)

const read = (rel) => {
  const p = join(ROOT, rel)
  if (!existsSync(p)) return null
  // 统一换行,避免 CRLF/LF 差异造成假失败
  return readFileSync(p, 'utf8').replace(/\r\n/g, '\n')
}

/** 唯一事实源 → 保留原路由的 VitePress 页面 */
const INCLUDE_PAIRS = [
  ['docs/cli.md', 'docs/site/cli/index.md'],
  ['docs/cli.en.md', 'docs/site/en/cli/index.md'],
  ['docs/plugins.md', 'docs/site/plugins/guide.md'],
  ['docs/plugins.en.md', 'docs/site/en/plugins/guide.md'],
  ['docs/sdk.md', 'docs/site/sdk/guide.md'],
  ['docs/sdk.en.md', 'docs/site/en/sdk/guide.md'],
]

const CANONICAL_BY_PAGE = new Map(INCLUDE_PAIRS.map(([src, page]) => [page, src]))
const sourceForPage = page => CANONICAL_BY_PAGE.get(page) ?? page

/** 中英页面配对(标题结构必须同构) */
const LANG_PAIRS = [
  ['docs/site/cli/index.md', 'docs/site/en/cli/index.md'],
  ['docs/site/plugins/guide.md', 'docs/site/en/plugins/guide.md'],
  ['docs/site/plugins/index.md', 'docs/site/en/plugins/index.md'],
  ['docs/site/plugins/lifecycle.md', 'docs/site/en/plugins/lifecycle.md'],
  ['docs/site/plugins/example.md', 'docs/site/en/plugins/example.md'],
  ['docs/site/sdk/guide.md', 'docs/site/en/sdk/guide.md'],
  ['docs/site/sdk/index.md', 'docs/site/en/sdk/index.md'],
  ['docs/site/sdk/context.md', 'docs/site/en/sdk/context.md'],
  ['docs/site/sdk/lifecycle.md', 'docs/site/en/sdk/lifecycle.md'],
  ['docs/site/sdk/client.md', 'docs/site/en/sdk/client.md'],
  ['docs/site/sdk/api-client.md', 'docs/site/en/sdk/api-client.md'],
  ['docs/site/guide/getting-started.md', 'docs/site/en/guide/getting-started.md'],
  ['docs/site/guide/configuration.md', 'docs/site/en/guide/configuration.md'],
  ['docs/site/guide/daq-protocols.md', 'docs/site/en/guide/daq-protocols.md'],
  ['docs/site/guide/line-integration.md', 'docs/site/en/guide/line-integration.md'],
  ['docs/site/guide/dcw-read-write.md', 'docs/site/en/guide/dcw-read-write.md'],
  ['docs/site/guide/hitl.md', 'docs/site/en/guide/hitl.md'],
  ['docs/site/guide/recipe-versions.md', 'docs/site/en/guide/recipe-versions.md'],
  ['docs/site/guide/memory-lifecycle.md', 'docs/site/en/guide/memory-lifecycle.md'],
  ['docs/site/guide/multi-harness.md', 'docs/site/en/guide/multi-harness.md'],
  ['docs/site/guide/aml.md', 'docs/site/en/guide/aml.md'],
  ['docs/site/guide/line-permissions.md', 'docs/site/en/guide/line-permissions.md'],
  ['docs/site/guide/connection-protocol.md', 'docs/site/en/guide/connection-protocol.md'],
  ['docs/site/guide/channels-sessions.md', 'docs/site/en/guide/channels-sessions.md'],
  ['docs/site/guide/projects.md', 'docs/site/en/guide/projects.md'],
  ['docs/site/guide/rsi.md', 'docs/site/en/guide/rsi.md'],
  ['docs/site/guide/first-session.md', 'docs/site/en/guide/first-session.md'],
  ['docs/site/guide/license.md', 'docs/site/en/guide/license.md'],
  ['docs/site/guide/custom-api.md', 'docs/site/en/guide/custom-api.md'],
  ['docs/site/guide/storage.md', 'docs/site/en/guide/storage.md'],
  ['docs/site/guide/tuning-history.md', 'docs/site/en/guide/tuning-history.md'],
]

/** 已知陈旧/错误断言(曾在文档里真实出现过,禁止回归) */
const BANNED = [
  { re: /73\s*(个)?\s*(设置项|settings)/i, why: '设置项数早已是 98(config.yml 有 79 个键,73 对不上任何东西)' },
  { re: /(?<!\d)18\s*个设置项/, why: 'aw config list 实际打印 98 行(注意数字边界:118 含「18」子串,不得误伤)' },
  { re: /6\s*(个)?\s*(执行引擎|engines?)/i, why: '执行引擎是 14 个,不是 6 个' },
  { re: /kv\.reset\s*\(/, why: 'ctx.kv 没有 reset()(只有 get/set/all/bump),示例会 TypeError' },
  { re: /npx\s+-p\s+agentworkshop\s+doctor/, why: 'package.json 只有 aw / agentworkshop 两个 bin,没有 doctor' },
  { re: /nuxt prepare/, why: 'package.json 没有 nuxt prepare 脚本' },
  { re: /不落全局/, why: 'npx/aw start 都会 bootstrap ~/.AgentWorkShop,并非零残留' },
  { re: /-webkit-backdrop-filter/, why: '手写该前缀会让压缩器只输出前缀版;Chromium 152 已不支持 → 玻璃整体失效' },
  { re: /AW_MESSAGES_RETENTION_D/, why: '不是已声明的 env 别名,envOverridesFromEnv 读不到' },
  // 以下四条由独立对抗式复核(逐条对照代码抽样)发现,补进黑名单防回归
  { re: /driverAvailability(?!\()/, why: 'GET /api/workshop/daq 的响应键是 driverAvailable(driverAvailability 只是 controller 方法名)' },
  { re: /0\.7\.9/, why: 'config.yml 的 app.version 已随版本更新;且它本就不是权威值(package.json 才是)' },
  { re: /(修改|改动|编辑)插件(代码|源码|文件)[^。\n]{0,24}热重载/, why: '宿主只监视 plugins-state.json,没有插件目录 watcher —— 改源码本身不触发热重载' },
  { re: /Array\.isArray\(\s*await\s+[\w.]*lines\.list\(\)/, why: 'GET /api/workshop/dcw/lines 返回 { lines, states },不是数组,该判断恒为 false' },
]

section('[1/6] 站点路由直接引用唯一事实源')
for (const [src, page] of INCLUDE_PAIRS) {
  const body = read(src)
  const stub = read(page)
  const target = relative(dirname(join(ROOT, page)), join(ROOT, src)).split(sep).join('/')
  const include = `<!--@include: ${target}-->`
  if (!body?.trim()) bad(`${src} 不存在或为空`)
  else if (stub?.replace(/\n$/, '') !== include) bad(`${page} 必须只包含 ${include}`)
  else ok(`${page} → ${src}`)
}

section('[2/6] 中英页面同构(标题层级序列 + 代码块数)')
const headings = md => (md.match(/^#{1,4} .+$/gm) ?? []).map(h => h.match(/^#+/)[0].length)
const fences = md => Math.floor((md.match(/^```/gm) ?? []).length / 2)
for (const [zh, en] of LANG_PAIRS) {
  const a = read(sourceForPage(zh))
  const b = read(sourceForPage(en))
  if (a === null || b === null) {
    bad(`${zh} 或 ${en} 缺失`)
    continue
  }
  const ha = headings(a)
  const hb = headings(b)
  const fa = fences(a)
  const fb = fences(b)
  const problems = []
  if (ha.length !== hb.length) problems.push(`标题数 ${ha.length} vs ${hb.length}`)
  else if (ha.join(',') !== hb.join(',')) problems.push(`标题层级序列不同 [${ha.join(',')}] vs [${hb.join(',')}]`)
  if (fa !== fb) problems.push(`代码块数 ${fa} vs ${fb}`)
  if (problems.length) bad(`${en} 与中文页不同构:${problems.join(';')}`)
  else ok(`${en} 与中文页同构(${ha.length} 个标题 / ${fa} 个代码块)`)
}

section('[3/6] 已知陈旧/错误断言不得回归')
const checkedSources = new Set(LANG_PAIRS.flat().map(sourceForPage))
const scanFiles = []
const walk = (rel) => {
  const md = read(rel)
  if (md !== null) scanFiles.push([rel, md])
}
for (const src of checkedSources) walk(src)
walk('README.md')
walk('README-zh.md')
walk('docs/site/index.md')
walk('docs/site/en/index.md')
walk('docs/site/.vitepress/theme/custom.css')
walk('docs/aml.md')
walk('docs/tui.md')

for (const { re, why } of BANNED) {
  const hits = []
  for (const [file, rawText] of scanFiles) {
    // CSS 注释里会**解释**这些禁用写法(例如说明为什么不能手写 webkit 前缀),
    // 那是文档而非用法,先剥掉再扫,否则守卫会被自己的说明文字触发。
    const text = file.endsWith('.css') ? rawText.replace(/\/\*[\s\S]*?\*\//g, '') : rawText
    text.split('\n').forEach((line, i) => {
      if (re.test(line)) hits.push(`${file}:${i + 1}`)
    })
  }
  if (hits.length) bad(`${re} 仍出现 ${hits.length} 处 —— ${why}\n      ${hits.slice(0, 4).join('  ')}`)
  else ok(`无 ${re}`)
}

section('[3b/6] 站点配置与新增页面存在性')
for (const f of ['docs/site/guide/aml.md', 'docs/site/en/guide/aml.md', 'docs/site/guide/line-integration.md', 'docs/site/en/guide/line-integration.md', 'docs/site/guide/connection-protocol.md', 'docs/site/en/guide/connection-protocol.md', 'docs/site/guide/custom-api.md', 'docs/site/en/guide/custom-api.md', 'docs/site/guide/storage.md', 'docs/site/en/guide/storage.md']) {
  if (existsSync(join(ROOT, f))) ok(`${f} 存在`)
  else bad(`${f} 缺失(导航已指向它)`)
}
const cfg = read('docs/site/.vitepress/config.mts') ?? ''
for (const [needle, why] of [['/guide/aml', '中文侧栏缺少 AML 条目'], ['/en/guide/aml', '英文侧栏缺少 AML 条目'], ['/guide/connection-protocol', '中文侧栏缺少连接协议条目'], ['/en/guide/connection-protocol', '英文侧栏缺少连接协议条目'], ['/guide/custom-api', '中文侧栏缺少自定义 API 指南'], ['/en/guide/custom-api', '英文侧栏缺少自定义 API 指南'], ['/guide/storage', '中文侧栏缺少数据持久化与存储指南'], ['/en/guide/storage', '英文侧栏缺少数据持久化与存储指南']]) {
  if (cfg.includes(needle)) ok(`config.mts 含 ${needle}`)
  else bad(`config.mts 缺 ${needle} —— ${why}`)
}
const wf = read('.github/workflows/deploy-docs.yml') ?? ''
const DEPLOY_INPUTS = ['docs/site/**', ...INCLUDE_PAIRS.map(([src]) => src), 'scripts/check-docs-sync.mjs', '.github/workflows/deploy-docs.yml']
for (const path of DEPLOY_INPUTS) {
  if (wf.split('\n').some(line => line.trim() === `- '${path}'`)) ok(`文档部署触发路径包含 ${path}`)
  else bad(`文档部署缺少触发路径 ${path}`)
}
for (const [, page] of INCLUDE_PAIRS) {
  const route = page.slice('docs/site'.length).replace(/(?:index)?\.md$/, '')
  if (cfg.includes(`link: '${route}'`)) ok(`站点导航链接 ${route}`)
  else bad(`站点导航缺少链接 ${route} (${page})`)
}
// 正文链接由 VitePress 构建按站点路由校验(包括展开后的引用)。

section('[4/6] 文档里宣称的版本号必须等于 package.json')
// 文档里写死的"当前版本"是最容易腐烂的一类断言:发版时没人记得改,
// 读者据此判断自己装的是不是最新版。这里把四处声明与 package.json 对齐。
// ⚠️ 间距上限必须放宽:zh 的 CLI 手册是表格行("| 当前版本 | `0.7.36` |"),
// 「当前版本」与数字之间隔着 ` | \`` 这类字符;SDK 指南的间距约 31–50 字符。
// 早先的 12 字符上限让 4 条断言里有 3 条**空过**(报"未硬编码"却其实写着版本号)——
// 守卫给假信心,由对抗式复核发现。
{
  const pkgVersion = JSON.parse(read('package.json') ?? '{}').version
  const GAP = '[^0-9]{0,60}'
  const VERSION_CLAIMS = [
    ['docs/cli.md', new RegExp(`当前版本${GAP}([0-9]+\\.[0-9]+\\.[0-9]+)`)],
    ['docs/cli.en.md', new RegExp(`current version${GAP}([0-9]+\\.[0-9]+\\.[0-9]+)`, 'i')],
    ['docs/sdk.md', new RegExp(`npm\\s*包版本${GAP}([0-9]+\\.[0-9]+\\.[0-9]+)`)],
    ['docs/sdk.en.md', new RegExp(`npm package version${GAP}([0-9]+\\.[0-9]+\\.[0-9]+)`, 'i')],
    // 插件开发指南开头也写死了“本文档对应当前版本 vX.Y.Z”，发布时一并校验。
    ['docs/plugins.md', new RegExp(`对应当前版本${GAP}([0-9]+\\.[0-9]+\\.[0-9]+)`)],
    ['docs/plugins.en.md', new RegExp(`describes${GAP}v([0-9]+\\.[0-9]+\\.[0-9]+)`, 'i')],
  ]
  for (const [file, re] of VERSION_CLAIMS) {
    const text = read(file)
    if (text === null) {
      bad(`${file} 不存在`)
      continue
    }
    const m = re.exec(text)
    if (!m) {
      // 匹配不到必须算失败:否则措辞一改断言就静默空过(这正是先前的问题)
      bad(`${file} 未匹配到「当前版本 + 版本号」—— 声明被删就该同步改本守卫,措辞改了更不该放过`)
      continue
    }
    if (m[1] === pkgVersion) ok(`${file} 版本声明 = ${m[1]} = package.json`)
    else bad(`${file} 版本声明为 ${m[1]},而 package.json 是 ${pkgVersion} —— 发版时漏改`)
  }

  // 版本锁定示例也必须指向**已发布**的版本:0.7.35 只在 git 里存在、从未推到 npm,
  // 文档却给过 `npx agentworkshop@0.7.35 start` —— 那条命令执行时必然 "No matching version"。
  for (const [file] of VERSION_CLAIMS) {
    const text = read(file)
    if (text === null) continue
    const pins = [...text.matchAll(/agentworkshop@([0-9]+\.[0-9]+\.[0-9]+)/g)].map(x => x[1])
    const stale = [...new Set(pins.filter(v => v !== pkgVersion))]
    if (!pins.length) ok(`${file} 无 npx 版本锁定示例`)
    else if (stale.length) bad(`${file} 的 npx 锁定示例指向 ${stale.join(',')},而当前包版本是 ${pkgVersion}(未发布的版本号会让命令直接失败)`)
    else ok(`${file} 的 npx 锁定示例指向当前版本`)
  }
}

section('[4b/6] 版本呈现面全链一致(config.yml / README / 站点 hero / 界面显示面)')
// 当前源码版本需与 package.json 一致且明确标记未发布；GitHub/npm release badge 仍指向已发布快照。
{
  const pkgVersion = JSON.parse(read('package.json') ?? '{}').version

  const cfg = read('config.yml')
  if (cfg === null) bad('config.yml 不存在')
  else {
    const m = /^ {2}version: ([0-9]+\.[0-9]+\.[0-9]+)$/m.exec(cfg)
    if (!m) bad('config.yml 匹配不到 app.version 回退副本(结构变了就同步改本守卫)')
    else if (m[1] === pkgVersion) ok(`config.yml app.version = ${m[1]} = package.json`)
    else bad(`config.yml app.version 为 ${m[1]},而 package.json 是 ${pkgVersion}`)
  }

  // 当前源码版本需与 package.json 一致,并显式标记状态:
  //   - "未发布/unreleased":源码领先于最近一次发布
  //   - "已发布/released <日期>":package.json 版本即已发布版本,此时 README 的 release 链接必须指向该版本
  for (const [file, re, needsReleaseLink] of [
    ['README.md', /Current source version: \*\*v([0-9]+\.[0-9]+\.[0-9]+) \((unreleased|released [0-9]{4}-[0-9]{2}-[0-9]{2})\)\*\*/, true],
    ['README-zh.md', /当前源码版本：\*\*v([0-9]+\.[0-9]+\.[0-9]+)（(未发布|已发布 [0-9]{4}-[0-9]{2}-[0-9]{2})）\*\*/, true],
    ['docs/site/index.md', /版本 <i>v([0-9]+\.[0-9]+\.[0-9]+) · (未发布|已发布)<\/i>/, false],
    ['docs/site/en/index.md', /Version <i>v([0-9]+\.[0-9]+\.[0-9]+) · (unreleased|released)<\/i>/i, false],
  ]) {
    const text = read(file)
    if (text === null) {
      bad(`${file} 不存在`)
      continue
    }
    const m = re.exec(text)
    if (!m) {
      bad(`${file} 缺少当前源码版本声明(需标记“未发布/unreleased”或“已发布/released <日期>”)`)
      continue
    }
    if (m[1] !== pkgVersion) {
      bad(`${file} 当前源码版本为 ${m[1]},而 package.json 是 ${pkgVersion}`)
      continue
    }
    const released = /^(?:released(?: |$)|已发布(?: |$))/i.test(m[2])
    ok(`${file} 当前源码版本 = ${m[1]} (${released ? 'released' : 'unreleased'}) = package.json`)
    if (released && needsReleaseLink && !text.includes(`releases/tag/v${m[1]}`))
      bad(`${file} 声明已发布,但缺少指向 v${m[1]} 的 release 链接`)
  }

  for (const [file, labelRe] of [
    ['README.md', /2026-11-08 to 2026-11-12 historical acceptance evidence \(each report identifies its build\/commit\):/],
    ['README-zh.md', /#### 历史验收矩阵（2026-11-08 至 2026-11-12）/],
  ]) {
    const text = read(file) ?? ''
    if (labelRe.test(text)) ok(`${file} 历史验收证据有日期标签`)
    else bad(`${file} 历史验收矩阵缺少日期边界标签`)
  }

  const UI_SURFACES = [
    'app/layouts/default.vue', // 页脚右下角铭牌
    'app/layouts/town.vue', // /town 全屏场景角标
    'app/components/AppSidebar.vue', // 侧栏底部
    'app/pages/settings.vue', // 设置页头部 stamp
    'app/components/settings/SystemPane.vue', // 设置-系统信息面板
  ]
  for (const rel of UI_SURFACES) {
    const text = read(rel)
    if (text === null) bad(`界面版本显示面缺失:${rel}`)
    else if (!text.includes('site.version')) bad(`${rel} 不再包含 site.version 绑定 —— 界面版本显示面断链,版本更新将不再可见`)
    else ok(`界面版本显示面在位:${rel}`)
  }
}

section('[4c/6] 对外能力描述不得越过已实现的治理与验收边界')
{
  const claims = [
    ['README.md', /every write\s+(?:always\s+)?(?:passes|requires)\s+(?:the\s+)?(?:same\s+)?HITL|all writes\s+(?:always\s+)?require HITL/i],
    ['README-zh.md', /所有(?:下发|写入)都(?:必须|一律|全部)(?:经过|要求|走)\s*(?:HITL|人工审批)|每次写入(?:都)?(?:需要|必须)人工批准/],
    ['docs/site/index.md', /所有(?:下发|写入)都(?:必须|一律|全部)(?:经过|要求|走)\s*(?:HITL|人工审批)|每次写入(?:都)?(?:需要|必须)人工批准/],
    ['docs/site/en/index.md', /every write\s+(?:always\s+)?(?:passes|requires)\s+(?:the\s+)?(?:same\s+)?HITL|all writes\s+(?:always\s+)?require HITL/i],
  ]
  for (const [file, re] of claims) {
    const text = read(file)
    if (text === null) bad(`${file} 不存在`)
    else if (re.test(text)) bad(`${file} 含有“所有写入一律 HITL”的过度概括`)
    else ok(`${file} 未声称所有写入都一律要求 HITL`)
  }
}

section('[4d/6] 双语产线首页对真实/模拟边界显式标注')
for (const [file, re] of [
  ['docs/site/index.md', /模拟器设备证据，不是物理 PLC\/HIL 验收/],
  ['docs/site/en/index.md', /simulator evidence, not physical PLC\/HIL acceptance/i],
]) {
  const text = read(file)
  if (text && re.test(text)) ok(`${file} 明确区分模拟证据与物理 HIL`)
  else bad(`${file} 缺少模拟与物理 HIL 边界说明`)
}

// VitePress 把每个 .md 编译成 Vue SFC 模板。正文里写 <home>/plugins-state.json 这类
// 占位符,Vue 会把它当成自定义元素并因缺少 </home> 直接**构建失败**
// (实际发生过:plugins/guide.md 曾导致 `vitepress build` 报 Element is missing end tag)。
// 行内代码/围栏代码里的尖括号会被 markdown-it 转义,是安全的 —— 先剥掉再扫。
const SAFE_TAGS = new Set(['div', 'img', 'br', 'b', 'i', 'strong', 'em', 'a', 'span', 'code', 'pre', 'table', 'thead', 'tbody', 'tr', 'th', 'td', 'sub', 'sup', 'p', 'ul', 'ol', 'li', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'kbd', 'details', 'summary', 'picture', 'source', 'video', 'audio', 'track', 'hr', 'small', 'figure', 'figcaption', 'section', 'input', 'blockquote', 'del', 'ins', 'mark'])
const HOME_MARKUP = new Set(['<script setup>', '<DocsHome>', '<template #release-label>', '<template #evidence-boundary>'])
const HOME_PAGES = new Set(['docs/site/index.md', 'docs/site/en/index.md'])
const stripCode = md => md
  .replace(/^```[\s\S]*?^```/gm, '')
  .replace(/<!--[\s\S]*?-->/g, '')
  .replace(/`[^`\n]*`/g, '')

const templateFiles = []
const walkTemplate = (rel) => {
  const md = read(rel)
  if (md !== null) templateFiles.push([rel, md])
}
for (const src of checkedSources) walkTemplate(src)
walkTemplate('docs/site/index.md')
walkTemplate('docs/site/en/index.md')

{
  const offenders = []
  for (const [file, md] of templateFiles) {
    const lines = stripCode(md).split('\n')
    lines.forEach((line, i) => {
      const re = /<([a-zA-Z][\w-]*)(\s[^>]*)?\/?>/g
      let m
      while ((m = re.exec(line)) !== null) {
        const tag = m[1]
        // 连字符标签(Vue 自定义元素)与已知 HTML 标签是安全的
        if (SAFE_TAGS.has(tag) || tag.includes('-')) continue
        // 只允许首页显式使用的 Vue 壳和插槽，不放开正文里的通用自定义标签。
        if (HOME_PAGES.has(file) && HOME_MARKUP.has(m[0])) continue
        offenders.push(`${file}:${i + 1}  <${tag}>  ← ${line.trim().slice(0, 70)}`)
      }
    })
  }
  if (offenders.length) {
    bad(`正文有 ${offenders.length} 处裸尖括号会被 Vue 当作未闭合标签(构建会失败)`)
    for (const o of offenders.slice(0, 12)) console.log(`      ${o}`)
    if (offenders.length > 12) console.log(`      …另外 ${offenders.length - 12} 处`)
  }
  else ok('正文裸尖括号检查通过(占位符都在行内代码里)')
}

section('[6b/6] 文档里宣称的设置项数量必须等于 schema.json')
// 数字型断言最容易腐烂:新增/删除一个设置项,README、首页、CLI 手册、配置指南里的
// "N 个设置项"会同时过期,而散落在 10 个文件里手工同步必漏(本次加 workshop.stall_ms
// 就从 98 变 99,当场验证了这一点)。这里把总数、组数、live/restart 拆分一起钉住。
{
  const schema = JSON.parse(read('shared/config/schema.json') ?? '{"settings":[]}')
  const all = Array.isArray(schema.settings) ? schema.settings : Object.values(schema.settings ?? {})
  const total = all.length
  const groups = new Set(all.map(s => s.group)).size
  const live = all.filter(s => (s.applies ?? 'live') === 'live').length
  const restart = all.filter(s => s.applies === 'restart').length
  // 只在"带语义词"的位置断言,避免误伤端口号/版本号
  const CLAIMS = []
  for (const [src] of INCLUDE_PAIRS) CLAIMS.push(src)
  CLAIMS.push('README.md', 'README-zh.md', 'docs/site/index.md', 'docs/site/en/index.md',
    'docs/site/guide/configuration.md', 'docs/site/en/guide/configuration.md')
  // 只匹配**表示总数**的写法。踩过的坑:宽松的 `(\d+)\s*settings` 会把
  // "16 settings in the `aml` group"(AML 分组的设置数)误判成总数断言。
  const TOTAL_SHAPES = [
    /(\d+)\s*个设置项/g,
    /(\d+)\s*个运行时设置项/g,
    /(\d+)\s*setting descriptors/g,
    /(\d+)\s*settings across\s+\d+\s+groups/g,
    /(\d+)\s*settings\s*\(\d+\s+groups?\)/g,
    /prints exactly\s+(\d+)\s+rows/g,
  ]
  for (const file of [...new Set(CLAIMS)]) {
    const text = read(file)
    if (text === null) continue
    const nums = []
    for (const re of TOTAL_SHAPES) {
      for (const m of text.matchAll(re)) nums.push(Number(m[1]))
    }
    const mismatched = nums.filter(n => n !== total)
    if (!nums.length) ok(`${file} 未硬编码设置项总数`)
    else if (mismatched.length) bad(`${file} 宣称 ${[...new Set(mismatched)].join('/')} 个设置项,而 schema.json 是 ${total}`)
    else ok(`${file} 设置项总数 = ${total}(${nums.length} 处断言)`)
  }
  for (const file of ['README.md', 'README-zh.md', 'docs/site/index.md', 'docs/site/en/index.md', 'docs/site/guide/configuration.md', 'docs/site/en/guide/configuration.md']) {
    const text = read(file)
    if (text === null) continue
    const m = /(\d+)\s*live\s*[/·]\s*(\d+)\s*restart/.exec(text)
    if (!m) continue
    if (Number(m[1]) === live && Number(m[2]) === restart) ok(`${file} live/restart = ${live}/${restart}`)
    else bad(`${file} 宣称 ${m[1]} live / ${m[2]} restart,而 schema.json 是 ${live}/${restart}`)
  }
  ok(`schema.json 基准:${total} 项 / ${groups} 组 / live ${live} · restart ${restart}`)
}

section('[6/6] 表格单元格内联代码不得含未转义竖线')
// 表格里的 `a|b` 会**先**被 markdown-it 按单元格切开,行内代码失效;
// 之后 <type> 这类占位符就裸露成 HTML,再次触发上面的 Vue 模板错误。
// 真实踩坑:`| \`event:<type>\` |` 让 en/plugins/guide.md 整个构建失败。
{
  const hits = []
  for (const [file, md] of templateFiles) {
    let inFence = false
    md.split('\n').forEach((line, i) => {
      if (/^\s*```/.test(line)) {
        inFence = !inFence
        return
      }
      if (inFence) return
      if (!/^\s*\|/.test(line)) return
      const spans = line.match(/`[^`\n]*`/g) ?? []
      for (const s of spans) {
        // \| 是合法转义,放行
        if (s.slice(1, -1).replace(/\\\|/g, '').includes('|')) hits.push(`${file}:${i + 1}  ${s}`)
      }
    })
  }
  if (hits.length) {
    bad(`有 ${hits.length} 处表格内联代码含未转义 |(会被切成两格,并可能连带 Vue 构建失败)`)
    for (const h of hits.slice(0, 12)) console.log(`      ${h}`)
    if (hits.length > 12) console.log(`      …另外 ${hits.length - 12} 处`)
  }
  else ok('表格内联代码中的竖线均已转义(或不存在)')
}

console.log(`\n${fail ? '\u2716' : '\u2705'} 文档一致性:${pass} 通过 / ${fail} 失败`)
process.exit(fail ? 1 : 0)
