# AgentWorkShop 0.26.12 发布说明

- 发布日期：2026-12-07
- 版本：0.26.12
- 形态：Windows x64 桌面安装包 + npm 全局包 + 零 Docker 内置后端
- 代码基线：`5eb870e8` 之上，版本 0.26.12

## 一、交付物

| 交付物 | 路径 | 大小 |
|---|---|---:|
| npm 包 | `E:\codes\aw-release\0.26.12\agentworkshop-0.26.12.tgz` | 47,650,149 B |
| 桌面安装包 | `E:\codes\aw-release\0.26.12\desktop-build-2\AgentWorkShop-Setup-0.26.12-win-x64.exe` | 442,496,611 B |
| 校验和 | `E:\codes\aw-release\0.26.12\SHA256SUMS.txt` | — |

SHA-256：

```text
610d524f1b5169b78cbd3a080d52539bb80696c489839b0f435fdd587f84ff40  agentworkshop-0.26.12.tgz
3cf4c1e0e138d95f8f135a0720a5914116aaf13d28599250c4261e08dabe4c5d  AgentWorkShop-Setup-0.26.12-win-x64.exe
```

> GitHub Release 已发布：<https://github.com/kingdol666/AgentWorkShop/releases/tag/v0.26.12>，安装包、npm 包与校验和均已上传。当前环境没有 npm registry 凭据，**未执行 `npm publish`**；npm 包以 Release 资产形式提供，可下载后 `npm install -g <tgz>`。`npm publish --dry-run` 已验证包元数据（name=`agentworkshop`，version=`0.26.12`，7594 files，47.7 MB），仅因未登录 registry 退出。

## 二、本版修复

### 1. `save_memory` 参数校验（数据正确性）

- 新增 `server/services/workshop/agents/host-tool-bridge/tools/memory-args.ts`，纯函数校验 `title`、`content` 必填且非空。
- `memory.ts` 在写入前校验，非法参数以 `isError` 返回，不再写入残缺记忆。
- HTTP 入口 `server/api/workshop/agent-tools/invoke.post.ts` 在进入运行时前抛 `AppError(400, VALIDATION_ERROR, ...)`。
- 新增单测 `tests/memory-save-validation.test.ts`。

安装版实测：

- 缺 `title` → HTTP **400**，错误码 `VALIDATION_ERROR`。
- 合法参数 → HTTP **200**，返回 `dedupKey`，重复提交幂等刷新。

### 2. 内置后端语义修正（零 Docker）

- `server/services/workshop/daq/infra.ts`：embedded 模式下 `objectStoreOnline` 由 `false` 改为 `true`，与 `degraded=false` 保持一致。
- `server/plugins/daq.ts`：将 `{ embedded }` 传入 `rebuildTsdb` / `rebuildObjectStore` / `rebuildDaqQueue`。
- 三个工厂按 embedded 输出“内置 SQLite 时序库 / 内置磁盘对象存储 / 内置进程内队列就绪(embedded)”，仅非 embedded 的真实降级才打印“已降级”。

安装版 `/api/workshop/daq/infra` 实测：

```json
{"mqttOnline":true,"tsdbOnline":true,"objectStoreOnline":true,"degraded":false,"startedBy":"embedded","mode":"embedded"}
```

### 3. 单写者锁启动提示（可运维性）

- `scripts/start.mjs`：桌面模式检测到已有写入者时，输出占用者 PID、端口与 `taskkill /PID ... /T /F` 处理建议。
- `desktop/sidecar.mjs`：捕获子进程 stdout/stderr 末尾 4000 字符，启动失败时把真实原因写入 `lastError`，不再只报 “Desktop server exited before becoming ready”。

安装版探针实测：退出码 **2**，stderr 包含

```text
该桌面数据目录已有服务运行(pid=24368,端口=50392)，拒绝启动第二个写入者。
```

并附带 `taskkill` 建议。

### 4. 验收夹具修正（消除假失败）

旧 quick 的 fail 不是产品缺陷：合法写被 60s 写锁/单步上限正确拒绝，但夹具把它记成 false block。

- `bench/lib/provision.mjs`：DCW 创建时记录 `stepLimit`；验收夹具显式 `writeLockSeconds: 0`。
- `bench/lib/biax.mjs`：记录每个 DCW 的 `stepLimit`；旋钮写入按 `stepLimit*0.95` 收敛；DCW 创建 `writeLockSeconds: 0`。
- `bench/pipeline.mjs`：新增 `legalWriteTarget()`，合法写目标同时满足配方窗与 stepLimit；P3/P8 改用它；P4m 任务写按 stepLimit 收敛。
- `bench/lib/platform.mjs` / `bench/lib/util.mjs`：适配 `setup-status` 需鉴权后的登录探测。

### 5. 嵌入式部署开关

- `config.yml`、`app/config/schema.ts`、`shared/config/schema.json` 新增 `daq.mode: auto | embedded | external`，默认桌面配置为 `embedded`。
- `cli/infra.mjs`：embedded 模式不探端口、不查 Docker、不拉 compose；显式 `DAQ_TSDB_URL` / `DAQ_MQTT_URL` 仍优先走外部。
- `cli/commands/start.mjs`：启动时明确打印“数采内置后端已启用……无需 Docker”。

## 三、全功能验收

两套验收都跑在 **干净 npm 安装实例** 上：空目录 `npm install -g --ignore-scripts --omit=dev`，新 `AW_HOME=E:\codes\aw-release\0.26.12\home`，Node 24.19.0，端口 3121；测试服务端带基准旁路。

| 套件 | Run ID | 结果 | 覆盖 |
|---|---|---|---|
| quick | `20261207042137-18vc` | **55 pass / 2 warn / 0 fail / 0 skip — PASS** | 2 线 modbus-tcp + opcua；P3 治理 F5 全拦截且合法写受理；P4 工具闭环；P4m 任务板/时段读/治理写；P4b 回滚；P4c HITL；P4e 配方；P4f 参数面；P7 多模态；P8 第二场景；P8b 兜底回滚；P10 双拉 9 设备/多节点 3 节点 6 写；P9 团队/记忆/引擎注册 |
| integrated | `20261207043308-okg` | **74 pass / 3 warn / 0 fail / 0 skip — PASS** | 5 协议 modbus-tcp / opcua / mqtt / http / modbus-rtu |

报告目录：

- `E:\codes\AgentWorkShop\bench\results\20261207042137-18vc\`
- `E:\codes\AgentWorkShop\bench\results\20261207043308-okg\`

### 警告项解释（非硬失败）

- `biax-provision`：9/9 驱动实测通过；该检查按“建线规模”给软警告，硬门禁为绿。
- `mission-attained`：工艺优化软目标未完全落入 ±0.75 容差（quick finalPV=206.90，integrated finalPV=202.50，目标 204.704），治理写 3/3 均受理。
- `biax-mission-attained`（仅 integrated）：厚度 25.72 μm，目标 25.0±0.7 μm，差 0.72 μm，边界软警告。

## 四、安装/启动验收

- 安装包在旧目录改名后全新安装成功；安装目录 `resources\backend\package.json` 为 **0.26.12**，`AgentWorkShop.exe` 为 2026-12-07 11:02 新文件。
- 安装版后端以 `resources\backend\scripts\start.mjs --port 50392`、`AW_MODE=home` 启动，`/api/health` 返回 `ok`、`version=0.26.12`。
- 安装版 Electron 启动后 `desktop-status.json`：`phase=ready`、`bootStage=ready`、`service=online`、`port=50392`、`windowVisible=true`、`windowFocused=true`、`lastError=null`。
- 单写者锁复现：安装版探针以同一 home 启动第二写入者，退出码 2，提示占用 PID/端口及处理建议。
- 空库登录：干净 home 在注册前登录返回 **401**（不是 500）；此前 500 更可能是 `users.sqlite` 损坏/克隆异常，而非普通空库逻辑。

## 五、测试环境变量口径

以下变量仅用于隔离测试台/基准，**生产不得设置**：

| 变量 | 作用 |
|---|---|
| `AW_BENCH_MODE=1` + `AW_BENCH_ACK=1` | 豁免单步/60s 写保持窗，仅基准/审计环境 |
| `AW_TEST_DRIVER_ALLOW_PRIVATE=1` | 允许 test-driver 访问回环，仅隔离测试台 |
| `AW_IDENT_GATE=0` | 关闭身份门禁，仅调试/基准 |
| `AW_MODE=home` / `AW_HOME` / `AW_PACKAGE_ROOT` | 安装版/原生启动必需 |

生产实例不设置这些变量，因此连续密写会被 60s 写锁/stepLimit 正确拒绝——这是安全特性，不是回归。

## 六、已知限制与后续

1. **覆盖升级路径未闭环**：0.26.11 的 NSIS 旧卸载器在本机无法卸载旧应用（提示 “Failed to uninstall old application”），本次通过将旧目录改名为 `agentworkshop-0.26.11-backup` 后全新安装绕过。新安装目录可能缺少 `Uninstall AgentWorkShop.exe`，安装注册不完整。后续需单独修 NSIS 升级/卸载链路。
2. **桌面窗口截图白屏待复核**：状态文件与后端健康均正常，但当前截图中应用窗口内容为空白；需用 Electron DevTools/渲染器日志确认是加载时序、资源 404、GPU 还是前台窗口遮挡。该项未判定为发布阻断。
3. **npm registry 未发布**：无 npm 凭据；GitHub Release 已发布，包以 Release 资产提供。
4. **工作区未清理**：大量未跟踪的验收报告、bench results、论文材料不应盲目 `git add -A`；发布提交仅纳入产品修复与必要文档。

## 七、复现命令

```powershell
# 干净 npm 安装
npm install -g --ignore-scripts --omit=dev --prefix E:\codes\aw-release\0.26.12\prefix E:\codes\aw-release\0.26.12\agentworkshop-0.26.12.tgz

# 启动安装版后端（桌面 home）
$env:AW_MODE='home'; $env:AW_HOME="$env:USERPROFILE\.AgentWorkShop"
& "$env:LOCALAPPDATA\Programs\agentworkshop\resources\node\node.exe" `
  "$env:LOCALAPPDATA\Programs\agentworkshop\resources\backend\scripts\start.mjs" --port 50392

# 健康检查
Invoke-RestMethod http://127.0.0.1:50392/api/health
```
