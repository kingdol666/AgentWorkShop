# IDD / RAG 插件契约与运维说明(v2.4 / v2.3)

> 适用:`server/plugins-builtin/diag-bridge`(v2.4)与 `server/plugins-builtin/rag-bridge`(v2.3)。
> 上游契约:IDD `docs/api-external-plugin-manual.md` v1.3;RAG `docs/api-web.md` v2.0。
> 本文只描述**平台侧插件**的工具面、错误语义与降级行为;后端功能不在本文范围。

## 1. 工具清单

### rag-bridge(v2.3,文档面确定性工具)

| 工具 | 角色 | riskClass | 用途 | 关键参数 | 首行输出 |
| --- | --- | --- | --- | --- | --- |
| `kb_agent` | lead+worker | write | 知识库原生 Agent 对话(检索/入库/经验);写走 HITL | `prompt` `action=query\|ingest` `wait/wait_seconds` | 完成文本(✅) |
| `kb_agent_status` | lead+worker | read | 异步任务查询/长轮询 | `task_id` `wait_seconds` | 结果文本 |
| `kb_doc_create` | lead+worker | write | Markdown 直入文档库并建索引(同名幂等) | `name` `content` `description?` `kb?` `tags?` | `status=created doc_path=… index=ok tags=ok` |
| `kb_doc_search` | lead+worker | read | 两段检索为主,关键词兜底 | `query` `kb?` `top_k?` | `status=ok mode=two-stage hits=N` |
| `kb_doc_read` | lead+worker | read | 读文档正文(截断) | `doc_path` `kb?` `max_chars?` | `status=ok doc_path=… truncated=no` |
| `kb_catalog` | lead+worker | read | 库清单与文档数 | — | `status=ok kbs=N` |

缺省文档库 = `plugins.rag-bridge.docs_kb`(默认 `aw-docs`);经验面(`kb_agent`)仍写 `aw-industrial`。
`kb_doc_create` 显式指定 `aw-industrial` 时输出**漂移警告**,不硬拦。

### diag-bridge(v2.4,external v1 主契约)

| 工具 | 角色 | riskClass | 用途 | 关键参数 | 首行输出 |
| --- | --- | --- | --- | --- | --- |
| `diag_run` | lead+worker | read | 发起任意意图分析(提交即返 task_id) | `line/export_id/data_path` `analysis_intent` `wait?` `ontology_*` `preprocessing_mode` `report_language` | `已发起…contract=v1` |
| `diag_status` | lead+worker | read | 状态/结果(含报告路径与 URL) | `run_id?` | `run_id=… contract=… 状态=…` |
| `diag_chat` | lead+worker | read | 已完成/运行中 run 续聊(v1) | `run_id` `message` | `status=ok delivered=… resumed=…` |
| `diag_stop` | lead+worker | write | 停止 run(写审计) | `run_id` | `status=stopped run_id=…` |
| `diag_deposit` | lead+worker | write | 报告一键入 `aw-docs` + 检索自查 | `run_id` `kb?` `title?` | `status=ok doc_path=… search=hit` |
| `diag_results` / `diag_result_get` / `diag_result_annotate` | 结果库(默认关;worker 可读默认关/编辑仅 lead) | 见旧版文档 | 历史结果检索/详情/元数据 | — | — |

全部 7 意图:`deep-diagnosis` / `stability-report` / `quick-screen` / `doe-analysis` /
`experience-mining` / `optimizer-campaign` / `improvement-advisory`。

## 2. 契约与回退

- `plugins.diag-bridge.contract = auto|v1|legacy`(默认 auto)。
- auto:**提交前** `GET /api/external/v1/capabilities` 定轨并缓存 5min(base+token 指纹)。
  - 200 且 v1 信封 → v1;
  - 404/不可达/200 非 v1 信封(代理兜底)→ legacy;
  - 401/403/5xx → **不静默回退**,返回可读 token/服务错误(避免掩盖故障)。
- run 级 `contract + task_id + run_id` 落 kv;提交、轮询、状态、回执、`/report` 全链同契约。
- 显式 `legacy` 仅作回归保障;新功能(`diag_chat`、`diag_deposit`)要求 v1。

## 3. 生命周期与单飞锁

- 终态:`completed` / `failed` / `stopped` / `interrupted` / `expired`。
- `awaiting_input` **不是**终态:占产线单飞锁、不发终态回执;超过
  `plugins.diag-bridge.awaiting_max_minutes`(默认 30)转 `expired` 并发送提示性回执。
- v1 `404` 连续 3 轮 → `expired`;legacy 仍收敛 `failed`。
- 同一产线同时只允许一个未终态 run(`queued/running/awaiting_input` 均占锁)。

## 4. 错误语义(可读优先)

- IDD v1 错误码映射:手册 §9 全表(鉴权/意图/引擎/数据路径/意图-引擎不匹配/续聊状态/停止终态)。
- `diag_run` 提交前 capabilities 软预检:未知意图、引擎无 `runs` 能力、意图不受支持 → 不提交,直接给处方。
- RAG:401/403(重铸 token 路径)、429(退避 30s 一次后给指引)、404(库/文档名)、5xx/timeout(改 async 或 `kb_doc_search`)。

## 5. 降级

- 知识库 Agent 回合不可用(600s 硬顶/502/503)→ `kb_agent` 报错并建议 `kb_doc_search`(两段检索不依赖内部 agent)。
- 两段检索失败 → `kb_doc_search` 关键词兜底,输出 `mode=keyword-degraded`(仅名称/描述,必须 `kb_doc_read` 核实)。
- `diag_deposit` 检索自查未命中(索引可见性窗口)→ `search=miss`,文档已落盘,稍后 `kb_doc_search` 复核。

## 6. 可观测

- `GET /api/plugins/rag-bridge/health`:双库 id、token verify 三态、`toolCounters`(每工具 ok/err)。
- `GET /api/plugins/diag-bridge/health`:contract、token 实测、runs byStatus、`toolCounters`。
- `GET /api/workshop/channels/:id/tool-usage`:Agent 实际调用的工具计数(harness|tool|agent 分账)。
- 写类审计:`plugin.kb_doc.create`、`diag.report.deposit`、`diag.run.stop` 入平台 ops 面。

## 7. 灰度与关停

1. 批一(读类):`kb_doc_search` / `kb_doc_read` / `kb_catalog` / `diag_chat` 先行。
2. 批二(写类):`kb_doc_create` / `diag_deposit` / `diag_stop` 在批一验收通过后启用。
3. 一键关停:`plugins.*-bridge.enabled=false`(或插件管理页停用)→ 工具调用返回可读“未注册”,不崩溃。
4. 契约开关:`contract=legacy` 可即时回到旧路径(无需重启)。

## 8. 安全边界

- 出站地址限 `http(s)://127.0.0.1|localhost`(两插件共用守卫);token 只存系统配置,不入源码。
- `diag_run`/`diag_chat`/`diag_stop`/`diag_deposit` 均校验产线可读面(fail-closed)。
- `diag_deposit`/`diag_stop`/`kb_doc_create` 属写族:策略或目录不可读时 fail-closed
  (`isPolicyWriteTool` 联合判定:静态名单 ∪ 插件 `riskClass='write'`)。
- 结果库默认关闭;`diag_results` 默认仅 lead,worker 需显式开关。

## 9. 运维配置与已知边界(R10)

### 9.1 diag-bridge:上传目录、产线归属与成员授权(P-01 / P-13 / P-03)

- **上传目录**:`plugins.diag-bridge.upload_folder`(默认 `aw-snapshots`)。diag-bridge 上传前会幂等
  `POST /api/files/data/folder {name, description}`,再把快照写入该目录。IDD 数据目录按用户隔离:目录
  只有属主与 admin 可写,普通用户 token 上传到他人目录会得到 404/403。生产部署请使用 admin/service
  账号的 token(当前 R10 验收使用 admin user 1 token),并让 `upload_folder` 指向**该 token 属主自己的**
  文件夹(例如用该 token 调 `POST /api/files/data/folder` 新建 `aw-snapshots-r10`)。
- **产线绑定对输入目录的要求**:`line_map` 命中的 run 会在 IDD 走 `authorizeBoundInputs`,要求输入
  文件位于 run 属主(token 属主)拥有的数据目录下;仅"admin 可上传"还不够——若 token 属主不是该
  目录的 owner,`/api/external/v1/analyze` 会返回 `404 LINE_INPUT_UNAVAILABLE`(产线作业输入必须
  来自当前作业所有者有权使用的数据目录)。R9 的共享 `aw-snapshots` 目录属主是其他账号(900204),
  所以映射产线后必须改用属主目录(`aw-snapshots-r10`,属主 user 1)。
- **产线归属**:`diag_run` 不接受工具参数直接指定任意 IDD 产线;IDD 产线由系统配置
  `plugins.diag-bridge.line_map` 决定,格式为 JSON 对象 `{"<aws-line-id>":"<idd-line-uuid>"}`。
  未映射的产线照常运行,但 `diagnostic_runs.line_id` 为空、不参与该产线的记忆/本体关联;
  `diag_status` 会显示 `IDD lineId=(未映射:插件设置 line_map 未覆盖该产线)`。
- **成员授权**:IDD 对非成员访问产线返回 `404 LINE_NOT_FOUND`(防枚举,设计如此;角色不足为
  `403 LINE_FORBIDDEN`)。把 bridge token 的属主账号加入目标产线成员(`role: run` 或 `manage`,
  `PUT /api/lines/:lineId/members/:userId {role}`,需由该产线现有 manage 成员调用)后,`line_map`
  映射的 run 才能绑定 `line_id`。
- **快照语义(P-03)**:CSV 表头使用**节点名**(重名追加 `#2`,空名回退节点 id),行数据按节点 id 取值;
  同目录另存 `snap-<line>-<ts>.report_context.json`(`schema: report_context/2.0`,含
  `line_id/time_column/window/buckets/row_count/columns[{column,node_id,name,unit,range}]`,
  另含 `spec_limits`(测点规格上下限)、`setpoints`(活动批次现行设定值)、`ontology`(已发布本体引用);
  取不到的段给 `status/reason`,字段始终存在)。
  `diag_run` 返回值新增 `contextPath`(上下文文件路径)与 `lineId`(映射到的 IDD 产线 id,可为空)。

### 9.2 rag-bridge:默认 Agent harness 与检索路径(P-06 / P-07)

- `plugins.rag-bridge.agent_harness` 默认 `omp`(可配 `claude` 等;本机 claude 走 15721 代理不可用时
  请勿改回 `claude`)。RAG 读取超时可用环境变量 `RAG_READ_TIMEOUT_MS` 覆盖,默认 45000ms。
- `kb_agent` / `kb_doc_search` / `diag_deposit` 检索自查统一走 GHR v2(`POST /api/search/hier`,
  `mode=ghr-v2`);GHR 返回成功但 `results` 为空时 `kb_doc_search` 直接返回 `hits=0`(附
  `abstain/confidence`),不再回落两段检索;仅当 GHR 调用失败(`ghr.ok=false`/非 2xx)才回落
  `two-stage`,再失败才 `keyword-degraded`。
- 低置信门控:回答门控在去重/自适应阈值之外新增 `top_answerability < 0.05` 触发
  (`confidence.low_confidence_reasons` 含 `top_similarity_below_threshold` /
  `adaptive_z_below_min` / `answerability_below_floor`),拒绝时返回 `low_confidence_reasons`。

### 9.3 频道与结果库开关(P-14)

- 新频道 `chatEnabled` 默认 `0`:需要在频道设置里显式开启后才能对话(迁移默认值,非故障)。
- `plugins.diag-bridge.results_enabled` / `results_allow_annotate` 默认 `false`(fail-closed):
  需要 `diag_results` / 批注写入时在 `runtime-settings.json` 的 overrides 中显式设为 `true`。

### 9.4 健康检查与结果可见范围(P-17 / P-19)

- IDD 没有 `/api/knowledge/stats`(会 404)。知识库/索引健康请查 RAG web `GET /api/health/stats`
  与 RAG backend `GET /api/v1/health`;IDD 侧只有 `/api/health`(含托管 `rag` 检查项)。
- external API token 的结果可见范围 = **token 属主**(`owner_user_id` 过滤);不存在跨用户
  `scope=all`。管理员要查看某用户的结果,需使用该用户签发的 token 或 admin 账号自己的 token。

### 9.5 定时/调度工具的人类请求者约束(P-22)

- `schedule_create/list/update/pause/resume/delete/run_now` 仅限**人类请求**的回合:请求方由服务端
  从本轮人类消息解析;自动化/定时/API 触发的回合没有人类请求方,调用返回
  `REQUESTER_UNRESOLVED`(设计如此,非故障,勿重试)。
- 长时间运行的 quick-screen 回合会在事件流(`diagnosis_event_stream`)写入 `agent_turn` 事件:
  每 15s 一条 `heartbeat=true` 心跳,每个 assistant 回合结束写 `duration_ms`,前端据此显示进度;
  心跳不参与 stall watchdog。run 终态(completed/failed/stopped/expired)会把终态同步回写
  `<runDir>/run_manifest.json` 的 `status` 与 `pipeline.last_status`。
