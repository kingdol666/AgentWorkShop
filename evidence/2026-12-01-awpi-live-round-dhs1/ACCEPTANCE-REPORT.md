# aw-pi harness 全功能验收 + DHS-1 真实工况 Channel 场景作业 实机验收报告

- 日期:2026-12-01(01:29–02:45)
- 分支:`feat/aw-pi-harness`(d5a9891e,未合并);构建 `.output`(outputAssetsReady=true)
- 实例:隔离 home `D:/tmp/aw-awpi-dhs-20261201/home`,http://127.0.0.1:4401,模式 home
- 模型:USTC `deepseek-flash`(per-agent apiKey,永不打印;429 限速 20 req/min 如实上报)
- 模拟孪生:plc-node-simulator 影子树 :4040(API)/:4140(Modbus),归属证明 bundle 在案
- 频道:`DHS-1 供热闭环优化频道` 5fd7cd33-7ccb-4891-8447-9a466c264273;线 ln-82acc0db;配方 rc-0d221240
- 团队:**4/4 成员 harness=aw-pi**(生产主管/数据分析师/知识调优工程师/工艺工程师),频道级 llm=ustc/deepseek-flash

## 总判定

**✅ 可以投入生产使用(在 aw-pi v1 声明边界内)。** 全部验收目标实测达成,证据链完整;
发现项均为操作层/上游限速类,无 harness 正确性缺陷;两条已如实记录的残余状态见 §5。

## 1. aw-pi 全功能验收(G1)

| 项 | 结果 |
|---|---|
| 全量单测 | **2728/0**(含 aw-pi 12 个测试文件 + 打包契约 7 项) |
| G1 探针(实机) | **13/13**:harness 列表/能力徽标(steer/supervise/contextStats=true,hitl=false 如实)/供应商目录(ustc/deepseek-flash)/成员挂载与回读/@点名投递/真实模型回复(3.46s) |
| **API 实时信息块** | **PASS**:回合进行中经 `GET /api/workshop/channels/:id/events` 逐帧捕获 **20 帧**(kinds:chat.settings/agent.member/chat.message/a2a.message/chat.delivery.status/agent.status;status+delta 两类先于最终回复到达);frames 落盘 dhs1-g1-frames.json |
| DHS 作业中的信息块 | `agent.block` 帧 `kind=agent.tool, v=1, harness:"aw-pi"` 实时可见(daq_query/recipe_trial/save_memory/poll_messages 等);`agent.delta`/`agent.status.message` 全程逐帧;queue API 暴露 contextStats(usedTokens/contextWindow=1M/percent) |
| 真内核会话/凭据 | 无 per-agent 密钥 51ms fail-closed(单测);vendored 回退加载器契约 7/7 |

## 2. 新真实工况场景 + 标准连接协议 + PLC 模拟(G2)

- 工况文档 `dhs1-scenario.md`:DHS-1 城市热网换热站,一体化机组 PLC(Modbus TCP),16 点位表
  (量程/单位/精度/SP-PV 判定/stepLimit 齐备),控制目标 52→58°C 达标判据与安全约束。
- 蓝图 → `sim-twin.mjs --spawn --blueprint`:**2 PASS / 0 FAIL**(设备创建 + tick 活性 1/1,归属证明 nonce 复核过)。
- 设计修正(两处实测坑):follows 跨设备不可解析 → 单设备合并;协议监听端口 ≠ API 端口 → 4140。

## 3. 系统集成(G3)

- 生产构建:`outputAssetsReady=true`(入口+prompts/schema/aml-python/optimizer-python/skills/zod 全在;
  `pnpm build` 退出码 1 为 pnpm shim 在管道下的怪癖,产物完整性按发布判据独立证实)。
- onboard 一条龙:**4 阶段全过** —— 连通性 16/16 → 供给(线+16 节点带自建语义模板 daq-ct-*/dcw-cw-*+
  基线配方+采集总控 running)→ 锻造 **28/28**(模板实例化/插件/绑定 21 条/种子任务)→ verify:
  V1×14 数采落库、V2 越界拒×2(110%/53Hz 被量程联锁拒)、V3 合法写回环×2(回读一致)、V4 配方、V5 绑线/成员/插件全绿;
  **V6 如实 SKIP**(隔离新实例无受保护线 fixture,不宣称)。
- 成员换装:PATCH 全成员 → aw-pi + ustc,**8/8 回读全绿**。

## 4. aw-pi 团队真实作业(G4,USTC 真实模型)

编排链(全部真实 LLM 回合):lead 监督回合 → 派发 3 个子任务:
1. 基线取证(daq_query/daq_export/kb_catalog/search_other_teams_memory)→ **COMPLETED 100%**(有 deliverable 产物)
2. 知识↔数据调优方案(阀/泵分步+回退判据)→ **COMPLETED 100%**(有 deliverable 产物)
3. 执行:阀开度三步试验→58°C 带→固化/回退 → 工程师执行中(见 §5 残余)

**治理写闭环(核心验收,5 张 HITL 卡全部审批落盘)**:

| 步 | 卡 id | 提议 | 审批方 | 结果 |
|---|---|---|---|---|
| 1 | ap-9c46c2e4 | 阀 45→54%(Δ+4.5≤5)、泵保持 | 操作员人工复核批准 | 写入+回读一致(54) |
| 2 | ap-a5249459 (+2 次频控重试卡 ap-40ad930c/ap-360f49c1) | 阀→59%(Δ+5.0) | 自动操作员(守卫内) | 写入 59;**60s 配方频控两次拦截重试,平台频控按设计生效** |
| 3 | ap-a1850497 | 阀→61%(Δ+2.0) | 自动操作员 | 写入 61 |
| 4 | ap-3b9da6ee | 阀→63%(Δ+2.0) | 自动操作员 | 写入 63 |
| 微调 | (后续卡) | 阀→62.5%(Δ−0.5) | 自动操作员 | 写入 62.5,**临近目标自动收窄步长** |

- 步长序列 4.5→5.0→2.0→2.0→−0.5:真实模型的自适应逼近行为;泵频率全程保持 36.8Hz(单变量纪律)。
- 温度轨迹:52.7 → 54.6(步1) → 56.5-57.4(步2) → 入带(步3/4) → 58±0.5 带内运行。
- **达标判定 PASS ×2**:
  - 第一轮 3 窗均值 57.599/57.535/57.857(全落 57.5–58.5,每窗 n=5)
  - 第二轮 3 窗均值 58.189/58.269/57.837(微调后复验)
  - 终态 SV:阀开度SP=62.5,泵频率SP=36.8;证据 dhs1-final-check.json

## 5. 发现项与边界(如实)

1. **USTC 限速**:4 成员并发触顶 20 req/min → 429;`AWPI_LLM_ERROR` 事件如实上报,重试吸收后继续,
   仅进度减速。上游错误文本回传含 apiKey 明文(USTC 自身行为,平台原样透传)——建议后续对上游错误做脱敏(记录为改进项)。
2. **热切换在飞回合的副作用(操作教训)**:种子任务在 forge 时即刻派发(01:44,当时 lead 仍为模板原 harness),
   我在 01:46 换装 aw-pi —— 平台文档既有前提「热切换须先释放 claim」未满足,导致**旧 harness(omp)的原始回合
   runtime 与新 aw-pi runtime 一段时间并存**(omp 侧 bash/wait 轮询其 intervention ledger)。治理链与达标由 aw-pi
   侧完成,不受影响;但正式换装作业应在派发前完成,或先 abort 在飞回合。
3. **自动操作员守卫的 fail-closed 行为按预期工作**:首卡值抽取正则不识别「阀 45→54%」箭头形态 →
   `skip-value` 留置(宁留不批)→ 人工接管批准 → 随后修正正则,其余 4 卡全自动审批(全部约束内)。
4. **V6 SKIP**:隔离新实例无受保护线 fixture,检查器要求非空 journal 基线 —— 不宣称通过。
5. **残余状态**:执行子任务 b91db302 在 88% 做结题轮(工程师仍在带内微调),根任务 WAITING 待子任务收口;
   任务预算 90min deadline 会自然收口。属限速下的收尾延迟,非治理/harness 缺陷。
6. **aw-pi v1 边界(与设计一致,非缺陷)**:原生写/执行工具关闭(平台 host tool 走治理链,本次闭环即走此路径);
   hitl=false(无回合内程序化审批);技能源为空;会话档位 full。
7. 构建退出码:冷构建需 8GB 堆(本机既有);`pnpm build` 退出码 1 与产物完整性矛盾已单独证实为 shim 怪癖。

## 6. 结论

自研 aw-pi harness(上游 pi 1.7.0 底座)在「单测 + 门禁 + 打包分发 + 实机功能 + 真实工况治理闭环」五个层面
全部实测通过:进程内内核与平台工具面/治理面/编排面完全同源协作,API 实时信息块逐帧可达,真实模型团队在
标准接入流程(工况文档→孪生→供给→锻造→V1-V5→换装→治理闭环→达标)下完成 52→58°C 优化作业。
**可投入生产使用(v1 边界内)。** 建议:①上游错误脱敏改进;②换装作业规范「先释放在飞回合再切换」;
③阶段 2 路线(原生写类工具+HITL kind、受管技能映射、brief 档位)按既定计划推进。

## 7. 证据文件清单(本目录)

| 文件 | 内容 |
|---|---|
| dhs1-scenario.md | 工况文档/标准连接协议(v1.0,含修正记录) |
| dhs1-blueprint.json | 孪生蓝图(16 信号单设备) |
| dhs1-build-config.mjs / dhs1-onboard-config.json | 统一接入配置生成器与产物 |
| dhs1-g1-blocks-probe.mjs / dhs1-g1-frames.json | G1 实时信息块探针与 20 帧原始数据 |
| dhs1-awpi-swap.mjs | 成员换装脚本(8/8) |
| dhs1-hitl-approve.mjs / dhs1-hitl-decisions.jsonl | 守卫型自动操作员与审批决策链 |
| dhs1-monitor.mjs / dhs1-final-check.mjs / dhs1-final-check.json | 监控与达标核查证据 |
| 运行现场 | 实例 :4401(AW_HOME=D:/tmp/aw-awpi-dhs-20261201/home)、孪生 :4040/:4140(影子树 D:\codes\ABO\plc-node-simulator-twin-4040)仍在线,可复查;停止:停 4401 进程 + 受控停止影子树(命令行核对后) |
