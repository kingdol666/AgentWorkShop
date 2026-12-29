# v0.39.2 发布与桌面端在线升级 + MCP 实机闭环验收（2026-12-29）

## 1. PR 合并与远端仓库状态

- `AgentWorkShop` 相关 PR：#459（内置 MCP 适配插件与 297 工具目录、9 个 MCP-first skills，merge `fafa930a`）、#460（共享链路采集调度/实时读数防迟到覆盖/RTU 修复与发布说明，merge `45b81454`）、#462（`0.39.2` 版本定稿，merge `827d501588b7b90a79c999fa65ad3d002229ab9c`）均已合并进 `main`。
- #462 CI：`quick-gate` PASS（8m2s）、`build-smoke` PASS（3m1s）。#459 CI 亦全绿后合并。
- 并行会话的重复 `0.39.2` PR #461 与已合并的 #462 冲突（CONFLICTING），已注明取代关系后关闭（其远端分支保留未删）。
- `v0.39.1` 由并行 R72 流程在 `ccd4e27758470302081818848c7e27162d2a2689`（#458 R72 单独验收）先行发布，经确认后**保持 tag 与资产原样不动**；承载 MCP 插件的版本定为 **`0.39.2`**。
- `v0.39.2` tag 精确锁定在构建提交 `827d501588b7b90a79c999fa65ad3d002229ab9c`，GitHub `/releases/latest` 已指向 `v0.39.2`。后续 `main` 上另有 PR #463（merge `f52a0d4d`）合入 DAQ 采集绑定修复，该 PR 不在 `v0.39.2` 安装包内，但已纳入本地主工作目录同步与回归。
- 独立 skills 仓库 [aw-mcp-skills](https://github.com/kingdol666/aw-mcp-skills)：远端 `main` 与本地均为 `0608e5bde1f07c382b7bb5ada01b0b0f0364499`；自导出后仓库内 `skills/`、`.agents/skills/`、`mcp/`、`server/plugins-builtin/mcp-adapter/` 相对最新 `main` 零 diff。注意该独立仓库当前为 **private**（外部用户拉取需授权或改为 public）。

## 2. v0.39.2 Release 资产与校验

- 发布页：https://github.com/kingdol666/AgentWorkShop/releases/tag/v0.39.2
- 构建来源：干净 worktree 检出 `827d501588b7b90a79c999fa65ad3d002229ab9c`，`node bin/aw.mjs build` → `npm pack` → 隔离前缀 `npm install -g --ignore-scripts`（校验 9 个内置 skills 与 `mcp-adapter` 插件载荷齐全）→ `desktop/build.mjs` 打包 NSIS。
- 采用 draft 上传完全部 3 个资产、核对 GitHub 资产 digest 与本地 SHA-256 一致后再转正式发布，避免上传窗口暴露不完整 Release。

| 资产 | 大小 (bytes) | SHA-256 |
| --- | --- | --- |
| `agentworkshop-0.39.2.tgz` | 60676457 | `c8b132d4ba4d6a9f9e89cf78313306ecbcd0046580a09c777d79ebc34115d46c` |
| `AgentWorkShop-Setup-0.39.2-win-x64.exe` | 439442186 | `2f869de7bc6da64736bf7b9187d6646103b1b3ae9c92d24230e9bf52636c7018` |

- 远端 `SHA256SUMS.txt` 经 `gh api` 重新下载并与本地逐字节比对一致；发布脚本亦确认 `v0.39.1` tag 前后未变化。

## 3. 桌面在线升级：0.39.1 → 0.39.2（更新中心真实链路，17/17 PASS）

- 驱动方式：以 CDP 附加到真实更新中心窗口 target（满足 `isDesktopPageSender` sender 校验），调用 `window.awUpdateCenter.action(...)`；安装路径为系统真实安装目录 `C:\Users\87287\AppData\Local\Programs\agentworkshop`。
- 数据隔离：桌面进程以独立 `AW_HOME=D:\tmp\aw-mcp-desktop\home` 运行，**不触碰用户生产 `~/.AgentWorkShop` 与仓库 `.AgentWorkShop` 数据库**。
- 基线说明：升级前安装目录曾被并行会话中途终止的 NSIS 写残缺；先用 NSIS 已完整解压的原载荷 `$PLUGINSDIR\7z-out`（101,825 文件）补齐并通过关键二进制 SHA-256 比对，冷启动实测 `currentVersion=0.39.1` 健康、`Browser.close` 零残留后，才作为在线升级基线。
- 实测状态流：`idle` → `check` → `available` → `download`（`downloading`，速度约 6–13 MB/s，`total=439442186`）→ SHA256 校验后 `ready` → 自动后台暂存 `staging` → `staged`（`stagedVersion="0.39.2"`）。
- `restart-apply` → 应用退出并执行切换助手（结果 `applied`）→ 原子换目录：正式目录 `package.json` 版本 `0.39.2` 且包含 `server/plugins-builtin/mcp-adapter/index.mjs`；原 `0.39.1` 完整备份到 `agentworkshop.prev`；`agentworkshop-staged` 消费完成。
- 注册表与卸载器：`DisplayName=AgentWorkShop 0.39.2`、`DisplayVersion=0.39.2`、`UninstallString` 指向正式目录且原生 `Uninstall AgentWorkShop.exe` 已存在；`InstallLocation` 指向正式目录。
- 升级后重启：桌面后端在原持久端口 `60453` 恢复 `/api/health` 200（`version="0.39.2"`）；升级前签发的用户 token 升级后请求 `/api/users/me` 仍返回 200（账号与数据延续）。
- 结构化证据：[step1-update-report.json](step1-update-report.json)；截图：[02-update-center-staged-0.39.2.png](02-update-center-staged-0.39.2.png)（升级前 0.39.1、暂存完成待重启 100%）。

## 4. 桌面安装版 MCP「设计 → 下发作业 → 验收」实机演示（桌面 0.39.2）

原始结构化记录：[desktop-mcp-clean-report.json](desktop-mcp-clean-report.json)（全新隔离 `AW_HOME`，桌面 `currentVersion=0.39.2`，MCP 外部客户端经 Streamable HTTP 连接插件默认端口 `3920`）。

### 4.1 内置插件默认装载与总闸 fail-closed

- `mcp-adapter` 随安装包**默认装载且启用**（`scope="builtin"`, `enabled=true`），无需手动安装；监听器在默认 `http://127.0.0.1:3920/mcp` 自启，MCP `tools/list` 返回 **297** 个工具。
- 初始平台 `mcp.enabled=false`：`aw_status` 免闸可用且 `mcpEnabled=false`，业务工具 `aw_line_list` 被 fail-closed 拒绝；调用插件管理接口 `enable-integration` 后，**同一 MCP 会话内** `mcpEnabled` 热变为 `true` 且自环指向桌面自身后端（`port=54079`，非仓库 `3297`）。
- 无 Bearer 的 MCP `initialize` 返回 HTTP 401（前序 step2 实测通过）。

### 4.2 R42 写安全 live gate：先证 fail-closed，再用真实 HTTP 快照正测（未用任何测试绕过开关）

- **负例（平台原生安全行为）**：桌面生产模式下 `AGENTWORKSHOP_TEST`/`AW_BENCH_MODE` 均未开启，当外部 PLC host `/api/snapshot`（默认 `127.0.0.1:5080`）不可达时，`recipe-write-guard.ts` 触发 fail-closed，拒绝 `startLine` 初始写设备并落审计：`设定 120℃ 被拒:实时产线状态不可用（host /api/snapshot 不可达/超时），拒绝写设备`（`LIVE_STATE_UNAVAILABLE`）。
- **正例（真实 HTTP 快照服务，非注入 mock）**：启动本地真实 HTTP 服务 `http://127.0.0.1:55713/api/snapshot`，每次请求动态生成当前毫秒时间戳、`state=3`（运行态）、`tripCode=0`、`link.state="online"`，通过桌面 sidecar 继承的 `AW_HOST_BASE_URL` 指向它，并**显式删除** `AGENTWORKSHOP_TEST` 与 `AW_BENCH_MODE`；live gate 真实发起 HTTP 拉取并放行（`snapshotRequests` 计数 >0）。

### 4.3 设计（影子孪生 + 产线/节点/配方供给开跑）

- `aw_sim_twin_build`：插件托管影子模拟器端口 `4011`（非 4010），nonce+pid 归属自证通过（`managed running, attested`），蓝图生成孪生活性自检 `liveness.pass=true`，3 个信号 export 完整。
- `aw_daq_test_driver` / `aw_dcw_test_driver`：对模拟器 `modbus-tcp` 真实连通预检通过（读寄存器 40003 与写寄存器偏移检查，非 mock）。
- `aw_onboarding_provision`：创建模拟产线 `ln-f13c840c`、DCW `dw-d4b1eefe`（反应温度SP）、DAQ `dn-2f758141`（反应温度PV）与压力PV、产品 `MCP演示产品`、配方 `rc-4181d6a0`，`lineStarted=true`、`controllerStarted=true`（初始 120℃ 写入经真实 live gate 与回读完成）。

### 4.4 下发作业（HITL 治理写 + Project 依赖工作项）

- **HITL 审批前不越权写**：提案目标 `120→122`，卡片进入 `aw_hitl_pending` 后**人工批准前**独立 `aw_dcw_read` 回读仍为 `120`。
- **MCP 审批后设备证实**：`aw_hitl_respond(confirmed:true)` → 提案卡离列 → 回执「已获批准并整批下发,全部参数设备证实(1/1,批次 rr-681ab)」；延时后独立 `aw_dcw_read` 回读值为 **`122`**（真实 Modbus 写入与回读证实）。
- **Project 治理派发**：MCP 创建 supervised Project 并编组频道、交付物与 `dependsOn` 工作项 W1→W2 → 计划审批 `request-approval` + `approval_decide` 通过 → 依赖负例：W1 未完结时派发 W2 被平台以 HTTP 409 `DEPENDENCY_RUNNING` 拒绝 → 依赖与审批就绪后 `aw_project_work_item_dispatch` 派发 W1 成功，`aw_project_observability` 返回项目全景。

### 4.5 验收与桌面 Electron UI 截图

- `aw_daq_samples`：反应温度PV 时序样本非空（`points` 返回，样本含 avg/min/max/cnt，PV 均值约 110.99℃）。
- `aw_line_verify`（模拟线 `mode=test-write`）：`overallPass=true`，`summary={pass:5,fail:0,skipped:1}`（V1/V2/V4/V5/V6 pass，V3 skipped，与仓库隔离 E2E 模拟线结果口径一致）。
- 独立平台 REST 交叉复核：`/api/workshop/dcw/lines/{id}` 产线存在且 `simulated=true`，`/api/workshop/dcw` 与 `/api/workshop/daq` 中 DCW/DAQ 节点均为 `modbus-tcp` 驱动且挂载在该线。
- 桌面 Electron 窗口内实机渲染与截图（均确认 `window.awDesktop.available===true` 与界面版本标识 `v0.39.2`）：
  - [clean-03-desktop-0.39.2-mcp-panel.png](clean-03-desktop-0.39.2-mcp-panel.png)：MCP 控制台面板运行中、总闸开启、297/297 工具、真实 `http://127.0.0.1:3920/mcp` 端点（「一键复制配置」代码块内含接入令牌，截图已将该代码框区域整块遮盖脱敏）。
  - [clean-04-desktop-0.39.2-daq-live.png](clean-04-desktop-0.39.2-daq-live.png)：数采中心展示刚接入的「反应温度PV」（正常、实时约 110.50℃、趋势曲线、1500ms 采样、modbus-tcp）与压力PV，产线运行中。
  - [clean-05-desktop-0.39.2-project.png](clean-05-desktop-0.39.2-project.png)：项目详情页直观展示 **W1「已派发」、W2「等待上游工作项」** 的依赖治理结果。

### 4.6 收尾与原始计数诚实说明

- 干净复跑脚本原始结果为 **32 PASS / 1 FAIL**，JSON 原样保留未涂改：唯一 FAIL 是脚本在收尾时先执行了 `client.close()` 关闭 MCP 客户端，再调用 `aw_sim_stop`，导致停止调用未由脚本发出（测试脚本调用顺序失误，非平台接口缺陷）。
- 脚本随后通过 CDP `Browser.close` 优雅关闭桌面，**平台随桌面退出回收了其托管的影子模拟器子进程**；独立事后 TCP 连接探测确认 `127.0.0.1:4011` 已拒绝连接（无监听），安装目录残留进程数为 `0`（含 sidecar `node.exe`）。该事后验证已单独记入 JSON 的 `postRunVerification` 字段。

## 5. 证据边界与已知限制

- 本轮产线/设备读写证据均来自桌面插件托管的 **模拟器（Modbus TCP loopback，SIL 性质）**，不是物理 PLC/HIL 证据，也不构成生产准入。
- Windows 桌面安装器为本机构建的**未签名候选包**（`signExecutable: false`），更新器按 `SHA256SUMS.txt` 校验完整性。
- npm/桌面安装包不包含 `plc-node-simulator` 源码目录；在桌面安装版上使用 `aw_sim_start`/`aw_sim_twin_build` 自动拉起托管影子时，本次显式将插件设置 `sim_source_dir` 配置为仓库内已装依赖的 `plc-node-simulator` 路径。若指向已有模拟器（`simBase`），无需源码目录。
- 本次所有桌面升级与业务演示都在隔离 `AW_HOME` 下完成，用户生产配置根 `~/.AgentWorkShop` 未被改动；用户日常打开已升级的桌面（桌面快捷方式已指向新版 `0.39.2`）后，插件监听默认在 `3920` 自启，业务调用仍需在「系统设置 → MCP 集成」或插件面板开启 `mcp.enabled` 总闸，并填入插件面板接入令牌。
