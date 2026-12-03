<img src="./desktop/build/icon.png" width="56" height="56" alt="AgentWorkShop" />

# AgentWorkShop

**可自建的 AI Agent 团队工作台，从日常任务到工业监督。** 在一个工作台与团队对话、跟踪任务；需要时接入产线遥测。

[English](./README.md) · [中文文档](https://kingdol666.github.io/AgentWorkShop/) · [产品演示](https://kingdol666.github.io/AgentWorkShop/demo.html) · [版本发布](https://github.com/kingdol666/AgentWorkShop/releases)

## 快速开始

准备 **Node.js ≥ 23.4.0**，下载 [v0.26.0 发布包](https://github.com/kingdol666/AgentWorkShop/releases/download/v0.26.0/agentworkshop-0.26.0.tgz)，按 [SHA256SUMS.txt](https://github.com/kingdol666/AgentWorkShop/releases/download/v0.26.0/SHA256SUMS.txt) 校验后运行：

```sh
npm install -g ./agentworkshop-0.26.0.tgz
aw start --host 127.0.0.1 --skip-infra
```

打开 **[localhost:3001](http://localhost:3001)**。注册首个账号，新建普通 Channel，把 Leader 的引擎设为 `mock`，直接发消息即可得到回复；切到**任务**模式可跟踪执行。这个试用不需要模型密钥或设备。

[安装指南：校验、隔离数据目录、源码和 Windows](https://kingdol666.github.io/AgentWorkShop/guide/getting-started.html) · [接入真实模型](https://kingdol666.github.io/AgentWorkShop/guide/multi-harness.html)

<a name="agent-团队模型"></a>
<a name="核心能力"></a>

## 设计架构

![工作台连接 Channel 运行时。项目协调多个频道；会话使用执行引擎、分域记忆和可选的产线 I/O。](./docs/design/readme-architecture-zh.svg)

- **[频道与会话](https://kingdol666.github.io/AgentWorkShop/guide/channels-sessions.html)**：频道定义团队和权限；各会话独立运行 Agent，私有记忆隔离，团队知识可显式共享。
- **[项目交付](https://kingdol666.github.io/AgentWorkShop/guide/projects.html)**：跨频道派发工作项，用技术复核和业主验收跟踪交付物。
- **[产线 I/O](https://kingdol666.github.io/AgentWorkShop/guide/line-integration.html)**：DAQ 读取遥测，DCW 按策略下发，必要时人工审批。传输确认不等于设备回读，现场控制器保留最终控制权。

[记忆与经验](https://kingdol666.github.io/AgentWorkShop/guide/memory-lifecycle.html) · [插件](./docs/plugins.md) · [SDK](./docs/sdk.md) · [CLI](./docs/cli.md)

<a name="看-90-秒系统片"></a>

## 工作台实录

[![真实工作台截图：会话侧栏、对话时间线和运行详情](./docs/site/public/workbench/session-console.webp)](https://kingdol666.github.io/AgentWorkShop/demo.html)

*历史界面截图，取自 v0.25.0 阶段。* [看 90 秒模拟线演示](https://kingdol666.github.io/AgentWorkShop/demo.html) · [隔离模拟产线说明](https://kingdol666.github.io/AgentWorkShop/guide/first-session.html)——当前接入供给受限，仅供了解。

<a name="current-source"></a>
<a name="当前源码-v0260已发布"></a>
<a name="当前源码-v0243已发布"></a>
<a name="0242-更新内容"></a>

## 验证与验收

当前源码版本：**v0.26.0（已发布 2026-12-03）** —— [GitHub Release](https://github.com/kingdol666/AgentWorkShop/releases/tag/v0.26.0) 提供 tarball，未发布同版本 npm 包或 Windows 安装器。

[v0.26.0 验收报告](./evidence/2026-12-03-session-flatness-release/REPORT.md)覆盖消息与任务分流、记忆隔离与模拟器只读巡检，不代表物理 PLC/HIL 验收或控制写入验证。

<details>
<summary>历史证据与研究资料</summary>

#### 历史验收矩阵（2026-11-08 至 2026-11-12）

[验收归档](./docs/audit/evidence/)内注明各轮的构建与提交。

[更新日志](./changelog.md) · [研究稿件包](./paper/tii/REVISED-20261128/JMS-BOPET-submission-checked-20261203/) · [基准数据](./bench/result/)

</details>

## 参与贡献

[提交问题](https://github.com/kingdol666/AgentWorkShop/issues) · [私下报告安全问题](https://github.com/kingdol666/AgentWorkShop/security/advisories/new) · [桌面端更新说明](./docs/desktop.md#更新通道)

## 许可证

AgentWorkShop 采用 [Apache 2.0](./LICENSE)。[PLC 模拟器](./plc-node-simulator/)单独使用 [PolyForm Noncommercial License 1.0.0](./plc-node-simulator/LICENSE)，不包含在发布 tarball 中。
