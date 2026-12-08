# RELEASE ACCEPTANCE — v0.26.15（桌面自动更新开关）

日期：2026-12-08 · 基线：`main` 上 0.26.14 发布提交之后的第一个功能版本。

## 一、本版范围

只有一个主题：**桌面端自动更新开关 + 桌面专属设置页**，以及把它接进设置界面。不改 Web 路由、不改 DAQ/DCW 行为、不动产线工具面。

## 二、实现

| 层 | 改动 | 文件 |
|---|---|---|
| 契约 | 新增 `autoUpdate`（默认 `false`）；新增 `APP_CHANNELS` / `APP_SETTING_KEYS` / `APP_ACTIONS` 与 `isAppSetting`、`isAppAction` | `desktop/chrome/contract.mjs` |
| 桥 | 新增沙箱 preload，只暴露 `window.awDesktop`（`get`/`set`/`action`/`onState`），不暴露 `ipcRenderer` | `desktop/chrome/app-preload.cjs` |
| 主进程 | 内容视图挂 preload；`registerAppIpc()`；发送方校验（内容视图主 frame + 本实例 origin）；状态推送 `sendToApp()`；自动更新开启时发现新版本即后台下载（随后自动静默暂存）；打开开关时补齐本轮已发现的下载 | `desktop/main.mjs` |
| 前端 | 新增「桌面端」页签：版本、开关、状态（检查/发现/下载进度/校验/后台安装/已暂存/失败）、立即检查、打开更新中心、重启并更新 | `app/components/settings/DesktopPane.vue`、`app/pages/settings.vue` |
| 文案 | 中英文各一组 `settings.desktop*` 键 | `i18n/locales/{zh-CN,en}.ts` |

**安全边界（沿用既有纪律 + 本版新增）**

1. 下载完成、普通退出都**不会**触发安装或重启；只有用户点「重启并更新」才走切换助手。autoUpdate 只把「检查 → 下载 → 静默暂存」变成自动，最后一步永远手动。
2. 桥只接受一个设置键与三个动作；其余名字、路径、shell 动作一律拒绝。
3. 发送方必须是内容视图主 frame，且 URL 仍在本实例 origin 下（应用用 history 路由，故按 origin 前缀校验）。
4. 出站仍走既有更新传输层：仅 https/api 固定仓库、重定向逐跳校验、拒绝环回/私有/保留地址（`isPublicAddress` + `assertPublicHost`）。
5. 桌面专属 UI 由 `window.awDesktop` 决定；Web 构建没有 preload，页签与文案都不渲染。

## 三、验证

（下节在实测后填写具体输出。）
