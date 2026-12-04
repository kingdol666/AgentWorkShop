# 快速开始

## 前置条件

```bash
node -v   # ≥ 23.4.0(需要内置 node:sqlite)
```

> 工作台可用 `mock` 引擎熟悉流程；运行真实 Agent 作业时，请选择实际执行引擎并配置模型。平台支持进程内（含 `aw-pi`）、常驻会话和无头 CLI 三类引擎。具体安装方式、模型与凭据要求见[多 Harness Agent 团队](/guide/multi-harness)。
> 如果 Docker 可用，平台可启动可选的 MQTT broker 和 TimescaleDB。

## 选择安装方式

**要运行 v0.26.11：** 从 [GitHub Release](https://github.com/kingdol666/AgentWorkShop/releases/tag/v0.26.11) 下载 `agentworkshop-0.26.11.tgz` 与 `SHA256SUMS.txt`，核对该 tarball 的 SHA-256 后运行：

```bash
npm install -g ./agentworkshop-0.26.11.tgz
aw start
```

v0.26.11 已发布到 npm（`npm install -g agentworkshop@0.26.11`）。Windows 用户也可下载 Release 中的 `AgentWorkShop-Setup-0.26.11-win-x64.exe` 安装；其他平台与源码场景使用上面的 tarball。

## 方式 A —— 安装 npm 上已有的版本

```bash
npm install -g agentworkshop     # → `aw` / `agentworkshop` 进入 PATH
aw start                         # 发布包自带预构建 .output/,直接启动 → http://localhost:3001
```

发布到 npm 的 tarball 已包含生产构建产物(`prepublishOnly` 打包前构建一次),
因此 `aw start` **不会重新构建**,也无需 `pnpm install`;只有**源码检出**在缺
`.output/` 时会首启构建一次(约 2-3 分钟)。

首次启动时一切初始化进配置根 **`~/.AgentWorkShop`**:默认 `config.yml`、含随机会话密钥的
`.env`、`runtime-settings.json`、docker-compose 种子、空的 `data/` 目录。
全部运行数据(SQLite/JSON 仓库/备份/日志)都落在配置根 —— **配置与数据跟着安装走,与当前
工作目录和环境无关**。

不想安装、只想跑一次?

```bash
npx agentworkshop start          # 拉取即运行(仍会引导 ~/.AgentWorkShop 配置根,并非零残留)
```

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

## 更新

```bash
aw update                              # 检查 + 就地更新全局安装
aw update --check                      # 只报告,不安装
npm install -g agentworkshop@latest    # 手动等效
```

版本遵循 semver;每次 `aw start` 会校验配置根并在新版变更布局时就地迁移 —— **升级不丢数据**。
(注意:国内 npmmirror 镜像同步官方源有分钟级延迟,取最新版可加
`--registry https://registry.npmjs.org`。)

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
