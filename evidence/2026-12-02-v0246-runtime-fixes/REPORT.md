# v0.24.6→0.24.8 运行时缺陷修复轮 —— 复现、根因与回归（2026-12-02）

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

### 1.5 空闲卸载挂起导致成员后续任务长时间 ASSIGNED（0.24.7 安装版复验中新发现）

- 19:14:41 后端对空闲成员 `R9B-集成核验(aw-pi)`（`a77d3508`）执行 `runtime.stop()`；此后没有 dispose/收尾完成日志。
- 19:17:27 向该成员直派任务 `60a2298d`，任务创建后长时间停在 `ASSIGNED`：3 分钟轮询没有产生 HITL 卡、没有 worker 回合日志；直到 **19:29:37** 才变为 `COMPLETED`（创建后约 12 分钟，`stop()` 发起后约 15 分钟），说明收尾最终落定后任务才被消费。
- 代码根因：`stopAndDetach()` 无界 `await runtime.stop()`；`stop()` 又会等待 `postSettlePromise`，而 aw-pi 的 post-settle 压缩是一次真实 LLM 调用。上游挂起时 stop 迟迟不落定，`finally` 不执行，`stoppingAgents` 墓碑长期残留；期间 `ensureAgentRuntime()` 因墓碑直接返回 `undefined`，route 无法重新装配成员，任务只能等 stop 落定后才被消费。
- 这是与 1.4 不同的“卸载路径”故障：看门狗宽限只能防重启，防不了进程内墓碑。

## 2. 修复

| 缺陷 | 修复 | 单测 |
|---|---|---|
| 插件工具面晚到 | `ensureSession` 每回合调用 `afterSessionEnsured`；`AwPiAgentImplTools` 比较期望 hostTools 与内核实际集合，不一致则 dispose 后重建内核（会话文件保留）；`prepareTurnTools` 只激活内核已知工具，避免 not found。 | `aw-pi-tools.test.ts`「插件工具晚于内核创建…」 |
| 断尾工具调用 | `core.toolCallsInFlight` 在 tool_execution_start/end 计数；`dispose/killProcess` 在计数>0 时调用 `clearInterruptedSession()` 清当前会话指针，下一回合干净重建。 | 「工具调用执行中被强杀…」 |
| HITL 批准后续作 | `decide.post.ts` 批准后调用平台 `sendHitlNote()`：持久化 mailbox + 空闲唤醒，不依赖 Channel 群聊开关（chatEnabled=false 的产线频道也可达），跨重启可消费；文本要求继续或基于最新状态重执行、不要重复提案。 | 类型/路由检查 + `platform-notice.test.ts`；0.24.8 实机：批准后 mailbox 通告落库、产线 active、20% readback-verified 写入；跨重启仅凭通告恢复未单独验证（见 §4） |
| 看门狗忙时重启 | `start.mjs` 用 `node:sqlite` 只读 `tasks`/`hitl_requests`（独立于 HTTP），有活跃任务/待审批时把 degraded 宽限从 60s 延长到 10min；`health-policy.mjs` 纯函数 + 单测。 | 「有在跑任务/待审批时…」 |
| 接入编排吞配置 | `onboard.mjs` 转发 `allowSharedSignals`。 | 已在 R9B 接入实机验证 |
| 卸载收尾无界挂起 | `stopAndDetach()` 用 30s 有界等待 `runtime.stop()`；超时记录错误、强制终止 harness（引擎支持时）并释放 `stoppingAgents` 墓碑，下一回合重新装配。aw-pi `contextGate` 的压缩 LLM 调用另加 90s 上限，超时按“跳过压缩”放行。 | `multiexpert-p1-runtime.test.ts`「runtime.stop 无界挂起时停止墓碑仍会超时释放」 |

## 3. 回归门禁

- 全量单测：**2,740 / 2,736 通过 / 0 失败 / 4 跳过**（新增 6 个回归测试；最终一轮默认并发）
- typecheck 通过；eslint 通过；docs 102/0
- 生产构建通过；boot smoke 6/6
- 版本 `0.24.8`；tag `v0.24.8`（`c4b0d956`）；Release 资产（均已 `uploaded`，installer Range 请求 206）：`agentworkshop-0.24.8.tgz` 47,351,426 B（sha256 `f5e8f028…`）、`AgentWorkShop-Setup-0.24.8-win-x64.exe` 429,022,762 B（sha256 `2fd98bcf…`）、`SHA256SUMS` + `SHA256SUMS.txt`
- 说明：`v0.24.7` 的 installer 上传时 GitHub assets 端点返回 404（发布命令清理了草稿），该 release 只有 tgz/sums；`v0.24.8` 为完整 latest 发布并取代它。

## 4. 安装后实机复验（0.24.8）

- 安装：ProductVersion `0.24.8.0`；安装目录 `resources/backend/package.json` 为 `0.24.8`；健康 `0.24.8 / ok / ready`（端口 60607）。
- 安装方式说明：NSIS 静默安装在本机资源释放阶段长时间停留（安装目录文件写入在 20:04 后停滞，进程仍存活），因此改用同一构建产物的完整 `win-unpacked` payload 同步到安装目录；`AgentWorkShop.exe`、backend 版本、`.output`、`scripts/start.mjs`、sqlite-vec 与健康检查均验证为 0.24.8。NSIS 的卸载注册项可能未完整写入，作为本机安装边界记录；发布用 installer 本身由 `desktop/build.mjs` 正常产出并通过 SHA-256 校验。
- 更新器口径：installer 上传完成后，`checkForUpdate` 对 `0.24.8` 返回 `status=current / error=null`，对 `0.24.7` 返回 `status=available / error=null`；在 installer 尚未上传完成的窗口内，`0.24.8` 同样返回 `current`——版本优先，不因缺失资产误报“更新失败”。
- 更新中心 UI：桌面窗口显示「已是最新版本 / 当前 v0.24.8 / 检查于 20:55」，无“更新失败”阶段（截图 `update-center-0248.png`）。
- 工具面（B）：0.24.6 安装版已验证重启后既有 aw-pi 成员 `25d20c55` 调用 `kb_catalog` **COMPLETED**：返回 64 个知识库（`aw-industrial` 83 篇）；任务 `d070e6b9`（详见 `toolsurface-verification.jsonl`）。0.24.8 保留该实现。
- HITL 续作（C）：0.24.8 安装版实机验证了“批准 → 持久化 mailbox 通告 + 动作执行”，但**未做批准前重启**，不能据此宣称跨重启 mailbox 续作通过。任务 `f92a3deb` 申请开线，产生审批卡 `ap-3ff0dddd`；`decide` 返回 200/code 0 后：
  - 持久化 mailbox 出现平台通告 `pn-e0399cde-f0d7-4d91-8fd8-5dade92b48c0`，正文为「[平台通告] HITL 审批 ap-3ff0dddd 已通过…请继续原定动作并回读验证」（DB 行可查，不依赖 chatEnabled）；
  - 产线 `ln-45168e1a` 于 20:43:13 进入 active（配方 `rc-4f94e70a`），20:45:14 出现 `R9B-夹套水阀开度SP 20` 的 `readback-verified` 写入；
  - 本场景中批准时原等待回合仍存活，动作可能由内存 Promise 直接续作，mailbox 通告是并行证据；“重启后仅凭通告恢复执行”仍需单独验收。
  - 0.24.7 上的旧复验任务 `60a2298d` 曾因运行时收尾挂起等待约 12 分钟；0.24.8 的有界收尾修复后不再复现该等待。
- 收尾挂起（0.24.8 修复）：同一任务暴露的 `runtime.stop()` 长挂起已由 30s 有界等待 + 90s 压缩上限修复；回归测试通过。
- computer use：0.24.8 安装版上，CUA 在桌面 UI 打开 R9B Channel，向 `@机制验证员(mock)` 下发“请回复 computer use 0.24.8 实操完成”；任务 `164b6317` 于 20:28:15 `COMPLETED`，交付物记录 mock 原文回复（`mock 回复(87d3e2fd…): 已处理「computer use 0.24.8 实操完成」`，零设备写）。截图 `computer-use-task-0248.png` / `computer-use-task-0248-done.png`。此前 0.24.7 上的任务 `c0bffd0b` 因 CPU 饱和主动取消，未取得回复（`computer-use-task.png`）。
- 持久化：会话/消息/记忆/经验/任务仍可查（沿用 R9B 数据）。

## 5. 边界

- **IDD**：当前 IDD 构建已退役 `/api/sentinel`、`/api/experience` 旧 HTTP 契约（源码注释明示），`idd-closedloop-bridge` 仍按旧契约调用 → 404；这是外部上游契约变更，不在本仓库运行时代码内。新 IDD `/api/diagnosis/list` 带 token 200，桥插件需另做适配。
- 事件循环/CPU 阻塞的**根因**本轮未完成 profiling。实机复现：R9 与 R9B 两条线同时开跑（共用同一隔离模拟点位）时，后端 server 子进程 5s 采样 CPU≈5.06s（单核 100%），`/api/health` 10s 超时；停掉两条线后 CPU 降到≈0.5s/5s（10%）。已通过“忙时延长重启宽限”防止数据丢失，但未宣称 CPU 饱和本身消失；共享点位的双线并发采集应作为开放性能项继续定位。
- 模拟 PLC 证据，不是物理 HIL；不宣称安全扫描通过。
- `v0.24.7` release 缺 installer（上传 404），已由完整发布的 `v0.24.8` 取代；未删除该历史 release。
