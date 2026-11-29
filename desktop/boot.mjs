/**
 * 桌面壳启动预检（2026-11-30 安装中启动弹未捕获异常的兜底）。
 *
 * main.mjs 顶层 `import(backend/shared/config/home.mjs)` 在文件缺失时于**任何
 * 用户代码执行前**抛 ERR_MODULE_NOT_FOUND,Electron 只能弹未捕获异常框。
 * boot.mjs 作为新的 "main" 入口:打包态先确认关键文件齐,缺则弹「安装未完成/损坏」
 * 并优雅退出;dev(repo 内运行,app.isPackaged=false)不拦截。
 */
import { app, dialog } from 'electron'
import { existsSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))

if (!app.isPackaged) {
  await import(pathToFileURL(join(here, 'main.mjs')).href)
}
else {
  const backend = join(process.resourcesPath, 'backend')
  // 壳自身模块 + sidecar 入口 + 壳顶层导入的后端 home 契约 + 独立 Node 运行时
  const required = [
    join(here, 'recovery.mjs'),
    join(here, 'sidecar.mjs'),
    join(backend, 'shared', 'config', 'home.mjs'),
    join(backend, 'scripts', 'start.mjs'),
    join(process.resourcesPath, 'node', process.platform === 'win32' ? 'node.exe' : 'node'),
  ]
  const missing = required.filter(p => !existsSync(p))
  if (missing.length > 0) {
    dialog.showErrorBox(
      'AgentWorkShop 安装未完成',
      '检测到程序文件尚未解压完成或安装损坏，无法启动本地服务。\n\n'
      + '请等待安装程序结束后重新启动 AgentWorkShop；若反复出现，请重新安装。\n\n'
      + `缺少: ${missing.map(p => p.replace(process.resourcesPath, 'resources')).join('、')}`,
    )
    app.exit(1)
  }
  else {
    await import(pathToFileURL(join(here, 'main.mjs')).href)
  }
}
