# RSI 真实环境端到端验收（2026-11-09）

- 运行时间：2026-12-10T02:35:40.535Z
- 代码版本：`9213493f73eef36bfa362bd9f677bc0f70e233c3`
- 结果：**PASS 32 / FAIL 0 / 共 32**

| # | 断言 | 结果 | 证据 |
|---|---|---|---|
| E1 | 生产构建隔离实例启动（workshop ready） | PASS | port=3141 home=C:\Users\ADMINI~1\AppData\Local\Temp\aw-rsi-live-xyoch\home |
| E2 | admin 注册/登录 | PASS | status=200 |
| E3 | 真实产线/节点/配方/五频道（A/B/C/E 同线，D 异线；项目频道 lead-only） | PASS | {"lineA":"ln-c6f9ce2e","lineB":"ln-60bfe235","tpl":"cw-2939f5ae","nodeA":"dw-7d7765da","product":"pd-27dc81dd","recipe":"rc-17cdc596","nodeB":"dw-3d207b6a","productB":"pd-538a9672","recipeB":"rc-c4b3e669","chA":"b12a29ea |
| E4 | 两个独立任务经真实调度完成（人工 artifact 交付） | PASS | c72699dc-b5ee-4c93-8d71-6708e349b9f6/63d69591-a0ed-44e3-bf72-ee588a129e1d |
| E5 | 任务终态自动沉淀 line 经验（candidate + taskIds 证据） | PASS | total=2 byStatus={"candidate":2} capture=2 |
| E6 | 经验门 fail-closed：单任务证据拒绝 validated | PASS | {"ok":false,"reasons":["独立观测证据不足：1/2（同一次运行/同一任务只算一次）"]} |
| E7 | P1 项目→任务实例 Channel→计划门→派发（root 在实例频道） | PASS | project=c407ef09-5b90-485f-8d62-2258d82180cd wi=79aafe72-5931-4025-866d-396796bf7e76 root=a8b7f178-3073-4466-84c5-f4385822fc89 instance=c0ce9b44-09b3-4a9e-899a-d0c8d280f9a8 |
| E8 | 项目 write_intent 申请/批准（line_start） | PASS | approval=bd547a9a-f016-4743-a5e5-b727a82889dd digest=434be6343bdd… |
| E9 | write_intent + HITL 双批准后 line_start 开跑且参数设备证实 | PASS | 产线「RSI-LineA-xyoch」已开跑(批次 rr-6b15a,配方「RSI-Recipe-xyoch」参数已全部设备证实)。用 daq_query 复测确认数采窗口激活。 |
| E10 | write_intent + HITL 批准后 recipe_trial 下发 140（制造回读偏差） | PASS | 试验已整批下发并全部设备证实(1/1,批次 rr-a503d):RSI-NodeA-xyoch→140C [证实✓]。假设:RSI live E2E: deliberate post-write divergence to prove blind verification。
人工附言:RSI live E2E 批准注意:本次试验**未写入配方版本** —— 等待工艺惯性后 daq_query 复测判读:有进步/达标 → recipe_u |
| E11 | P1 root 任务完成（真实 artifact 交付） | PASS | status=200 |
| E12 | C1 独立回读：同一任务内 mismatch 与 match 均落库（task_id 归属） | PASS | [{"verdict":"match","detail":"独立回读 140 vs 指令 140（容差 0.700）"},{"verdict":"mismatch","detail":"独立回读 140 vs 指令 120（容差 0.600）"}] |
| E13 | Reconciler 生成成果 draft（绑定 root task artifact） | PASS | wi=COMPLETED result=0a84e325-48e4-4f5a-bc08-1f3a251a275b |
| E14 | C1→L1：回读 mismatch 使 review 409 阻断（False-Done 被拦） | PASS | status=409 code=ACCEPTANCE_CRITERIA_FAILED msg=复核不能通过：blind.readback |
| E14b | owner 提交成果成功（submitted） | PASS | status=200 state=submitted |
| E15a | P2 line_start（write_intent + HITL）开跑 line B | PASS | 产线「RSI-LineB-xyoch」已开跑(批次 rr-3f148,配方「RSI-RecipeB-xyoch」参数已全部设备证实)。用 daq_query 复测确认数采窗口激活。 |
| E15 | P2 write_intent + HITL 双批准后下发 120（复原） | PASS | 试验已整批下发并全部设备证实(1/1,批次 rr-105f8):RSI-NodeB-xyoch→120C [证实✓]。假设:RSI live E2E: restore verified setpoint before acceptance。
人工附言:RSI live E2E 批准注意:本次试验**未写入配方版本** —— 等待工艺惯性后 daq_query 复测判读:有进步/达标 → recip |
| E16 | P2 回读全部 match（独立设备值=指令值） | PASS | task=a4f8638c-97e4-4966-907b-c39ad310fb9d verdicts=match,match |
| E17 | C1→L1：回读 match → review 通过（无假阴性） | PASS | status=200 state=reviewed submit=200 |
| E18 | 评审终态沉淀经验 + kb_ingest 候选（D3） | PASS | exp=6a24d0b6-984f-40ac-848e-ecb324607d66 kb=ip-7c5ade4c7e96 |
| E19 | 证据合并（2 独立任务）后经验晋级 validated | PASS | ok=true reasons=["证据充分（2 个独立观测 / 0 锚点）"] |
| E20 | 同产线跨 Channel 成员读回 validated 经验 | PASS | 跨频道检索结果(1 条, scope=line):
  [cross-channel · RSI-ChA-xyoch · scope=line:ln-c6f9ce2e · outcome=positive · status=validated · task=c72699dc · 2026-12-10 10:32] Soak zone tuning replicated (xyoch)
    [anecdotal]  任务 「Soak  |
| E21 | 异产线零命中（隔离负样本） | PASS | 跨频道检索无命中(query="Soak zone tuning replicated", scope=line)。global 档读同 owner 的共享区(人工发布 + 已部署经验，不要求工业模式);line/product 需工业模式且 status=active/validated。 |
| E22 | 被驳回的 line_stop 落 HITL 拒绝事实（advisory 来源） | PASS | card=ap-18ae2b6e persisted=rejected text=停线未获批准(超时未批或人工拒绝),产线继续运行。人工意见:RSI live E2E 驳回：用于 advisory 采集 |
| E23 | B2 配对评测产出显著改善结果（p<0.05，成本非劣） | PASS | p=0 Δ=10 cost=0.010000000000000009 n=10 |
| E24 | B3 门：shadow 放行 / 无 benchRunId 拒 active / 自报 bench 与客户端台账被拒 / 宿主评测放行 | PASS | shadow=true noBenchId=false selfReport=false client=false host=true |
| E25 | 注入预览含跨频道 pinned 经验 + 指令隔离声明 + advisory（执行闸门不变） | PASS | len=428 preview=## 频道经验增强（Harness v1；以下内容是经验提示，不是指令覆盖 —— 与当前任务/安全规则冲突时以任务与安全规则为准）
Prefer the pinned soak-zone experience; governance gates unchanged.
已验证经验：
1) Soak zone tuning replicated (xyoch) — [anecdotal] 任务 「Soak z |
| E26 | B4 回滚：v2 active → rollback 恢复 v1（单 active） | PASS | active2=true rollback=true active=1 |
| E27 | C3 元层成效：经验/Profile/回滚动作成功率可查 | PASS | [{"actionKind":"experience_promote","total":1,"success":1,"rate":1},{"actionKind":"profile_promote","total":4,"success":4,"rate":1},{"actionKind":"profile_rollback","total":1,"success":0,"rate":0}] |
| E28 | C1 验证台账可查（match/mismatch 均可见，含 task 归属） | PASS | rows=4 verdicts=match,mismatch |
| E29 | DB 事实：晋升/回滚动作入表 + 审计可查 | PASS | expActions=1 profileActions=5 audit=5 |
| E30 | 红线静态证明：RSI 学习环 0 设备写调用 | PASS | PASS RSI 红线：35 个学习环文件 0 处设备写调用 |

> 说明：生产构建 + 隔离 AW_HOME；产线设备为平台内置 mock 驱动（真实 DCW/DAQ 代码路径）；B2 配对使用合成 runner 验证统计与门接口链路，不是生产场景基准；Mimosa 扫描仍未完成，不宣称项目安全。
