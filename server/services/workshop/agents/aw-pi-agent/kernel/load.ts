/**
 * pi 内核的唯一加载入口。
 *
 * 设计约束（spec §5、spike 结论）：对 `@earendil-works/pi-coding-agent` 的 import
 * 只允许出现在本目录。其余代码依赖 `../types` 的窄接口，由测试替身驱动。
 *
 * 加载顺序（打包分发契约，2026-12-01 实测）：
 *   ① `AW_PI_KERNEL_MODULE` 环境变量（测试/诊断旁路）；
 *   ② 裸说明符经 Node 正常解析 —— npm 发行包与桌面载荷把整棵依赖树嵌套在
 *      `node_modules/agentworkshop/node_modules/` 内（desktop/build.mjs 的 copyTree
 *      + checkBackend 契约携带并强制校验），运行期自然命中；
 *   ③ vendored 回退：`<configRoot>/harness/aw-pi/vendor/node_modules/` 下的受管副本
 *      （离线/企业环境可预置；`npm i --prefix <vendor 根> @earendil-works/pi-coding-agent@1.7.0`
 *      即可离线补装）。主解析失败时按 package.json 的 exports['.'] 以文件 URL 加载。
 *
 * 说明符在运行时求值（环境变量旁路 + 拼接兜底）：Rollup/Nitro 无法静态解析，
 * pi 及其传递依赖（pi-ai 的 AWS/Bedrock、quickjs-wasm）因此不进入构建期依赖图。
 * 静态字面量或被折叠的常量拼接都会触发 Nitro 冷构建 OOM（>4GB 堆）。
 * 依赖缺失时回合产出 HARNESS_NOT_CONFIGURED，注册表仍可列出该引擎。
 */
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { resolveRunMode } from '@/shared/config/home.mjs'

export const PI_NOT_INSTALLED = 'PI_NOT_INSTALLED'
export const PI_PACKAGE_NAME = ['@earendil-works', 'pi-coding-agent'].join('/')
export const PI_PACKAGE_VERSION = '1.7.0'

type PiModule = typeof import('@earendil-works/pi-coding-agent')

const PI_SPECIFIER = process.env.AW_PI_KERNEL_MODULE || PI_PACKAGE_NAME

/** vendored 受管根（供 CLI 指引/诊断展示） */
export function piVendorRoot(): string {
  return join(resolveRunMode().configRoot, 'harness', 'aw-pi', 'vendor', 'node_modules')
}

/** 从 package.json 的 exports 解析 ESM 入口（字符串/数组快捷形态或 {'.'} 映射形） */
function resolveEntryFromPackage(dir: string): string | null {
  const manifestPath = join(dir, PI_PACKAGE_NAME, 'package.json')
  if (!existsSync(manifestPath)) return null
  try {
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as {
      exports?: unknown
      main?: string
    }
    const base = join(dir, PI_PACKAGE_NAME)
    const pick = (value: unknown): string | null => {
      if (typeof value === 'string') return join(base, value)
      if (value && typeof value === 'object') {
        const shaped = value as { import?: unknown, default?: unknown }
        if (typeof shaped.import === 'string') return join(base, shaped.import)
        if (typeof shaped.default === 'string') return join(base, shaped.default)
      }
      return null
    }
    // exports 的形态：字符串 → 全部条件；数组 → 依次回退；对象 → 按 '.' 子键
    if (typeof manifest.exports === 'string') return join(base, manifest.exports)
    if (Array.isArray(manifest.exports)) {
      for (const item of manifest.exports) {
        const hit = pick(item)
        if (hit) return hit
      }
      return null
    }
    if (manifest.exports && typeof manifest.exports === 'object') {
      const dot = (manifest.exports as Record<string, unknown>)['.']
      const hit = pick(dot)
      if (hit) return hit
    }
    if (typeof manifest.main === 'string') return join(base, manifest.main)
  }
  catch { /* 损坏的 manifest 按缺失处理 */ }
  return null
}

/** 从指定 vendored 根加载（测试可注入临时根） */
export async function loadPiFromVendor(vendorRoot: string): Promise<PiModule> {
  const entry = resolveEntryFromPackage(vendorRoot)
  if (!entry) throw new Error(`vendored 目录中没有 ${PI_PACKAGE_NAME}: ${vendorRoot}`)
  return import(pathToFileURL(entry).href) as Promise<PiModule>
}

let cached: Promise<PiModule> | null = null

export function loadPi(): Promise<PiModule> {
  cached ??= (import(/* @vite-ignore */ PI_SPECIFIER) as Promise<PiModule>)
    .catch(async (primaryError: unknown) => {
      // ② 失败 → ③ vendored 回退
      try {
        return await loadPiFromVendor(piVendorRoot())
      }
      catch (vendorError: unknown) {
        cached = null
        const primary = primaryError instanceof Error ? primaryError.message : String(primaryError)
        const vendor = vendorError instanceof Error ? vendorError.message : String(vendorError)
        const failure = new Error(
          `${PI_PACKAGE_NAME}@${PI_PACKAGE_VERSION} 未安装或加载失败。\n`
          + `  常规解析: ${primary}\n`
          + `  vendored 回退: ${vendor}\n`
          + `  修复方式: 在应用依赖树中安装 ${PI_PACKAGE_NAME}@${PI_PACKAGE_VERSION}，`
          + `或将其预置到 ${piVendorRoot()}（npm i --prefix 该目录的上级 ${PI_PACKAGE_NAME}@${PI_PACKAGE_VERSION}）。\n`
          + `  详见 aw-pi 内核加载契约（server/services/workshop/agents/aw-pi-agent/kernel/load.ts）。`,
          { cause: primaryError },
        )
        ;(failure as Error & { code?: string }).code = PI_NOT_INSTALLED
        throw failure
      }
    })
  return cached
}
