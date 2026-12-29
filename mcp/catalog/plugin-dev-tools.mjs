/**
 * mcp/catalog/plugin-dev-tools.mjs —— 受控插件脚手架/文件读写/热重载工具域(group: 'plugin-dev')。
 * 文件安全与 containment 逻辑在 mcp/plugin-dev.mjs（纯 Node，可独立单测）。
 */
import fs from 'node:fs'
import path from 'node:path'
import { b, en, fail, needConfirm, obj, ok, s } from './helpers.mjs'
import {
  ALLOWED_FILES,
  assertSafePluginTarget,
  readPluginFile,
  scaffoldPluginFiles,
  touchPluginsState,
  validatePluginContent,
  writePluginFile,
} from '../plugin-dev.mjs'

const GROUP = 'plugin-dev'
const ALLOWED_FILE_LIST = [...ALLOWED_FILES]

const DEFAULT_PROTECTED_BUILTINS = [
  'diag-bridge',
  'rag-bridge',
  'serial-bridge',
  'twin-injection-default',
  'mcp-adapter',
]

const PLATFORM_ROUTES_FOR_GUARD = [
  { method: 'GET', path: '/api/users/me' },
  { method: 'GET', path: '/api/workshop/plugins' },
]

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))

/** 兼容 rt.host 上方法或字符串属性两种形态（标准 host-bag 为方法） */
function readHostPath(rt, key) {
  const v = rt.host?.[key]
  return typeof v === 'function' ? v() : (typeof v === 'string' ? v : '')
}

function extractPluginList(data) {
  if (Array.isArray(data)) return data
  if (Array.isArray(data?.plugins)) return data.plugins
  return []
}

function extractFailures(data) {
  return Array.isArray(data?.failures) ? data.failures : []
}

function filterRelatedFailures(failures, name) {
  return failures.filter((f) => {
    if (!f || typeof f !== 'object') return false
    if (f.plugin === name) return true
    const source = String(f.source ?? f.entry ?? f.path ?? '').replace(/\\/g, '/')
    return source.includes(`/${name}/`) || source.endsWith(`/${name}`)
  })
}

/**
 * 插件写入公共守卫：
 *  1) confirm:true；2) canWritePluginFiles() 开启；3) 当前用户为 admin/super_admin；
 *  4) 合并本地内置兜底名单与远端 scope==='builtin' 名单为保护名单；5) projectDir / statePath 就绪。
 * 返回 { error: failResult } 或 { projectDir, statePath, protectedBuiltinNames }。
 */
async function guardWrite(args, rt, label) {
  try {
    const denied = needConfirm(args, label)
    if (denied) return { error: denied }

    const canWrite = typeof rt.host?.canWritePluginFiles === 'function'
      ? rt.host.canWritePluginFiles()
      : rt.host?.canWritePluginFiles === true
    if (canWrite !== true) {
      return {
        error: fail('插件文件写入未开启：请在 MCP 适配插件设置打开 enable_plugin_file_write(或 stdio 环境变量 AW_MCP_PLUGIN_WRITE=1)，或改用本地文件工具在 .AgentWorkShop/plugins 下开发'),
      }
    }

    const me = await rt.request('GET', '/api/users/me', { timeoutMs: 10_000 })
    if (!me?.ok) {
      return { error: fail(`鉴权失败：无法通过 GET /api/users/me 校验当前用户身份(HTTP ${me?.status ?? 0}): ${me?.message ?? '请先用 aw_login 登录或配置用户 Bearer token'}`) }
    }
    const role = me.data?.role ?? me.data?.user?.role
    if (!['admin', 'super_admin'].includes(role)) {
      return { error: fail(`需要 admin 角色用户 token 才能通过 MCP 写插件文件(当前角色: ${String(role ?? 'unknown')})`) }
    }

    const protectedSet = new Set(DEFAULT_PROTECTED_BUILTINS)
    try {
      const pl = await rt.request('GET', '/api/workshop/plugins', { timeoutMs: 10_000 })
      if (pl?.ok) {
        for (const p of extractPluginList(pl.data)) {
          if (p && p.scope === 'builtin' && typeof p.name === 'string' && p.name) protectedSet.add(p.name)
        }
      }
    }
    catch { /* 远端清单暂不可达时用本地内置兜底名单 */ }

    const projectDir = readHostPath(rt, 'projectPluginsDir')
    if (typeof projectDir !== 'string' || !projectDir.trim()) {
      return { error: fail('宿主未提供有效的 projectPluginsDir()，无法定位 project 插件目录') }
    }

    const statePath = readHostPath(rt, 'pluginsStatePath')
    if (typeof statePath !== 'string' || !statePath.trim()) {
      return { error: fail('宿主未提供有效的 pluginsStatePath()，无法安全触发插件热重载（为避免写入后不重载的半状态，已中止写入）') }
    }

    return { projectDir, statePath, protectedBuiltinNames: [...protectedSet] }
  }
  catch (err) {
    return { error: fail(err?.message ?? String(err)) }
  }
}

async function fetchPluginStatus(rt, name, protectedScopePreferred = 'project') {
  try {
    const pl = await rt.request('GET', '/api/workshop/plugins', { timeoutMs: 15_000 })
    if (!pl?.ok) {
      return { plugin: null, failures: [], listError: `HTTP ${pl?.status ?? 0}: ${pl?.message ?? ''}` }
    }
    const list = extractPluginList(pl.data)
    const plugin = list.find(p => p?.name === name && p?.scope === protectedScopePreferred)
      ?? list.find(p => p?.name === name)
      ?? null
    return { plugin, failures: name ? filterRelatedFailures(extractFailures(pl.data), name) : extractFailures(pl.data) }
  }
  catch (err) {
    return { plugin: null, failures: [], listError: err?.message ?? String(err) }
  }
}

export function buildPluginDevTools() {
  return [
    {
      name: 'aw_plugin_scaffold',
      group: GROUP,
      risk: 'admin',
      timeoutMs: 30_000,
      description: '在 project 插件目录生成合规插件骨架(index.mjs/i18n.json/README.md，可选 client.mjs)并自动触发热重载。需开启插件写设置、admin 用户 token 与 confirm:true；默认不覆盖已有 index.mjs。',
      inputSchema: obj({
        name: s('插件名(必填，^[a-z][a-z0-9-]{1,31}$；不可与内置插件同名，禁止 mcp-adapter)'),
        title: s('插件显示标题(可选，默认同 name)'),
        description: s('插件功能描述(可选)'),
        toolName: s('示例 omp 工具名(可选，默认 <name 转下划线>_ping，小写字母/数字/下划线)'),
        toolDescription: s('示例 omp 工具描述(可选)'),
        withClient: b('是否同时生成前端面板 client.mjs 并在入口声明 client(默认 false)'),
        overwrite: b('目标目录已存在 index.mjs 时是否允许覆盖(默认 false；true 仍需 confirm:true)'),
        confirm: b('确认创建/覆盖插件文件并触发热重载(必须传 true)'),
      }, ['name', 'confirm']),
      routes: PLATFORM_ROUTES_FOR_GUARD,
      run: async (args, rt) => {
        try {
          const a = args ?? {}
          const g = await guardWrite(a, rt, '脚手架创建插件')
          if (g.error) return g.error

          const probe = assertSafePluginTarget({
            projectDir: g.projectDir,
            name: a.name,
            file: 'index.mjs',
            protectedBuiltinNames: g.protectedBuiltinNames,
          })
          if (a.overwrite !== true && fs.existsSync(probe)) {
            return fail('插件目录已存在 index.mjs；如需覆盖传 overwrite:true')
          }

          const filesMap = scaffoldPluginFiles({
            name: a.name,
            title: a.title,
            description: a.description,
            toolName: a.toolName,
            toolDescription: a.toolDescription,
            withClient: a.withClient === true,
          })

          // 原子性保障：全部文件先做内容预检与目标 containment 校验，全部通过后再写任何一个
          const entries = Object.entries(filesMap)
          for (const [f, content] of entries) {
            validatePluginContent(f, content)
            assertSafePluginTarget({
              projectDir: g.projectDir,
              name: a.name,
              file: f,
              protectedBuiltinNames: g.protectedBuiltinNames,
            })
          }
          for (const [f, content] of entries) {
            writePluginFile({
              projectDir: g.projectDir,
              name: a.name,
              file: f,
              content,
              protectedBuiltinNames: g.protectedBuiltinNames,
            })
          }

          touchPluginsState(g.statePath)
          await sleep(1200)
          const status = await fetchPluginStatus(rt, a.name)

          return ok({
            name: a.name,
            dir: path.dirname(probe),
            files: entries.map(([f]) => f),
            hotReloadTriggered: true,
            plugin: status.plugin,
            failures: status.failures,
            ...(status.listError ? { listError: status.listError } : {}),
            ...(!status.plugin ? { note: '未在即时清单中匹配到该插件（宿主重载可能仍在进行，兜底轮询最长约 10s），可稍后调用 aw_plugin_reload 或 aw_plugin_get 复查' } : {}),
          })
        }
        catch (err) {
          return fail(err?.message ?? String(err))
        }
      },
    },

    {
      name: 'aw_plugin_write_file',
      group: GROUP,
      risk: 'admin',
      timeoutMs: 30_000,
      description: '受控写入 project 插件白名单文件(index.mjs/client.mjs/i18n.json/README.md)。先 node --check/JSON 预检再原子落盘，坏代码不污染目录；写后自动 touch 状态文件触发热重载。需 admin token、写开关与 confirm:true。',
      inputSchema: obj({
        name: s('插件名(须匹配 ^[a-z][a-z0-9-]{1,31}$，不可为内置同名插件或 mcp-adapter)'),
        file: en('文件名(白名单四选一)', ALLOWED_FILE_LIST),
        content: s('完整文件内容(≤256KB；.mjs 语法预检失败则拒绝写入)'),
        confirm: b('确认写入该插件文件并触发热重载(必须传 true)'),
      }, ['name', 'file', 'content', 'confirm']),
      routes: PLATFORM_ROUTES_FOR_GUARD,
      run: async (args, rt) => {
        try {
          const a = args ?? {}
          const g = await guardWrite(a, rt, '写入插件文件')
          if (g.error) return g.error

          const w = writePluginFile({
            projectDir: g.projectDir,
            name: a.name,
            file: a.file,
            content: a.content,
            protectedBuiltinNames: g.protectedBuiltinNames,
          })
          touchPluginsState(g.statePath)
          await sleep(1200)
          const status = await fetchPluginStatus(rt, a.name)

          return ok({
            name: a.name,
            file: a.file,
            bytes: w.bytes,
            hotReloadTriggered: true,
            plugin: status.plugin,
            failures: status.failures,
            note: '修改插件源码本身不触发宿主热重载；本工具已自动 touch plugins-state.json 的 updatedAt/mtime 触发全量热重载（完整保留原 disabled 启停状态）。若 failures 非空请修复后重写。',
            ...(status.listError ? { listError: status.listError } : {}),
          })
        }
        catch (err) {
          return fail(err?.message ?? String(err))
        }
      },
    },

    {
      name: 'aw_plugin_read_file',
      group: GROUP,
      risk: 'read',
      description: '读取 project 插件目录内的白名单源码文件(index.mjs/client.mjs/i18n.json/README.md，≤256KB)。纯本地 containment 校验防目录逃逸与 symlink 跟随；登录用户可读，不要求写开关或 confirm。',
      inputSchema: obj({
        name: s('插件目录名(须匹配 ^[a-z][a-z0-9-]{1,31}$)'),
        file: en('文件名(白名单四选一)', ALLOWED_FILE_LIST),
      }, ['name', 'file']),
      routes: [],
      run: async (args, rt) => {
        try {
          const a = args ?? {}
          const projectDir = readHostPath(rt, 'projectPluginsDir')
          if (typeof projectDir !== 'string' || !projectDir.trim()) {
            return fail('宿主未提供 projectPluginsDir()，无法定位 project 插件目录')
          }
          const content = readPluginFile({ projectDir, name: a.name, file: a.file })
          return ok({ name: a.name, file: a.file, content })
        }
        catch (err) {
          return fail(err?.message ?? String(err))
        }
      },
    },

    {
      name: 'aw_plugin_reload',
      group: GROUP,
      risk: 'write',
      timeoutMs: 30_000,
      description: '触发宿主插件全量热重载（只 touch plugins-state.json 的 updatedAt 与 mtime，绝不修改 disabled 启停数组；无需 confirm）。约 1.5s 后返回最新插件清单精简项与装载 failures。',
      inputSchema: obj({}),
      routes: [{ method: 'GET', path: '/api/workshop/plugins' }],
      run: async (_args, rt) => {
        try {
          const statePath = readHostPath(rt, 'pluginsStatePath')
          if (typeof statePath !== 'string' || !statePath.trim()) {
            return fail('宿主未提供 pluginsStatePath()，无法触发插件热重载')
          }
          touchPluginsState(statePath)
          await sleep(1500)
          const pl = await rt.request('GET', '/api/workshop/plugins', { timeoutMs: 15_000 })
          if (!pl?.ok) {
            return ok({
              hotReloadTriggered: true,
              plugins: [],
              failures: [],
              listError: `热重载已触发，但查询插件清单失败(HTTP ${pl?.status ?? 0}): ${pl?.message ?? ''}`,
            })
          }
          return ok({
            hotReloadTriggered: true,
            plugins: extractPluginList(pl.data).map(p => ({
              name: p?.name,
              scope: p?.scope,
              enabled: p?.enabled,
            })),
            failures: extractFailures(pl.data),
          })
        }
        catch (err) {
          return fail(err?.message ?? String(err))
        }
      },
    },
  ]
}
