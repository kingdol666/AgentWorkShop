#!/usr/bin/env node
/**
 * scripts/export-mcp-skills.mjs —— 把 AWS 适配后的内置 skills 同步到独立 skills git 仓库。
 *
 * 用法:
 *   node scripts/export-mcp-skills.mjs [--dest <目标目录>] [--commit] [--message "<提交说明>"]
 *
 * 默认目标目录:与 AWS 仓库同级的兄弟目录 `../aw-mcp-skills`(可用 --dest 或 env AW_SKILLS_REPO_DIR 覆盖)。
 * 安全纪律:
 *  - 拒绝把目标放进 AWS 仓库内部(防嵌套 git 仓库);
 *  - 目标非空且没有本导出器的标记文件时拒绝写入(防覆盖用户已有目录);
 *  - 提交前必须先跑独立仓库自包含校验器,0 FAIL 才允许 commit;
 *  - 只做本地 git init / add / commit,绝不执行 git push 或访问远程。
 */
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { dirname, join, resolve, sep } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO = resolve(HERE, '..')
const TEMPLATE_DIR = join(HERE, 'mcp-skills-template')

function argOf(argv, flag, fallback) {
  const i = argv.indexOf(flag)
  if (i >= 0 && argv[i + 1] && !argv[i + 1].startsWith('--')) return argv[i + 1]
  const eq = argv.find(a => a.startsWith(flag + '='))
  if (eq) return eq.slice(flag.length + 1)
  return fallback
}

function run(cmd, args, opts = {}) {
  const r = spawnSync(cmd, args, { encoding: 'utf8', shell: false, timeout: 60_000, ...opts })
  return { code: r.status, stdout: String(r.stdout ?? '').trim(), stderr: String(r.stderr ?? '').trim() }
}

function git(dir, args) {
  const r = run('git', ['-C', dir, ...args])
  if (r.code !== 0) throw new Error(`git ${args.join(' ')} 失败(exit ${r.code}): ${r.stderr || r.stdout}`)
  return r.stdout
}

function buildGroupsMarkdown(tools, groups, coreGroupIds) {
  const lines = [
    `当前配套 MCP 工具总数:**${tools.length} 个**(内置插件 Streamable HTTP 与 stdio \`aw mcp\` 共用同一 catalog;`
    + `\`tool_groups: 'all'\` 默认全量暴露)。`,
    '',
    '| 分组 id | 名称 | 工具数 | 代表性工具示例 |',
    '| --- | --- | ---: | --- |',
  ]
  for (const g of groups) {
    const items = tools.filter(t => t.group === g.id)
    if (!items.length) continue
    const examples = items.slice(0, 5).map(t => `\`${t.name}\``).join('、')
    lines.push(`| \`${g.id}\` | ${g.label} | ${items.length} | ${examples} |`)
  }
  lines.push('', `\`tool_groups: 'core'\` 精简预设包含的分组:${[...coreGroupIds].map(x => `\`${x}\``).join('、')}。`)
  return lines.join('\n')
}

async function main() {
  const argv = process.argv.slice(2)
  const defaultDest = resolve(REPO, '..', 'aw-mcp-skills')
  const dest = resolve(argOf(argv, '--dest', process.env.AW_SKILLS_REPO_DIR || defaultDest))
  const doCommit = argv.includes('--commit')
  const message = argOf(argv, '--message', 'feat: sync AWS MCP-native skills and verified MCP tool catalog')

  if (dest === REPO || dest.startsWith(REPO + sep)) {
    throw new Error(`拒绝将独立 skills 仓库放在 AWS 仓库内部(防嵌套 git): ${dest}`)
  }

  const markerPath = join(dest, '.aw-mcp-skills.json')
  if (existsSync(dest) && readdirSync(dest).length > 0) {
    const hasMarker = existsSync(markerPath)
    const hasManagedLayout = existsSync(join(dest, 'mcp-tools.json')) && existsSync(join(dest, 'skills', 'aw-line-onboarding', 'SKILL.md'))
    if (!hasMarker && !hasManagedLayout) {
      throw new Error(`目标目录非空且非本导出器管理的 skills 仓库,拒绝覆盖: ${dest}(请换空目录或确认路径)`)
    }
  }

  const { buildCatalogTools, TOOL_GROUPS, CORE_GROUP_IDS } = await import(pathToFileURL(join(REPO, 'mcp', 'catalog', 'index.mjs')).href)
  const tools = buildCatalogTools()

  mkdirSync(dest, { recursive: true })
  writeFileSync(markerPath, JSON.stringify({
    managedBy: 'agentworkshop:scripts/export-mcp-skills.mjs',
    schemaVersion: 1,
  }, null, 2) + '\n')

  // 同步 skills 整目录(只清理目标仓库内本导出器管理的 skills/ 子目录)
  const destSkills = join(dest, 'skills')
  if (existsSync(destSkills)) rmSync(destSkills, { recursive: true, force: true })
  cpSync(join(REPO, 'skills'), destSkills, { recursive: true })

  // 拷贝模板文件(不动 .git 与未受管的私有文件)
  for (const rel of ['package.json', '.gitignore', 'LICENSE', 'README.md', 'configs', 'scripts']) {
    const src = join(TEMPLATE_DIR, rel)
    const dst = join(dest, rel)
    if (!existsSync(src)) continue
    if (rel === 'scripts') {
      mkdirSync(dst, { recursive: true })
      for (const f of readdirSync(src)) cpSync(join(src, f), join(dst, f), { recursive: true })
    }
    else {
      cpSync(src, dst, { recursive: true, force: true })
    }
  }

  // 注入真实分组表到 README 标记位
  const readmePath = join(dest, 'README.md')
  const readme = readFileSync(readmePath, 'utf8')
  const groupMd = buildGroupsMarkdown(tools, TOOL_GROUPS, CORE_GROUP_IDS)
  const injected = readme.replace(
    /<!-- TOOL_GROUPS:BEGIN -->[\s\S]*?<!-- TOOL_GROUPS:END -->/,
    `<!-- TOOL_GROUPS:BEGIN -->\n${groupMd}\n<!-- TOOL_GROUPS:END -->`,
  )
  if (injected === readme) throw new Error('README.md 缺少 TOOL_GROUPS 注入标记')
  writeFileSync(readmePath, injected)

  const pkg = JSON.parse(readFileSync(join(REPO, 'package.json'), 'utf8'))
  const mcpTools = {
    schemaVersion: 1,
    sourcePackage: pkg.name,
    sourceVersion: pkg.version,
    plugin: 'mcp-adapter',
    generatedAt: new Date().toISOString(),
    defaultMcpUrl: 'http://127.0.0.1:3920/mcp',
    toolCount: tools.length,
    groups: TOOL_GROUPS.map(g => ({ ...g, count: tools.filter(t => t.group === g.id).length })),
    tools: tools.map(t => ({
      name: t.name,
      group: t.group,
      risk: t.risk,
      description: t.description,
      annotations: t.annotations,
      inputSchema: t.inputSchema,
    })),
  }
  writeFileSync(join(dest, 'mcp-tools.json'), JSON.stringify(mcpTools, null, 2) + '\n')

  // 先自包含校验,再允许 git 提交
  const val = run(process.execPath, [join(dest, 'scripts', 'validate-skills.mjs')], { stdio: 'pipe' })
  process.stdout.write(val.stdout + '\n')
  if (val.code !== 0) {
    process.stderr.write(val.stderr + '\n')
    throw new Error(`独立 skills 仓库校验失败(exit ${val.code}),已中止 git 提交`)
  }

  const dryInstall = run(process.execPath, [join(dest, 'scripts', 'install.mjs'), '--target', join(dest, '.tmp', 'dry-install-check')], { stdio: 'pipe' })
  if (dryInstall.code !== 0) throw new Error(`install.mjs dry-run 自检失败: ${dryInstall.stderr || dryInstall.stdout}`)
  if (existsSync(join(dest, '.tmp'))) rmSync(join(dest, '.tmp'), { recursive: true, force: true })

  let commit = null
  let gitInitialized = false
  if (doCommit) {
    if (!existsSync(join(dest, '.git'))) {
      const initR = run('git', ['init', dest])
      if (initR.code !== 0) throw new Error(`git init 失败: ${initR.stderr}`)
      run('git', ['-C', dest, 'symbolic-ref', 'HEAD', 'refs/heads/main'])
      gitInitialized = true
    }
    const localName = run('git', ['-C', dest, 'config', '--local', 'user.name'])
    if (localName.code !== 0 || !localName.stdout) {
      const globalName = run('git', ['config', '--global', 'user.name'])
      const name = globalName.code === 0 && globalName.stdout ? globalName.stdout : 'AgentWorkShop Maintainers'
      run('git', ['-C', dest, 'config', '--local', 'user.name', name])
    }
    const localEmail = run('git', ['-C', dest, 'config', '--local', 'user.email'])
    if (localEmail.code !== 0 || !localEmail.stdout) {
      const globalEmail = run('git', ['config', '--global', 'user.email'])
      const email = globalEmail.code === 0 && globalEmail.stdout ? globalEmail.stdout : 'maintainers@agentworkshop.local'
      run('git', ['-C', dest, 'config', '--local', 'user.email', email])
    }

    git(dest, ['add', '--', '.'])
    const staged = run('git', ['-C', dest, 'diff', '--cached', '--quiet'])
    if (staged.code === 0) {
      commit = git(dest, ['rev-parse', 'HEAD'])
    }
    else {
      git(dest, ['commit', '-m', message])
      commit = git(dest, ['rev-parse', 'HEAD'])
    }
    const dirty = git(dest, ['status', '--porcelain'])
    if (dirty) throw new Error(`提交后工作区仍有未提交变更:\n${dirty}`)
  }

  const summary = {
    dest,
    toolCount: tools.length,
    skillCount: readdirSync(destSkills).length,
    validation: 'PASS',
    gitInitialized,
    commit,
    pushed: false,
  }
  console.log('EXPORT_RESULT=' + JSON.stringify(summary))
  return summary
}

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)
if (isMain) {
  main().catch((err) => {
    console.error(`导出失败: ${err.message}`)
    process.exit(1)
  })
}
