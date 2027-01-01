# Channel 多会话与 Agent 生命周期

> 一个 Channel 是一支团队；一个 **Session** 是一间独立车间。
> 多会话让同一套基础成员（lead + workers）在互不共享 mailbox、执行锁与记忆域的前提下并行作业。

在工作台中，路径是 **工作流工作区 → 频道 → 会话**。选中频道后，侧栏按已登记的工作目录归组，点击**加载更多会话**才会追加下一页。工作区是导航层，不改变下方的运行时对象模型或权限。详见[工作台指南](./harness-ui.md)。

## 指定协作成员与验收

会话负责人按本会话角色获得获准的派发工具，基础角色仍决定频道管理权限。AgentPrefab 不能绕过频道策略或扩大授权。原生工具和 MCP 桥都以实际工具清单为准。先在测试会话中验证一名成员能接受子任务，交付后负责人能继续验收，再启用正式流程。

成员令牌只能标识成员。执行正式任务时，平台会额外提供随本回合失效的凭证，允许获准的成员汇报进度、提交结果，并让当前会话负责人派发子任务。旧回合不能继续交付。该凭证不授予设备写入、节点授权或团队管理权限。

DSH 和 Hermes 通过 ACP 的 `session/new` 接收会话级 stdio MCP 配置。请使用支持 `mcpServers` 的客户端版本。无需把令牌写入全局配置。Codex 启动时读取当前桥路径和环境变量。可执行文件存在只说明客户端已安装，仍需核对实际工具清单和交付记录。

需要分工时，向会话任务接口提交 `mode: "goal"` 和 `modeConfig: { "requiredWorkerIds": ["成员甲的 ID", "成员乙的 ID"] }`。可使用基础成员 ID 或当前会话中的实例 ID，服务端按当前会话解析。负责人须有 `dispatch_task`、查验及完成权限，成员须有 `complete_task`。对普通独立作业省略此字段。

1. 负责人用同一根任务派发正式子任务。每个指定成员都要完成自己的子任务并提供实质交付。若改用指定成员的流水线，按阶段顺序派发，子任务标题应包含对应阶段名。
2. 全部分支结束后，会话负责人可从信箱接续原目标，检查任务记录和产物，再提交自己的验收结论。私信、进度消息和人工代结清不能充当成员交付。
3. 系统校验交付归属和非空内容。测试是否通过、复核结论是否成立仍需检查产物。人工直接结清根任务会单独留痕。

为不同请求使用不同的 `clientTaskId`，重试同一请求时保持不变。为只读复核员单独配置 `nativeTools`。选定工具策略下，受管手册需同时绑定有效 Skill 并允许 `activate_skill`。AW Pi 在一次回合中连续四次以相同参数得到相同工具错误时，报告 `AWPI_REPEATED_TOOL_FAILURE` 并停止自动重放。重新派发前请确认已经产生的写入。

## 团队任务恢复与文件验收

在测试会话中为负责人配置 `dispatch_task`、`supersede_task` 和 `complete_task`。为两名成员配置交付权限，双方都要能使用 `send_message_to_agent`。分别检查原生工具和 MCP 实际可用的清单。若旧白名单缺少替代工具，首次正常派单仍可进行，但失败后请先报告阻塞并检查授权。

### 提交一个可复核的目标

选择有独立工作目录的活动会话。用实际频道、会话和成员 ID 替换示例值，通过 `POST /api/workshop/channels/:id/sessions/:sid/tasks` 提交目标。工作目录下的文件名可按项目需要修改。

```json
{
  "title": "制作离线计分器并测试加分、撤销和重置",
  "description": "开发成员负责 index.html，复核成员实际操作并把结果写入 checks.json。负责人核对文件和测试结果。",
  "mode": "goal",
  "modeConfig": {
    "requiredWorkerIds": ["developer-id", "reviewer-id"],
    "requireHandoffAck": true,
    "deliveryFiles": ["index.html", "checks.json"]
  }
}
```

`modeConfig.deliveryFiles` 可省略。它适用于需要交付物的会话 `goal` 根任务，不能与 `industrialHandover` 或 `no-deliverable` 同用。指定 1 至 24 条不重复的工作目录相对路径，每条最多 240 个字符。文件须为可稳定读取的非空普通文件，单个最多 1 MiB，合计最多 8 MiB。文本不能只有空白，JSON 必须能解析。

### 失败后如何继续

1. 先用 `get_task_details` 查失败原因，核对已写文件与执行记录。遇到 `AWPI_OUTPUT_LIMIT` 或 `AWPI_REPEATED_TOOL_FAILURE` 时停止自动重试，由人工检查已执行的操作。
2. 在允许恢复的情况下，负责人检查剩余名额。没有现成的修订任务时，在同一根任务下用 `dispatch_task` 向原成员补派一次，说明缺口。先前完成的旧任务不能覆盖后续失败。
3. 负责人用 `supersede_task(task_id=失败任务ID, replacement_task_id=修订任务ID)` 明确关联。原任务保持失败，替代不会返还名额。等待修订任务正式交付，核对交接回复后再验收。预算耗尽且没有合格替代任务时报告阻塞，避免改标题重派。

团队目标中的协作消息只在接收方有唯一匹配且有效的任务时触发执行。成员已交付或有多项候选任务时，消息只归档。看到归档提示后，如确需返工，请创建正式任务。会话里的普通聊天仍可独立使用。

### 验收步骤

1. 在隔离的测试目录中暂时缺少 `checks.json` 或写入无效 JSON，确认正常结案受阻。补齐实际报告，确认每名指定成员都正式交付且负责人回复了各自的交接消息。向已交付成员发送确认，检查记录中没有因此出现新的执行回合。
2. 正常完成后，查看 `file-delivery` 成果中的路径、字节数和 SHA-256。用有会话管理权限的用户身份，在会话仍活跃时请求 `GET /api/workshop/tasks/:id?channelId=...&verifyDelivery=1`。将 `:id` 替换为根任务 ID，`...` 替换为频道 ID。
3. 首次复核应得到 `deliveryCheck.matches` 为 `true`。保留一份副本，修改测试目录中的 `index.html` 再复核，预期 `matches` 为 `false`，`changed` 包含该路径。复核不会覆盖结案记录。恢复原文件后，另行打开计分器测试加分、撤销和重置。文件一致性本身无法证明功能正确。

## 从对话进入工业巡检

1. 在工作区选择「新建 Channel」，切换到「产线集成」。搜索并选择有访问权限的产线。留空时可稍后在频道设置里绑定。
2. 添加成员，配置允许使用的工具和产品范围。先核对采集点单位、采样时间、数据质量与当前批次。产线绑定本身不授予设备写入权限。
3. 工作区默认打开对话。按数字键 7 可打开文件协作，按 2 返回对话。输入框聚焦时快捷键暂停。也可以在工作区地址后添加 `?view=ide` 或 `?view=chat`。
4. 展开工具记录查看结果。遇到「未确认」时先核对日志和设备回读。涉及写入的操作不要自动重试。

### OpenPLC 快照与配方审批

单线演示可沿用服务进程的 `AW_HOST_BASE_URL`，默认地址为 `http://127.0.0.1:5080`。多线部署请在启动服务前设置 `AW_LINE_HOST_BASE_URLS`。下面的 PowerShell 示例需要换成现场的产线 ID 和对应模拟器地址。

```powershell
$env:AW_LINE_HOST_BASE_URLS='{"ln-aaaa1111":"http://127.0.0.1:15080","ln-bbbb2222":"http://127.0.0.1:25080"}'
```

设置映射后，写入只查目标产线对应服务的 `/api/snapshot`。缺项、地址重复、重定向或快照声明的 `lineId` 不匹配时拒绝写入，不回退到默认地址。逐线核对时间、连接、运行与跳车状态。比较 Modbus 和 OPC UA 数值时要对齐采样时间。

`recipe_trial`、`recipe_apply` 和进入审批的 `recipe_propose` 从设备独立读取当前设定值。换绑后必须先配置可用的回读通道。审批等待期间若读数或目标发生变化，整批在首写前中止。批内逐项复核失败时请查看每一项的结果，已完成的写入不会自动撤销。回退锚点记录现场前值，调控历史保留原配方基线。

## 三层对象模型

| 层 | 作用 | 关键事实 |
|---|---|---|
| **Channel** | 协作单元 | 成员、工具、节点绑定、任务机、HITL、定时任务都以频道为边界 |
| **Session** | 隔离执行环境 | 从基础成员克隆出独立 agent 实例组；会话内串行、会话间并行 |
| **Agent** | 可克隆对象 | 唯一 `agentId`；创建 / 激活 / 停用 / 删除；记忆按 agentId 归属 |

`Session` 不替代 `Channel`：频道仍是团队身份与授权的来源，每个 Channel 只有一个 `ChannelRuntime`。会话决定执行上下文与工作台投影。服务端对会话的 REST 读取以及 WebSocket 快照、重放和实时帧执行会话鉴权。

## 消息模式与任务模式

| 操作 | 结果 |
|---|---|
| 在会话里发送不带 `@` 的普通消息 | 送给该会话的 Leader 克隆，不创建任务。 |
| 在消息模式下 `@成员` | 送入该成员的即时信箱，不创建任务。 |
| 使用任务模式或 `/task` | 创建可跟踪任务；单个显式 `@` 指定执行者，多个歧义执行者会被拒绝。 |

停止回合会保留已经输出的部分正文，以便继续。暂停任务不会新增生命周期状态；恢复会轮换执行凭据以作废旧投递，根任务重新排到队尾。默认每 30 秒执行一次对账；对符合条件的停滞会话任务有限重投，死信不重放。会话恢复接口返回任务与对账状态，不是完整的历史和审批快照。

### 模型输出达到上限

在包含此修复的版本中，内置 AW Pi 收到模型的 `length` 结束信号时，会报告 `AWPI_OUTPUT_LIMIT`。即使已经显示部分文字，仍需检查工作目录和实际交付物。若只有空白或初始占位文件，该轮没有完成交付。0.39.11 的群聊可能没有显示这一提示。

先核实最后一次成功的操作，再决定如何继续。长文可按章节分别保存，程序可先保存能运行的最小版本，再分步增加功能。若此前执行过写入、审批或配方下发，请先查操作记录并独立回读设备状态，再决定是否需要新的操作。模型输出截断不会撤销已执行的动作。

### 核对派发和循环

在测试频道中配置一位 `mock` 负责人和至少一名 `mock` 成员。新建会话，使用任务模式发送 `[mock:complex] 汇总两组检测结果`。展开父任务，应能看到本会话成员提交的子任务和交付物。普通对话不会触发这条测试路径。

通过任务 API 设置 `mode=loop` 时，在 `modeConfig` 中指定 `maxIterations` 或 `maxDurationMs`，也可以同时指定。首轮计入次数。设置 `maxIterations=2` 后，应看到两条已完成的根任务，不能把同名子任务计入轮数。下一轮沿用会话和执行成员，重新检查权限，遇到失败、取消或会话关闭时停止。服务重启不会自动恢复内存中的待执行计时器。

## 集成 Session 与产品作用域

`production_line_integrated` 频道与通用协作频道不同：必须先有明确产线绑定，才能使用工业上下文、产线级 DAQ 只读面和受治理配方工具。创建 Session 不会扩大这些授权。

集成 Session 应显式传入允许研究的产品：

```json
{"productId":"pd-...","title":"批次分析 A","memoryPolicy":"session"}
```

服务端会冻结并校验 line/product/recipe/node/agent 绑定快照及其 revision/hash；之后频道的可变选择器不能把该 Session 移到其他产品或配方。generic Session 即使带 `productId` 也不会获得工业授权。

记忆分层：`session` 是当前执行上下文，`shared` 是频道团队记忆，经过验证的 `line`/`product` 经验只在可信 integrated scope 暴露。自动注入是有限线索；完整证据用 `search_memory`。如果任务连结论也不允许写入频道，必须明确禁止 `save_memory`。

## 创建会话

```bash
# 频道必须已有已启用的 lead/worker（基础成员）
curl -X POST http://localhost:3001/api/workshop/channels/<channelId>/sessions \
  -H "authorization: Bearer <token>" -H "content-type: application/json" \
  -d '{"title":"批量归因 A"}'
```

返回：

```json
{
  "sessionId": "…",
  "title": "批量归因 A",
  "members": [
    { "baseAgentId": "…", "cloneId": "…", "name": "分析Lead·session·1", "role": "worker" }
  ]
}
```

克隆规则（`server/services/workshop/agents/session-clone.ts`）：

- 基础成员 = 已启用的 `lead` / `worker`，**排除** `project_leader` 与既有 session clone；
- 每个 clone 一个独立 `AgentRuntime`、独立 mailbox / execLock / 引擎进程；
- clone 统一以 `worker` 定位（基础 lead 保持频道协调者身份不变）；
- 复制基础成员的节点绑定面（`daq` 读 / `dcw` 写 / 配方 / 产线配方管理权），写仍受原授权约束；
- clone 名称带 `·session·` 标记，便于识别与防重。

## 隔离边界

| 资源 | 会话内 | 会话间 |
|---|---|---|
| mailbox / 执行锁 | 每 clone 独立 | 不共享 |
| 引擎进程（omp / dsh / …） | 每 clone 独立 | 不共享 |
| 记忆域 | 按 clone agentId 归属 | 隔离 |
| 团队记忆（`__team__`） | 频道级共享 | 共享 |
| 节点绑定 | 从基础成员复制 | 各自独立 |
| 任务 | 会话内串行 | 并行 |

## 会话生命周期

```text
POST   /api/workshop/channels/:id/sessions          创建会话（克隆成员）
GET    /api/workshop/channels/:id/sessions          会话列表
GET    /api/workshop/channels/:id/sessions/:sid     会话详情
GET    /api/workshop/channels/:id/sessions/:sid/brief     简报
GET    /api/workshop/channels/:id/sessions/:sid/history   历史
POST   /api/workshop/channels/:id/sessions/:sid/messages  发消息
POST   /api/workshop/channels/:id/sessions/:sid/close     关闭（幂等）
```

**关闭语义**：

1. 取消该会话在飞任务树；
2. `stopAgentRuntime` 强制摘除 clone（绕过 idle/pending 闸门，防僵尸运行时）；
3. clone 行 `enabled=0`，之后 invoke 被拒；
4. 会话置 `closed`；重复 close 幂等；
5. **会话 A 与基础成员不受影响**，可继续作业。

## Agent 生命周期与对象隔离

- 每个 Agent 的 `agentId` 在创建时生成且跨频道不重复；
- 频道 A 的成员列表不含频道 B 的成员；A 删除 B 的成员 → 非 2xx；
- 邀请接受后，受邀者加入原 Channel，并在自己的工作区挂载它，不克隆频道或会话；
- 停用成员 → invoke 被拒；删除成员 → 列表消失；
- 关闭频道 A → 频道 B 成员仍 `enabled=1`。

这些不是“界面隐藏”，而是服务端对象边界：跨频道查询与删除在 API 层就被拒绝。

## 与 Channel 模板的关系

```text
Channel 模板 ── instantiate ──▶ Channel（场景 + 工具档位 + 成员）
                                   │
                                   └── create session ──▶ 会话 A / 会话 B / …
```

- `POST /api/workshop/channel-templates/:id/instantiate` 实例化整支团队，可带 `scene`、`toolProfile`、`controlPolicy`、`bindLineId` 等；
- 模板实例化得到的是**基础频道**；后续每次多会话从基础成员克隆；
- 模板/频道/会话都是独立对象，关闭会话不删除模板，也不删除频道。

## 任务实例：一个工作项一个执行环境

Project 工作项派发时，内核会为它创建**专属任务实例 Channel + 会话**（`bindingType=task_instance`）：

```
Work item A ──▶ instance channel A (克隆 base lead) ──▶ session A ──▶ root task A
Work item B ──▶ instance channel B (克隆 base lead) ──▶ session B ──▶ root task B
```

- 两个实例的 `channelId / sessionId / taskId` 全部不同，历史上互不可见；
- root 完成并经对账（reconcile）后，实例 Channel 停用、会话归档，基础频道与其它任务不受影响；
- omp 验证：工作项 A 与 B 的 artifact 各自只含自己的 token（`PROJECT-W1-OK` / `PROJECT-W2-OK`），无跨任务污染；
- 单工作项全链用真实 LLM（omp / `ustc/deepseek-flash`）跑通：派发 → 任务实例 → 619 秒交付 → 对账 → L1 → L2 → completed（13/13）。

## 实机验收

| 项 | 结果 |
|---|---|
| Channel 模板多会话（双会话并行、真 LLM、HITL 写、关闭 B 后 A 继续） | **20/20** |
| 多 harness + 对象隔离（mock / omp / dsh / codex / opencode） | **24/24** |
| 双会话真实回执隔离（omp / `ustc/deepseek-flash`；A=`ALPHA-…`、B=`BETA-…`，零串扰） | ✔ |
| 任务实例隔离（不同 Channel / session / task，artifact 不串） | ✔ |
| 证据 | [`channel-multisession.json`](https://github.com/kingdol666/AgentWorkShop/blob/main/docs/audit/evidence/2026-11-08-multisession-opt/channel-multisession.json) · [`harness-isolation.json`](https://github.com/kingdol666/AgentWorkShop/blob/main/docs/audit/evidence/2026-11-08-full-acceptance/harness-isolation.json) · [`2026-11-09-full-acceptance`](https://github.com/kingdol666/AgentWorkShop/blob/main/docs/audit/evidence/2026-11-09-full-acceptance/REPORT.md) |

> 相关阅读：[Harness 控制台](/guide/harness-ui) · [Project 模式](/guide/projects) · [多 Harness Agent 团队](/guide/multi-harness)

## 强制交接确认

给会话负责人提交 goal 时，在 `modeConfig` 设置 `requiredWorkerIds: ["worker-id"]` 和 `requireHandoffAck: true`。成员先调用 `send_message_to_agent`，将 `require_reply` 设为 true，发送成果和核对依据，再正式交付。负责人用 `in_reply_to` 回复该条消息并验收。系统检查会话、收发双方、子任务及执行代次。额外成员不受此要求约束。正式回执只能证明发生了交接，质量须另行验收。
