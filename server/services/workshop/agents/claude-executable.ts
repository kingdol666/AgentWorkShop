import { createRequire } from 'node:module'
import { isAbsolute, join, relative, sep } from 'node:path'
import { accessSync, constants, realpathSync } from 'node:fs'

/** Nitro may relocate the SDK without its platform binary. Resolve from the installed backend, never a team's cwd. */
export function claudeSdkExecutable(root = process.env.AW_PACKAGE_ROOT ?? process.cwd()): string | undefined {
  const platform = `${process.platform}-${process.arch}`
  const bin = process.platform === 'win32' ? 'claude.exe' : 'claude'
  const variants = process.platform === 'linux' && !usesGlibc() ? [platform + '-musl', platform] : [platform]
  try {
    const modules = realpathSync(join(root, 'node_modules'))
    const localOnly = (target: string) => {
      const path = relative(modules, realpathSync(target))
      return !isAbsolute(path) && path !== '..' && !path.startsWith('..' + sep)
    }
    const sdkEntry = createRequire(join(root, 'package.json')).resolve('@anthropic-ai/claude-agent-sdk')
    if (!localOnly(sdkEntry)) return
    const sdk = createRequire(sdkEntry)
    for (const variant of variants) {
      try {
        const file = sdk.resolve(`@anthropic-ai/claude-agent-sdk-${variant}/${bin}`)
        if (!localOnly(file)) continue
        accessSync(file, constants.X_OK)
        return file
      }
      catch { /* try the next compatible package */ }
    }
  }
  catch { /* missing or incomplete SDK installation */ }
}

function usesGlibc(): boolean {
  const report = process.report?.getReport() as { header?: { glibcVersionRuntime?: string } } | undefined
  return Boolean(report?.header?.glibcVersionRuntime)
}
