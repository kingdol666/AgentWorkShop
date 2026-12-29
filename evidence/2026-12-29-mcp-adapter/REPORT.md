# mcp-adapter 内置插件实机验收摘要（2026-12-29）

- 隔离方式：`AW_MODE=home` + 全新临时 `AW_HOME`（不碰共享库与真实产线）；独立平台端口与独立 MCP Streamable HTTP 端口。
- 验收工具链：真实 MCP SDK `Client`（Streamable HTTP 与 stdio 子进程）+ 真实 Chrome（Puppeteer）UI 走查。
- 本轮结果：**70 PASS / 0 FAIL / 0 SKIP**（`overallPass=true`）。
- 外部 Agent Harness（Claude Code CLI 真实模型回合 + 干净工作区 skills 安装 + 禁用 Bash/文件写入）结果随最终 `external-harness-report.json` 一并入库。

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
