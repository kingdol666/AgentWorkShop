# v0.24.4 鲁棒性轮 —— 代码评审、缺陷复现与全功能验收（2026-12-02）

## 1. 版本与提交

| 项 | 值 |
|---|---|
| 版本 | `0.24.4`（package.json / config.yml / README / 站点 hero / CLI-SDK-插件文档一致） |
| 主提交 | `7656f0fa` fix(omp) 收口守卫；`aee55bcb` chore(release) v0.24.4 |
| 论文 | `9dd31fcb docs(paper): archive JMS BOPET author-confirmed submission`（overleaf-source + author-confirmed 包 + evidence；1.1GB 重复 dated 快照按说明不入 git） |
| 文档门禁 | docs 102/0 |

## 2. 代码评审与鲁棒性修复

- `tools-steer.ts`：监督回合收口后，迟到 stdio 事件不再写任务历史（消除 `agent turn is no longer active` 日志风暴）。独立评审代理正在复核（结论见 §7）。
- 复核了 round-8 的 access-mode 预计算与 graphScope 回退，语义一致。
- 事件循环饥饿（aw-pi 重回合下 sidecar 重启）未定位到单一阻塞点，未盲改；已记录为开放性能项，建议 `--cpu-prof` 复现。

## 3. 历史缺陷复现

| 缺陷 | 本轮复现/验证 | 结论 |
|---|---|---|
| omp 900s 收口竞态 | 单测 16/16 + 代码走查；无法在演示时长内复现 900s 硬超时（需 15min 上游停滞） | 守卫已修，超时策略保留 |
| aw-pi 本地 provider 缺 key | 受管 `auth.json` 已有 local/ustc；ustc worker/lead 均产出真实交付 | 配置问题，已按设计解决 |
| 模拟器冷启清设备/SP 漂移 | **已复现**：杀掉模拟器 → 端口全空；运行 `tools/r9-prepare-line.mjs` → 重建 twin、DAQ 恢复、两个 error 写节点回写并 `readback-verified` | 外部问题，脚本可恢复 |
| 根队列 SUBMITTED | 代码确认 5min 救援 / 30min busy-stuck 阈值（`runtime-wiring.ts:928/969`），reaper 跳过 SUBMITTED（`:843`） | 设计阈值，非缺陷 |
| 本地模型提示词回显 | 历史证据保留；本轮 ustc 无回显 | 外部模型能力，ustc 替代 |
| 事件循环饥饿 | 观测到 10 次 sidecar 重启（12:45–13:26），健康延迟爬升；受控 230s 采样未复现完全僵死 | 系统侧开放性能项 |

## 4. 产线与 ChannelAgent 验收

- **V1–V6**：V1 数采 2/2、V2 越界拒 2/2（110%、55Hz）、V3 合法写回读 2/2（47→51.5、31.8→33.6）、V4 配方在册、V5 绑线/成员 4/插件隔离、V6 SKIP（无受保护夹具，按规范不计入）。
- **ChannelAgent 生命周期 10/10**：建频道+lead → lead 在册 → 加 worker → 改名 → 任务下发 → COMPLETED → 停用生效 → 移除 → 仅剩 lead。
- 证据：`logs/verify-line.log`、`logs/ca-result.json`。

## 5. 全量门禁

- 单测 **2,732 / 2,728 通过 / 0 失败 / 4 跳过**（修复后最终复跑）
- typecheck 通过；eslint 通过（RSI 红线 PASS）；docs 102/0
- 生产构建（8GB heap，修复后重跑）；boot smoke 6/6
- npm publish：**ENEEDAUTH**（本机未登录 registry，无法发布；如实记录，不冒充已发）

## 6. 发布与桌面

- 生产构建（8GB heap）完成；boot smoke **6/6**
- tag `v0.24.4` → `ae41c7f2`；GitHub Release 已创建（`v0.24.4`）
- Release 资产：`agentworkshop-0.24.4.tgz`（47,343,986 B）+ `AgentWorkShop-Setup-0.24.4-win-x64.exe`（429,335,846 B，sha256 `a4bad0d4…`）+ `SHA256SUMS`
- **npm publish 失败**：`npm publish --ignore-scripts` → `ENEEDAUTH`（registry.npmmirror.com 未登录）；未冒充已发布
- 本地桌面：安装 0.24.4 后 `AgentWorkShop.exe` ProductVersion `0.24.4.0`、后端 `package.json` 0.24.4；首次启动被陈旧 `.runtime/aw.lock`（pid 46280）与 `data.lock`（pid 39772）挡住，确认 PID 均不存在后清理并重启，进程 3412 起。
- 安装后冒烟 **13/13**（登录既有账号、232 条历史消息、产线 `ln-3e7bb633` 在册、双通道 10 个真实样本、ChannelAgent 建频道/加成员/派发/COMPLETED/停用/移除）；只读产线任务 `ec1589de`（aw-pi/ustc，汇总最近 30 分钟趋势）在 sidecar 重启后仍被救援至 **COMPLETED**，但重启本身属于第 3 节记录的开放稳定性问题。

## 7. 独立评审结论与处置

独立评审代理（只读）结论：**CHANGES_REQUIRED**，无 Critical；两个 Required 已修：

1. **收口守卫会丢合法历史**：`taskHistoryWrites.then()` 是微任务，若 `tool_execution_end` 与 `agent_end` 同批到达，内层 `if (resolved) return` 会丢掉最后一条工具历史。→ **已移除内层守卫**，只保留入口守卫（收口后不再入队），并给 flush 加 2s 上限（防止 DB 忙时无限挂起）。
2. **部分退役路径不收口**：`retireEndedSupervisionClient` 与 host-tool 租约失效分支只 kill 不 finish，只能等子进程 `__process_exit__`，错过则挂到 900s（对应 lead 长期 busy）。→ 新增 `activeSupervisionFinish` + `settleRetiredSupervision()`，这些路径主动 settle；`abortTurn` 仍自行 finish，避免丢失 cancel 决策。
3. 可选：aw-pi 监督历史写失败改为 warn 日志（不再静默吞）。
4. 未改：审计事件在迟到帧上的处理、aw-pi 队列无界、event-loop 阻塞候选（评审给出 7 类具体位置，需 profiling/后续单独立项）。

验证：focused 监督测试 16/16；typecheck/lint；全量单测 2,728/0/4。

**复审结论：APPROVE**（无新增 Critical/Required）。残余可选加固（下轮）：flush 超时后队列应取消而非仅分离；flush 定时器未清理；`activeSupervisionFinish` 未绑定 client/turn 身份；aw-pi warn 未节流；缺少同批 `tool_end+agent_end` 与三条退役路径的回归测试。
