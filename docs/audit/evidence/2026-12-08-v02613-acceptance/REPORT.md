# v0.26.13 发布验收证据

- 受测提交：`effd82e1`（标签 `v0.26.13`）；发布说明与结论见 `bench/PIPELINE/RELEASE-ACCEPTANCE-0.26.13.md`。
- 环境：Windows 10 x64 · Node 24.19.0 · pnpm 11.9.0；全部平台为隔离实例（独立 `AW_HOME`、回环端口、本机模拟器），不触碰其他会话的实例与真实数据目录。
- 纪律：日志入档前统一脱敏（`ut-…` 令牌与 `Bearer …` 替换）；入档目录整体做过令牌/口令扫描，零命中。

## 目录

| 路径 | 内容 | 产生方式 |
|---|---|---|
| `build-compare/compare-release.txt` | 发布构建（`effd82e1`）与候选构建（`8cff284e`）的 `.output` 逐文件 SHA-256 比对 | 干净工作树各构建一次后比对 |
| `build-compare/content-diff-norm-release.txt` | 抹平内容哈希文件名、debugId、构建 id、时间戳后的内容比对：3908 份不同内容里 3898 份一致，差异仅为仪表盘告警队列修复与构建元数据 | 同上 |
| `dev-mode/ci-dev-smoke.log` | `aw dev` 启动冒烟 4/4（健康门、`/` 与 `/daq` 的 SSR、鉴权 401） | `node scripts/ci-dev-smoke.mjs` |
| `dev-mode/e2e-*.log` | dev 模式四个 live 套件：优化器 105/0、模型闭环 53/0、本体 87/0、工具面多 Agent 40/0 | 发布提交源码的隔离工作树 |
| `installed-package/t5-global-start.json` | 仓库外目录经全局 `aw.cmd` 启动发布包：9/9（健康、SSR、401、零 Docker 变量、内置数采、网关运行、插件零失败、工具注册表） | 干净前缀 `prefix-final-run` |
| `installed-package/fin-*.log` | 安装版套件日志（脱敏）：RSI 32/0、MCP 35/0、api-live 73/73、鉴权矩阵 29/0、REST 鲁棒性、模板隔离 38/0、AgentTeam 25/0、产线治理 44/0（生产态）、协议文档 11 步回放 73/0（生产态）、崩溃恢复全 PASS | 同上；端口 3320（基准态）/ 3321（生产态） |
| `installed-package/fin-global-start.log` | 同 `t5-global-start.json` 的控制台输出 | 同上 |
| `pipeline/summary.json` · `report.md` · `metrics.csv` | 终版包上的集成流水线 `20261207220705-go8`：78 通过 / 0 警告 / 0 失败 | 端口 3312（基准态），模拟器 4014 |
| `pipeline/first-run-transient.json` | 同一包上的第一次运行 `20261207215144-12x8`：77 / 1 / 0，软警告为模拟器 Modbus 3 秒响应超时 | 同上 |
| `desktop/*.json` | 桌面测试变体演练快照：升级前（0.26.12 运行中）→ 覆盖升级后（0.26.13）→ 卸载 | 隔离测试变体 `test-r4` |
| `desktop/first-run-dashboard.png` | 终版桌面包在全新数据目录首运行、界面里创建管理员后的仪表盘截图（告警队列卡片为本轮改动点） | 远程调试端口截图 |
| `suite-status.tsv` | 本轮各套件的作业名、退出码、耗时、结束时间 | `run-suite.sh` |

另有两处证据直接落在既有位置：RSI 真实链路报告 `docs/audit/evidence/2026-11-09-rsi-live-e2e/`（终版包上重跑，32/0，不再含令牌）；四个 live 套件重新生成的 `docs/audit/evidence/2026-10-2x-*`（各目录的 `report.json`，以及优化器套件既有的五张界面截图；本体与模型闭环两个套件重新截出的页面截图按 `7a480219` 的清理口径不入库）。

## 说明

- 退出码为 127 的 `fin-open-registration` 是 Node 24 在 Windows 上进程退出时的原生断言，设置本身已成功（其后所有需要自助注册的套件全部通过）。
- 崩溃恢复套件结束时会留下一个实例，由本轮按锁文件核对归属后停止。
