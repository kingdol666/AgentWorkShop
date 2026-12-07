# AgentWorkShop 0.26.13 发布说明

- 发布日期：2026-12-08
- 版本：0.26.13
- 形态：Windows x64 桌面安装包 + npm 全局包 + 零 Docker 内置后端
- 代码基线：`b6bb83be`（0.26.12）之上——`8cff284e` 发布提交、`3b7c2420` dev 模式修复、`effd82e1` 验收证据脱敏、`484d9300` CI 工作流修复；标签 `v0.26.13` 指向 `effd82e1`，全部产物由该提交构建。`484d9300` 不含产品代码：工作流文件与单测不在发布包内；冒烟脚本随 `scripts/` 入包，标签上是首请求只等 60 秒的版本（`main` 上已放宽到 180 秒并重试一次），不影响运行时行为。标签之后的 `main` 另有两个不涉及产品代码的提交：`75607e98`（发布记录与本文件）、`be03ccd3`（单测临时目录清理）。

## 一、交付物

| 交付物 | 文件 | 大小 |
|---|---|---:|
| npm 包 | `agentworkshop-0.26.13.tgz` | 47,392,214 B（6917 个文件） |
| 桌面安装包 | `AgentWorkShop-Setup-0.26.13-win-x64.exe` | 442,434,763 B |
| 校验和 | `SHA256SUMS.txt` | — |

SHA-256：

```text
5c7b6ae683297a776209cd2461255958a9fadccd4ae771c304d2baa80aa7702f  agentworkshop-0.26.13.tgz
d09b78f5e173e25832840a46ad41e37256ed4c3285661487f4e7fa0f53587041  AgentWorkShop-Setup-0.26.13-win-x64.exe
```

> **发布地址**：<https://github.com/kingdol666/AgentWorkShop/releases/tag/v0.26.13>（2026-12-08 发布，非草稿、非预发布）。
>
> 三个资产上传后逐个回读核对：大小与本地一致，GitHub 侧 SHA-256 摘要与上表逐位相同；发布后经匿名接口再核对一次，结果一致。
>
> **未发布到 npm registry**（本机没有 npm 凭据）：请从本 Release 下载 tarball 后 `npm install -g ./agentworkshop-0.26.13.tgz`。

## 二、本版修复

### 1. Windows 短路径配置根崩溃（可用性）

配置根或数据根含 8.3 短名分量时（部分 Windows 上 `%TEMP%` 展开为 `C:\Users\ADMINI~1\…`），Node 24 的 libuv 会在被监听目录的首个事件上终止进程，表现为"端口监听后约 1 秒进程消失、健康检查超时"。配置根、数据根、桌面数据根现在在入口处统一展开为长路径，各 `fs.watch` 调用点再规范化一次（`shared/config/home.mjs` 的 `canonicalPath`）。

### 2. 探索步判定闭环（功能缺陷）

`optimization_explore` 的回包此前不带本次下发开的优化记录号，而 `dcw_judge` 只认 `opt-*` 记录号——Agent 照回包里的探索记录号去判定，必得"记录不存在"，记录只能等后续试验顶替或系统兜底。现在回包带出 `opt-*`；`dcw_judge` 也接受 `opt-exploration-*` 并解析为其所属的 open 优化记录（归属与绑定鉴权不变）。`rollback` 判定后的指引改为权限模型 v2 下实际存在的回退途径。

流水线实测：优化任务 2 次受治理写全部开记录，终记录由 Agent 判定为 `keep`；双拉任务 5 写 5 判定入册。

### 3. Lead 监督历史落盘（功能缺陷）

lead 的监督回合把工具事件写入频道当前根任务的历史时，走的是进度上报面（仅 assignee 可写）。根任务改派给 worker 后，lead 的每个工具事件都被 403，一次工具调用刷两条 error 日志，工具时序全部丢失。现在走专用的监督历史面（仅频道 lead 可用、只写历史、终态设防一致），进度上报面与其 REST/MCP 开放面不变。

### 4. 干净检出的生产构建内存上限（可构建性）

`aw build` 与首启自动构建为构建子进程显式设置 Node 堆上限 8 GB。Node 默认上限在 64 GB 内存机器上约 4.1 GB，冷缓存的 Nitro 服务端打包会内存溢出、以 134 退出。

### 5. 开发模式启动（本轮验收中发现并修复）

发布候选提交上 `aw dev` / `pnpm dev` 起不来，而生产构建、全部单测与安装版端到端都是绿的：

- 数据目录单实例守卫插件用相对路径导入 `shared/config/home.mjs`。dev 构建把 `shared/` 下的 `.mjs` 外置成 `file://` URL，相对导入被重定位到盘根下的错误目录，实例对任何请求返回 500。已改回 `@/` 别名（本仓库 115 处同类的既有约定）。
- 仪表盘告警队列在 setup 顶层启动 30 秒定时器。Nuxt dev 的 interval compat 在服务端渲染路径上抛错，首页 SSR 返回 500（自 2026-11-12 起存在）。

两项修复落在 `3b7c2420`，并补上守卫：`scripts/ci-dev-smoke.mjs`（真起 `aw dev`，检查健康门、首页与 `/daq` 的 SSR、鉴权门，已接入 CI）与两条静态单测（`shared/` 下 `.mjs` 的值导入必须走别名；组件不得在 setup 顶层启动定时器）。

### 6. 文档、文案与验收夹具

- 新增《连接协议与频道绑定》（中英）：11 步覆盖设备接入、数采/数控节点创建、产线与配方、频道创建与绑定、权限与拆除，每步给出 REST 与驱动配置。页面内容由 `scripts/onboarding/verify-protocol-doc.mjs` 对着带接入证明的模拟器逐步回放校验。
- 纠正产线权限、数采协议、数控读写、产线接入四篇指南中与实际不符的表述；HITL 指南的调控闭环一节按权限模型 v2 更新。
- `sim-attest.mjs` 的 `--sim-port` 限定为 4011–4056。
- 优化任务的达标判据明确为"受治理的设定值回读"；判定结果如实断言。MCP live 套件补"设备不可达时开跑必须 fail-closed"负例。桌面测试变体使用独立的可执行文件名，安装器不再按映像名结束正在运行的正式版。
- `acceptance-rsi-live-e2e.mjs` 不再把管理员 token 写进证据报告（`effd82e1`）。

## 三、全功能验收

全部在提交 `effd82e1` 上执行。安装版套件打的是**由发布 tarball 干净安装**的实例（空目录 `npm install -g --ignore-scripts --omit=dev`，全新 `AW_HOME`，仓库外目录经全局 `aw.cmd` 启动）。

| 层 | 套件 | 结果 |
|---|---|---:|
| T0 静态门禁 | 文档一致性 · README lint · i18n 对齐 · CSS 变量 · RSI 红线 | 107/0 · 通过 · 通过 · 180/289 · 35 文件 0 设备写 |
| T1 单元与契约 | 单元测试 · typecheck · eslint | **2847（2841 通过 / 0 失败 / 6 跳过）** · 通过 · 通过 |
| T1 dev 启动 | `test:dev-smoke`（`aw dev`：健康门 + SSR + 鉴权） | **4/4** |
| T2 实机（dev） | 优化器 live · 模型闭环 live · 本体 live · 工具面多 Agent | 105/0 · 53/0 · 87/0 · 40/0 |
| T3 回归面（安装版） | api-live · 鉴权矩阵 · REST 鲁棒性 · 模板隔离 · AgentTeam · MCP live | 73/73 · 29/0 · ALL PASS · 38/0 · 25/0 · 35/0 |
| T3 RSI | RSI 真实链路（沉淀 → 晋升门 → HITL → 回读 → 配对评测 → 回滚） | 32/0 |
| T4 治理（安装版，生产态） | 产线治理 · 协议文档 11 步回放 | 44/0 · 73/0 |
| T4 崩溃恢复 | crash-cycle（常规 → 硬杀 → 重连恢复 → 消费缺口重投） | A/B/C 全 PASS |
| T5 集成流水线 | `--profile integrated --seed 42 --cl-seeds 3` | **78/78** |
| T5 安装启动 | 干净前缀全局 shim 仓库外启动 | **9/9** |
| T5 桌面端 | 0.26.12 → 0.26.13 运行中覆盖升级 → 卸载 | 见第五节 |

远端 CI：标签提交 `effd82e1` 上的工作流文件有一处 YAML 错误（步骤名含未加引号的「冒号+空格」），整份工作流解析失败，那次运行一条作业都没跑。`484d9300` 修正后 `main` 上的 CI 全绿——`quick-gate` 12 步与 `build-smoke`（生产构建冒烟 + dev 启动冒烟）全部 success，并补了一条按 YAML 解析工作流文件的单测，让这类错误在本地就失败。

集成流水线（Run ID `20261207220705-go8`）：可配置产线 4 条 + 1 条卫星数采，五协议 modbus-tcp / opcua / mqtt / http / modbus-rtu；治理拦截 100%；闭环 J/J* 97.8%（3 个种子，最差 96.3%）；闭环写 3 次、被拒 0 次；系统越窗兜底 110.1 s 触发并自动恢复；双拉线 5 写 → 25.10 μm；写入 p50 29.2 ms。

同一包上的第一次运行（`20261207215144-12x8`）为 77 通过 / 1 警告 / 0 失败：机器当时同时在做桌面安装器压缩与 RSI 套件，第 1 条产线工具闭环的一轮写入遇到模拟器 Modbus 3 秒响应超时，平台如实记为失败。负载降下来后的重跑即 78/0/0；两次都没有改代码或断言。

报告目录：`bench/results/20261207220705-go8/`（未入库；摘要与报告见证据目录 `pipeline/`）。

## 四、CII 实验矩阵

11 项实验对期刊结论逐条给证据。复跑平台是 `8cff284e` 的生产构建（基准态 3317 / 生产态 3319，模拟器 4015）；该构建与发布构建的服务端代码除仪表盘页面 SSR 块外逐字节一致（`docs/audit/evidence/2026-12-08-v02613-acceptance/build-compare/`：归一化后 3908 份不同内容里 3898 份相同），结论对发布包成立。结果目录在 `bench/results/cii-final-*`（未入库，按 `bench/PIPELINE/EXPERIMENT-RUNBOOK.md` 复现）。

| # | 实验 | 结果 | 支撑的结论 |
|---|---|---|---:|
| 1 | N1 双臂消融（60 例） | 生产臂 60/60 达成，消融臂 30/60；McNemar p = 1.86×10⁻⁹ | 治理闭环对任务达成有显著作用 |
| 2 | 下边界探针 | 54/54 接受 · 54/54 拒绝 · 53/53 回读 · 1 跳过 | 合法写不误拦，越界写不漏拦 |
| 3 | 审批门 | `manual` 批准后设备值改变、拒绝后不变；`auto` 臂直写生效 | HITL 审批真实生效 |
| 4 | 授权探针 | 未绑定拒绝 / 绑定后接受 / 跨节点拒绝 | 节点级授权三轨有效 |
| 5 | C0 静态保持 | 0/3 达成，写入 0 次 | 不调控就不会自己达标 |
| 6 | C1 确定性策略 | 3/3 达成，写入 3 / 9 / 6 次 | 对照臂可复现 |
| 7 | 场景协议探针 | 合法受理 100/100，结构拒绝 100/100，回读 100/100，三场景各一遍 | 协议面与写控一致 |
| 8 | 铸膜多种子闭环（种子 42–51） | C0 0/10 vs C1 10/10；ΔJ 17.41 ± 2.04（14.03–19.91）；J/J* 0.963–0.977；71 次写 0 次被拒 | 多种子显著且稳定 |
| 9 | PLC 层 | 13 通过 / 0 失败 / 0 警告 / 0 跳过，100.0 / 100 | 现场协议层功能完整 |
| 10 | 生产防护（生产态） | 节点量程 / 配方窗 / 步长 / 60s 间隔 / 保持窗五层各自拒绝（400 / 409 / 429），零穿透 | 生产态四层限界有效 |
| 11 | C3 真实 LLM 多轮（25 分钟预算） | COMPLETED，PV 32.41 入带，6 次写 / 6 轮，未触发预算上限 | 真实模型下端到端可用 |

C3 运行期间平台日志里 `supervise task-history write failed` 与 `仅 assignee 可上报任务` 均为 **0 次**（修复前每个工具事件两条 403）。

实验 6 与 7 的首跑各遇到一次模拟器 Modbus 3 秒响应超时（机器高负载时的外部依赖瞬态，平台如实记为失败、没有假确认），重跑即绿；两次重跑都没有改代码，也没有放宽断言。

## 五、安装、启动与桌面端

安装与启动（安装版实测）：

- `health.version=0.26.13`、`workshop=ready`、`daq.degraded=false`；数采内置后端 `mode=embedded`（SQLite 时序库 + 进程内队列 + 磁盘对象存储），环境里没有任何 Docker / Timescale / 外置 MQTT 变量。
- 注册前受保护 API 返回 401；工具注册表 available=total；数采网关 `running=true`；插件全部装载、零失败。
- 生产构建启动冒烟 6/6（健康门、SSR 首页、鉴权 401、缺会话密钥时拒绝启动）。

桌面端（隔离测试变体 `test-r4`，独立可执行文件名，不触碰正式安装与用户数据；安装器载荷取自从未运行过的干净前缀）：

- **运行中覆盖升级 0.26.12 → 0.26.13**：安装器退出 0；安装目录 `resources\backend\package.json` 为 **0.26.13**，卸载器在位，注册表 `DisplayVersion=0.26.13`，安装目录下无残留进程，正式版进程清单前后一致。重新启动 14 秒就绪，`desktop-status.json` 为 `phase=ready / service=online / lastError=null`，`/api/health` 返回 `version=0.26.13`，数据目录沿用。
- **全新数据目录首运行**：6 秒就绪；在窗口里走"创建管理员并进入"后进入仪表盘，本轮改动过的告警队列卡片正常渲染（截图见证据目录 `desktop/first-run-dashboard.png`）。
- **卸载**：卸载器退出 0（28.9 秒），注册表项清除，安装目录只剩原地调用的卸载器自身（`_?=` 方式无法自删），已手动移除。本机正式安装（0.26.12）与其数据未受影响。

## 六、测试环境口径（本轮踩到的五个坑）

以下变量仅用于隔离测试台/基准，**生产不得设置**：

| 变量 | 作用 |
|---|---|
| `AW_BENCH_MODE=1` + `AW_BENCH_ACK=1` | 豁免单步限幅与 60s 写保持窗，仅基准/审计环境 |
| `AW_IDENT_GATE=0` | 关闭可辨识性门禁，仅调试/基准 |
| `AW_TEST_DRIVER_ALLOW_PRIVATE=1` | 允许 test-driver 访问回环 HTTP 设备，仅隔离测试台 |
| `AW_ALLOW_PRIVATE_OUTBOUND=1` | 允许驱动连回环地址，仅隔离测试台 |
| `security.allowRegistration=true`（运行时设置） | 测试套件自建用户用；默认 false，首管理员就位后自助注册关闭 |

1. **治理类套件必须打生产态实例。**基准态会豁免单步限幅与 60s 写间隔，正是产线治理 L12e/L12f 与协议回放第 7 步的断言对象；打到基准态实例上会得到 4 个假失败。
2. **安装过并直接拉起过的前缀不能用来打桌面安装器。**以安装目录为 cwd 拉起服务会在包根长出 `data/workspaces`，`desktop/build.mjs` 的后端白名单会如实拒绝。打包必须用从未运行过的干净前缀。
3. **依赖用目录联接借来的工作树不能用来出发布包。**sourcemap 的 `sources` 会带进被借目录名，rollup 的分块边界也会变。发布构建必须在有真实 `node_modules` 的检出里做。
4. **dev 模式与生产构建是两条模块图。**生产冒烟全绿不代表 `pnpm dev` 能起来——这正是第二节第 5 项的两处缺陷能漏过全部既有门禁的原因，现已用 `test:dev-smoke` 补上。
5. **GitHub 工作流的步骤名含「冒号+空格」时必须加引号。**`- name: Dev boot smoke (aw dev: health, …)` 不加引号时整份工作流解析失败，GitHub 上一条作业都不跑，而按文本匹配的单测照样通过。现在单测先把工作流文件按 YAML 解析，再断言各道门禁都在。

## 七、已知限制与说明

1. **仅模拟器证据**：未做物理 PLC / HIL 验收。五协议设备全部是本机回环上的模拟器端点。
2. **npm registry 未发布**：当前环境没有 npm 凭据，未执行 `npm publish`。npm 包以 GitHub Release 资产形式提供，下载后 `npm install -g <tgz>`；registry 仍是 v0.26.11。
3. **`health.mode` 字段是配置值**：`/api/health` 的 `mode` 取自 `config.yml` 的 `app.mode`（出厂默认 `dev`），与进程是否为生产构建无关。属命名遗留，不影响行为。
4. **构建不可逐字节复现**：产物含构建时间戳、Nuxt 构建 id 与构建根的绝对路径（`server/chunks/_/nitro.mjs` 里的 i18n 语言包路径）。同一提交在同一目录重建可复现；换目录则这些元数据不同。
5. **频道工作目录随 cwd**：频道工作目录缺省为 `<cwd>/data/workspaces/<channelId>`。`aw start`（home 模式）与桌面端都以 AW Home 为 cwd，所以落在数据根内；直接 `node .output/server/index.mjs` 启动则落在当时的工作目录。
6. **DCW 节点不校验未知的 `driverConfig` 键**（已有文档说明）。
7. **历史证据文件里有失效 token**：`docs/audit/evidence/2026-10-28-live-demo/scenario.json` 与 `docs/audit/evidence/2026-11-28-phase2-full-scenario/manifest.json` 各含一个早已销毁的隔离实例 token。RSI 套件本轮已不再写入；这两个历史文件未改动（清理需要重写历史，属单独决定）。
8. **未覆盖项**：HITL live 端到端受本机 `omp` 模型配置阻塞（其落库与门控由确定性测试覆盖）；IDD 后端缺席，相关检索结果为空。真实 LLM 实验在本轮早些时候曾一次触到所用密钥的 3 小时预算上限（LLM 422 `ExceededBudget`），额度恢复后重跑通过；最终构建上的复跑一次通过。
9. **模拟器在高负载下偶发 Modbus 3 秒响应超时**：本轮造成两次实验首跑瞬态与一次流水线软警告，平台都如实记为失败、没有假确认，重跑即绿。属模拟器侧的外部依赖瞬态，不是治理门误拦。

## 八、复现命令

```powershell
# 干净 npm 安装(发布 tarball)
npm install -g --ignore-scripts --omit=dev --prefix E:\aw-prefix .\agentworkshop-0.26.13.tgz

# 仓库外目录经全局 shim 启动(默认初始化 ~/.AgentWorkShop;独立试用请先指定全新的 AW_HOME)
cd $env:TEMP
$env:AW_HOME = "$env:TEMP\aw-trial-home"
E:\aw-prefix\aw.cmd start --port 3320

# 健康检查
Invoke-RestMethod http://127.0.0.1:3320/api/health
```

```bash
# 从源码(标签 v0.26.13):生产构建冒烟 + dev 启动冒烟
git clone --depth 1 --branch v0.26.13 https://github.com/kingdol666/AgentWorkShop.git && cd AgentWorkShop
pnpm install && pnpm run build && pnpm run test:boot-smoke && pnpm run test:dev-smoke
# 标签上的 dev 冒烟脚本对首个页面请求只等 60 秒且未显式绑定回环地址,机器繁忙时可能超时;
# main 上的版本(484d9300)显式绑定 127.0.0.1,并放宽到 180 秒、超时重试一次。

# 源码门禁
pnpm run test:unit && pnpm run typecheck && pnpm run lint && pnpm run docs:check

# 协议文档逐步回放(对着带接入证明的模拟器)
$env:AW_BASE='http://127.0.0.1:3320'; $env:AW_TOKEN='<管理员 token>'
$env:AW_ONBOARD_ATTESTATION='<sim-attest.mjs 产出的 attestation.json>'
node scripts/onboarding/verify-protocol-doc.mjs --devices proto-mbtcp,proto-mbrtu,proto-opcua,proto-mqtt,proto-http
```
