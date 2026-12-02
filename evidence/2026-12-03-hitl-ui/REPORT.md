# 会话内统一 HITL 弹窗 + 全功能实机验收（2026-12-03）

## 0. 需求

1. 启动最新项目，做一轮完整功能测试，保证前后端交互无误。
2. 所有对话必须由 session 驱动：创建 session、在指定 session 中对话、按 session 渲染后端消息块。
3. HITL 消息必须在前端正确渲染，人类能够交互。
4. 按 A2E 作业标准，把不同后端信息消费成对应 UI：HITL 块消费成弹窗，交互方式对齐 ChatGPT/Claude 等主流 harness，并兼容所有 harness 的 HITL 形态。

## 1. 实现

### 1.1 统一 HITL 弹窗

新增 `app/components/workshop/session-chat/SessionHitlDialog.vue`：

- **所有 kind 共用同一入口**：`omp-dialog`、`dcw-approval`、`codex-approval`、`opencode-permission`、`dsh-permission`、`claude-permission`、`qwen-permission`、`hermes-permission`。
- **approval**：批准 / 拒绝 / 取消请求；策略（owner_only / any_member）与剩余时间展示。
- **opencode 原生枚举**：`once` / `always` / `reject` 独立按钮，点击即提交，不降级成布尔。
- **question**：单题/多题、单选/多选、选项描述、自由文本补充；按 `questions[]` 逐题收集，提交 `answers[]`。
- **队列**：一条一条处理，提交成功自动切下一条；“稍后处理”只收起当前项，时间线摘要卡仍可重新打开。
- **权限**：以服务端 `chat.permissions` 为准；无权限/权限读取中/未知引擎分别给出明确状态，不隐藏服务端允许的操作。
- **刷新恢复**：HITL 快照按 cookie session 拉取，刷新后仍能看到并处理待办。
- **视觉**：阅读宽度 580px，紧凑头部（kind / 请求类型 / Agent / 队列）、请求详情、选项、底部动作；危险动作与主动作分离。

### 1.2 时间线与数据面

- `SessionThread.vue`：HITL 改为“摘要卡 + 处理按钮”，不再内联批准/拒绝，避免原生枚举/多问题被截断。
- `SessionChatView.vue`：挂载统一弹窗；会话页显式加载 `chat.loadPermissions`；弹窗关闭后焦点回到 composer。
- `useHitlAnswer.ts`：提交方法返回成功布尔值，弹窗据此推进队列；补齐 claude/qwen/hermes 的 kind 标签。
- `useSessionChat.ts`：
  - 任务终态清空该 Agent 的实时执行块；
  - 终态后 5s 静默窗，抑制 codex 常见的“隐式收口”迟到 status 帧把实时块加回来；
  - 新任务分配时解除静默。
- `stores/workshop/hitl.ts`：`loadSnapshot` 不再要求 bearer token；浏览器 HttpOnly 会话也能拉 `/hitl/pending`。

### 1.3 本轮发现并修复的真实缺陷

| # | 现象 | 根因 | 修复 |
|---|---|---|---|
| 1 | 刷新/新开页面看不到已存在的 HITL 待办，只有实时 WS 帧能弹 | `loadSnapshot` 在没有 bearer token 时直接 return；浏览器登录只有 HttpOnly cookie | 无 token 也发请求，仅在有 token 时附带 Authorization |
| 2 | 任务已 COMPLETED，时间线仍永久显示“正在执行” | codex 隐式收口后补发 status 帧；任务终态清空实时块后又被加回 | 任务终态清空 + 5s settled 静默窗；新任务分配解除 |
| 3 | 弹窗主按钮“批准/提交答案”白底白字几乎不可见 | `a-modal` 传送到 body，拿不到 workspace 根上的 `--ws-accent` | 弹窗内定义 `--shd-accent` 回落全局 `--tone-info-dot`，主按钮用 `--on-accent` |

## 2. 验收环境

- 项目：`D:\codes\ABO\AgentWorkShop`，工作树版本 `0.24.8`（本轮未改版本号、未提交、未发布）。
- 生产构建实例：`http://127.0.0.1:4119`，隔离 home `D:/tmp/aw-session-live-home`。
- Workspace：`dd4a4d4b-9348-4889-b3a8-65b97b244978`；Channel：`ce5d7409-b08f-46bf-b440-fe372baa20fd`（会话驱动验收频道）。
- 测试账号：`session-accept-20261202@aw.local`（密码只在聊天交付，不写入仓库/报告）。
- 真实 harness：`codex-cli 0.172.0`，Agent `HITL Codex`，`approvalPolicy=untrusted`、`sandbox=workspace-write`；会话内克隆执行。

## 3. 门禁

| 门禁 | 结果 |
|---|---|
| 全量单测 | **2,759 tests / 2,755 pass / 0 fail / 4 skip** |
| typecheck | 通过 |
| eslint + RSI 红线 | 通过（35 个学习环文件 0 处设备写调用） |
| i18n parity | zh 4,120 / en 4,120，used 3,435，unresolved 0 |
| docs check | 102 通过 / 0 失败 |
| production build | 通过（`NODE_OPTIONS=--max-old-space-size=8192 npm run build`；默认 4GB 堆在 Nitro 阶段 OOM，已如实记录） |

新增契约测试 `tests/session-hitl-dialog.test.ts`（6 项）：

- 8 种 harness kind 共用同一弹窗入口；
- 时间线只发 `openHitl`，不再内联裁决；
- 弹窗覆盖 approval / native enum / 多问题 / 自由文本 / 取消 / 超时 / 队列；
- 提交成功布尔值可推进队列；
- cookie session 也能拉 HITL 快照；
- 任务终态清实时块并抑制迟到 status 帧。

## 4. 实机验收

### 4.1 真实 codex 审批（批准）

- Session：`cs-a4bcbfbf`（标题 `HITL 弹窗实机验收 17:25:25`）。
- Task：`5ca49c97-797a-4046-9c70-33ffcc62e67d`。
- HITL：`codex-approval`，`requestType=approval`，`method=confirm`，标题为 `codex 命令审批: powershell -Command 'echo HITL-UI-ACCEPTANCE'`，策略 `owner_only`。
- 前端：弹窗自动出现，显示 `审批` 请求类型、Agent、策略、批准/拒绝/取消请求。
- 人类点击“批准”后：
  - HITL 落定，任务 `COMPLETED`；
  - task artifact `output` 含 **`HITL-UI-ACCEPTANCE`**，证明命令被真实执行；
  - 时间线实时执行块清空，落成任务派发/任务结果卡。
- 截图：`02-hitl-approval-modal.png`、`03-hitl-approved.png`、`04-hitl-result.png`。

### 4.2 真实 codex 审批（拒绝）

- Task：`dbc9f881-8e57-43ef-a958-52d8e3e9aa55`。
- 人类点击“拒绝”后：
  - HITL 落定；
  - task artifact `output` 为 `exec_command failed: ... Rejected("rejected by user")`；
  - 命令未执行，任务仍按引擎语义收口为 `COMPLETED`（不是平台伪造“批准”）。
- 截图：`07-hitl-reject-modal.png`、`08-hitl-rejected-result.png`。

### 4.3 收起 / 时间线卡片 / 重新打开

- 点击弹窗右上角关闭（“稍后处理”）后弹窗隐藏；
- 时间线保留 HITL 摘要卡：标题、`审批`、Agent、“需要你处理”、“处理”按钮；
- 点击“处理”重新打开同一弹窗，随后批准成功。
- 截图：`02b-hitl-timeline-card.png`。

### 4.4 刷新从快照恢复

- Session：`cs-69703250`；Task：`00a24a46-4914-41ed-be9a-2d15638b7c63`。
- 先产生真实 codex 审批待办，再新开浏览器页面加载该 session；
- `hitl.snapshotLoaded=true`，`/hitl/pending` 条目进入 store，弹窗自动出现；
- 关闭 → 时间线卡片 → 重新打开 → 批准 → 任务 `COMPLETED`。
- 截图：`09-hitl-snapshot-reload.png`、`10-hitl-snapshot-approved.png`。

### 4.5 多问题 / 多选 / 自由文本 / 原生枚举（前端形状契约）

为避免把“未触发”说成“已通过”，这部分使用**确定性 UI fixture**（仅注入前端 store，不提交后端）：

- 双问题：第 1 题单选（2 选项），第 2 题多选（2 选项）+ 自由文本；
- 实测：4 个选项、1 个 textarea；选中“今晚 22:00”“保留旧版本”“快照”，输入“先灰度 10%”；
- native approval：`once` / `always` / `reject` 三个原生按钮正确渲染，带中文语义与原始枚举；
- 截图：`05-hitl-question-multiselect.png`、`06-hitl-native-options.png`。

说明：codex 在本次提示下没有暴露 `request_user_input` 问题通道；`dsh/hermes/claude/qwen` 在能力表中本身没有自由提问通道（只有权限审批）。因此“真实问题型 HITL”本轮未用真实引擎宣称；所有 kind 的协议归一/应答载荷由现有单测与统一弹窗契约覆盖。

### 4.6 新对话自动建会话（UI composer）

- 打开 `?channel=...&view=chat`（无 `?session=`）的新对话欢迎态；
- 在全局 composer 输入人类消息 `新对话自动建会话验收：这条是人类消息` 并按 Enter；
- URL 变为 `?session=cs-8ab19192`，页面切到 `SessionChatView`；
- 后端会话 `cs-8ab19192`：1 条 `ROLE_USER` 消息、0 个任务（无 @，不触发 Agent）；
- 截图：`11-new-session-autocreate.png`。

### 4.7 全功能交互回归

- 通过 `?session=cs-a4bcbfbf` 深链打开指定会话，URL 保持会话参数；
- 会话内人类/任务/任务结果/Agent 实时块按选中 session 渲染；
- 任务线显示 root 任务状态、进度、Agent；
- 会话切换在上一轮及本轮均验证：点击会话列表/下拉后内容重载，URL `?session=` 同步；
- 无会话群聊面已移除，首条消息/任务由 `/sessions/start` 建会话并选中。

## 5. 边界（如实声明）

- 本轮**未改版本号、未提交、未发布**；安装版桌面仍是 0.24.8，不含本轮未发布前端。
- 真实 HITL 实机证据使用 **codex** 的 approval/reject；其他 harness 的审批通过统一 `AepHitlItem` 契约与既有 adapter 单测覆盖，未逐个起真实引擎跑 HITL。
- `dsh/hermes/claude/qwen` 的 ACP 权限在当前实现中走“批准 = 首个 allow 选项 / 拒绝 = reject”语义；`opencode` 支持 `once/always/reject` 原生枚举。两者都在同一弹窗内消费，但原生枚举的逐引擎差异化只对 opencode 做了 UI 宣称。
- 多问题/多选的“真实引擎提问”未触发；该形状使用确定性前端 fixture 验证渲染与选择状态，未提交后端。
- 未做安全扫描宣称；Mimosa 未在本轮作为通过依据。
- 构建在本机默认 4GB 堆下曾在 Nitro 阶段 OOM；使用 `NODE_OPTIONS=--max-old-space-size=8192` 后通过，已记录为环境/构建资源边界，不是代码失败。

## 6. 关键文件

- 前端：
  - `app/components/workshop/session-chat/SessionHitlDialog.vue`（新增）
  - `app/components/workshop/session-chat/SessionThread.vue`
  - `app/components/workshop/session-chat/SessionChatView.vue`
  - `app/composables/workshop/useHitlAnswer.ts`
  - `app/composables/workshop/useSessionChat.ts`
  - `app/stores/workshop/hitl.ts`
  - `i18n/locales/zh-CN.ts` / `en.ts`
- 测试：
  - `tests/session-hitl-dialog.test.ts`（新增 6 项）
- 证据：
  - `evidence/2026-12-03-hitl-ui/*.png`
  - `evidence/2026-12-03-hitl-ui/ui-result.json`
  - 运行日志 `D:/tmp/aw-hitl-ui-run6.log`、`D:/tmp/aw-hitl-snapshot-test.log`、`D:/tmp/aw-hitl-unit-final.log`、`D:/tmp/aw-hitl-lint-final.log`、`D:/tmp/aw-hitl-build7.log`

## 7. 证据截图

| 文件 | 内容 |
|---|---|
| `01-session-before.png` | 指定 session 首屏 |
| `02-hitl-approval-modal.png` | 真实 codex 审批弹窗（批准/拒绝/取消请求） |
| `02b-hitl-timeline-card.png` | “稍后处理”后的时间线 HITL 摘要卡 |
| `03-hitl-approved.png` | 批准后弹窗关闭 |
| `04-hitl-result.png` | 任务结果卡 + 实时块已清空 |
| `05-hitl-question-multiselect.png` | 双问题/单选/多选/自由文本（fixture） |
| `06-hitl-native-options.png` | opencode `once/always/reject` 原生枚举（fixture） |
| `07-hitl-reject-modal.png` | 真实 codex 审批拒绝前 |
| `08-hitl-rejected-result.png` | 拒绝后任务结果卡 |
| `09-hitl-snapshot-reload.png` | 刷新后从快照恢复的 HITL 弹窗 |
| `10-hitl-snapshot-approved.png` | 快照恢复后批准并完成 |
| `11-new-session-autocreate.png` | 新对话首条消息自动建会话并选中 |
| `07-session-switched.png` | 会话切换后重载（上一轮保留） |
