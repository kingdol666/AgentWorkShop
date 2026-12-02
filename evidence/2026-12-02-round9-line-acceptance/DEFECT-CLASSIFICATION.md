# 五个问题的归因与处置（2026-12-02）

判定口径：**系统问题** = 平台代码/配置面自身缺陷，换外部条件仍会复现；**外部问题** = 上游 harness/模型/模拟器/环境行为，平台只能 fail-closed 或提供脚本化恢复。

| # | 现象 | 归因 | 依据 | 处置 |
|---|---|---|---|---|
| 1 | omp supervise 900s 硬超时；日志刷 `agent turn is no longer active`；lead 长期 busy | **外部为主 + 系统次要** | 900s 是 `supervise_hard_timeout_ms` 设计值（fail-closed）；超时前 omp 子进程已无响应（外部上游）。超时/摘除后 stdio 仍投递排队事件，事件处理器未判 `resolved`，继续写任务历史 → `assertActive` 抛错刷日志（系统侧竞态） | **已修系统侧**：`tools-steer.ts` 事件回调与历史写队列加 `if (resolved) return` 守卫（提交见下）；超时策略保持 |
| 2 | aw-pi 本地 provider 报 `AWPI_PROMPT_FAILED: No API key found for local` | **配置问题（非代码缺陷）** | `kernel/session.ts` 规定：有 per-agent `apiKey` 则切断回落；无则读 `<configRoot>/harness/aw-pi/auth.json`。当时 auth.json 无对应条目，pi 对任何 provider（含 LM Studio）都要求 key | **已按设计配置**：auth.json 写入 `local`（任意 key）+ `ustc`（真实 key）；成员 config 只保留 provider/model。已文档化（`AWPI-USTC-CONFIG.md`） |
| 3 | 模拟器冷启清空孪生设备；搅拌 SP 31.8 vs 回读 30.0 → 节点“自动保写暂停” | **外部（模拟器行为）+ 平台 fail-closed 正确** | `ensureSimulator` 冷启会清默认设备；模拟器重启把 SP 复位成 initial；平台检测回读不一致即暂停自动保写，这是安全设计 | **脚本化恢复**：`tools/r9-prepare-line.mjs` — 端口探测→`sim-twin --spawn` 重建→启动 DAQ→对所有非 ok 写节点按平台设定值写回并回读（本轮实测 42% / 31.8Hz 均 `readback-verified` → 两节点恢复 `ok`） |
| 4 | 根任务 `9151b0d4` 长时间 SUBMITTED，rescue 未提升 | **设计阈值（非缺陷）** | `runtime-wiring.ts:928` 救援入场阈值默认 5min（`AW_ROOT_RESCUE_STALE_MS`）；`:969` lead busy 时需 `max(30min, supervise_hard_timeout)`（`AW_RESCUE_BUSY_STUCK_MS`）；`reapExpiredRoots` 显式跳过 SUBMITTED（`:843`），避免误杀排队中的任务。本轮等待时间不足且 lead 处于监督回合 | 运维口径：直派 worker（本轮 `fccbf87e`/`56cadca7` 立即执行）或等待阈值；演示中主动取消清理。阈值可由 env 调整，本轮未改代码 |
| 5 | aw-pi + gpt-oss-20b 在产线频道回显场景提示词 | **外部（本地模型能力）** | 同一模型在非产线频道产出 409 字有效交付；切 `ustc/deepseek-flash` 后产线 worker/lead 均产出真实数据交付（见 `ustc-worker-deliverable.txt` / `awpi-lead-deliverable.txt`） | **已切换**：全部成员 `aw-pi + ustc/deepseek-flash`；本地模型仅作断网兜底并注明限制 |

## 系统侧改动

- `server/services/workshop/agents/omp-agent/tools-steer.ts`
  - 事件回调入口：`if (resolved) return`（收口后忽略迟到事件）；
  - 任务历史写队列：执行前再判 `resolved`，避免收口后写历史触发 `assertActive`。
- 提交：`7656f0fa fix(omp): ignore late supervision events after settle`（已推 origin/main）。
- 单测/门禁：`tests/omp-supervision-task-history.test.ts`、`tests/supervision-decision.test.ts`、`tests/aw-pi-supervise.test.ts` **16/16 PASS**；aw-pi 全量测试 **75 PASS / 2 SKIP / 0 FAIL**（77 项）；typecheck 通过；eslint 通过；全量单测结果见本轮报告。

## 未改动（有意保留）

- 900s 监督硬超时：fail-closed 安全边界，不改；
- 根队列 5min/30min 救援阈值：防止打断健康长回合，不改；提供 env 供运维按场景调整；
- 模拟器冷启行为：外部组件，用前置脚本恢复；
- 本地模型提示词回显：模型能力问题，用 ustc 作为产线默认。

## 追加：aw-pi 高负载下的后端僵死（系统侧，未完全修复）

本轮在 aw-pi+ustc 连续作业时观察到 **3 次后端健康探针失联**（12:45 / 12:59 / 13:06），表现：
- API 延迟从 ~300ms 逐步升到 8–11s，随后健康探针连续失联，桌面 sidecar 判定僵死并重启；
- 重启后数据一致（任务/审批/台账保留），`instance-guard` 接管残留 data.lock；
- 日志无 FATAL/JS 异常，属**事件循环饥饿/阻塞**，不是崩溃。

归因：**系统侧性能问题**（进程内 aw-pi 内核在 148 工具 + 大提示词/上下文治理路径上的同步 CPU 开销），非上游 harness 子进程问题。当前未定位到单一阻塞函数，需用 `--cpu-prof` 在 aw-pi 重回合复现后定位。

影响与缓解：
- 副作用是 sidecar 重启（约 8–16s），会中断进行中的回合；本轮的 47% 治理写已在重启前完成 ACK 证实 1/1；
- 已修的相关系统竞态：收口后迟到事件写任务历史（`tools-steer.ts`，提交 `7656f0fa`）；
- 未做：事件循环阻塞的根因修复（需要 profiling，不在本轮盲改）。
