# aw-pi × USTC 配置与"最佳接轨"说明（2026-12-02）

## 1. 凭据来源（跨工具一致）

| 来源 | 位置 | 内容 |
|---|---|---|
| omp | `~/.omp/agent/models.yml` → `ustc` provider | `baseUrl=https://api.llm.ustc.edu.cn`, `api=openai-completions`, `apiKey=sk-…iQww`, model `deepseek-flash`（1,000,000 context / 32k out） |
| cc-switch | `~/.cc-switch/cc-switch.db` → `providers` 表（app_type=`omp`/`claude`/`codex`/`dsh`） | 同一把 key、同一 baseUrl、同一 model |

> 两处交叉核对一致，说明 aw-pi 用的就是本机已在用的那份 USTC 凭据；本轮没有新申请 key。

## 2. aw-pi 的凭据读取规则（代码事实）

- `server/services/workshop/agents/aw-pi-agent/kernel/session.ts`
  - 有 per-agent `config.apiKey` → 使用自定义 CredentialStore，**切断** auth.json/环境变量回落；
  - 无 per-agent `config.apiKey` → 走 `authPath = <configRoot>/harness/aw-pi/auth.json`。
- `kernel/model-catalog.ts` 同样以 `auth.json` + `models.json` 建立模型目录。
- 因此正确接法二选一：
  1. **推荐**：`<configRoot>/harness/aw-pi/auth.json` 写 `{"ustc":{"type":"api_key","key":"…"}}`，成员 config 只放 `provider/model`；
  2. 或成员 config 写 `apiKey`（会入库，轮换成本高；且 PATCH 会做 profile 归一，脆弱）。
- 本轮采用 1：`D:\tmp\aw-round9-home\harness\aw-pi\auth.json` 现有 `local`（LM Studio，任意 key）+ `ustc` 两项。

## 3. 本轮实际配置

| 项 | 值 |
|---|---|
| 成员 harness | 全部 `aw-pi`（线频道 4 人 + 非线频道 2 人） |
| provider / model | `ustc` / `deepseek-flash` |
| auth | `<home>/harness/aw-pi/auth.json` 的 `ustc` 条目 |
| 模型目录 | `<home>/harness/aw-pi/models.json`：`ustc`（deepseek-flash）+ `local`（gpt-oss-20b / gemma） |

## 4. 实机验证（均为 ustc 真实输出，非回显）

| 任务 | 结果 | 证据 |
|---|---|---|
| 数据分析师只读简报 | COMPLETED；交付含 `daq_query` 时间窗 12:36–12:46、每节点 36 个 15s 桶、TT-101 最新 49.12°C/均值 49.41/极差 1.09、sd≈0.17°C、批次/配方/回读 42% | `ustc-worker-deliverable.txt` |
| 生产主管监督决策 | COMPLETED；交付含 60s 桶均值 49.354°C、sd≈0.3、37%→42% 实测 +0.91°C、反解所需阀位 72–84%、47→77% 阶梯+HITL 计划 | `awpi-lead-deliverable.txt` |
| 会话元数据 | `data/harness/aw-pi/sessions/<agent>/*.jsonl` 记录 `"provider":"ustc","model":"deepseek-flash"` | 会话文件 |

## 5. 为什么 aw-pi 是本系统的最佳接轨 harness

1. **进程内内核**：没有 omp 的外置子进程/stdio 链路，本轮 omp 900s 卡死那一类故障面直接消失；
2. **平台工具同源治理**：平台工具经 host-tool bridge 注入，写类仍走节点授权/四层限界/HITL（本轮 42% 写仍由治理面批准）；
3. **上下文治理**：自带压缩/摘要（本轮日志可见 contextGate），配合 deepseek-flash 1M 上下文，97 工具 + 场景提示词不再溢出；
4. **会话可恢复**：`data/harness/aw-pi/sessions/<agent>` 持久化，重启后可续；
5. **凭据隔离**：per-agent key 或受管 auth.json，不回落操作员环境变量。

**推荐默认**：`aw-pi + ustc/deepseek-flash`；`thinkingLevel` 用 `low`/`medium`（监督回合），需要深推理的 worker 用 `high`；本地 LM Studio 仅作断网兜底（gpt-oss-20b 在 97 工具产线上下文会回显提示词，不宜作产线主力）。

## 6. 实机治理写闭环（aw-pi + ustc）

- 任务：`aw-pi+ustc 治理写:47% 升温步（脚本审批）`；
- 工艺工程师（aw-pi + ustc/deepseek-flash）调用 `recipe_propose` 提交「R9-升温步04-47.0」整包方案；
- 脚本在 HITL TTL 内审批（`ap-10552806`，choice=0）→ `rr-a0f5a` **ACK 证实 1/1** → `dcw.write.agent 47%`；
- 桌面终态：阀位设定 47.0% / PLC 读回 47.0%，搅拌 31.8/31.8，节点 2/2 控制中（截图 `26-line-awpi-47.png`，台账 `ops-log-awpi-47.json`）。

结论：aw-pi + ustc 不只是"能对话"，而是能走完整的「提议 → 人工审批 → 批量下发 → 设备回读」治理链。
