# AgentWorkShop 0.26.12 发布与复验记录

- 记录日期：2026-12-07
- 代码提交：`0d4c3a0f`（tag `v0.26.12`）
- GitHub Release：<https://github.com/kingdol666/AgentWorkShop/releases/tag/v0.26.12>

## 一、发布资产

| 资产 | 大小 | 状态 |
|---|---:|---|
| `AgentWorkShop-Setup-0.26.12-win-x64.exe` | 442,496,611 B | uploaded |
| `agentworkshop-0.26.12.tgz` | 47,650,149 B | uploaded |
| `SHA256SUMS.txt` | 200 B | uploaded |

下载校验：

- 安装包 Release URL 返回 HTTP 200，`Content-Length=442496611`；Range 请求成功返回前 1 MiB。
- 完整下载安装包 442,496,611 B 后计算 SHA-256，与发布校验和一致。
- 从 Release 下载 `SHA256SUMS.txt` 与本地文件逐字节一致。
- 安装包 SHA-256：`3cf4c1e0e138d95f8f135a0720a5914116aaf13d28599250c4261e08dabe4c5d`。
- npm 包 SHA-256：`610d524f1b5169b78cbd3a080d52539bb80696c489839b0f435fdd587f84ff40`。

> npm registry 未发布（无 npm 凭据）；npm 包作为 GitHub Release 资产提供。

## 二、应用更新器检查

使用 `desktop/update.mjs` 的 `checkForUpdate` 对已发布 Release 实测：

```json
{
  "status": "available",
  "currentVersion": "0.26.11",
  "release": {
    "version": "0.26.12",
    "tag": "v0.26.12",
    "installer": {
      "name": "AgentWorkShop-Setup-0.26.12-win-x64.exe",
      "size": 442496611
    },
    "sums": { "name": "SHA256SUMS.txt", "size": 200 }
  }
}
```

当前版本 `0.26.12` 检查时返回 `status=current`（在单独调用中验证；`probeUpdateConnection` 直连 CDN 在 60 秒超时，未作为通过项）。

## 三、安装版验收

- 安装目录：`%LOCALAPPDATA%\Programs\agentworkshop`。
- `resources\backend\package.json` 版本：`0.26.12`。
- 后端端口 50392 健康：`status=ok`、`version=0.26.12`、`degraded=false`。
- `desktop-status.json`：`phase=ready`、`bootStage=ready`、`service=online`、`windowVisible=true`、`lastError=null`。
- 卸载器 `Uninstall AgentWorkShop.exe` 存在。

## 四、问题复现

| 复现项 | 实测结果 |
|---|---|
| `save_memory` 缺 `title` | HTTP **400**，`VALIDATION_ERROR` |
| `objectStoreOnline`（embedded） | **true**；`mqttOnline=true`、`tsdbOnline=true`、`degraded=false` |
| 桌面模式同 home 第二个写入者 | 退出码 **2**，stderr 提示占用 PID 56736、端口 50392 与 `taskkill` 建议 |
| 干净空 home 注册前登录 | HTTP **401**，`UNAUTHORIZED`，非 500 |
| 通用频道 `line_status` | 被拒：“通用频道不开放产线工业工具。” |
| 产线合规写入 | HTTP **200 transport-ack** |

## 五、真实产线作业

- 产线 `ln-b43538ee`、产品 `pd-139c6308`、DAQ `dn-a5d560a1`、DCW `dw-46f66358`、配方 `rc-2e62c7e4`。
- 窗口 89–101 m/min，`stepLimit=2`；频道 `24c05365-5fe2-467d-80fb-7c0a7bdb98a1`，agent `f0fa44f5-fe00-40f4-acee-2624b44480c0`。
- 基线厚度 55.329 μm（21 桶）。
- 95→89.2：**409 STEP_LIMIT_EXCEEDED**（5.8 > 2）。
- 106：**400 RECIPE_LIMIT_EXCEEDED**。
- 95→93.5：**200 transport-ack**，attempt `wat-2d901cfc-d88`。
- 写后最后 10 桶均值 55.37 μm，对基线 55.05 μm **+0.581%**。
- `line_status` 返回运行中批次 `rr-5b2135c7`，已打标 87 样本。

## 六、全功能验收

| 套件 | Run ID | 结果 |
|---|---|---|
| quick | `20261207042137-18vc` | 55 pass / 2 warn / 0 fail / 0 skip — PASS |
| integrated | `20261207043308-okg` | 74 pass / 3 warn / 0 fail / 0 skip — PASS |

警告均为软告警，硬门禁为绿。

## 七、仍未闭环

1. npm registry 发布（无凭据）。
2. 0.26.11 → 0.26.12 的 NSIS 覆盖升级/卸载链路；本次仍为“旧目录改名后全新安装”。
3. 桌面窗口截图白屏的渲染器侧复核；状态与后端健康正常。
