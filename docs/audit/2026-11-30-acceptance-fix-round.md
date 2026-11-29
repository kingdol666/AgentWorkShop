# 2026-11-30 验收修复轮（评审发现 → PR → 复现验证 → 实机作业）

## 1. 背景

对 `v0.23.0...a688f45d`（#307–#329 两轮修复）做四轴评审（规范/需求/前后端契约/后端逻辑）+ 实机复核，钉死 6 条 P1 与一批 P2。本轮 6 个 PR 全部合并进 main（`49e3a2e0`），并在新构建上逐条复现验证，最后用真实 LLM 跑了产线与非产线实机作业。

| PR | 修复 |
| --- | --- |
| #330 | 打包守护：checkBackend 补 `shared/config/home.mjs`；壳引用面回归测试 |
| #331 | 预算租约：mode 根声明预算生效；排队根入场先于租约闸门；reaper 排除 mode 根；孤儿写对账 tick/reaper 双路；dispatcher 宽限；retry/HITL 顺延保预算封顶 |
| #332 | DAQ/数据面：driverConfig 白名单对齐驱动目录（`imageFormat/payloadFormat/mime`、mock `base/amp/min/max`）+ 目录对等测试；metricRules 预警带必须在告警带内侧；DAQ 详情保存报错可见且非管理员可存；ops.log 实时帧带 ack；配方 legacy 标记读出保留；http `pickNumber` 拒绝 null/空串/布尔 |
| #333 | echo-ack 传播：actuation 保写分支（同 transport-ack 口径）；advisory 未证实清单；eligibility 映射 ack_only；工具回包四档文案；插件契约文档双位置同步 |
| #334 | 桌面：`boot.mjs` 打包态预检（缺关键文件弹「安装未完成」而非未捕获异常）；health degraded 宽限从进入 degraded 起算 |
| #335 | composer 预算提示去掉写死 60 分钟（#331 提交前丢失的文案补收） |

## 2. 合并后门禁（main `49e3a2e0`）

| 门禁 | 结果 |
| --- | --- |
| `pnpm typecheck` | 通过 |
| `pnpm lint` | 通过 |
| `pnpm test:unit` | 集成分支 2642/2640/0 fail/2 skip；合并后 main 再跑 2642/2640/0/2（两连绿） |
| `pnpm i18n:check` / `check:cssvars` | PARITY OK / 162 变量全定义 |
| `pnpm test:boot-smoke` | 6/6 |
| `pnpm build` | 通过，`.output` 0.23.1 |
| CI（PR #331–#334） | quick-gate + build-smoke 全绿 |

`tests/managed-mcp-client.test.ts` 的 libuv 退出断言为已知 flake（见 §5）。

## 3. 修复复现验证（新构建 4018/4019，`accept/verify-fixes.json`）

| 复现项 | 修复前 | 修复后 |
| --- | --- | --- |
| `mode=goal + budget_minutes=2`（composer 同口径） | deadline null（预算被丢） | **deadline=+119,998ms** |
| `mode=goal` 无预算 | — | 无 deadline（原语义保留） |
| `budget_minutes=360` + mode | 丢 | +21,599,998ms |
| 5min 任务 6s 后回读（入场保真） | 被全局默认覆盖 | 保持声明预算 |
| 向导默认值建 MQTT 节点 | 400（imageFormat 未入白名单） | **200**，driverConfig 原样落库 |
| mock 波形键 `base/amp/min/max` | 400 | 200 |
| 未知键 `bogusKey` | 400（正确行为） | 仍 400 |
| `metricRules.warnHigh 2.9 > alarmHigh 2.1` | 200（错误接受） | **400**「预警阈值必须先于告警触发」 |
| 配方补录行（v3）读出 | `legacy` 丢失 | `ledger=true, legacy=true` |
| DAQ 详情越界保存（浏览器） | 完全静默 | **PATCH 400 + 界面 toast 提示** |

## 4. 实机作业（真实 LLM：omp + deepseek-flash/USTC）

### 非产线
- **T1（API 直派 worker，budget 2min，4018）**：`COMPLETED`。链路：创建 deadline=+2min → 入场保真 → 03:17:18 到期按进度续期 +15min → 03:17:38 完成；交付文件三行真实落盘（`accept-t1.md`）。
- **UI 路径（浏览器 composer 真实提交 goal + 预算 2min，4019）**：抓到任务 `mode` 编码 + `deadline=+119,998ms`，入场 8s 后不变 —— 界面预算输入自 #331 起真正生效。

### 产线（B3 模拟验收线，root `10d4e3ec`，38 分钟 COMPLETED）
- lead 派单「工艺工程师」→ HITL `ap-9da91fbd`（owner 代批）→ **S1 193→194℃ 写入（03:35:05）**，ACK=`echo-ack`，交付物如实标注「未证实，非独立回读」（#333 口径贯穿 agent 行为）。
- P5 观测：写入后窗帧 max 2.0450mm ≪ 2.824mm（节点覆盖阈值生效，未 alarm）；前窗 2.0570mm，无恶化；lead 独立复核 100 帧一致。
- S2 恒 2.600bar 未动（逐分钟 min=max，n≈60/min）。
- 判定：worker `dcw_judge` 因无节点绑定被平台拒（fail-closed 正确）→ 同配方绑定 lead 代判 `opt-1a2fc678` → **judged-keep**。
- 固化：`ap-5e37e1a0` 批准 → **配方 v5**（by=工艺工程师，reason 含判定与 opt id 归因完整）。
- root 终态 COMPLETED、closeReason=null（非超时）；预算 90min 未触顶。

### 桌面（win-unpacked 035553，同源 npm tarball 重打）
- 正向：新壳（`main=boot.mjs`）正常启动，health ok / 0.23.1。
- 反向：移走 `backend/shared/config/home.mjs` 启动 → **原生对话框「安装未完成」**（UIA 实读正文含缺失清单），不再是 `ERR_MODULE_NOT_FOUND` 未捕获异常；还原后正常。
- 打包命令口径：`npm install --install-strategy=nested` 的隔离 prefix + `sqlite-vec-windows-x64@0.1.9`（nested 安装不装平台可选依赖，需补装）；`node desktop/build.mjs --backend <prefix>/node_modules/agentworkshop --node-bin <node24>`。

## 5. 残留与边界（如实）

- **`managed-mcp-client` libuv 退出断言 flake**：评审期全量 3 跑 2 败（`src\win\async.c:94`），修复后 main 两连绿；单文件隔离 34/34 稳定。属并发退出时序问题，未定位到根因，不作为本轮回归。
- **lead 首轮监督慢**：产线根 SUBMITTED 停留 15 分钟（deepseek 单回合长尾 + 15min 硬超时吞回合，历史已知）；派发后闭环正常。lead supervise 报错仍只进日志不进任务 history（评审 P2，未在本轮修复范围）。
- **lead 派发路径的入场刷新缺口**：execute.ts 的入场刷新只覆盖 SUBMITTED→WORKING 决策路径；lead 根经 dispatch 直接 SUBMITTED→WAITING 时 deadline 保持创建值（本例 90min 未触顶，无实害）。语义上排队等待仍可能倒扣预算，残留记录。
- **DAQ 保存 toast 为通用文案**：展示服务端 400 的通用映射（「请求参数有误」），未透传「不在节点量程」具体原因；可见性已达成，文案精度为残留。
- **评审 P2/P3 未修项**：根自身进度判据无法区分 deadline 刷新（`root-budget.ts:174-187`）、两条 HITL 策略并存、孤儿审计窗口 5min 等，见评审报告；不阻断发布。
- **Mimosa**：本轮未跑，不宣称安全通过。
- 审批均由验收脚本代批，不作为人类审批时延证据；产线为模拟验收线，非物理设备。

## 6. 证据索引（本机，不随仓库发布）

- `D:/tmp/aw-real-20261129/review/`：评审四轴输出、live-api-review*.json、review-unit-run*.log
- `D:/tmp/aw-real-20261129/accept/`：verify-fixes.json、nonline-t1.json、line-live.json、ui/（composer-submitted.png、daq-save-error-2.png、ui-accept.json）、desktop-smoke.json、ui-dialog.log、build/boot-smoke/unit 门禁日志、desktop-release/035553/（win-unpacked + 安装包）
