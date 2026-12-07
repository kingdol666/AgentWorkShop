# AgentWorkShop 0.26.12 最终验收报告（2026-12-07）

## 结论

软件交付链验收通过：全量单测、类型检查、lint、文档门禁、干净安装、产线集成、非产线 API、RSI 经验复用全部通过。

边界说明：本轮为 **mock DAQ/DCW + 软件在环**验收，不包含物理产线 HIL、真实 PLC 联锁和长期连续生产验证；论文中的物理产线缺口仍应按 CII 审稿口径如实披露。

## 构建与安装

| 项 | 值 |
|---|---|
| 版本 | 0.26.12 |
| 构建命令 | `node bin/aw.mjs build` |
| 发布包 | `agentworkshop-0.26.12.tgz` |
| 包大小 | 47,651,311 B |
| SHA256 | `54771cf1e31236853a356f841960bb0bd6c42fce8aba5c8e55f38e34916118a8` |
| 干净安装 | `npm install --prefix <fresh> --ignore-scripts --omit=dev <tgz>` |
| 启动模式 | `AW_MODE=home` + 独立 `AW_HOME` + `NUXT_SESSION_PASSWORD` |
| 健康检查 | `version=0.26.12`、`workshop=ready`、`mqttOnline=true`、`tsdbOnline=true` |

## 门禁结果

| 门禁 | 结果 |
|---|---|
| 全量单测 | 2,823 tests；2,817 pass；0 fail；0 cancelled；6 skip |
| 类型检查 | `vue-tsc -b --noEmit` 通过 |
| lint | eslint 通过；RSI 红线 35 个学习环文件 0 处设备写调用 |
| 文档一致性 | 102 通过 / 0 失败 |
| i18n | zh 4,123 / en 4,123；unresolved 0；PARITY OK |
| README lint | 全部通过 |

## 安装版端到端

| 套件 | 结果 | 覆盖 |
|---|---|---|
| 产线集成 `e2e-line-governance.mjs` | **PASS 44/44** | 建线/节点/产品/配方/频道、绑线、line_start/line_stop 审批、换线取消、非法参数自动停线、DAQ 实采、DCW 写入/ACK/回读/单步限幅/60s 间隔/量程拒绝 |
| 非产线 API `api-live-e2e.mjs` | **ALL PASS 77/77** | 持久化恢复、AGENT/CHANNEL/TASK CRUD、dispatch/report/complete/cancel、Bearer scope 隔离、A2A、mailbox、WebSocket、MCP initialize/tools/list、级联删除 |
| RSI 真实环境 `acceptance-rsi-live-e2e.mjs` | **PASS 32/32** | 任务沉淀、经验门 fail-closed、write_intent+HITL、独立回读 match/mismatch、证据合并晋级、跨频道/异产线隔离、B2/B3/B4、pin 注入、元层指标、DB/审计、红线 |

RSI 32 项覆盖的关键正向与负向断言：

- 单任务证据不足以晋级 validated；2 个独立任务证据合并后才晋级。
- 回读 mismatch 使 review 返回 409 `ACCEPTANCE_CRITERIA_FAILED`；回读 match 才允许 review 通过。
- 同产线跨 Channel 可读 validated 经验；异产线零命中。
- active Profile 只认宿主评测 `kind=host-evaluation`；客户端自报 bench 与客户端台账均被拒。
- pinned 经验只有在 validated + 已部署后才注入 preview；未部署 pin 不注入。
- 回滚恢复 v1 且保持单 active；晋升/回滚动作与审计可查。

## 复现命令

```powershell
# 构建
node bin/aw.mjs build

# 全量单测
npx tsx --tsconfig .nuxt/tsconfig.server.json --test --test-force-exit tests/*.test.ts

# 类型检查 / lint / 文档
node scripts/typecheck.mjs
npm run lint
npm run docs:check
npm run i18n:check
npm run readme:lint

# 安装版 E2E（示例端口 3108）
$env:AW_E2E_BASE='http://127.0.0.1:3108'
$env:AW_E2E_HOME='<fresh-home>'
$env:AW_E2E_TOKEN='<admin-token>'
node scripts/e2e-line-governance.mjs

$env:AW_BASE='http://127.0.0.1:3108'
node scripts/api-live-e2e.mjs

$env:AW_REPO='<installed-package-root>'
$env:AW_FIXTURES='<repo-root>'
node scripts/acceptance-rsi-live-e2e.mjs
```

## 已知边界

- 物理产线 / HIL 未接入；DAQ/DCW 使用 mock 驱动完成协议与治理链验证。
- P5 单 dispatcher、approval expiry/concurrency 未在本轮覆盖。
- CII 论文的物理产线证据、公开 DOI 等外部项不因本轮软件验收自动成立。
