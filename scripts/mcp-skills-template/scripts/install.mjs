#!/usr/bin/env node
/**
 * scripts/install.mjs —— 把本仓库的 9 个 skills 安装到外部 Agent harness 的 skills 目录。
 *
 * 安全设计:
 *  - 默认只打印计划(dry-run),必须显式传 --yes 才真正复制;
 *  - 目标已存在同名 skill 目录时默认跳过,只有传 --force 才覆盖;
 *  - 只操作每个 skill 自身的目标子目录,绝不删除目标根目录下其它文件。
 *
 * 用法:
 *  node scripts/install.mjs --preset claude --project <项目目录>            # dry-run 预览
 *  node scripts/install.mjs --preset claude --project <项目目录> --yes      # 执行安装
 *  node scripts/install.mjs --target <任意skills父目录> --yes [--force]
 *  node scripts/install.mjs --preset agents --global --yes                  # 安装到 ~/.agents/skills
 *
 * preset 映射:
 *  claude  → <project>/.claude/skills (global: ~/.claude/skills)
 *  agents  → <project>/.agents/skills (global: ~/.agents/skills;通用 Agent Skills 标准目录)
 *  cursor  → <project>/.cursor/skills (global: ~/.cursor/skills)
 *  qoder   → <project>/.qoder/skills  (也可直接用 --target 指定其它受支持目录)
 *  codex   → <project>/.agents/skills (global: ~/.agents/skills;Codex 通用发现目录)
 */
import { cpSync, existsSync, mkdirSync, readdirSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirnameOf(import.meta.url)
const REPO = resolve(HERE, '..')
const SKILLS_SRC = join(REPO, 'skills')

function dirnameOf(importMetaUrl) {
  const p = fileURLToPath(importMetaUrl).replace(/\\/g, '/')
  return p.slice(0, p.lastIndexOf('/'))
}

function parseArgs(argv) {
  const out = { _: [] }
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (!a.startsWith('--')) {
      out._.push(a)
      continue
    }
    const eq = a.indexOf('=')
    if (eq > 0) {
      out[a.slice(2, eq)] = a.slice(eq + 1)
    }
    else if (i + 1 < argv.length && !argv[i + 1].startsWith('--')) {
      out[a.slice(2)] = argv[++i]
    }
    else {
      out[a.slice(2)] = true
    }
  }
  return out
}

const PRESETS = {
  claude: { project: '.claude/skills', global: '.claude/skills' },
  agents: { project: '.agents/skills', global: '.agents/skills' },
  codex: { project: '.agents/skills', global: '.agents/skills' },
  cursor: { project: '.cursor/skills', global: '.cursor/skills' },
  qoder: { project: '.qoder/skills', global: '.qoder/skills' },
}

export function resolveTargetRoot(args) {
  if (args.target && String(args.target).trim()) return resolve(String(args.target).trim())
  const preset = String(args.preset || 'agents')
  const map = PRESETS[preset]
  if (!map) throw new Error(`未知 preset: ${preset}(支持 ${Object.keys(PRESETS).join(' | ')})，或直接用 --target <目录>`)
  if (args.global) return join(homedir(), map.global)
  const proj = resolve(String(args.project || process.cwd()))
  return join(proj, map.project)
}

export function main(argv = process.argv.slice(2)) {
  const args = parseArgs(argv)
  if (args.help) {
    console.log('用法见文件头注释: --preset claude|agents|codex|cursor|qoder [--project dir | --global] 或 --target dir;--yes 执行,--force 覆盖同名目录')
    return { dryRun: true, actions: [] }
  }
  if (!existsSync(SKILLS_SRC)) throw new Error(`未找到 skills 源目录: ${SKILLS_SRC}`)

  const targetRoot = resolveTargetRoot(args)
  const dryRun = args.yes !== true
  const force = args.force === true
  const dirs = readdirSync(SKILLS_SRC).filter(d => statSync(join(SKILLS_SRC, d)).isDirectory()).sort()

  const actions = []
  for (const d of dirs) {
    const src = join(SKILLS_SRC, d)
    if (!existsSync(join(src, 'SKILL.md'))) continue
    const dest = join(targetRoot, d)
    const exists = existsSync(dest)
    let status
    if (exists && !force) {
      status = 'SKIP_EXISTS(传 --force 才覆盖)'
    }
    else {
      status = dryRun ? (exists ? 'WOULD_OVERWRITE' : 'WOULD_COPY') : (exists ? 'OVERWRITTEN' : 'COPIED')
      if (!dryRun) {
        mkdirSync(targetRoot, { recursive: true })
        cpSync(src, dest, { recursive: true, force: true })
      }
    }
    actions.push({ skill: d, status, dest })
    console.log(`${dryRun ? '[dry-run] ' : ''}${status.padEnd(26)} ${d} → ${dest}`)
  }

  if (dryRun) {
    console.log('\n当前为 dry-run 预览,未写入任何文件。确认执行请加 --yes(需要覆盖已有同名 skill 再加 --force)。')
  }
  else {
    console.log(`\n完成:目标目录 ${targetRoot}。请确认 MCP 客户端配置已指向 mcp-adapter 服务并重开/刷新 harness 会话。`)
  }
  return { dryRun, targetRoot, actions }
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))) {
  try {
    main(process.argv.slice(2))
  }
  catch (err) {
    console.error(`安装失败: ${err.message}`)
    process.exit(1)
  }
}
