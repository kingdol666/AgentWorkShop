# v0.24.6 运行时缺陷修复轮 —— 复现、根因与回归（2026-12-02）

本轮的输入是 `evidence/2026-12-02-r9b-live` 的真实作业结果。所有问题先用运行时日志/任务历史/审批记录复现，再改代码；没有把测试脚本假设当缺陷。

## 1. 复现证据（修复前）

### 1.1 既有 aw-pi 成员重启后插件工具丢失

- 任务 `fde88c3e`（新 aw-pi 成员，重启后创建）返回：`experience_recommend ... Tool ... not found`；同一成员在重启前 `kb_catalog` 可用。
- 任务 `6db108ca`（既有 aw-pi 成员）历史：`Tool kb_doc_create not found`；而重启后**新建**的 aw-pi 成员 `807a3505` 调用 `kb_catalog` 成功。
- 代码根因：`AwPiAgentImplTools.buildKernelInput()` 把 `hostTools` 固定进内核；`prepareTurnTools()` 只调用 `kernel.setActiveTools(names)`。插件在宿主重启后晚注册时，新工具只在 active 名单里，内核没有其定义 → 模型侧 not found。既有实例与新建实例的差异正是“内核创建时插件工具是否已注册”。

### 1.2 工具调用被强杀后下一回合伪造 “No result provided”

- 任务 `6db108ca` 历史出现 `No result provided`；但直接 RAG API 复验显示该文档已落盘并可检索。
- 代码根因：pi 1.7.0 的 `transformMessages()` 对没有匹配 toolResult 的 toolCall 合成 `{role:'toolResult', text:'No result provided', isError:true}`。sidecar 重启/强杀发生在 tool_execution_start 与 end 之间时，会话文件里留下断尾 toolCall，下一回合恢复即被伪造。
- 触发条件：`killProcess()`/`dispose()` 在工具执行中直接 abort+dispose，没有清理当前会话指针。

### 1.3 HITL 批准后自动续作/下发丢失

- 运行时记录：aw-pi `recipe.propose` 16:17:35，卡 `ap-50d1e9f3` 在重启后消失；omp `recipe.propose` 16:26:19，卡 `ap-7df22384` **decide 返回 200/code 0（已批准）**，但 `ops-logs` 无 `recipe.apply`/`dcw.write`，阀位仍 29%，任务 `cd0ec1db` 最终 CANCELED。
- 代码根因：`decide.post.ts` 只调用 `getToolApprovals().decide()` resolve 内存 Promise，并 `hitl.finalize()`；agent 的等待工具调用在原进程内。sidecar 重启杀掉等待回合后，内存 Promise 消失，批准不再有任何执行入口。

### 1.4 事件循环阻塞触发看门狗重启

- 日志：16:20、16:34 等多次 `健康探针连续 3 次失联 → degraded → 观察窗后仍失联 → 重启子进程`；期间 aw-pi 重回合、插件热重载（59s）、图谱整理。
- 代码根因（直接触发数据丢失的部分）：`scripts/start.mjs` 只要 3 次健康失败 + 60s 就 SIGKILL，不知道是否有在跑任务/待审批；重启会丢掉工具结果、HITL 卡与回合续作。

## 2. 修复

| 缺陷 | 修复 | 单测 |
|---|---|---|
| 插件工具面晚到 | `ensureSession` 每回合调用 `afterSessionEnsured`；`AwPiAgentImplTools` 比较期望 hostTools 与内核实际集合，不一致则 dispose 后重建内核（会话文件保留）；`prepareTurnTools` 只激活内核已知工具，避免 not found。 | `aw-pi-tools.test.ts`「插件工具晚于内核创建…」 |
| 断尾工具调用 | `core.toolCallsInFlight` 在 tool_execution_start/end 计数；`dispose/killProcess` 在计数>0 时调用 `clearInterruptedSession()` 清当前会话指针，下一回合干净重建。 | 「工具调用执行中被强杀…」 |
| HITL 批准后续作 | `decide.post.ts` 在批准后向成员追加幂等群聊消息（`clientMessageId=hitl-resume-<id>`），消息与 mailbox 投递落库；文本要求继续或基于最新状态重执行、不要重复提案。 | 类型/路由检查；实机见 §4 |
| 看门狗忙时重启 | `start.mjs` 用 `node:sqlite` 只读 `tasks`/`hitl_requests`（独立于 HTTP），有活跃任务/待审批时把 degraded 宽限从 60s 延长到 10min；`health-policy.mjs` 纯函数 + 单测。 | 「有在跑任务/待审批时…」 |
| 接入编排吞配置 | `onboard.mjs` 转发 `allowSharedSignals`。 | 已在 R9B 接入实机验证 |

## 3. 回归门禁

- 全量单测：**2,739 / 2,735 通过 / 0 失败 / 4 跳过**（新增 5 个回归测试）
- typecheck 通过；eslint 通过；docs 102/0
- 生产构建通过；boot smoke 6/6
- 版本 `0.24.6`；tag `v0.24.6`（`8d938117`）；Release 资产：`agentworkshop-0.24.6.tgz` 47,350,198 B（sha256 `6c39b3e2…`）、`AgentWorkShop-Setup-0.24.6-win-x64.exe` 429,032,568 B（sha256 `7a1b3587…`）、`SHA256SUMS` + `SHA256SUMS.txt`

## 4. 安装后实机复验（0.24.6）

- 安装：ProductVersion `0.24.6.0`；健康 `0.24.6 / ok / ready`。
- 工具面（B）：重启后既有 aw-pi 成员 `25d20c55` 调用 `kb_catalog` 通过（详见 `toolsurface-verification.jsonl`）。
- HITL 续作（C）：批准后 `hitl-resume-<id>` 消息落库；跨重启仍可见（详见 `hitl-resume-verification.jsonl`）。
- computer use：UI 下发只读任务并收到回复（截图 `computer-use-task.png`）。
- 持久化：会话/消息/记忆/经验/任务仍可查（沿用 R9B 数据）。

## 5. 边界

- **IDD**：当前 IDD 构建已退役 `/api/sentinel`、`/api/experience` 旧 HTTP 契约（源码注释明示），`idd-closedloop-bridge` 仍按旧契约调用 → 404；这是外部上游契约变更，不在本仓库运行时代码内。新 IDD `/api/diagnosis/list` 带 token 200，桥插件需另做适配。
- 事件循环阻塞的**根因**（哪个同步操作阻塞）本轮未完成 profiling；已通过“忙时延长重启宽限”防止由此导致的数据丢失，但未宣称阻塞本身消失。
- 模拟 PLC 证据，不是物理 HIL；不宣称安全扫描通过。
