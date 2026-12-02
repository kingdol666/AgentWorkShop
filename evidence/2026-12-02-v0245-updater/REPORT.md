# v0.24.5 桌面更新器修复轮 —— 失败根因、重试机制与验收（2026-12-02）

## 1. 现象

用户截图：更新中心显示 **「更新失败 / 更新包完整性校验失败，未执行安装」**，页脚 `失败阶段：check`，而右上角当前版本为 `v0.24.4`（即已是最新发布）。检查更新按钮无法消除错误。

## 2. 根因（已复现，非网络问题）

1. `v0.24.4` Release 上传的校验清单资产名是 **`SHA256SUMS`**；更新器 `desktop/update.mjs` 在 `parseRelease()` 里硬编码要求 **`SHA256SUMS.txt`**，找不到就抛 `release is missing the exact installer or SHA256SUMS.txt`。
2. 该解析发生在**版本比较之前**：即使当前 `0.24.4` 与远端 `0.24.4` 相同，也先因资产名失败，永远走不到 `current`。
3. `desktop/main.mjs` 的 `updateError()` 用 `/SHA[- ]?256|checksum/i` 匹配错误文本；上述消息含 `SHA256SUMS`，被误映射为 **“更新包完整性校验失败”**，且阶段固定为 `check`，掩盖了真实原因。

复现命令与输出（修复前，Release 仅有 `SHA256SUMS` 时）：

```
node -e "import('./desktop/update.mjs').then(m=>m.checkForUpdate({currentVersion:'0.24.4',timeoutMs:30000})).catch(e=>console.log('ERROR',e.code,e.message))"
ERROR undefined release is missing the exact installer or SHA256SUMS.txt
```

发布资产实测（修复前）：`agentworkshop-0.24.4.tgz`、`AgentWorkShop-Setup-0.24.4-win-x64.exe`、`SHA256SUMS`（无 `.txt`）。

## 3. 修复

### 3.1 发布侧（即时止血）

- 向 `v0.24.4` 补传 `SHA256SUMS.txt`（内容与 `SHA256SUMS` 一致）；保留旧名以兼容手工校验。
- 复验：`checkForUpdate({currentVersion:'0.24.4'})` → `current`；`{currentVersion:'0.24.3'}` → `available`（`SHA256SUMS.txt`）。
- **安装版 UI 复验**：在已安装的 0.24.4 上通过 CDP 打开更新中心并点击「检查更新」，状态为 **已是最新**、无错误（截图 `update-center-0.24.4-after-asset-fix.png`，状态 `update-center-check-0.24.4.json`）。这一步证明用户的原始报错已由发布资产修正消除。

### 3.2 更新器代码

- **版本先判**：`parseReleaseHead()` 只解析 tag/version/notes；`checkForUpdate()` 先比较版本，非新版本直接返回 `current`，不再要求安装包/校验资产存在。
- **双资产名**：`SHA256SUMS.txt` 优先；仅存在旧名 `SHA256SUMS` 时接受；两者并存取 `.txt`；重名歧义 fail-closed（`UPDATE_RELEASE_INCOMPLETE`）。
- **结构化错误码**：`UPDATE_RELEASE_INCOMPLETE` / `UPDATE_SUMS_INVALID` / `UPDATE_DIGEST_MISMATCH` / `UPDATE_CACHE_INVALID` / `UPDATE_RATE_LIMITED`，UI 文案按码映射，不再用 `SHA256` 文本猜。
- **重试**：元数据请求最多 5 次，指数退避 + full jitter（单次等待上限 8s）；限流读取 `Retry-After` 并回传 `retryAfterMs`；桌面端失败后按 15s→30s→60s→120s→300s 自动重查，成功后清零；有已知发布状态时用 notice 提示而不是覆盖成 error。
- **下载完整性**：SHA-256 不匹配时删除损坏文件并从零重下**一次**，仍失败才报 `UPDATE_DIGEST_MISMATCH`；中断下载沿用已验证的 ETag/Range 续传；本地 ready 缓存校验失败时忽略并重下，不阻塞检查。
- **交互**：更新中心显示上次成功检查时间；失败阶段本地化（检查更新/下载更新/校验更新包/安装更新）；`current` 显示“已是最新版本，检查于 HH:mm”。
- **文档**：`docs/desktop.md` 更新检查/重试/校验清单说明；changelog 与 README 同步；`docs:check` 102/0。

代码锚点：`desktop/update.mjs:121` `parseReleaseHead()`、`:134` `parseRelease()`、`:203` `retry()`、`:220` `retryAfterMs()`、`:360` `checkForUpdate()`、`:649` `downloadUpdate()`（二次干净重下）；`desktop/main.mjs:427` `updateError()`、`:468` `scheduleCheckRetry()`、`:479` `checkUpdate()`；`desktop/chrome/update-center.html` 状态文案/上次检查时间/阶段本地化。

## 4. 验收

| 项 | 结果 |
|---|---|
| 更新器单测 | 21/21（含旧资产名、非新版本无资产、资产缺失码、Retry-After、瞬时失败重试、校验失败干净重下） |
| 真实 GitHub 检查 | 发布 v0.24.5 后：`0.24.4 → available 0.24.5`、`0.24.5 → current`（`SHA256SUMS.txt`）；修复前仅 `SHA256SUMS` 时 0.24.4 也报错 |
| 全量单测 | 2,734 项 / 2,730 通过 / 0 失败 / 4 跳过 |
| typecheck / eslint / docs | 通过 / 通过 / 102 通过 0 失败 |
| 生产构建 | 通过（8GB heap） |
| boot smoke | 6/6 |
| 安装包 | `AgentWorkShop-Setup-0.24.5-win-x64.exe` 429,051,504 B，sha256 `9ab96149…`；npm 包 47,345,825 B，sha256 `0de4f64f…` |
| Release | `v0.24.5`（2026-12-02，非 draft）：tgz + installer + `SHA256SUMS` + `SHA256SUMS.txt`；tag `2120ae25` |
| 0.24.4 安装版检查 | 更新中心显示 **发现新版本 v0.24.5**（`update-center-0.24.4-offers-0.24.5.png`、`update-center-offer.json`） |
| 真实更新下载 | 通过 0.24.4 更新中心“系统代理”完整下载 v0.24.5：429,051,504 B，8.4–12 MB/s，60s 到达 **已就绪 100%**；落盘文件 sha256 `9ab96149de48…` 与 Release 的 `SHA256SUMS.txt` 一致（`update-download-watch.json`、`update-center-0.24.4-ready-0.24.5.png`） |
| 安装 | 用同一哈希的安装器 `/S` 就地安装（0.24.4 → 0.24.5）：`ProductVersion 0.24.5.0`，后端 `package.json 0.24.5`，新端口 58000，`/api/health` = `ok / workshop ready` |
| 安装后更新中心 | **PASS**：显示“已是最新版本，检查于 15:45”，无错误（`update-center-0.24.5.png`、`update-center-check.json`） |
| 安装后冒烟 | **13/13**：登录、314 条历史消息、产线在册、双通道 10 个真实样本、ChannelAgent 生命周期（建频道/加成员/派发/COMPLETED/停用/移除） |
| npm publish | 仍为 `ENEEDAUTH`（本机未登录 registry） |

## 5. 边界与未声称项

- 本修复不改变更新器的信任模型：仅 HTTPS + 固定 GitHub 主机 + SHA-256 清单；安装包未签名。
- 本轮验证了真实下载（429MB，哈希一致）与就地安装；安装使用的是同一已验证安装器 `/S`，**应用内“安装并重启”确认框未点击**（该 WSH 助手路径在 0.17.x 轮已实机验证，本轮未改动）。
- 429/断网/代理不可用等失败路径由 21 项单测与代码路径覆盖；未在真实限流下等待完整退避窗口。
- 0.24.4 观测到的 sidecar 重启/事件循环饥饿仍为开放性能项，与本更新器修复分开记录。
