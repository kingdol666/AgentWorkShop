/**
 * pi 内核的唯一加载入口。
 *
 * 设计约束（spec §5、spike 结论）：对 `@earendil-works/pi-coding-agent` 的 import
 * 只允许出现在本目录。其余代码依赖 `../types` 的窄接口，由测试替身驱动。
 *
 * 动态 import 而非静态：依赖缺失时回合应产出 HARNESS_NOT_CONFIGURED，
 * 注册表仍可列出该引擎（与 claude 适配器的既有口径一致）。
 */

export const PI_NOT_INSTALLED = 'PI_NOT_INSTALLED'

type PiModule = typeof import('@earendil-works/pi-coding-agent')

/**
 * 说明符在运行时拼接：Rollup/Nitro 无法静态解析动态 import，因此 pi 及其
 * 传递依赖（pi-ai 的 AWS/Bedrock、quickjs-wasm）不会进入构建期依赖图
 * （否则 Nitro 构建需要 >4GB 堆）。运行期由 Node 从 node_modules 正常解析。
 */
const PI_SPECIFIER = ['@earendil-works', 'pi-coding-agent'].join('/')

let cached: Promise<PiModule> | null = null

export function loadPi(): Promise<PiModule> {
  cached ??= (import(/* @vite-ignore */ PI_SPECIFIER) as Promise<PiModule>).catch((err: unknown) => {
    cached = null
    const message = err instanceof Error ? err.message : String(err)
    const failure = new Error(`@earendil-works/pi-coding-agent 未安装或加载失败: ${message}`, { cause: err })
    ;(failure as Error & { code?: string }).code = PI_NOT_INSTALLED
    throw failure
  })
  return cached
}
