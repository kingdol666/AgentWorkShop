# mcp-adapter 内置插件实机验收摘要（2026-12-29）

- 隔离方式：`AW_MODE=home` + 全新临时 `AW_HOME`（不碰共享库与真实产线）；独立平台端口与独立 MCP Streamable HTTP 端口。
- 验收工具链：真实 MCP SDK `Client`（Streamable HTTP 与 stdio 子进程）+ 真实 Chrome（Puppeteer）UI 走查。
- 本轮结果：**70 PASS / 0 FAIL / 0 SKIP**（`overallPass=true`）。
- 外部 Agent Harness（Claude Code CLI 真实模型回合 + 干净工作区用独立仓库 `install.mjs` 安装 skills + `--disallowedTools` 禁 Bash/写文件）实测：**14 PASS / 0 FAIL**（详见 `external-harness-report.json` 与下方外部 harness 章节）。

## 已实机验证面

1. 传输鉴权与防劫持：无 Bearer 401、无效 Bearer 在 initialize 前经 `/api/users/me` 预检拒 401、跨主体复用 `Mcp-Session-Id` 403。
2. 平台总闸 `mcp.enabled`：默认 false 时仅 `aw_status` 放行、业务工具 fail-closed；一键热开启后同一 MCP 会话 ≤3s 生效无需重连。
3. `?groups=` 会话级工具子集过滤（`?groups=sim` 暴露 16 个模拟器工具，主会话仍 297 个）。
4. 模拟器托管：拒绝 4010 与 4060（broker 溢出）端口；拒绝停止非托管 4010；坏蓝图预检失败且零进程拉起；`aw_sim_twin_build` 自动拉起托管影子、活性 `liveness.pass=true`、返回 export `driverConfig`。
5. 产线与节点：Modbus TCP DAQ/DCW 预检通过（毫秒级延迟）；`aw_onboarding_provision` 建线/节点/产品/配方并开跑；数采样本落库；`aw_daq_update/get` 回读一致；`aw_line_verify` V1–V6；非模拟线强制跳过 V2/V3 测试写；删除未传 `confirm:true` 硬拒。
6. Agent 配置：模板 CRUD、成员实例、真实模型目录 LLM 绑定且保留 `modelRef/homeX`、strict 个性化四字段读写、频道工具策略 `selected/all` 与 reset、受管 Skill 查询。
7. HITL 治理：模拟线提案卡进入 `aw_hitl_pending` → `aw_hitl_respond` 批准 → 卡片离列落历史，回执「已获批准并整批下发，全部参数设备证实」。
8. Project：编组多频道、交付物、`dependsOn` 工作项、计划提交与 owner 批准、批准前拦截、批准后上游未完时下游派发被拒（`DEPENDENCY_RUNNING`）、W1 派发成功与 observability。
9. MCP 插件自举开发：经 MCP 在 project 目录现场 scaffold/write 插件并热重载（**监听器热交接不掉线、会话 token 保留**），语法/路径/自写保护零污染，工具注册表可见，`aw_agent_tool_invoke` 实调执行到最新 v2 代码；测试结束清理热重载。
10. 插件自身启停与 stdio 一致性：disable 立即释放监听端口、enable 按配置端口恢复并继承总闸状态；stdio 与 HTTP 工具名集合完全一致（各 297 个）。
11. UI 面板（真实 Chrome）：面板注入、URL 拉取、无横向溢出、搜索过滤、多行卡片行高 ≥30px（防 flex 压缩）、Schema 展开、Codex TOML Tab（默认环境变量方式，不回显明文 token）、零 pageerror；截图存档。
12. 收尾：托管影子经 nonce+pid 归属自证安全停止并释放端口，隔离实例优雅停机成功。

## 证据文件
- `report.json` / `ui-check.json`：逐项断言与 MCP 调用轨迹（已脱敏）。
- `panel-full.png` / `plugins-page-viewport.png`：面板与插件页截图。


## 外部 Agent Harness（Claude Code CLI）实测明细

- 工作区：全新系统临时目录（无任何 AWS 源码或 `scripts/onboarding` 脚本），通过 `aw-mcp-skills` 独立仓库的 `scripts/install.mjs` 安装 9 个 skills 到 `.claude/skills`。
- 权限约束：`--strict-mcp-config` 只挂插件 MCP；`--allowedTools "mcp__aw__*" Skill`、`--disallowedTools Bash Write Edit ...` 强制纯 MCP 业务操作；`stream-json` 抓真实 `tool_use` 轨迹核验 `bashCalls=0`。
- **Run A（插件接入令牌 + `aw_login` + 影子孪生与供给开线）**：Claude Code 自主经 `ToolSearch` 发现 MCP 工具、经 `Skill` 加载内置 skills，共 5 次 `mcp__aw__*` 工具调用（mcp__aw__aw_status, mcp__aw__aw_login, mcp__aw__aw_sim_twin_build, mcp__aw__aw_onboarding_provision, mcp__aw__aw_line_list）、0 次 Bash 调用、is_error=false；平台 REST 独立复核创建产线真实在库且 `simulated=true`、DCW/DAQ 均为 `modbus-tcp` 非 mock、炉温 PV 已真实采集到时序样本（`pvSamplesVerified=true`）、托管影子模拟器归属自证有效。
- **Run B（平台用户 token 透传 + Agent 配置）**：Claude Code 调用 `aw_user_me`/`aw_agent_create`/`aw_agent_get` 等 MCP 工具创建全局 Agent 配置；平台 REST 独立复核 Agent 真实落库且 `config.model` 正确（`agentCreatedVerified=true`）。


## 桌面在线升级与安装版 MCP 闭环验收（v0.39.2，2026-12-29）

详见 [desktop-update/REPORT.md](desktop-update/REPORT.md)：`0.39.1 → 0.39.2` 更新中心真实在线升级 17/17 通过（原子换目录、`.prev` 回滚备份、注册表与卸载器一致）；桌面 0.39.2 内置 `mcp-adapter` 默认自启，经外部 MCP 完成影子孪生与产线供给、HITL 审批前后真实 Modbus 回读 120→122、Project 依赖门与 W1 派发、DAQ 样本与 V1–V6 `overallPass=true` 及桌面 Electron UI 截图验收。
