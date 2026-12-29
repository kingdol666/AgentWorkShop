# 快速开始

**只想试用工作台？** 安装已发布的版本，用脚本引擎 `mock` 完成第一次对话。不需要模型凭据、Docker 或设备。本站的源码更新见[更新日志](./changelog.md)；已发布版本和资产以 [GitHub 最新发布](https://github.com/kingdol666/AgentWorkShop/releases/latest)为准，npm 上的版本可能不同。

## 前置条件

CLI 需要 Node.js 24.x（24.11.0 起）或 26.0.0+，且 `node:sqlite` 支持 FTS5。Windows 安装器（若发布页提供）自带运行时；npm 包方式同样支持 macOS 与 Linux。

## 选择安装方式

从 [GitHub 最新发布](https://github.com/kingdol666/AgentWorkShop/releases/latest) 下载 `agentworkshop-X.Y.Z.tgz` 与同一发布的 `SHA256SUMS.txt`。将 `X.Y.Z` 替换为文件名中的版本号。先计算文件的 SHA-256（`sha256sum agentworkshop-X.Y.Z.tgz`，或 PowerShell 中的 `Get-FileHash ./agentworkshop-X.Y.Z.tgz -Algorithm SHA256`），确认与清单一致，再运行：

```bash
npm install -g ./agentworkshop-X.Y.Z.tgz
aw start
```

发布包已包含生产构建，无需再次构建。若发布页提供 Windows x64 安装器，可下载、校验后启动桌面应用。macOS/Linux 桌面安装包需使用对应平台的 DMG/AppImage 并在该平台实机验证；当前 Windows 安装包的应用内自动更新仅替换 Windows 安装。

## 第一次对话

1. CLI 启动后打开 `http://localhost:3001`，或直接打开桌面应用。新实例的首个注册账号成为管理员。CLI 默认使用 `~/.AgentWorkShop` 存放配置和数据；隔离试用时，在启动前将 `AW_HOME` 指向一个全新的目录。
2. 进入工作流工作区，新建普通频道，在 Leader 的引擎设置中选 `mock`。打开**新对话**并发送普通消息，脚本引擎会回复并创建会话。
3. 用任务模式或 `/task` 提交可跟踪任务。[工作台指南](./harness-ui.md)介绍侧栏分组和会话操作；换用真实模型时参见[执行引擎指南](./multi-harness.md)。

## 方式 A —— 安装 npm 上已有的版本

先用 `npm view agentworkshop version` 核对 registry 提供的是所需版本，再运行：

```bash
npm install -g agentworkshop
aw start
```

`npx agentworkshop start` 也从 npm registry 取包并启动，仍会初始化配置和数据目录。它不会安装仅在 GitHub 发布的版本。

## 方式 B —— 源码运行

```bash
git clone https://github.com/kingdol666/AgentWorkShop.git && cd AgentWorkShop
pnpm install
pnpm dev          # → http://localhost:3000(端口取自 config.yml)
```

生产部署(源码):

```bash
pnpm build        # nuxt build → .output/
pnpm start        # 端口取自 config.yml → server.prod.port
```

> 在源码检出内,配置根是项目里的 **`.AgentWorkShop/`** 文件夹(运行时覆盖/数据/项目级插件),
> 而 `config.yml` / `.env` 留在检出根,作为版本化的工厂默认值。

> **生产环境变量红线**:`AW_BENCH_MODE` 与 `AW_RATE_LIMIT_OFF` 都必须**不设置**。
> 前者是 `bench/` 基准管线的消融开关(置 1 会停用 API 限流、豁免在线探索限频,并允许
> `x-aw-bench-arm` 头旁路软联锁层;硬量程与结构层校验不可旁路),缺省即恒 full 臂;
> 后者只停用 API 限流。两者都在模块加载时读取——启动前确认不存在,误配时启动日志会告警。

## 数采后端:内置模式与 Docker 模式

数采的数据链路(下沉队列 + 时序库 + 对象存储)有两种后端,由 `daq.mode` 选择:

| 模式 | 后端 | 适用 |
|---|---|---|
| `embedded`(默认) | SQLite 时序库 + 进程内队列 + 磁盘对象存储 | 单机、桌面端;零外部依赖,不需要 Docker |
| `auto` | 新建默认本机栈优先按策略编排。缺少 Docker 或编排文件时回退到内置存储，重启后沿用 | 希望自动配置的单机 |
| `external` | 独立 MQTT、TimescaleDB 和对象存储 | 已有外置服务或需要专用数据库的部署 |

**离线安装**　Windows 安装包自带 Node.js。保持默认的 `embedded` 即可使用本地采集、历史查询和图像存储。接入远程模型需要对应服务，使用 Python 训练需预先安装相应环境和模型。进程内队列不保证断电时尚未写入的样本能够恢复。

自动回退只适用于默认本机地址和自动启动策略。显式外部 URL、既有外部规划或指定外置模式下，断线时请恢复原服务。可在数采中心或 `/api/health` 的 `daq` 字段确认实际模式。切换库前先备份，历史数据不会自动搬迁。

切换:`aw config set daq.mode auto`(或改 `config.yml` / 环境变量 `AW_DAQ_MODE`),重启生效。

Docker 模式下,**依赖端口被占用不会导致启动失败**。服务启动时逐个检查三个依赖的宿主机端口(MQTT `1883`、Timescale `5432`、MinIO `9000`):

- 端口空闲 → 就在该端口拉起;
- 被别的服务或容器占用(别的项目的 Timescale、本机装的 PostgreSQL、同机另一套 AgentWorkShop 先启动的栈)→ 自动改用空闲端口(配置端口 +1 起顺延,用完请系统分配),后端连新端口;
- 容器名 `awshop-daq-*` 已属于别的 compose 项目、同名栈的凭据与本数据目录不一致、或同名数据卷的口令未知 → 按数据目录派生一套独立身份(容器名 / 项目名 / 数据卷),**不接管、不改动别人的容器与数据**。

规划结果写入 `<数据目录>/daq-infra-plan.json`(连同可手动复现的 `docker compose` 命令行),重启沿用;数采页顶部会提示改用了哪些端口,`aw doctor` 与 `GET /api/workshop/daq/infra` 的 `endpoints` / `relocated` / `stack` 字段是同一份信息。

几点约定:

- 只有「本机回环地址 + 本机生成的凭据」才视为平台自管的依赖。运维在 `config.yml` / 环境变量里显式给了某个依赖的凭据,该依赖按外部服务直连、不换端口;`daq.startInfrastructure: never` 则三个依赖全部只直连。
- 选端口时会实际试绑一次,Windows 的保留端口段不会被选中。
- 首次启动需要下载镜像(约 3 GB)。`docker compose` 超过 45 秒未结束时自动转后台继续,服务照常启动;数采先显示「正在拉起」,就绪后自动恢复采集,不需要重启。
- 对象存储(MinIO)是可选依赖:它的镜像拉不下来时,MQTT 与 Timescale 照常拉起,图像帧降级到本地磁盘,数采页会提示原因;恢复后点「重连」即可。镜像可用 `AW_DAQ_OBJECTSTORE_IMAGE` 环境变量替换。
- 改了配置里的端口,下次启动以新配置为准(容器重建,数据卷不变)。

## 更新

`aw update` 查询 npm registry，而非 GitHub：

```bash
aw update --check
aw update
```

如果目标版本仅在 GitHub 提供，请从[发布页](https://github.com/kingdol666/AgentWorkShop/releases/latest) 下载并校验该版本的 tarball，再用上面的本地安装命令。Windows 桌面端使用独立的 GitHub Releases 更新通道。更新前备份运行数据。

### 桌面更新前后怎样确认采集恢复

1. **更新前**，备份数据目录，记录实际数据目录、产线、运行批次、预期在线点数和最后采样时间。默认 Windows 桌面安装无需 Docker。可从 `/api/health` 核对 `daq.mode` 为 `embedded`，以及 `daq.degraded` 为 `false`。
2. **预留维护窗口。** 在独立目录准备安装包期间，旧版可继续运行。切换版本会重启服务并中断采集。请先结束正在进行的参数试验，确认下发与回读一致，保存审批记录。不要在控制动作未决时更新。
3. **重启后**，在同一数据目录核对运行批次。打开数采中心，等到预期节点在线，连续观察两个采样周期，确认每个点的最新时间向前推进。查看传输丢弃、写库丢弃和重启前后的历史曲线，记录中断区间。仅凭首页可打开无法判断采集是否恢复。
4. **恢复作业前**，核对[插件列表](/plugins/guide)和[调控历史](./tuning-history.md)。如果读数过期、节点离线或回读不一致，请暂停后续试验，先核实连接和当前设定。

## 下一步

- [配置系统](/guide/configuration) —— 四层优先级与配置根
- [第一次 Agent × 产线会话](/guide/first-session) —— 2 分钟跑通全链
- [Harness 控制台](/guide/harness-ui) —— ChatGPT 式阅读布局与不变量
- [Channel 多会话](/guide/channels-sessions) —— 会话隔离与 Agent 生命周期
- [Project 模式](/guide/projects) —— 蓝图、WBS、L1/L2 与交付物
- [六协议数采与数控](/guide/daq-protocols) —— Modbus/OPC UA/MQTT/HTTP + 串口插件驱动
- [Recipe 版本管理](/guide/recipe-versions) —— 归因历史与回退
- [AML 自动建模](/guide/aml) —— 数据集 → 训练 → 门禁 → 晋级,混合孪生 × MPC
- [SDK 指南](/sdk/) —— 用代码消费平台服务
- [插件开发](/plugins/) —— 对前后端做插入增强

> 部署后值得先看两处:侧导航「**产线操作**」(`/operations`)——所有对产线的触碰按九类分类的实时流水,写控行带前后值 diff 徽章;终端里 `aw mcp --doctor`——把平台暴露成 41 个工具的 MCP 服务,自动发现运行实例(受 `mcp.enabled` 设置门控)。
