# R9C 产线 + 非产线 USTC 全段实机验收（2026-12-03）

## 0. 结论摘要

- **产线接入通过（模拟线）**：R9 文档 → 隔离 PLC 孪生 → 产线/节点/配方/频道；连通 2/2、供给 9/0、锻造 9/0、V1–V6 **11/0**（V6 因受保护线夹具缺失 SKIP）、冒烟 HITL 写入 25→27% 并 PLC 回读。
- **USTC 真实模型作业**：omp + `ustc/deepseek-flash` 完成 10 分钟 DAQ 分析、受治理配方提案与 HITL；批准后 27→32% 真实下发、ACK 1/1、PLC 回读 32%。
- **外部配额边界**：USTC key 随后触达 3h/$30 额度（`OMP_LLM_422`，spend $30.0342 / limit $30.00），后续 USTC 回合失败；如实记录为外部配额，不计平台通过。
- **方案选择缺陷已修**：实机发现 `recipe-propose` 审批必须携带 0 基 `choice`；旧 UI 只发 `confirmed=true`，后端 fail-closed 成“拒绝”，出现“UI 说批准、设备没写”。修复后弹窗从 `/agent-tools/approvals` 读取候选包并渲染选择器，批准携带 `choice`。确定性回归卡完成 32→37% 下发、PLC 回读 37%。
- **Session/AgentRuntime 元信息**：产线会话 `cs-9091292c` 的 4 个 clone 全部有独立 `runtimeObjectId`（= clone id）、`sessionId`、`harness=omp`、`effective.provider=ustc`、`effective.model=deepseek-flash`、`active=true`；非产线会话同样。
- **非产线全功能**：USTC 对话（报出 provider/model）、任务式数据分析（均值 48.80、极差 7.0、斜率 +0.7115）、记忆 `dedup_key=ustc-nonline-analysis-20261203` 持久化且可检索。
- **历史数据**：所有 session/消息/任务/HITL/记忆均落 SQLite；服务重启后仍可查询（旧任务因重启 FAILED，历史行保留）。

## 1. 环境与账号

- 项目：`D:\codes\ABO\AgentWorkShop`，工作树版本 `0.25.0`（本轮发版前基线 0.24.8）。
- 实例：`http://127.0.0.1:4119`，`AW_MODE=home`，home `D:/tmp/aw-session-live-home`，`AW_TEST_DRIVER_ALLOW_PRIVATE=1`、`AW_ALLOW_PRIVATE_OUTBOUND=1`。
- Workspace：`dd4a4d4b-9348-4889-b3a8-65b97b244978`。
- 测试账号：`session-accept-20261202@aw.local`（admin；密码仅聊天交付，不写入仓库/证据）。
- PLC 模拟器：独立影子树 `D:/tmp/aw-r9c-sim-4056b`，API `http://127.0.0.1:4056`，PID 64568，Modbus 36542/36544，内置 MQTT 64830；归属证明 bundle `D:/tmp/aw-r9c-sim-4056b/attestation.json`。
- 产线文档：`D:/tmp/aw-round9-run/docs/R9-恒温搅拌罐站-协议点表.md`、`R9-恒温搅拌罐站-作业文档.md`。

## 2. 产线接入（隔离模拟线）

命令：

```bash
AW_BASE=http://127.0.0.1:4119 \
AW_EMAIL=<test-admin> AW_PASS=<test-password> \
AW_ONBOARD_ATTESTATION=D:/tmp/aw-r9c-sim-4056b/attestation.json \
NO_PROXY=127.0.0.1,localhost \
node scripts/onboarding/onboard.mjs D:/tmp/aw-onboard-r9c.json --smoke
```

结果：

| 项 | 结果 |
|---|---|
| 连通性预检 | 2 / 0（tank-thermal 40003=20；agitator 40001=30） |
| 产线供给 | 9 / 0 |
| 频道锻造 | 9 / 0 |
| V1–V6 | 11 / 0；V6 SKIP（受保护线夹具缺失，SKIP 不计通过/失败） |
| 冒烟闭环 | 7 / 0；方案「SM-冒烟步(3)」批准后整批下发 25→27%，设备证实 1/1，run `rr-51861b55` |

落袋 id：

- 产线：`ln-f09a9be2`
- 配方：`rc-4276a5ae`（`R9C 保温基线配方` v1）
- 产品：`pd-4a0d14c9`
- 产线频道：`1c832fbe-cd4a-4e3a-aaa9-8e4b5c4c7095`
- 节点：
  - DAQ `R9C-罐内温度PV` = `dn-cb2cec00`
  - DAQ `R9C-搅拌电机电流PV` = `dn-1bf5a4a8`
  - DCW `R9C-夹套水阀开度SP` = `dw-13dcfca1`
  - DCW `R9C-搅拌频率SP` = `dw-461fa7e4`

说明：模拟器由本轮的 `sim-twin --spawn` 拉起，注册了 4056 API 与 36542/36544 Modbus 端点；旧 4053 影子未被触碰。协议文档的 30001/40001 语义在模拟环境按 export 的寄存器映射（40001/40003）接入，符合 `aw-plc-sim-twin` 的“export 为准”纪律。

## 3. USTC 真实模型闭环

### 3.1 产线会话

- 频道 LLM：`{"provider":"ustc","model":"deepseek-flash","effort":"max"}`。
- 会话：`cs-9091292c`（`R9C USTC 罐温闭环作业`），根任务 `987d1ded-cf34-4876-8bfc-32b24b36eb55`。
- 团队：生产主管 / 数据分析师 / 知识调优工程师 / 工艺工程师，4 个 omp clone。

**数据分析（USTC）**：01:44–01:54 10 分钟窗口，TT-101 均值 49.56°C、峰值 50.37、最新 48.40、10/10 桶低于 58–60 带；M-101 均值 9.37A、最大 9.70A（<15A），搅拌 31.8Hz 正常；TCV-101 当前 27%。

**HITL（USTC 提议）**：

- 卡 `ap-740704b5`（`dcw-approval`，`recipe-propose:rc-4276a5ae`）。
- 方案：`TCV-101 +5.0% 步进(27→32%)`，含 basis/exp_ref。
- 人工批准（choice=0）→ 整批下发 `rr-3574d3da`，ACK 1/1、PLC 回读 32%（02:01:01）。
- 备注：第一次 `ap-2830ab0f` 批准后被 300s 试验节拍拦下（244s < 300s），未写入；节拍满足后重提 `ap-740704b5` 成功。这是治理闸门正确行为，不是重复写。

**配额边界**：继续作业时 USTC key 返回：

`执行失败(OMP_LLM_422): 422 ExceededBudget: Key over 3h budget. Spend=$30.0342, Limit=$30.00`

后续 USTC 任务 `41e13b3a-7146-48ae-840e-a2878299a1d6` 因此 FAILED；这是外部配额，不是平台逻辑失败。旧任务在服务重启后也 FAILED（正常恢复语义），历史消息仍保留。

### 3.2 方案选择 `choice` 缺陷修复 + 确定性回归

实机发现：`recipe-propose` 结构化审批必须携带 0 基 `choice`；旧弹窗只发 `confirmed=true`，后端 fail-closed 归一为拒绝（`ap-e53e68d1` status=rejected），UI 误报“已批准”，设备无写入。

修复：

- `SessionHitlDialog` 对 `dcw-approval` + `nodeId=recipe-propose:*` 从 `/api/workshop/agent-tools/approvals` 读取 `payload.packages`；
- 渲染候选方案单选（名称/依据/参数 from→to/单位）；
- 批准时发送 `{confirmed:true, choice:<0基下标>}`；
- 后端 `hitl-decision` 的 decisionJson 补记 `choice` 便于审计。

确定性回归（不依赖 LLM）：

- 以会话内工艺工程师 clone `d07df697-c195-4632-8051-006dd8e2d5c0` 调真实 `recipe_propose`（HTTP 工具桥）；
- 生成 `ap-282fc5a5`，UI 显示方案选择器，人工选中第 1 套并批准；
- 结果：`rr-b42c468b`，32→37%，ACK 1/1、`readback-verified`、PLC 回读 **37%**；decisionJson 含 `choice:0`。
- 截图：`ui/06-line-choice-modal.png`、`ui/07-line-choice-approved.png`。

## 4. 非产线（AgentChannel / Session）

- 频道：`d82cb239-bd60-4399-9e83-1333a0409c54`（`USTC 通用作业与数据分析频道`，generic，chatEnabled=1，public/open，LLM `ustc/deepseek-flash`）。
- **聊天会话** `cs-17febc41`：显式发给 Agent；USTC 回复明确报出 `provider=ustc / model=deepseek-flash / harness=omp`，并给出“目标→可验收步骤”的拆解方法。
- **任务会话** `cs-ff852a66`：序列 45.0…52.0；
  - USTC 计算结果：n=10、mean=48.80、min=45.0、max=52.0、range=7.0、first→last=+7.0、slope=+0.7115/点、上升 7/下降 2；
  - 任务 `86dd7532-c063-4201-9c80-25e8c94d7af8` COMPLETED，交付物 artifact 含上述指标；
  - 记忆 `USTC 非产线温度序列分析 20261203`（`dedup_key=ustc-nonline-analysis-20261203`，session/private + channel/shared 双行）落库；检索 score 0.99–1.0。
- 截图：`ui/02b-nonline-ustc-chat-clean.png`、`ui/03-nonline-ustc-analysis.png`。

## 5. Session / AgentRuntime 元信息

API：`GET /api/workshop/channels/:id/sessions/:sid/runtime`

产线 `cs-9091292c`（4/4）：

| runtimeObjectId | sessionId | name | harness | provider/model | active |
|---|---|---|---|---|---|
| `def62d1b-8844-42e7-853c-4f1c749bebef` | cs-9091292c | 生产主管·session·1 | omp | ustc/deepseek-flash | true |
| `f49532a0-6a24-42bf-ad11-94d2a7383141` | cs-9091292c | 数据分析师·session·2 | omp | ustc/deepseek-flash | true |
| `a58bc938-5f94-4c3b-9ad4-eb03c66b2f77` | cs-9091292c | 知识调优工程师·session·3 | omp | ustc/deepseek-flash | true |
| `25950070-e500-49a5-a24e-c089ac973cd9` | cs-9091292c | 工艺工程师·session·4 | omp | ustc/deepseek-flash | true |

非产线：

- `cs-17febc41` → `runtimeObjectId=0c050dd7-2468-4915-b6ca-65df3c0d95b1`，provider/model=ustc/deepseek-flash，active=true。
- `cs-ff852a66` → `runtimeObjectId=63bdb380-5458-4410-9fef-1eb218f96e88`，provider/model=ustc/deepseek-flash，active=true。

结论：**每个 session 的每个成员都有独立 runtimeObjectId（= 会话 clone id），并存储 sessionId/harness/effective provider/model/active 等元信息**；不是共享一个频道级 runtime 对象。

## 6. 历史数据与持久化

- `GET /sessions` 返回 `cs-9091292c`、`cs-50c673d2`、`cs-17febc41`、`cs-ff852a66` 等；状态与标题保留。
- `GET /sessions/:sid/messages` 保留人类/Agent/任务派发/任务结果行；服务重启后仍可读。
- `GET /sessions/:sid/tasks` 保留根任务与终态；重启后旧任务 FAILED 属恢复语义。
- `GET /hitl/history?channelId=...` 保留 `ap-740704b5`（approved）、`ap-282fc5a5`（approved, choice=0）、`ap-e53e68d1`（rejected）等。
- `GET /dcw/journal` 保留 24.5→27→32→37 的锚点与 approvalId/runId。
- 记忆：`search_memory` 命中 session 作用域与频道共享作用域行。
- 证据 JSON：`evidence/2026-12-03-full-line-ustc/acceptance.json`。

## 7. 门禁

| 门禁 | 结果 |
|---|---|
| 全量单测 | **2,760 tests / 2,756 pass / 0 fail / 4 skip** |
| typecheck | 通过 |
| eslint + RSI 红线 | 通过（35 个学习环文件 0 处设备写调用） |
| i18n | zh 4,123 / en 4,123，unresolved 0 |
| docs | 102 通过 / 0 失败 |
| production build | 通过（`NODE_OPTIONS=--max-old-space-size=8192`；默认 4GB 堆在 Nitro 阶段 OOM，已记录为构建资源边界） |

## 8. 边界（如实声明）

1. **模拟产线，不是物理 HIL**：R9C 是 `sim-twin --spawn` 的隔离影子，Modbus 端口 36542/36544；没有真实设备写入。
2. **USTC 配额耗尽**：3h/$30 外部套餐在首轮闭环后耗尽，后续 USTC 回合 422；不是平台失败。目标带 58–60°C 未在本轮到达。
3. **V6 SKIP**：受保护线夹具不存在，按 SKIP 记录，不计通过。
4. **IDD/RAG**：服务健康（IDD :3210、RAG :8770/:6789）但本轮未接入频道作业；不能宣称集成验收。
5. **安全**：本轮未做 Mimosa 深扫，不宣称安全通过。
6. **服务重启**：为应用 `choice` 修复重启一次；旧 root task 按恢复语义 FAILED，历史数据保留。

## 9. 证据

- `acceptance.json` — 完整 API 快照（sessions/runtime/tasks/messages/HITL/journal/DAQ/readback/memory）
- `ui/01-line-ustc-session.png` — 产线 USTC 会话
- `ui/04-line-hitl-step2.png` — 产线 HITL 审批卡
- `ui/05-line-hitl-approved.png` — 批准后
- `ui/06-line-choice-modal.png` — 结构化方案选择器（修复后）
- `ui/07-line-choice-approved.png` — 选择后批准
- `ui/02b-nonline-ustc-chat-clean.png` — 非产线 USTC 对话
- `ui/03-nonline-ustc-analysis.png` — 非产线 USTC 数据分析任务
- 运行日志：`D:/tmp/aw-onboard-r9c3.log`、`D:/tmp/aw-line-hitl-ui.log`、`D:/tmp/aw-choice-ui.log`、`D:/tmp/aw-invoke-recipe.log`、`D:/tmp/aw-release-unit.log`、`D:/tmp/aw-release-lint.log`、`D:/tmp/aw-full-build.log`