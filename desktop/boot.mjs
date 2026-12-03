/**
 * 桌面壳启动预检（2026-11-30 安装中启动弹未捕获异常的兜底）。
 *
 * main.mjs 顶层 `import(backend/shared/config/home.mjs)` 在文件缺失时于**任何
 * 用户代码执行前**抛 ERR_MODULE_NOT_FOUND,Electron 只能弹未捕获异常框。
 * boot.mjs 作为新的 "main" 入口:打包态先确认关键文件齐,缺则弹「安装未完成/损坏」
 * 并优雅退出;dev(repo 内运行,app.isPackaged=false)不拦截。
 *
 * 2026-12-04 补充:静默安装需 5–15 分钟,期间手动启动必然命中缺文件弹窗,
 * 看起来像"每次安装都报错"。若探测到安装器进程仍在运行,改为提示「更新正在
 * 安装」并等待安装器退出,复检通过后继续启动 main(安装完成后重启生效);
 * 只有真损坏(无安装器运行且缺文件)或等待超时才维持错误弹窗。
 */
import { app, dialog } from 'electron'
import { existsSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { detectRunningInstaller, waitForInstallerExit } from './install-wait.mjs'

const here = dirname(fileURLToPath(import.meta.url))

const requiredPackagedFiles = () => {
  const backend = join(process.resourcesPath, 'backend')
  // 壳自身模块 + sidecar 入口 + 壳顶层导入的后端 home 契约 + 独立 Node 运行时
  return [
    join(here, 'recovery.mjs'),
    join(here, 'sidecar.mjs'),
    join(backend, 'shared', 'config', 'home.mjs'),
    join(backend, 'scripts', 'start.mjs'),
    join(process.resourcesPath, 'node', process.platform === 'win32' ? 'node.exe' : 'node'),
  ]
}

const missingOf = required => required.filter(p => !existsSync(p))

const showIncompleteError = (missing, extra = '') => dialog.showErrorBox(
  'AgentWorkShop 安装未完成',
  '检测到程序文件尚未解压完成或安装损坏，无法启动本地服务。\n\n'
  + '请等待安装程序结束后重新启动 AgentWorkShop；若反复出现，请重新安装。\n\n'
  + `${extra ? `${extra}\n` : ''}缺少: ${missing.map(p => p.replace(process.resourcesPath, 'resources')).join('、')}`,
)

const showInstallingNotice = async () => {
  // dialog 在 app ready 前不可用（0.26.3 教训）：先等 ready 再弹提示。
  await app.whenReady()
  await dialog.showMessageBox({
    type: 'info',
    title: '正在安装更新',
    message: 'AgentWorkShop 更新正在后台安装。',
    detail: '安装通常需要 5–15 分钟。安装完成后会自动启动新版本，期间请勿重复启动应用。',
    buttons: ['知道了'],
    noLink: true,
  }).catch(() => null)
}

const importMain = () => import(pathToFileURL(join(here, 'main.mjs')).href)

if (!app.isPackaged) {
  await importMain()
}
else {
  let missing = missingOf(requiredPackagedFiles())
  if (missing.length === 0) {
    await importMain()
  }
  else if (await detectRunningInstaller()) {
    // 安装器仍在运行:等待其退出,文件齐后直接继续启动(即"安装完成后重启生效")。
    await showInstallingNotice()
    const outcome = await waitForInstallerExit({ hasInstaller: detectRunningInstaller })
    missing = missingOf(requiredPackagedFiles())
    if (outcome === 'exited' && missing.length === 0) {
      await importMain()
    }
    else {
      showIncompleteError(missing, outcome === 'timeout'
        ? '安装用时过长，已停止等待。'
        : '安装程序已结束，但仍缺少上述文件。')
      app.exit(1)
    }
  }
  else {
    showIncompleteError(missing)
    app.exit(1)
  }
}
