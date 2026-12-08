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

### 3.1 自动化门

| 门 | 结果 |
|---|---|
| 桌面契约单测（`tests/desktop-*.test.ts`） | **93/93 通过**（含本版新增 5 条） |
| 全量单元测试 | 见 §3.4（`omp-turn-alias-live` 为需要真实 OMP + broker 的实机测试，与本版无关） |
| `typecheck` | ✔ 通过 |
| `eslint`（改动文件） | ✔ 0 错误 |
| `docs:check` | **107 通过 / 0 失败** |
| 生产构建 | ✔ `Build complete!`，`.output/server/index.mjs` + 外置资产 |

### 3.2 V1 — Web 构建不得出现任何桌面专属面

用全新 `.output` + 全新 home 在 4451 起服务，真实浏览器登录后打开 `/settings`：

```json
{ "hasBridge": false, "bridgeValue": "undefined",
  "tabs": ["主题设置","运行配置","技能管理","外部 MCP","Agent 预制件","归档对话","系统"],
  "bodyMentionsDesktopTab": false, "bodyMentionsAutoUpdate": false, "pass": true }
```

7 个页签，无「桌面端」，页面上没有"自动更新"字样，`window.awDesktop` 不存在。

### 3.3 V2 — 桌面壳：桥、开关、持久化、真实检查

用隔离桌面 home（`AW_DESKTOP_HOME`）+ 独立 sidecar 端口 4463 + CDP 9341 启动源码 Electron 壳，CDP 连上内容视图实测：

- 桥：`available=true`，`platform=win32`，暴露 `available/platform/get/set/action/onState`（无 `ipcRenderer`）。
- 初始状态：`desktop=true`、`currentVersion=0.26.15`、`autoUpdate=false`（默认关）。
- 页签：8 个，含「桌面端」；页面文案与开关都在（截图 `v2-desktop-pane.png`）。
- 开关：点击 → `get()` 返回 `autoUpdate=true`，且 `electron/settings.json` 落盘 `"autoUpdate": true`。
- 真实检查：点「立即检查」后走 GitHub API，状态从 `current` 到 `current`（本地 0.26.15 > 远端最新 0.26.14），`checkedAt` 有真实时间戳；页面显示"已是最新版本"。

### 3.4 全量单元测试与发布链

| 门 | 结果 |
|---|---|
| 全量单元测试 | 2927 项：2918 通过 / 2 失败 / 9 跳过。2 失败均与本版无关并已归因：`cli-modules-load`（端口 18830 被遗留 plc-node-simulator broker pid 39812 占用，核对归属后停止，复测 6/6 过）；`omp-turn-alias-live`（需真实 OMP + broker 的实机测试，与本版无关） |
| `docs:check` | **107 通过 / 0 失败**（0.26.16 版本面同步后复验仍 107/0） |
| npm | `agentworkshop-0.26.15.tgz` 47,580,039 B；registry sha1 `3876085433616eaab8010f95883dda4ab99d2ad6` / sha512 `hOT1Yfzc49EfIP1Z3hoDFsZS0EgiWNi12sPVB26mQ5y+y8eQ+aD52CI8DUgfk8mEzimPJnNcP17MfpsmVOlAsQ==` 与本地完全一致 |
| GitHub Release v0.26.15 | 三资产全部 `uploaded`：tgz 47,580,039 / 安装器 436,386,832（SHA-256 `91b69b4c…`）/ SHA256SUMS.txt；安装器由发布包经隔离 global-style 前缀（`node build.mjs --backend <prefix>/node_modules/agentworkshop --out <dir>`）构建 |
| 发布提交 | main `43ba7b96` → merge `aaddd05a`（远端先有用户 docs 提交 e0c8b182，已合并；tag 重指后推送） |
| 桌面自动更新 E2E | **E2E 发现并修复了本版的一个 P1 缺陷**：0.26.15 `--test-variant r11` 隔离安装（独立 appId/目录，日常 0.26.14 无损——已实证）→ `AW_DESKTOP_HOME` 隔离 → autoUpdate=true → 发布 v0.26.16 → 检查 3 秒发现新版本（available）→ **但自动下载从未发起**（30 分钟观察窗零下载、`updates/` 目录不存在）。根因：检查任务体内的 `beginDownload()` 向仍被检查任务占用的任务槽申请下载槽位，恒被静默拒绝。修复（0.26.17，a95c5277）：挂起 `pendingAutoDownload` 标志、检查任务 `finally` 释放槽位后冲刷；桌面套件 **94/94**（新增回归断言）。修复后实机复测（0.26.17 变体 + 发布 v0.26.18）：**开机自动检查自发发现 0.26.18 → 自动下载（458MB）→ 静默暂存**，全自动链路真实工作；「重启并更新」仍永远由用户点击。另记录：`--test-variant` 安装的暂存/交换目录按标准产品注册表键推导（非变体目录），日常应用运行时文件锁天然阻断交换（无损）——变体安装的 in-app 切换不在 `--test-variant` 的设计范围内（供升级/卸载测试用）。全程记录 `D:/tmp/aw-r11-ustc-02615/evidence/09-desktop-auto-update-e2e.jsonl`，完整验收见 `D:/tmp/aw-r11-ustc-02615/REPORT.md`（R11：USTC 端到端产线闭环 + RSI 经验复用/隔离 + 实机演示） |

