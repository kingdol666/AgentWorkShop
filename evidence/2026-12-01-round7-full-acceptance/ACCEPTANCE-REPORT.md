# Round-7 全端实机作业验收报告

日期：2026-12-01 · 基线：`main` v0.24.2（`52595575`）生产构建 `.output`
实例：隔离 home `D:/tmp/aw-round6-20261201/home`，端口 `4406`（AW_MODE=home）
测试账号：**demo@aw.local / AwDemo2026**（首注册 admin + 全部频道 owner，重启后重新登录验证通过）

## 0. 结论

| # | 故事 | 结果 | 关键证据 |
|---|---|---|---|
| G1 | 协议文档 → 节点/模板/Channel/绑定 | **PASS 7/0** | `g1-provision.log`：连通 16/0 → 供给 37/0 → 锻造 28/0 → V1–V6 25/0（V6 SKIP）→ 冒烟 7/7；sim-twin `--spawn` 归属证明 nonce 复核（shadow `plc-node-simulator-round7`） |
| G2 | 多 harness 真实作业 | **PASS 10/10** | `multi-harness-run3.log`：mock 4s / omp 12s / goose 16s / dsh 8s / qwen 28s 全部真实作答正确；本体 O1–O5 5/5（`ontology-result.json`） |
| G3 | AgentRuntime 热重载 | **PASS** | omp 记住暗号 → 热切换 dsh 引擎 → 新引擎从频道历史召回 `R7-HOTRELOAD-4242`；runtime 覆盖重启后仍在（harness=omp/rev=1） |
| G4 | IDD 集成作业 | **PASS** | 三服务全绿（3210/5180/8764）；diag-bridge v1 定轨 + token accepted；`diag_run` quick-screen → omp 引擎真实诊断 **6/6 门禁全过** → run `76933aa7` completed → `diag_deposit` 入库 |
| G5 | RAG 集成作业 | **PASS** | 直驱 `index-document` + `two-stage` 检索第 1 命中；诊断报告落 `aw-docs` 后检索 hits=19，top=`offline-data_quick-screen_76933aa7.md` |
| G6 | 持久化（重启 + 重新登录） | **PASS** | 见 §3 |
| G7 | 全端结论 | 见 §5 | 本报告 |

## 1. 执行动向观察（真实回执）

- **多 harness 矩阵**：五引擎串行点名 `N-10` 算术，全部正确（20→10/21→11/22→12/23→13/24→14）；
  期间 `tool-usage` 面记录每引擎分账（harness|tool|agent 三维）。
- **IDD 诊断**：run `76933aa7` 的 omp 会话 `workspace/.omp-sessions/76933aa7/*.jsonl` 全程可观测
  （154+ 事件：本体构建 → 数据分析 → 竞争假设 → [GATE] 6/6 checks passed → report.md 落盘）；
  平台侧 `tool-usage`/`diag-bridge/health` counters：diag_run ok=7/err=2、diag_status ok=12、diag_deposit ok=1。
- **治理语义（如实）**：generic 频道不注入 diag_*/kb_* 工具（PROFILE_DENIED）——
  将频道 PATCH 为 `production_line_integrated` 后工具面注入（97 工具），这是设计行为；
  USTC key 12h 预算超限（$70.07/$70）触发 budget×3 熔断——平台按设计收口并半开探测，
  作业引擎切本地 LM Studio（gemma-4-12b / gpt-oss-20b / qwen3.5-9b）后全链恢复。

## 2. 失败与修复过程（如实）

1. omp/goose/qwen 首轮超时：根因全部是 **USTC 12h 预算超限**（非平台缺陷）；
   goose/omp 换本地模型后 12s/16s 作答；qwen 用本地 `google/gemma-4-12b`（LM Studio 已下载）后 28s 作答。
2. aw-pi 首报 `AWPI_MODEL_NOT_FOUND`：fresh home 无受管 `models.json`——按文档补登记
   （ustc + local 两 provider）后恢复；该文件被 pi `models-store.json` 缓存加速，目录刷新有 ~5min TTL。
3. IDD run1-3 失败（`Agent ended without producing report.md`）：根因是 IDD 侧 omp 引擎读
   `~/.omp/agent/models.yml` 的 ustc key 同样超预算——把 models.yml 的 ustc provider 临时指向
   本地网关（备份 `models.yml.bak-r7`）后 run6 全链完成。
4. 快筛 prompt 首轮被 mojibake-guard 拒（GBK 注入）——改 node fetch UTF-8 显式发送后正常。

## 3. G6 持久化验收（重启进程 + 重新登录）

重启实例（同 home 同端口），用 demo 账号**重新登录**后逐项核验：

| 面 | 结果 | 证据 |
|---|---|---|
| 频道 | 4 条在册（DHS-1/R6 非产线/R6 会话/BOPET-1） | API list |
| 手工会话 | `cs-25675e4e` active，标题保留 | `sessions?` API |
| 会话消息 | 暗号回合 `R6-SWITCH-7788` 可读（4 条） | session messages API |
| 聊天历史 | 74 条（重启前 74） | chat messages API |
| runtime 覆盖 | harness=omp / baseHarness=aw-pi / revision=1 完整保留 | runtime API |
| 本体 | 13 个版本 / 12 条规则（含 4 个 r7-ont-*） | ontology API |
| 记忆 | 204 条记忆 / 260 图谱实体 / 811 边 | sqlite 直查（`post-restart-counts.json`） |
| 经验 | 6 个经验版本（含 AML 经验链） | sqlite |
| rag-bridge | token configured+accepted、双库 id 不变、backend ok | `rag-health.json` |
| diag-bridge | token configured、contract=v1、runs=7 | API |
| RAG 检索 | 重启后检索诊断报告 hits=19 top 命中 | two-stage |

## 4. 登录可见性（给用户的入口）

- Web：`http://127.0.0.1:4406`，登录 `demo@aw.local / AwDemo2026`。
- 会话与聊天：频道「R6 会话切换续作」→ 会话 `R6 跨引擎续作会话`；频道聊天记录完整。
- 记忆/图谱：控制台记忆页（频道作用域）；本体页可看 4 个 r7-ont-* 发布版。
- 知识库：rag-knowledge Web（:6789，登录 r7accept / R7Accept#2026）可见 `aw-docs` 里的
  诊断报告与 R7 文档；经验库 `aw-industrial`。
- IDD：`http://localhost:5180`（登录 r7admin / R7Admin#2026），历史页有 run 76933aa7。

## 5. 边界（如实）

- 模拟产线为软件在环；治理写只对隔离 test line 生效。
- USTC 预算恢复后应把 `~/.omp/agent/models.yml` 从 `.bak-r7` 恢复（本地网关仅验收期临时）。
- aw-pi 受管 models.json 的目录刷新有 ~5min TTL；登记新 provider/model 后最多 5 分钟生效。
- 本轮 Mimosa 未做全量扫描（提交钩子兼容策略），不宣称安全审计通过。
