# Round-6 端到端实机验收（aw-pi + 两条模拟 PLC 产线 + 会话跨 harness 续作）

日期：2026-12-01（本地时间；日志时间戳为 UTC+8）
代码基线：`main` `d32c68be`（v0.24.2，含 qwen ACP v1 回合加固）
运行态：Node 24.19.0，生产构建 `.output`，隔离 home `D:/tmp/aw-round6-20261201/home`，端口 `4406`
演示账号：`demo@aw.local` / `AwDemo2026`（首注册用户，admin + 频道 owner）
真实模型：`ustc/deepseek-flash`（密钥只从本机文件读取，未写入仓库/日志）

## 0. 结论摘要

| 项 | 结果 | 依据 |
|---|---|---|
| 代码复查（qwen v1 回合） | 2 处健壮性缺陷已修：终止事件去重、abort 定时器清理 | commit `06898b90` |
| 质量门 | 单测 2732（2728 过 / 0 失败 / 4 跳过）、typecheck 0、eslint 0（RSI 35/35 PASS）、docs 101/0 | `gate-*.txt` |
| 演示账号与登录 | 注册即 admin，密码登录 200，Web 首页 200 | `register/login` 响应 |
| aw-pi 非产线真实任务 | 真实读工作区 CSV，答 `行数=6,均值=234.15,最大偏差=1.10`，写入共享记忆 | `nonline-reply.txt` |
| 实时信息块 | 单回合约 5900 帧（delta/status/tool/artifact 等），工具帧先于最终回复 | 事件流探针 |
| 会话跨 harness 续作 | aw-pi 首回合记住暗号并答 55；热切换 omp 后同会话答出暗号 + 66 | `session-switch-reply.txt`、`session-runtime-after-switch.json`（harness=omp/baseHarness=aw-pi/revision=1） |
| DHS-1 产线接入 | 连通 16/0 → 供给 22/0 → 锻造 28/0 → V1–V6 25/0（V6 SKIP）→ 冒烟 7/7 | `dhs-onboard.txt` |
| BOPET-1 产线接入 | 连通 241/241 → V1–V6 293/0 → 锻造 11/0 → 冒烟写 HS2 235.2→236 °C 接受并回读 | `bopet-onboard.txt`、`bopet-line-writes-tail.txt` |
| 产线真实作业 | DHS 自主调优把二次网供水温度带进 57.5–58.5 °C（末段 58.4–58.7 °C）；BOPET 膜厚数采取证作答 | `dhs-temp-final.json`、`bopet-daq-reply.txt` |
| 治理拒绝 | 聊天发起工业写被 §13.3 高危作用域拒绝；越界直写 `NODE_RANGE_EXCEEDED`（120 %）与 `STEP_LIMIT_EXCEEDED`（400 m/min，Δ98 > 2） | `hitl-history.json`、`governance-rejections.json` |

## 1. 代码复查与修复

- `server/services/workshop/agents/qwen-agent.ts`（ACP v1 回合）：
  1. `enqueue` 对 `done/error` 去重 —— abort 兜底定时器与迟到的 `session/prompt` 响应
     可能先后到达，原实现会向事件流推入两个终止事件；
  2. abort 的 5 s 兜底定时器句柄保存并在 `finally` 清理，避免回合结束后残留。
- 文档补口：`docs/site/guide|en/guide/multi-harness.md` 明确
  `<configRoot>/harness/aw-pi/models.json` 是 aw-pi 自定义 provider/model 的唯一登记处
  （缺失时 `AWPI_MODEL_NOT_FOUND` fail-closed）；产线接入 skill 双副本补充环回端点需要
  `AW_TEST_DRIVER_ALLOW_PRIVATE=1` 的运维前提（test-driver 路由恒写
  `allowPrivateHost='false'`，调用方自填无效）。
- 复查中确认的**非缺陷**：fresh home 上 aw-pi 无模型目录是设计行为（自定义网关登记在受管
  models.json）；聊天发起的工业写被拒绝是 §13.3 的设计语义（见 §5）。

## 2. aw-pi 非产线真实任务（文件 + 记忆）

- 频道 `R6 非产线研发作业`，lead/analyst 均为 aw-pi + ustc/deepseek-flash，工作区
  `data/workspaces/<channelId>/data.csv`（6 行温度数据）。
- analyst 真实读取 CSV 并计算，回执：
  `行数=6,均值=234.15,最大偏差=1.10`，并写明按 `dedup_key=r6-nonlinear-baseline`
  写入共享记忆（`nonline-reply.txt`）。
- 事件流：单回合约 5900 帧，含 `agent.tool`（`ls` 空目录 → 放入文件后 `ls`/`read` 成功）、
  `agent.delta`、`a2a.artifact` 等；工具帧先于最终回复。

## 3. 会话内 harness 热切换（session + 记忆续作）

1. 手工会话 `cs-25675e4e`，首回合 aw-pi：记住暗号 `R6-SWITCH-7788`、算 `17*3+4`、
   `save_memory` 落 `dedup_key=r6-switch-7788`；回执 `暗号=R6-SWITCH-7788,结果=55`。
2. `PATCH .../sessions/:sid/runtime/:agentId` 将运行实例热切换为 `omp`
   （`baseHarness=aw-pi`、`harness=omp`、`revision=1`、`effective=ustc/deepseek-flash`）。
3. 同会话下一回合（omp）：`search_memory` 命中共享记忆 + 会话历史，回执
   `暗号=R6-SWITCH-7788,加11后=66`（`session-switch-reply.txt`）。
   证明会话内容与记忆跨引擎可读、可续作。

## 4. 两条模拟产线（仅凭文档接入 + 真实作业）

### 4.1 DHS-1 城市热网换热站（Modbus TCP，16 点）

- 接入：连通 16/16 → 供给 22/0（线 `ln-4feeb21e`、配方 `rc-ddfbca0b`）→ 频道锻造 28/0 →
  V1–V6 25/0（V6 无受保护线夹具，如实 SKIP）→ 冒烟 7/7（方案批准→下发→设备证实）。
- 成员全部换装 aw-pi + ustc；自主调优任务（种子任务）真实运行：
  - 基线取证 100 %、调优方案 100 %；执行子任务进行中；
  - 治理写卡 `ap-40b0f0db`（阀 45→62.6 %，Δ+1.6）批准后回读 62.6；
  - 二次网供水温度末段 57.8→58.7 °C，已进入 57.5–58.5 目标带并略高于上沿
    （`dhs-temp-final.json`，最后 10 点 57.8/57.9/57.9/58.2/58.4/58.6/58.4/58.5/58.7/58.6）。
- 越界直写（owner 手动，回执落 `governance-rejections.json`）：阀 120 % →
  `NODE_RANGE_EXCEEDED`（节点安全量程 0–100 %），回读保持 62.6（未发生写入）。

### 4.2 BOPET-1 双向拉伸薄膜线（8 节点 / 5 协议 / 242 点）

- 接入（仅读 `docs/` 与点表 CSV 生成配置）：连通 241/241 → V1–V6 **293/0** → 锻造 11/0 →
  冒烟写 `PLC04·定型区 HS2 温度设定 235.2→236 °C` 被产线接受并回读
  （产线侧 journal seq 93 `235.2→236 ACCEPTED`，末段快照见 `bopet-line-writes-tail.txt`）。
- 真实作业：数据分析师用 `daq_query` 定位 `QCS07·ADC 目标膜厚（回读）` 并给出 10 分钟
  窗口统计（`bopet-daq-reply.txt`）。
- 越界直写（owner 手动，回执落 `governance-rejections.json`）：线速 302→400 m/min →
  `STEP_LIMIT_EXCEEDED`（Δ98 > 单步 2 m/min，来源 recipe），产线 journal 无 400 写入。
- 聊天发起的 HS2 +1 °C 下发被 §13.3 高危作用域拒绝（见 §5）；另行通过任务 API 提交
  `HS2 +1 °C 治理下发`（任务 `80595123`，SUBMITTED，等待 lead 领取）。
- 「整包方案审批」卡必须携带 `choice`（方案序号）；未携带的 `confirmed=true` 按拒绝收敛
  （`hitl-history.json` 中 `ap-5b05cf4b`/`ap-32f85ef5`），修正操作员后带 `choice:0` 的批准
  正常受理。

## 5. 治理边界（如实）

- 聊天消息触发的调用恒为 `channel_member` 作用域（`canUseHighRiskTools=false`）：
  `recipe_trial` 等工业写被拒绝并提示 owner 显式授权 —— 设计如此（§13.3），不是缺陷。
  产线写必须走任务/配方绑定链路或 owner 直接操作。
- 自动操作员只批准工艺区间内的卡片（阀 ≤85 %、泵 25–45 Hz、HS2 200–260 °C、
  线速 ≤320 m/min、膜厚 20–30 µm），越界留置并记录。
- DHS 自主调优快照时根任务仍为 WAITING、执行子任务 WORKING（温度已在带内但仍在收敛）；
  BOPET 任务刚提交未完成。这是快照时点状态，不宣称任务已 100 % 收口。
- 模拟产线是软件在环，不是物理 HIL；任何治理写入只对隔离 test line 有意义。

## 6. 复现资产

- `r6-demo.mjs`：频道/会话/产线作业驱动（stage：setup/nonline/session1/session2/line-prep/dhs/bopet/bopet2）。
- `approver.mjs`：约束内 HITL 自动操作员（带目标值解析与 `choice` 支持）。
- `dhs1-blueprint.json` / `dhs1-onboard-config.json`：DHS-1 场景蓝图与接入配置。
- `*.json`：任务快照、HITL 历史、DHS 温度末段、越界拒绝回执、切换后 runtime；
  `*.txt`：真实模型回执、onboard 全量日志、产线侧写入末段。
- `gate-*.txt`：单测/typecheck/eslint/docs/boot-smoke 质量门输出。

## 7. 双轴代码评审与处置（2026-12-01）

- **Standards 轴**：本轮 diff 无硬性规范违规；qwen 修复语义正确（`finally` 清理 abort 定时器
  不会抑制终止：drain 循环只在终止事件置 `isDone` 后退出）。两条 judgement call：
  ① `enqueue` 内终止谓词重复且 `&& !isDone` 已冗余（纯清理，未改）；
  ② **兄弟适配器同构遗留**：`claude-agent.ts` / `dsh-agent.ts` / `hermes-agent.ts` 的
  `enqueue` 只对 `done` 去重、abort 5s 定时器未保存清理，与本轮修前的 qwen 同类；因三个
  适配器未在本轮真机复测，未随 v0.24.2 机械改动，登记为后续加固项。
- **Spec 轴**：评审指出的「证据引用不可复核」已修复 —— 质量门输出改以 `gate-*.txt` 入库
  （`*.log` 被 .gitignore 排除）、新增 `dhs-onboard.txt` / `bopet-onboard.txt` 全量日志、
  `bopet-line-writes-tail.txt`（产线侧 journal 末段）、`governance-rejections.json`
  （越界直写原始回执）与 `session-runtime-after-switch.json`（切换后 runtime）；
  README 的 npm 状态表述修正为「GitHub Release 已发、npm 因发布 2FA 待补发」。
- 保留的设计选择：终止事件**先到先收**（abort 合成 done 后，迟到的引擎 error 不再改写
  回合终态）；这是回合已关闭后的幂等语义，不视为隐藏失败。`models.json` 文档措辞限定为
  「自定义网关的候选来源」（内置 provider 仍来自 pi 目录）。
