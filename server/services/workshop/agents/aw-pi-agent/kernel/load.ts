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
 * 说明符在运行时读取（环境变量旁路 + 拼接兜底）：Rollup/Nitro 无法静态求值，
 * 因此 pi 及其传递依赖（pi-ai 的 AWS/Bedrock、quickjs-wasm）不会进入构建期依赖图。
 * 静态字面量或被折叠的常量拼接都会触发 Nitro 冷构建 OOM（>4GB 堆）。
 * 运行期由 Node 从 node_modules 正常解析。
 */
const PI_SPECIFIER = process.env.AW_PI_KERNEL_MODULE
  || ['@earendil-works', 'pi-coding-agent'].join('/')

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
