/**
 * mcp/plugin-dev.mjs —— 受控插件文件读写、语法预检、原子落盘与热重载触发工具函数（纯 Node ESM，零别名/零外部依赖）。
 * 安全红线：
 *  - 插件名严格 ^[a-z][a-z0-9-]{1,31}$，拒绝 mcp-adapter 自身与内置同名插件；
 *  - 文件名严格白名单四选一，realpath + relative 双重 containment 与 lstat symlink 检查防目录逃逸；
 *  - .mjs 先经 OS tmpdir 内 node --check 预检、i18n.json 先 JSON.parse，验证通过才原子落盘；
 *  - 热重载只 touch plugins-state.json 的 updatedAt/mtime，绝不修改 disabled 启停数组。
 */
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import crypto from 'node:crypto'
import { spawnSync } from 'node:child_process'

export const PLUGIN_NAME_RE = /^[a-z][a-z0-9-]{1,31}$/
export const ALLOWED_FILES = new Set(['index.mjs', 'client.mjs', 'i18n.json', 'README.md'])
export const SELF_PROTECTED_NAMES = new Set(['mcp-adapter'])
export const MAX_FILE_BYTES = 256 * 1024

export class PluginDevError extends Error {
  constructor(message, code = 'PLUGIN_DEV_UNSAFE') {
    super(message)
    this.name = 'PluginDevError'
    this.code = code
  }
}

function lstatIfExists(p) {
  try {
    return fs.lstatSync(p)
  }
  catch (err) {
    if (err && (err.code === 'ENOENT' || err.code === 'ENOTDIR')) return null
    throw err
  }
}

/** path.relative 包含关系判定（杜绝 startsWith 同前缀兄弟目录误判） */
function isInsideRoot(rootAbs, candidateAbs, allowSelf = false) {
  const rel = path.relative(rootAbs, candidateAbs)
  if (rel === '') return Boolean(allowSelf)
  return !rel.startsWith('..') && !path.isAbsolute(rel)
}

/**
 * 纯同步路径与名称安全校验，返回绝对目标路径 targetAbs（string）。
 * 内部可选参数 createRoot=false 供只读路径使用（不在读取时创建根目录）。
 */
export function assertSafePluginTarget(options = {}) {
  const {
    projectDir,
    name,
    file,
    protectedBuiltinNames = [],
    createRoot = true,
  } = options

  if (typeof projectDir !== 'string' || !projectDir.trim()) {
    throw new PluginDevError('projectDir 必须是非空路径字符串')
  }
  if (typeof name !== 'string' || !PLUGIN_NAME_RE.test(name)) {
    throw new PluginDevError(`非法插件名: ${String(name)}（须匹配 ^[a-z][a-z0-9-]{1,31}$，禁止路径分隔符/点开头/大写/下划线）`)
  }
  if (SELF_PROTECTED_NAMES.has(name)) {
    throw new PluginDevError(`禁止修改 MCP 适配插件自身(${name})，防止自断 MCP 服务通道`)
  }
  if (Array.isArray(protectedBuiltinNames) && protectedBuiltinNames.includes(name)) {
    throw new PluginDevError(`禁止创建或覆盖与内置插件同名的插件(${name})：builtin 作用域优先级更高，覆盖会静默失效或污染环境`)
  }
  if (typeof file !== 'string' || !ALLOWED_FILES.has(file)) {
    throw new PluginDevError(`非法插件文件名: ${String(file)}（仅允许 index.mjs / client.mjs / i18n.json / README.md，拒绝 ../、/、\\ 与其它后缀）`)
  }

  if (!fs.existsSync(projectDir)) {
    if (!createRoot) {
      throw new PluginDevError(`插件根目录不存在: ${projectDir}`)
    }
    fs.mkdirSync(projectDir, { recursive: true })
  }
  const rootResolved = fs.realpathSync(projectDir)
  const pluginDir = path.resolve(rootResolved, name)
  if (!isInsideRoot(rootResolved, pluginDir, false)) {
    throw new PluginDevError(`插件目录越界(containment 拒绝): ${pluginDir} 不在 ${rootResolved} 内`)
  }

  let realPluginDir = pluginDir
  const dirLst = lstatIfExists(pluginDir)
  if (dirLst) {
    let realDir
    try {
      realDir = fs.realpathSync(pluginDir)
    }
    catch (err) {
      throw new PluginDevError(`无法解析插件目录真实路径(symlink 无效或不可读): ${err?.message ?? String(err)}`)
    }
    if (!isInsideRoot(rootResolved, realDir, false)) {
      throw new PluginDevError(`插件目录是符号链接/目录联接且逃逸出插件根目录(containment 拒绝): ${pluginDir} -> ${realDir}`)
    }
    if (!fs.statSync(realDir).isDirectory()) {
      throw new PluginDevError(`插件目标路径已存在但不是目录: ${pluginDir}`)
    }
    realPluginDir = realDir
  }

  const targetAbs = path.join(realPluginDir, file)
  if (path.dirname(targetAbs) !== realPluginDir) {
    throw new PluginDevError(`目标文件父目录与插件真实目录不一致(containment 拒绝): ${targetAbs}`)
  }
  if (!isInsideRoot(rootResolved, targetAbs, false)) {
    throw new PluginDevError(`目标文件路径越界(containment 拒绝): ${targetAbs}`)
  }

  const fileLst = lstatIfExists(targetAbs)
  if (fileLst) {
    if (fileLst.isSymbolicLink()) {
      throw new PluginDevError(`目标插件文件是符号链接，拒绝跟随读写外部文件: ${targetAbs}`)
    }
    if (!fileLst.isFile()) {
      throw new PluginDevError(`目标插件路径存在但不是普通文件: ${targetAbs}`)
    }
  }

  return targetAbs
}

/**
 * 校验插件文件内容（长度上限、i18n JSON 合法性、.mjs node --check 语法预检）。
 * 校验失败抛 PluginDevError，成功返回 true。本函数不触碰插件目录。
 */
export function validatePluginContent(file, content) {
  if (typeof content !== 'string') {
    throw new PluginDevError('插件文件内容必须是字符串')
  }
  const bytes = Buffer.byteLength(content, 'utf8')
  if (bytes > MAX_FILE_BYTES) {
    throw new PluginDevError(`文件大小超过上限：${bytes} 字节 > ${MAX_FILE_BYTES} 字节(256KB)`)
  }

  if (file === 'i18n.json') {
    let parsed
    try {
      parsed = JSON.parse(content)
    }
    catch (err) {
      throw new PluginDevError(`i18n.json JSON 解析失败: ${err?.message ?? String(err)}`)
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new PluginDevError('i18n.json 顶层必须是对象（形如 { "zh-CN": { "key": "值" } }）')
    }
  }

  if (typeof file === 'string' && file.endsWith('.mjs')) {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aw-pg-check-'))
    try {
      const tmpFile = path.join(tmpDir, 'check.mjs')
      fs.writeFileSync(tmpFile, content, 'utf8')
      const res = spawnSync(process.execPath, ['--check', tmpFile], {
        encoding: 'utf8',
        timeout: 15000,
        shell: false,
      })
      if (res.error || res.status !== 0) {
        const detail = String(res.stderr || res.error?.message || res.stdout || '未知语法错误').trim()
        throw new PluginDevError('语法检查失败(node --check): ' + detail.slice(-500))
      }
    }
    finally {
      try {
        fs.rmSync(tmpDir, { recursive: true, force: true })
      }
      catch { /* 临时目录清理失败不影响主流程 */ }
    }
  }

  return true
}

/** 预检通过后同目录临时文件 + renameSync 原子写入插件文件 */
export function writePluginFile({ projectDir, name, file, content, protectedBuiltinNames = [] }) {
  // 先验证内容再创建/触碰任何目录，坏代码绝不污染插件目录
  validatePluginContent(file, content)
  let targetAbs = assertSafePluginTarget({ projectDir, name, file, protectedBuiltinNames })

  const pluginDir = path.dirname(targetAbs)
  fs.mkdirSync(pluginDir, { recursive: true })
  // mkdir 后复检真实路径与 symlink 状态
  targetAbs = assertSafePluginTarget({ projectDir, name, file, protectedBuiltinNames })

  const tmpPath = path.join(pluginDir, `.tmp-${process.pid}-${crypto.randomBytes(8).toString('hex')}`)
  try {
    fs.writeFileSync(tmpPath, content, 'utf8')
    fs.renameSync(tmpPath, targetAbs)
  }
  catch (err) {
    try {
      fs.rmSync(tmpPath, { force: true })
    }
    catch { /* 忽略残留临时文件清理失败 */ }
    if (err instanceof PluginDevError) throw err
    throw new PluginDevError(`原子写入插件文件失败: ${err?.message ?? String(err)}`)
  }

  return { path: targetAbs, bytes: Buffer.byteLength(content, 'utf8') }
}

/** 读取 project 插件目录内的白名单文件（containment + symlink 防护；根目录不存在则报清晰错误） */
export function readPluginFile({ projectDir, name, file }) {
  const targetAbs = assertSafePluginTarget({ projectDir, name, file, createRoot: false })
  const lst = lstatIfExists(targetAbs)
  if (!lst || !lst.isFile()) {
    throw new PluginDevError(`插件文件不存在: ${targetAbs}`)
  }
  if (lst.size > MAX_FILE_BYTES) {
    throw new PluginDevError(`插件文件超过 256KB 上限(${lst.size} 字节)，拒绝一次性读取`)
  }
  return fs.readFileSync(targetAbs, 'utf8')
}

/**
 * 生成合规插件骨架文件 map（纯函数，不落盘）。
 * 模板使用 JSON.stringify 嵌入字面量 + 数组 join 拼装，杜绝引号/反引号嵌套转义问题。
 */
export function scaffoldPluginFiles({ name, title, description, toolName, toolDescription, withClient = false } = {}) {
  if (typeof name !== 'string' || !PLUGIN_NAME_RE.test(name)) {
    throw new PluginDevError(`非法插件名: ${String(name)}（须匹配 ^[a-z][a-z0-9-]{1,31}$）`)
  }
  if (SELF_PROTECTED_NAMES.has(name)) {
    throw new PluginDevError(`插件名 ${name} 为受保护名称，禁止用作脚手架插件名`)
  }

  const safeTitle = String(title ?? '').trim() || name
  const safeDesc = String(description ?? '').trim() || `${safeTitle} 插件`
  const resolvedToolName = String(toolName ?? '').trim() || `${name.replace(/-/g, '_')}_ping`
  if (!/^[a-z][a-z0-9_]{0,63}$/.test(resolvedToolName)) {
    throw new PluginDevError(`非法 toolName: ${resolvedToolName}（须小写字母开头，仅含小写字母/数字/下划线，≤64 字符）`)
  }
  const safeToolDesc = String(toolDescription ?? '').trim() || `返回 ${safeTitle} 插件的存活探针与标识信息`

  const featureKey = JSON.stringify(`plugins.${name}.feature_enabled`)
  const greetingKey = JSON.stringify(`plugins.${name}.greeting`)

  const indexLines = [
    `/** ${name} —— AgentWorkShop 插件（由 MCP aw_plugin_scaffold 生成，可直接修改并触发热重载） */`,
    'export default {',
    `  name: ${JSON.stringify(name)},`,
    `  version: '0.1.0',`,
    `  description: ${JSON.stringify(safeDesc)},`,
    `  auth: 'user',`,
    ...(withClient ? [`  client: './client.mjs',`] : []),
    '  settings: [',
    '    {',
    `      key: 'feature_enabled',`,
    `      type: 'boolean',`,
    `      label: '启用示例扩展',`,
    `      description: '示例布尔开关（平台完整键名为 plugins.${name}.feature_enabled）',`,
    '      default: true,',
    '    },',
    '    {',
    `      key: 'greeting',`,
    `      type: 'string',`,
    `      label: '问候前缀',`,
    `      description: '示例字符串配置，热更新即时生效',`,
    `      default: 'hello',`,
    '    },',
    '  ],',
    '  async setup(ctx) {',
    '    // REST 路由：挂载在 /api/plugins/' + name + '/ping（鉴权遵循入口 auth: user）',
    '    ctx.route(\'GET\', \'/ping\', () => ({',
    '      ok: true,',
    '      name: ctx.name,',
    `      greeting: String(ctx.config.get(${greetingKey}) ?? 'hello'),`,
    `      featureEnabled: ctx.config.get(${featureKey}) !== false,`,
    '      at: new Date().toISOString(),',
    '    }))',
    '',
    '    // Agent omp 工具：read 风险类 + 显式无引用声明',
    '    ctx.omp.registerTool({',
    `      name: ${JSON.stringify(resolvedToolName)},`,
    `      label: ${JSON.stringify(safeTitle + ' 探针')},`,
    `      description: ${JSON.stringify(safeToolDesc)},`,
    '      parameters: { type: \'object\', properties: {} },',
    '      riskClass: \'read\',',
    '      noRefs: true,',
    '      roles: [\'lead\', \'worker\'],',
    '      handler: () => ({',
    '        text: JSON.stringify({ ok: true, plugin: ctx.name, greeting: ctx.config.get(' + greetingKey + ') ?? \'hello\' }),',
    '      }),',
    '    })',
    '',
    '    ctx.logger.info(\'插件已就绪: \' + ctx.name + \'，REST /ping 与工具 ' + resolvedToolName + ' 已注册\')',
    '    ctx.onDispose(() => {',
    '      ctx.logger.info(\'插件正在卸载清理: \' + ctx.name)',
    '    })',
    '  },',
    '}',
    '',
  ]

  const files = {
    'index.mjs': indexLines.join('\n'),
    'i18n.json': JSON.stringify({
      'zh-CN': {
        settings: {
          feature_enabled: '启用示例扩展',
          greeting: '问候前缀',
        },
        panel: {
          title: safeTitle,
        },
      },
      'en-US': {
        settings: {
          feature_enabled: 'Enable example feature',
          greeting: 'Greeting prefix',
        },
        panel: {
          title: safeTitle,
        },
      },
    }, null, 2) + '\n',
    'README.md': [
      `# ${safeTitle} (\`${name}\`)`,
      '',
      safeDesc,
      '',
      '## 入口与约定',
      '',
      `- 入口：\`index.mjs\`（\`export default { name, version, auth: 'user', settings, async setup(ctx) }\`）。`,
      `- REST 探针：\`GET /api/plugins/${name}/ping\`（需用户登录态）。`,
      `- Agent 工具：\`${resolvedToolName}\`（在 \`ctx.omp.registerTool\` 中注册，热重载后自动生效）。`,
      `- 运行时设置键：\`plugins.${name}.feature_enabled\`、\`plugins.${name}.greeting\`（可在平台系统设置修改）。`,
      ...(withClient ? [`- 前端面板：\`client.mjs\`（在插件管理页 \`plugins.page\` 插槽挂载，文案见 \`i18n.json\`）。`] : []),
      '',
      '## 受控开发约束',
      '',
      '- 仅允许编辑 `index.mjs`、`client.mjs`、`i18n.json`、`README.md`。',
      '- 模板代码不含 `import(\'@/...\')`、不含未声明外部依赖：宿主用原生 `import()` 加载插件 `index.mjs`，`@/` 别名不可解析，第三方包也未随插件声明安装；宿主能力一律通过 `ctx.*` 获取。',
      '- 写文件后用 `aw_plugin_reload`（或本工具自动 touch `plugins-state.json`）触发宿主热重载。',
      '',
    ].join('\n'),
  }

  if (withClient) {
    const clientLines = [
      `/** ${name} 前端面板（自包含 ESM，零导入；ctx 由平台客户端 loader 注入） */`,
      'export function setup(ctx) {',
      '  ctx.ui.registerPanel({',
      '    slot: \'plugins.page\',',
      '    name: \'main-panel\',',
      `    title: ${JSON.stringify(safeTitle)},`,
      '    order: 50,',
      '    mount(el) {',
      '      const wrap = ctx.el(\'div\', { style: \'display:flex;flex-direction:column;gap:8px;padding:12px;font-size:13px;\' })',
      '      const title = ctx.el(\'div\', { style: \'font-weight:600;font-size:14px;\' }, [ctx.t(\'panel.title\')])',
      '      const out = ctx.el(\'pre\', { style: \'margin:0;padding:8px;border-radius:6px;background:rgba(127,127,127,0.12);white-space:pre-wrap;\' }, [\'点击按钮测试插件 /ping 路由\'])',
      '      const btn = ctx.el(\'button\', { style: \'align-self:flex-start;padding:5px 12px;cursor:pointer;border-radius:6px;\' }, [\'Ping 插件\'])',
      '      btn.addEventListener(\'click\', async () => {',
      '        try {',
      '          out.textContent = \'请求中…\'',
      '          const res = await ctx.fetch(\'/api/plugins/\' + ctx.name + \'/ping\')',
      '          out.textContent = JSON.stringify(res, null, 2)',
      '        }',
      '        catch (err) {',
      '          out.textContent = \'请求失败: \' + (err && err.message ? err.message : String(err))',
      '        }',
      '      })',
      '      wrap.append(title, out, btn)',
      '      el.append(wrap)',
      '    },',
      '  })',
      '}',
      '',
    ]
    files['client.mjs'] = clientLines.join('\n')
  }

  return files
}

/**
 * 触发宿主插件热重载：写回 updatedAt 并 utimesSync 确保 mtime 前进。
 * 绝不修改 disabled 数组（完整保留原有启停状态）；文件不存在时仅创建默认空启停状态。
 */
export function touchPluginsState(stateFilePath) {
  if (typeof stateFilePath !== 'string' || !stateFilePath.trim()) {
    throw new PluginDevError('pluginsStatePath / plugins-state.json 路径不能为空')
  }
  let prevMtimeMs = 0
  let parsed = {}
  if (fs.existsSync(stateFilePath)) {
    prevMtimeMs = fs.statSync(stateFilePath).mtimeMs
    const raw = fs.readFileSync(stateFilePath, 'utf8')
    try {
      parsed = raw.trim() ? JSON.parse(raw) : {}
    }
    catch (err) {
      throw new PluginDevError(`plugins-state.json 不是合法 JSON，拒绝覆盖以保护现有 disabled 启停状态: ${err?.message ?? String(err)}`)
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new PluginDevError('plugins-state.json 顶层不是对象，拒绝覆盖以保护现有 disabled 启停状态')
    }
  }

  const dir = path.dirname(stateFilePath)
  fs.mkdirSync(dir, { recursive: true })
  const next = {
    version: 1,
    disabled: [],
    ...parsed,
    updatedAt: new Date().toISOString(),
  }
  fs.writeFileSync(stateFilePath, JSON.stringify(next, null, 2) + '\n', 'utf8')
  // 单调递增 mtime，防止极短时间内连续 touch 落在同一毫秒刻度被检测器判为未变
  const nextMs = Math.max(Date.now(), prevMtimeMs + 5)
  const stamp = new Date(nextMs)
  fs.utimesSync(stateFilePath, stamp, stamp)
  return { path: stateFilePath, updatedAt: next.updatedAt }
}
