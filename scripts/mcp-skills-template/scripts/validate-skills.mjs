#!/usr/bin/env node
/**
 * scripts/validate-skills.mjs —— aw-mcp-skills 独立仓库自包含校验器(零外部依赖)。
 *
 * 不依赖 AgentWorkShop 源码仓库:工具真实性对照本仓库根目录 mcp-tools.json
 * (由导出脚本从 AWS 共享 catalog 真实注册表生成)。
 *
 * 校验内容:
 *  1. 9 个内置 skill 目录与 SKILL.md 齐备;
 *  2. frontmatter(name=目录名 kebab-case、description 20~1024 含使用时机);
 *  3. 正文分节、编号步骤 ≥4、行数 ≤220、无 TODO/FIXME/TBD 占位;
 *  4. 验收/红线/MCP 开关/失败处置要素齐备;
 *  5. 正文所有 aw_* / ontology_* 工具引用均真实存在于 mcp-tools.json(零幽灵工具);
 *  6. 正文引用的 `references/...` 文件在本 skill 目录内真实存在(独立仓库自包含)。
 */
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const ROOT = resolve(HERE, '..')
const SKILLS_DIR = join(ROOT, 'skills')
const EXPECTED_SKILLS = [
  'aw-doc-to-project',
  'aw-line-onboarding',
  'aw-live-acceptance-round',
  'aw-node-bind',
  'aw-opt-channel',
  'aw-plc-sim-twin',
  'aw-plugin-dev',
  'aw-protocol-onboarding',
  'aw-system-acceptance',
]

let pass = 0
const fails = []
const check = (name, cond, detail = '') => {
  if (cond) pass++
  else fails.push(`${name}${detail ? ` — ${detail}` : ''}`)
}

function parseFrontmatter(text) {
  const m = text.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?/)
  if (!m) return null
  const meta = {}
  for (const line of m[1].split(/\r?\n/)) {
    const kv = line.match(/^([a-zA-Z_-]+):\s*(.*)$/)
    if (kv) meta[kv[1]] = kv[2].trim().replace(/^['"]|['"]$/g, '')
  }
  return { meta, body: text.slice(m[0].length) }
}

const toolsFile = join(ROOT, 'mcp-tools.json')
check('mcp-tools.json 存在', existsSync(toolsFile), toolsFile)
let catalog = { tools: [] }
if (existsSync(toolsFile)) {
  try {
    catalog = JSON.parse(readFileSync(toolsFile, 'utf8'))
  }
  catch (err) {
    check('mcp-tools.json 合法 JSON', false, err.message)
  }
}
const catalogNames = new Set((catalog.tools ?? []).map(t => t.name))
check('mcp-tools.json 含真实工具目录(≥100 工具)', catalogNames.size >= 100, `实际 ${catalogNames.size}`)

check('skills/ 目录存在', existsSync(SKILLS_DIR) && statSync(SKILLS_DIR).isDirectory())
const dirs = existsSync(SKILLS_DIR)
  ? readdirSync(SKILLS_DIR).filter(d => statSync(join(SKILLS_DIR, d)).isDirectory())
  : []
for (const expected of EXPECTED_SKILLS) {
  check(`内置 skill 存在: ${expected}`, dirs.includes(expected))
}

for (const dir of dirs) {
  const label = `skills/${dir}`
  const file = join(SKILLS_DIR, dir, 'SKILL.md')
  check(`${label}: SKILL.md 存在`, existsSync(file))
  if (!existsSync(file)) continue
  const text = readFileSync(file, 'utf8')
  const parsed = parseFrontmatter(text)
  check(`${label}: frontmatter 完整`, Boolean(parsed))
  if (!parsed) continue
  const { meta, body } = parsed
  const desc = meta.description ?? ''

  check(`${label}: name = 目录名且 kebab-case`, meta.name === dir && /^[a-z0-9]+(-[a-z0-9]+)*$/.test(meta.name ?? ''), meta.name)
  check(`${label}: description 20~1024 且含使用时机`, desc.length >= 20 && desc.length <= 1024 && /当|需要|when|use/i.test(desc), `len=${desc.length}`)

  check(`${label}: ≥2 个 ## 分节`, (body.match(/^## /gm) ?? []).length >= 2)
  check(`${label}: 无 TODO/FIXME/TBD 占位`, !/\b(TODO|FIXME|TBD)\b/.test(body))
  check(`${label}: 编号步骤(### N.)≥4`, (body.match(/^### \d+\./gm) ?? []).length >= 4)
  check(`${label}: 正文 ≤220 行`, body.split(/\r?\n/).length <= 220, `${body.split(/\r?\n/).length} 行`)
  check(`${label}: 含验收/验证段`, /验收清单|## 验证|硬性|回环验收/i.test(body))
  check(`${label}: 含治理红线`, /红线|禁止|不要|绝不|fail-closed/i.test(body))
  check(`${label}: 含 MCP 开关前置(mcpEnabled/系统设置)`, /mcpEnabled|系统设置 → MCP 集成|AW_MCP_ENABLED/.test(body))
  check(`${label}: 含失败处置指引(400/被拒/超时)`, /400|被拒|超时/.test(body))

  const refAw = [...new Set(body.match(/\baw_[a-z_]+\b/g) ?? [])]
  const refOnto = [...new Set(body.match(/\bontology_[a-z_]+\b/g) ?? [])]
  check(`${label}: 至少引用 6 个 MCP 工具`, refAw.length >= 6, `实际 ${refAw.length}`)
  const ghosts = [...refAw, ...refOnto].filter(n => !catalogNames.has(n))
  check(`${label}: 引用工具全部在 mcp-tools.json(零幽灵)`, ghosts.length === 0, `幽灵工具: ${ghosts.join(', ')}`)

  const inlineRefs = [...new Set(
    [...body.matchAll(/`(references\/[^`\s]+)`/g)].map(m => m[1]),
  )]
  for (const ref of inlineRefs) {
    check(`${label}: 本地参考文件存在 ${ref}`, existsSync(join(SKILLS_DIR, dir, ref)))
  }
}

console.log(`\n═══ aw-mcp-skills 独立校验: ${pass} PASS / ${fails.length} FAIL (skills=${dirs.length}, catalogTools=${catalogNames.size}) ═══`)
for (const f of fails) console.log(`  ✖ ${f}`)
console.log('')
process.exit(fails.length ? 1 : 0)
